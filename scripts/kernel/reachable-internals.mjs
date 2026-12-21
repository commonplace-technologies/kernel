#!/usr/bin/env node
// No published name reaches the kernel's own data structures (part of
// `npm run check:api`; the handle plan,
// slice M0):
//
//   node scripts/kernel/reachable-internals.mjs           # check: exit 1 on any problem
//   node scripts/kernel/reachable-internals.mjs --list    # print each name that leaks, and what it reaches
//   node scripts/kernel/reachable-internals.mjs --list --why  # and one path to each
//   node scripts/kernel/reachable-internals.mjs --write   # record today's list in reachable-internals-baseline.json
//
// Walks the type of every name the entries export, as named-types.mjs does
// (parameters, results, public properties, type arguments, union members),
// and records each exported name whose walk reaches one of the INTERNAL
// types below: the mesh class and its entity objects. A host that can name
// one of them can depend on the kernel's storage, so the list is
// shrink-only: a new name on it fails, and so does a listed name that no
// longer reaches one (--write takes it off). The plan takes it to zero.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { entries, program } from './named-types.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BASELINE = 'scripts/kernel/reachable-internals-baseline.json';
const posix = (p) => p.split(sep).join('/');
const rel = (f) => posix(relative(ROOT, f));

/** The kernel's own structure: `file#Name` of each type no published name may reach. */
export const INTERNAL = new Set([
    'packages/kernel/src/core/half-edge/HalfEdgeMesh.ts#HalfEdgeMesh',
    'packages/kernel/src/core/half-edge/HalfEdgeMesh.ts#HalfEdge',
    'packages/kernel/src/core/half-edge/HalfEdgeMesh.ts#Face',
    'packages/kernel/src/core/half-edge/HalfEdgeMesh.ts#Vertex',
]);

/** The entries walked: every entry with a tier, and the MCP server's (frozen by name only). */
function walkedEntries() {
    return [...entries(), 'packages/kernel-mcp/src/index.ts'];
}

const isOurs = (decl) => /^(?:packages\/[^/]+\/src|tests)\//.test(rel(decl.getSourceFile().fileName));

function taggedInternal(decl) {
    for (const tag of ts.getJSDocTags(decl)) if (tag.tagName.text === 'internal') return true;
    return false;
}

const keyOf = (sym) => {
    const d = sym?.declarations?.[0];
    return d ? `${rel(d.getSourceFile().fileName)}#${sym.name}` : null;
};

