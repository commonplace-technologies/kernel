// Collects the kernel's published surface for the API oracle: every name
// the entries export, every function and method a host can call, and every
// field of every type a host can reach. Reads the sources of any checkout
// (a release tag or main), so drift can be measured across releases.
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';

const posix = (p) => p.split(sep).join('/');

/** The entries `check-api.mjs` freezes in this checkout, with their tier (null: frozen by name only). */
export function entriesOf(root) {
    const text = readFileSync(join(root, 'scripts/kernel/check-api.mjs'), 'utf8');
    const start = text.indexOf('const ENTRIES = [');
    const block = text.slice(start, text.indexOf('];', start));
    return [...block.matchAll(/file: '([^']+)',\s*tier: (?:'(public|experimental)'|null)/g)]
        .map((m) => ({ file: m[1], tier: m[2] ?? null }))
        .filter((e) => existsSync(join(root, e.file)));
}

/** The package names the checkout resolves to its own sources (config/tsconfig.app.json `paths`), if it has them. */
function pathsOf(root) {
    const file = join(root, 'config/tsconfig.app.json');
    if (!existsSync(file)) return {};
    const { config } = ts.readConfigFile(file, ts.sys.readFile);
    const paths = config?.compilerOptions?.paths;
    return paths ? { baseUrl: root, paths } : {};
}

function program(root, files) {
    const globals = join(root, 'packages/kernel/src/kernel/host-globals.d.ts');
    return ts.createProgram({
        rootNames: [...files.map((f) => join(root, f)), ...(existsSync(globals) ? [globals] : [])],
        options: {
            target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
            strict: true, skipLibCheck: true, noEmit: true, types: [], lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
            allowImportingTsExtensions: true, resolveJsonModule: true,
            // A package beside the kernel imports it by name (plan 132 W6).
            ...pathsOf(root),
        },
    });
}

const jsDocOf = (decl) => (decl ? ts.getJSDocCommentsAndTags(decl) : []);
// Documented means a summary sentence: a comment holding only tags (@param, @deprecated…) does not count.
const summary = (d) => (typeof d.comment === 'string' ? d.comment : (d.comment ?? []).map((c) => c.text ?? '').join('')).trim();
const hasDoc = (decl) => jsDocOf(decl).some((d) => ts.isJSDoc(d) && summary(d).length > 0);
const tagged = (decl, name) => (decl ? ts.getJSDocTags(decl).some((t) => t.tagName.text === name) : false);
const docText = (decl) => jsDocOf(decl).filter(ts.isJSDoc).map((d) => (typeof d.comment === 'string' ? d.comment : (d.comment ?? []).map((c) => c.text ?? '').join(''))).join(' ');

/**
 * The surface of one checkout:
 *   names     every exported name: { entry, tier, name, kind, deprecated, documented }
 *   functions every callable a host reaches: { name, params: [{ name, type, boolean, optional }], returns, async }
 *   fields    every property of every reachable type of ours: { owner, name, type, readonly, mutableArray, number, string, boolean, documented, doc }
 *   unions    every union of two or more object types a host reaches: { name, members, discriminated }
 *   firstUse  every ```ts block of the first-use guides (FIRST_USE_GUIDES): { file, line, code }
 */
