#!/usr/bin/env node
// Every type the kernel's API takes or returns has a name a user can import
// (part of `npm run check:api`; the check API Extractor calls
// ae-forgotten-export):
//
//   node scripts/kernel/named-types.mjs           # check: exit 1 on any problem
//   node scripts/kernel/named-types.mjs --list    # print every unnamed type and where it is reached from
//   node scripts/kernel/named-types.mjs --write   # record today's unnamed types in named-types-baseline.json
//
// 1. Walks the type of every name the entries export (check-api.mjs ENTRIES):
//    parameters, results, properties, type arguments, union members. A
//    named type declared in the kernel's sources (an interface, a type
//    alias, a class or an enum) that the walk reaches must be exported by
//    some entry under its own name. Members tagged @internal, private or
//    protected members, and types declared outside the packages' sources (the language's
//    own, three's) are not walked.
// 2. A verb (a value whose type is the kernel's public verb shape) takes a
//    named parameter type and resolves to a named value type, or to nothing
//    (`undefined`).
// 3. The unnamed types left today are listed in
//    scripts/kernel/named-types-baseline.json, and the list only shrinks: a
//    new unnamed type fails, and so does a listed one that is now named
//    (--write takes it off).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BASELINE = 'scripts/kernel/named-types-baseline.json';
const posix = (p) => p.split(sep).join('/');
// Members the published types no longer declare (scripts/kernel/deprecations.json `stripped`): class → the members it keeps.
const STRIPPED = new Map(Object.entries(JSON.parse(readFileSync(join(ROOT, 'scripts/kernel/deprecations.json'), 'utf8')).stripped ?? {}).map(([c, g]) => [c, new Set(g.keep)]));
const rel = (f) => posix(relative(ROOT, f));

/**
 * The entries whose names are walked: check-api.mjs ENTRIES with a tier,
 * read from there so the two never differ. An entry frozen by name only
 * (no tier: an internal path with no stability promise) is not walked.
 */
export function entries() {
    const text = readFileSync(join(ROOT, 'scripts/kernel/check-api.mjs'), 'utf8');
    const block = text.slice(text.indexOf('const ENTRIES = ['), text.indexOf('];', text.indexOf('const ENTRIES = [')));
    return [...block.matchAll(/file: '([^']+)',\s*tier: '(?:public|experimental)'/g)].map((m) => m[1]);
}

export function program(files) {
    const cfg = ts.readConfigFile(join(ROOT, 'packages/kernel/tsconfig.json'), ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, join(ROOT, 'packages/kernel'));
    return ts.createProgram({
        rootNames: [...files.map((f) => join(ROOT, f)), join(ROOT, 'packages/kernel/src/kernel/host-globals.d.ts')],
        options: { ...parsed.options, noEmit: true, composite: false, declaration: false, emitDeclarationOnly: false, types: [] },
    });
}

const isOurs = (decl) => {
    const f = rel(decl.getSourceFile().fileName);
    return /^(?:packages\/[^/]+\/src|tests)\//.test(f) && !f.includes('node_modules');
};

/** True when a declaration's leading JSDoc carries @internal. */
function taggedInternal(decl) {
    for (const tag of ts.getJSDocTags(decl)) if (tag.tagName.text === 'internal') return true;
    return false;
}

const NAMED = ts.SymbolFlags.Interface | ts.SymbolFlags.Class | ts.SymbolFlags.Enum | ts.SymbolFlags.TypeAlias;