/** `entry: name` → the INTERNAL types its walk reaches. */
export function reachableInternals() {
    const files = walkedEntries();
    const prog = program(files);
    const checker = prog.getTypeChecker();
    const resolveAlias = (s) => (s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s);

    // What a type reaches, memoized per type. A type on the walk's current
    // path answers empty for now (a cycle adds nothing new to the path).
    const memo = new Map();
    const onPath = new Set();

    const reach = (type) => {
        if (!type) return new Map();
        const known = memo.get(type);
        if (known) return known;
        if (onPath.has(type)) return new Map();
        onPath.add(type);
        const out = new Map(); // internal key -> one path to it, as type names
        const here = checker.typeToString(type).slice(0, 60);
        const add = (m) => { for (const [k, path] of m) if (!out.has(k)) out.set(k, [here, ...path]); };
        const visit = (t) => add(reach(t));
        const noteSym = (sym) => {
            const k = keyOf(sym);
            if (k && INTERNAL.has(k) && !out.has(k)) out.set(k, [here]);
        };
        const visitSignature = (sig) => {
            for (const tp of sig.getTypeParameters() ?? []) {
                const c = tp.getConstraint();
                if (c) visit(c);
            }
            for (const p of sig.getParameters()) {
                const d = p.valueDeclaration;
                if (d) visit(checker.getTypeOfSymbolAtLocation(p, d));
            }
            visit(sig.getReturnType());
        };
        const visitMembers = (t) => {
            for (const prop of checker.getPropertiesOfType(t)) {
                const d = prop.valueDeclaration ?? prop.declarations?.[0];
                if (!d) continue;
                if (prop.name.startsWith('#') || prop.name.startsWith('__')) continue;
                const mods = ts.canHaveModifiers(d) ? ts.getModifiers(d) ?? [] : [];
                if (mods.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword)) continue;
                if (taggedInternal(d)) continue;
                visit(checker.getTypeOfSymbolAtLocation(prop, d));
            }
            for (const sig of t.getCallSignatures()) visitSignature(sig);
            for (const sig of t.getConstructSignatures()) visitSignature(sig);
            for (const info of checker.getIndexInfosOfType(t)) visit(info.type);
        };

        (() => {
            if (type.aliasSymbol) {
                noteSym(type.aliasSymbol);
                for (const a of type.aliasTypeArguments ?? []) visit(a);
            }
            if (type.flags & ts.TypeFlags.UnionOrIntersection) { for (const t of type.types) visit(t); return; }
            if (type.flags & ts.TypeFlags.TypeParameter) {
                const c = checker.getBaseConstraintOfType(type);
                if (c && c !== type) visit(c);
                return;
            }
            if (type.flags & ts.TypeFlags.Index) { visit(type.type); return; }
            if (type.flags & ts.TypeFlags.IndexedAccess) { visit(type.objectType); visit(type.indexType); return; }
            if (type.flags & ts.TypeFlags.Conditional) {
                visit(type.checkType);
                visit(type.extendsType);
                const node = type.root?.node;
                if (node) { visit(checker.getTypeFromTypeNode(node.trueType)); visit(checker.getTypeFromTypeNode(node.falseType)); }
                return;
            }
            if (!(type.flags & ts.TypeFlags.Object)) return;
            const sym = type.symbol;
            const objectFlags = type.objectFlags ?? 0;
            if (objectFlags & ts.ObjectFlags.Reference) for (const a of checker.getTypeArguments(type)) visit(a);
            if (checker.isTupleType(type)) return;
            const decl = sym?.declarations?.[0];
            if (decl && !isOurs(decl)) return;
            if (sym) noteSym(sym);
            // An internal type is a leak in itself: its members are not walked.
            if (sym && INTERNAL.has(keyOf(sym))) return;
            visitMembers(type);
        })();

        onPath.delete(type);
        memo.set(type, out);
        return out;
    };

    const leaks = new Map();
    for (const f of files) {
        const sf = prog.getSourceFile(join(ROOT, f));
        if (!sf) throw new Error(`reachable-internals: ${f} is not in the program`);
        const mod = checker.getSymbolAtLocation(sf);
        for (const exp of checker.getExportsOfModule(mod)) {
            const sym = resolveAlias(exp);
            const found = new Map();
            const k = keyOf(sym);
            if (k && INTERNAL.has(k)) found.set(k, [sym.name]);
            const take = (m) => { for (const [x, path] of m) if (!found.has(x)) found.set(x, path); };
            if (sym.flags & ts.SymbolFlags.Value) {
                const d = sym.valueDeclaration ?? sym.declarations?.[0];
                if (d) take(reach(checker.getTypeOfSymbolAtLocation(sym, d)));
            }
            if (sym.flags & ts.SymbolFlags.Type) take(reach(checker.getDeclaredTypeOfSymbol(sym)));
            if (found.size) leaks.set(`${f}: ${exp.name}`, found);
        }
    }
    return leaks;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const leaks = reachableInternals();
    const list = [...leaks.keys()].sort();
    const short = (k) => k.slice(k.indexOf('#') + 1);
    if (process.argv.includes('--list')) {
        const why = process.argv.includes('--why');
        for (const k of list) {
            console.log(`${k}  -> ${[...leaks.get(k).keys()].map(short).sort().join(', ')}`);
            if (why) for (const [x, path] of leaks.get(k)) console.log(`    ${short(x)}: ${path.join('  >  ')}`);
        }
        console.log(`${list.length} published names reach the kernel's own structure`);
        process.exit(0);
    }
    if (process.argv.includes('--write')) {
        writeFileSync(join(ROOT, BASELINE), `${JSON.stringify({ $comment: 'Published names whose types reach the mesh class or its entity objects, today. Shrink-only: scripts/kernel/reachable-internals.mjs fails on a new one, and on a listed one that no longer reaches them (--write takes it off).', leaks: list }, null, 2)}\n`);
        console.log(`reachable-internals: wrote ${BASELINE} (${list.length})`);
        process.exit(0);
    }
    const base = new Set(JSON.parse(readFileSync(join(ROOT, BASELINE), 'utf8')).leaks);
    const problems = [];
    for (const k of list) if (!base.has(k)) problems.push(`${k} reaches ${[...leaks.get(k).keys()].map(short).join(', ')}: take a model or an id instead, or keep the name off the published entries`);
    for (const k of base) if (!leaks.has(k)) problems.push(`${k} no longer reaches the kernel's own structure: take it off ${BASELINE} (--write)`);
    if (problems.length) {
        console.error(`reachable-internals: ${problems.length} problem(s)`);
        for (const p of problems) console.error(`  ${p}`);
        process.exit(1);
    }
    console.log(`reachable-internals: OK (${list.length} published names still reach the kernel's own structure)`);
}