export function collect(root) {
    // Members the published types no longer declare (deprecations.json `stripped`): class → the members it keeps.
    const depFile = join(root, 'scripts/kernel/deprecations.json');
    const stripped = new Map(Object.entries(existsSync(depFile) ? JSON.parse(readFileSync(depFile, 'utf8')).stripped ?? {} : {}).map(([c, g]) => [c, new Set(g.keep)]));
    const entries = entriesOf(root);
    const prog = program(root, entries.map((e) => e.file));
    const checker = prog.getTypeChecker();
    const rel = (f) => posix(relative(root, f));
    const ours = (decl) => decl && /^(?:packages\/[^/]+\/src|tests)\//.test(rel(decl.getSourceFile().fileName)) && !decl.getSourceFile().fileName.includes('node_modules');
    const resolveAlias = (s) => (s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s);
    const str = (t) => checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope);

    const names = [];
    const functions = new Map();
    const fields = new Map();
    const unions = new Map();
    const seen = new Set();
    let rootEntry = '';

    const isBool = (t) => !!(t.flags & ts.TypeFlags.BooleanLike) || (t.isUnion() && t.types.every((u) => u.flags & (ts.TypeFlags.BooleanLike | ts.TypeFlags.Undefined)));
    const mutableArray = (t) => {
        if (checker.isTupleType(t)) return !t.target.readonly;
        if (checker.isArrayType(t)) return t.symbol?.name === 'Array';
        return false;
    };
    const nonNull = (t) => (t.isUnion() ? checker.getNonNullableType(t) : t);

    const addFunction = (name, sig, decl) => {
        if (functions.has(name)) return;
        const params = sig.getParameters().map((p) => {
            const d = p.valueDeclaration;
            const t = d ? checker.getTypeOfSymbolAtLocation(p, d) : checker.getAnyType?.();
            return { name: p.name, type: t ? str(t) : '?', boolean: t ? isBool(nonNull(t)) : false, optional: !!(d && ts.isParameter(d) && (d.questionToken || d.initializer)) };
        });
        const ret = sig.getReturnType();
        const rs = str(ret);
        const failure = failureOf(ret);
        functions.set(name, { name, entry: rootEntry, params, returns: rs, async: /^Promise</.test(rs), failure: failure.kind, codeIsString: failure.codeIsString, documented: hasDoc(decl), deprecated: tagged(decl, 'deprecated') });
        walk(ret, name);
        for (const p of sig.getParameters()) { const d = p.valueDeclaration; if (d) walk(checker.getTypeOfSymbolAtLocation(p, d), name); }
    };

    const unwrapPromise = (t) => {
        const s = t.getSymbol?.();
        if (s?.name === 'Promise' && (t.objectFlags ?? 0) & ts.ObjectFlags.Reference) return checker.getTypeArguments(t)[0] ?? t;
        return t;
    };
    const propType = (t, name) => {
        const p = checker.getPropertyOfType(t, name);
        const d = p && (p.valueDeclaration ?? p.declarations?.[0]);
        return p && d ? checker.getTypeOfSymbolAtLocation(p, d) : p ? checker.getTypeOfSymbol(p) : undefined;
    };
    /**
     * How a function says it failed, read from its return type: 'result' (a
     * union on `ok`), 'error-union' (a value or an error with code and message,
     * no `ok`), 'string' (a value or a sentence), 'null' (a value or null), or
     * null when the type has no failure branch.
     */
    function failureOf(ret) {
        const t = unwrapPromise(ret);
        const members = t.isUnion() ? t.types : [t];
        let codeIsString = false;
        const okMember = members.find((m) => m.flags & ts.TypeFlags.Object && checker.getPropertyOfType(m, 'ok'));
        if (okMember) {
            for (const m of members) {
                const err = propType(m, 'error');
                const code = err && propType(checker.getNonNullableType(err), 'code');
                if (code && code.flags & ts.TypeFlags.String) codeIsString = true;
            }
            return { kind: 'result', codeIsString };
        }
        if (!t.isUnion()) return { kind: null, codeIsString };
        const objects = members.filter((m) => m.flags & ts.TypeFlags.Object);
        if (objects.some((m) => checker.getPropertyOfType(m, 'code') && checker.getPropertyOfType(m, 'message')) && objects.length > 1) return { kind: 'error-union', codeIsString };
        if (members.some((m) => m.flags & ts.TypeFlags.String) && objects.length) return { kind: 'string', codeIsString };
        if (members.some((m) => m.flags & ts.TypeFlags.Null)) return { kind: 'null', codeIsString };
        return { kind: null, codeIsString };
    }

    const walkCallable = (name, type, decl) => {
        const sigs = type.getCallSignatures();
        if (sigs.length) addFunction(name, sigs[0], decl);
        return sigs.length > 0;
    };

    function addObjectUnion(type, via) {
        const objs = type.types.filter((t) => t.flags & ts.TypeFlags.Object && !checker.isArrayType(t) && !checker.isTupleType(t) && t.getCallSignatures().length === 0);
        if (objs.length < 2) return;
        // The platform's own unions (ArrayBufferLike and the like) are not the kernel's words.
        const home = type.aliasSymbol?.declarations?.[0]?.getSourceFile();
        if (home && /[\\/]typescript[\\/]lib[\\/]/.test(home.fileName)) return;
        const key = str(type);
        if (unions.has(key) || key.length > 400) return;
        const literalKeys = (t) => new Set(checker.getPropertiesOfType(t).filter((p) => {
            const d = p.valueDeclaration ?? p.declarations?.[0];
            if (!d) return false;
            const pt = checker.getTypeOfSymbolAtLocation(p, d);
            return !p.name.startsWith('__@') && !!(pt.flags & (ts.TypeFlags.StringLiteral | ts.TypeFlags.BooleanLiteral | ts.TypeFlags.NumberLiteral));
        }).map((p) => p.name));
        const sets = objs.map(literalKeys);
        const common = [...sets[0]].filter((k) => sets.every((s) => s.has(k)));
        // An unnamed union is named by where it is reached, not by its text, which changes with every edit of a member.
        unions.set(key, { name: type.aliasSymbol?.name ?? `(${via})`, via, members: objs.length, discriminated: common.length > 0, discriminant: common[0] ?? null });
    }

    function walk(type, via) {
        if (!type || seen.has(type)) return;
        seen.add(type);
        if (type.aliasTypeArguments) for (const a of type.aliasTypeArguments) walk(a, via);
        if (type.isUnion()) { addObjectUnion(type, via); for (const t of type.types) walk(t, via); return; }
        if (type.isIntersection()) { for (const t of type.types) walk(t, via); return; }
        if (!(type.flags & ts.TypeFlags.Object)) return;
        if ((type.objectFlags ?? 0) & ts.ObjectFlags.Reference) for (const a of checker.getTypeArguments(type)) walk(a, via);
        if (checker.isTupleType(type) || checker.isArrayType(type)) return;
        const sym = type.symbol;
        const decl = sym?.declarations?.[0];
        if (decl && !ours(decl)) return;
        const owner = type.aliasSymbol?.name ?? (sym && !['__type', '__object'].includes(sym.name) ? sym.name : `(${via})`);
        const keep = stripped.get(owner);
        for (const prop of checker.getPropertiesOfType(type)) {
            const d = prop.valueDeclaration ?? prop.declarations?.[0];
            if (!d || !ours(d)) continue;
            if (keep && !keep.has(prop.name)) continue;
            if (prop.name.startsWith('#') || prop.name.startsWith('_')) continue;
            const mods = ts.canHaveModifiers(d) ? ts.getModifiers(d) ?? [] : [];
            if (mods.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword)) continue;
            if (tagged(d, 'internal')) continue;
            const pt = checker.getTypeOfSymbolAtLocation(prop, d);
            // An optional method's type is `(() => T) | undefined`: read the signature off the non-null part.
            const sigs = nonNull(pt).getCallSignatures();
            if (sigs.length && (ts.isMethodDeclaration(d) || ts.isMethodSignature(d) || ts.isPropertySignature(d) || ts.isPropertyDeclaration(d) || ts.isPropertyAssignment(d) || ts.isShorthandPropertyAssignment(d))) {
                addFunction(`${owner}.${prop.name}`, sigs[0], d);
                continue;
            }
            const key = `${owner}.${prop.name}`;
            if (!fields.has(key)) {
                const flags = ts.getCombinedModifierFlags(d);
                const getterOnly = ts.isGetAccessor(d) && !(prop.declarations ?? []).some(ts.isSetAccessor);
                const nn = nonNull(pt);
                const ts_ = str(nn);
                fields.set(key, {
                    owner, entry: rootEntry, name: prop.name, type: ts_,
                    readonly: !!(flags & ts.ModifierFlags.Readonly) || getterOnly || !!(ts.getCheckFlags?.(prop) & 8),
                    mutableArray: mutableArray(nn),
                    number: !!(nn.flags & ts.TypeFlags.NumberLike), string: !!(nn.flags & ts.TypeFlags.StringLike) && !(nn.flags & ts.TypeFlags.StringLiteral) && !(nn.isUnion?.() && nn.types.every((u) => u.flags & ts.TypeFlags.StringLiteral)),
                    stringArray: /^(readonly )?string\[\]$/.test(ts_), boolean: isBool(nn),
                    documented: hasDoc(d), doc: docText(d).slice(0, 300), deprecated: tagged(d, 'deprecated'),
                });
            }
            walk(pt, key);
        }
        for (const sig of type.getConstructSignatures()) walk(sig.getReturnType(), via);
    }

    for (const { file, tier } of entries) {
        const sf = prog.getSourceFile(join(root, file));
        if (!sf) continue;
        const mod = checker.getSymbolAtLocation(sf);
        if (!mod) continue;
        rootEntry = file;
        for (const exp of checker.getExportsOfModule(mod)) {
            const sym = resolveAlias(exp);
            const decl = sym.valueDeclaration ?? sym.declarations?.[0];
            const kind = sym.flags & ts.SymbolFlags.Class ? 'class' : sym.flags & ts.SymbolFlags.Function ? 'function'
                : sym.flags & ts.SymbolFlags.Variable ? 'value' : sym.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias) ? 'type' : sym.flags & ts.SymbolFlags.Enum ? 'enum' : 'other';
            names.push({ entry: file, tier, name: exp.name, kind, deprecated: tagged(decl, 'deprecated'), documented: hasDoc(decl) });
            if (sym.flags & ts.SymbolFlags.Value && decl) {
                const t = checker.getTypeOfSymbolAtLocation(sym, decl);
                if (!walkCallable(exp.name, t, decl) && sym.flags & ts.SymbolFlags.Variable && !checker.isArrayType(t) && !checker.isTupleType(t)) {
                    for (const p of checker.getPropertiesOfType(t)) {
                        const pd = p.valueDeclaration ?? p.declarations?.[0];
                        // Members a constant inherits from the platform (String.prototype, RegExp.prototype) are not the kernel's.
                        if (pd && ours(pd)) walkCallable(`${exp.name}.${p.name}`, checker.getTypeOfSymbolAtLocation(p, pd), pd);
                    }
                }
                if (!(sym.flags & ts.SymbolFlags.Class)) walk(t, exp.name);
                else walk(checker.getDeclaredTypeOfSymbol(sym), exp.name);
            }
            if (sym.flags & ts.SymbolFlags.Type && !(sym.flags & ts.SymbolFlags.Class)) walk(checker.getDeclaredTypeOfSymbol(sym), exp.name);
        }
    }
    return { entries, names, functions: [...functions.values()], fields: [...fields.values()], unions: [...unions.values()], firstUse: firstUseBlocks(root) };
}

/** The guides a developer reads first: their examples are what a first use looks like. */
export const FIRST_USE_GUIDES = ['packages/kernel/README.md', 'docs/kernel/VERBS.md'];

/** Every ```ts block of the first-use guides that exist at `root`, with the line it starts on. */
function firstUseBlocks(root) {
    const out = [];
    for (const file of FIRST_USE_GUIDES) {
        const path = join(root, file);
        if (!existsSync(path)) continue;
        const text = readFileSync(path, 'utf8');
        for (const m of text.matchAll(/```ts\n([\s\S]*?)```/g)) out.push({ file, line: text.slice(0, m.index).split('\n').length + 1, code: m[1] });
    }
    return out;
}