export function namedTypes() {
    const files = entries();
    const prog = program(files);
    const checker = prog.getTypeChecker();
    const resolveAlias = (s) => (s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s);

    // What the entries name: the symbols, and for `export type A = B` the B it renames.
    const named = new Set();
    const roots = [];
    const nameAlias = (sym, depth = 0) => {
        if (!sym || named.has(sym) || depth > 8) return;
        named.add(sym);
        for (const d of sym.declarations ?? []) {
            if (ts.isTypeAliasDeclaration(d) && ts.isTypeReferenceNode(d.type)) {
                const target = checker.getSymbolAtLocation(d.type.typeName);
                if (target) nameAlias(resolveAlias(target), depth + 1);
            }
        }
    };
    for (const f of files) {
        const sf = prog.getSourceFile(join(ROOT, f));
        if (!sf) throw new Error(`named-types: ${f} is not in the program`);
        const mod = checker.getSymbolAtLocation(sf);
        for (const exp of checker.getExportsOfModule(mod)) {
            const sym = resolveAlias(exp);
            nameAlias(sym);
            roots.push({ entry: f, name: exp.name, sym });
        }
    }

    const unnamed = new Map(); // `file#Name` -> Set of root names it is reached from
    const verbProblems = [];
    const seen = new Set();
    let root = '';

    const note = (sym) => {
        const decl = sym.declarations?.[0];
        if (!decl || !isOurs(decl) || named.has(sym)) return;
        if (!(sym.flags & NAMED)) return;
        const key = `${rel(decl.getSourceFile().fileName)}#${sym.name}`;
        if (!unnamed.has(key)) unnamed.set(key, new Set());
        unnamed.get(key).add(root);
    };

    const walkSignature = (sig) => {
        for (const tp of sig.getTypeParameters() ?? []) {
            const c = tp.getConstraint();
            if (c) walk(c);
        }
        for (const p of sig.getParameters()) {
            const d = p.valueDeclaration;
            if (d) walk(checker.getTypeOfSymbolAtLocation(p, d));
        }
        walk(sig.getReturnType());
    };

    const walkMembers = (type) => {
        const keep = STRIPPED.get(type.symbol?.name);
        for (const prop of checker.getPropertiesOfType(type)) {
            const d = prop.valueDeclaration ?? prop.declarations?.[0];
            if (!d) continue;
            if (keep && !keep.has(prop.name)) continue;
            if (prop.name.startsWith('#') || prop.name.startsWith('__')) continue;
            const mods = ts.canHaveModifiers(d) ? ts.getModifiers(d) ?? [] : [];
            if (mods.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword)) continue;
            if (taggedInternal(d)) continue;
            walk(checker.getTypeOfSymbolAtLocation(prop, d));
        }
        for (const sig of type.getCallSignatures()) walkSignature(sig);
        for (const sig of type.getConstructSignatures()) walkSignature(sig);
        for (const info of checker.getIndexInfosOfType(type)) walk(info.type);
    };

    function walk(type) {
        if (!type || seen.has(type)) return;
        seen.add(type);
        if (type.aliasSymbol) {
            note(type.aliasSymbol);
            for (const a of type.aliasTypeArguments ?? []) walk(a);
        }
        if (type.flags & ts.TypeFlags.UnionOrIntersection) {
            for (const t of type.types) walk(t);
            return;
        }
        if (type.flags & ts.TypeFlags.TypeParameter) {
            const c = checker.getBaseConstraintOfType(type);
            if (c && c !== type) walk(c);
            return;
        }
        if (type.flags & ts.TypeFlags.Index) return walk(type.type);
        if (type.flags & ts.TypeFlags.IndexedAccess) { walk(type.objectType); walk(type.indexType); return; }
        if (type.flags & ts.TypeFlags.Conditional) {
            walk(type.checkType);
            walk(type.extendsType);
            const node = type.root?.node;
            if (node) { walk(checker.getTypeFromTypeNode(node.trueType)); walk(checker.getTypeFromTypeNode(node.falseType)); }
            return;
        }
        if (!(type.flags & ts.TypeFlags.Object)) return;
        const sym = type.symbol;
        const objectFlags = type.objectFlags ?? 0;
        if (objectFlags & ts.ObjectFlags.Reference) for (const a of checker.getTypeArguments(type)) walk(a);
        if (checker.isTupleType(type)) return;
        const decl = sym?.declarations?.[0];
        // Types declared outside our sources (Promise, Map, Array, three): only their arguments.
        if (decl && !isOurs(decl)) return;
        if (sym && sym.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class | ts.SymbolFlags.Enum)) note(sym);
        const target = objectFlags & ts.ObjectFlags.Reference ? type.target : type;
        walkMembers(target === type ? type : type);
    }

    const verbShape = (type) => {
        // The public verb shape: an interface named PublicVerb or Verb with three type arguments.
        const sym = type.aliasSymbol ?? type.symbol;
        if (!sym || !['PublicVerb', 'Verb'].includes(sym.name)) return null;
        const args = type.aliasTypeArguments ?? ((type.objectFlags ?? 0) & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : []);
        return args.length >= 2 ? { params: args[0], value: args[1] } : null;
    };
    const isNamed = (t) => {
        const s = t.aliasSymbol ?? ((t.flags & ts.TypeFlags.Object) && t.symbol && t.symbol.flags & NAMED ? t.symbol : undefined);
        return s !== undefined && named.has(s);
    };
    const checkVerb = (label, type) => {
        const v = verbShape(type);
        if (!v) return false;
        if (!isNamed(v.params)) verbProblems.push(`${label}: its parameter type ${checker.typeToString(v.params)} has no exported name`);
        if (!(v.value.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) && !isNamed(v.value)) {
            verbProblems.push(`${label}: its value type ${checker.typeToString(v.value)} has no exported name`);
        }
        return true;
    };

    for (const r of roots) {
        root = r.name;
        const { sym } = r;
        if (sym.flags & ts.SymbolFlags.Value) {
            const d = sym.valueDeclaration ?? sym.declarations?.[0];
            const t = checker.getTypeOfSymbolAtLocation(sym, d);
            if (!checkVerb(`${r.entry}: ${r.name}`, t) && sym.flags & ts.SymbolFlags.Variable) {
                // A namespace of verbs (`draw`): each member.
                for (const p of checker.getPropertiesOfType(t)) {
                    const pd = p.valueDeclaration ?? p.declarations?.[0];
                    if (pd) checkVerb(`${r.entry}: ${r.name}.${p.name}`, checker.getTypeOfSymbolAtLocation(p, pd));
                }
            }
            walk(t);
        }
        if (sym.flags & (ts.SymbolFlags.Type)) walk(checker.getDeclaredTypeOfSymbol(sym));
    }

    const list = [...unnamed.keys()].sort();
    return { unnamed, list, verbProblems: [...new Set(verbProblems)].sort() };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { unnamed, list, verbProblems } = namedTypes();
    if (process.argv.includes('--list')) {
        for (const k of list) console.log(`${k}  <- ${[...unnamed.get(k)].slice(0, 4).join(', ')}${unnamed.get(k).size > 4 ? ', …' : ''}`);
        for (const p of verbProblems) console.log(`verb: ${p}`);
        console.log(`${list.length} unnamed types, ${verbProblems.length} verb problems`);
        process.exit(0);
    }
    if (process.argv.includes('--write')) {
        writeFileSync(join(ROOT, BASELINE), `${JSON.stringify({ $comment: 'Named types reachable from the kernel API that no entry exports, today. Shrink-only: scripts/kernel/named-types.mjs fails on a new one, and on a listed one that is now exported (--write takes it off).', unnamed: list }, null, 2)}\n`);
        console.log(`named-types: wrote ${BASELINE} (${list.length})`);
        process.exit(0);
    }
    const base = new Set(JSON.parse(readFileSync(join(ROOT, BASELINE), 'utf8')).unnamed);
    const problems = [...verbProblems];
    for (const k of list) if (!base.has(k)) problems.push(`${k} is reached from ${[...unnamed.get(k)].slice(0, 3).join(', ')} but no entry exports it: export it under its own name, or mark the member that reaches it @internal`);
    for (const k of base) if (!unnamed.has(k)) problems.push(`${k} is named now: take it off ${BASELINE} (--write)`);
    if (problems.length) {
        console.error(`named-types: ${problems.length} problem(s)`);
        for (const p of problems) console.error(`  ${p}`);
        process.exit(1);
    }
    console.log(`named-types: OK (${list.length} unnamed types left in ${BASELINE})`);
}
