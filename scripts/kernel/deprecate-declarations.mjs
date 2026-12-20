// Marks the names in scripts/kernel/deprecations.json `@deprecated` in the
// kernel package's built declarations, so an editor strikes each through
// and shows what to use instead. The sources stay unmarked: the kernel's
// own files keep using these names without a warning on every line.
//
// - A deprecated export becomes a deprecated alias in the declarations of
//   the entry that exports it (`export declare const N: typeof N_` for a
//   value, `export type N = N_` for a type), so the same declaration
//   reached through another entry (`./math`, `./core`) stays unmarked.
// - A deprecated member gets the tag in its own documentation comment.
//
// Called by scripts/build-kernel-package.mjs after `tsc` writes the
// declarations; `node scripts/kernel/deprecate-declarations.mjs <types dir>`
// runs it alone.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DEPRECATIONS = join(ROOT, 'scripts/kernel/deprecations.json');

/** Where an entry's names are declared in the built types, and the module an alias imports them from. */
function targetOf(group) {
    if (group.entry === 'packages/kernel/src/kernel/experimental.ts') {
        return group.on === 'main' ? { file: 'kernel/index.d.ts', reexported: false } : { file: 'kernel/experimental.d.ts', reexported: true };
    }
    if (group.entry === 'packages/kernel/src/api/kernel.ts') return { file: 'api/kernel.d.ts', reexported: true };
    throw new Error(`deprecate-declarations: no built entry for ${group.entry}`);
}

const note = (group, removal) => `${group.use} Leaves the package's published types in ${removal}.`;

/** Each exported name of `file` → { module, value, type, params, typeOnly }. */
function exportsOf(typesDir, file) {
    const abs = join(typesDir, file);
    const program = ts.createProgram([abs], { noEmit: true, skipLibCheck: true, strict: true, moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 });
    const checker = program.getTypeChecker();
    const sf = program.getSourceFile(abs);
    const out = new Map();
    for (const sym of checker.getExportsOfModule(checker.getSymbolAtLocation(sf))) {
        const real = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
        const decl = real.declarations?.[0];
        const params = decl && (ts.isClassDeclaration(decl) || ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl)) ? decl.typeParameters ?? [] : [];
        out.set(sym.name, {
            value: Boolean(real.flags & ts.SymbolFlags.Value),
            type: Boolean(real.flags & ts.SymbolFlags.Type),
            params: params.map((p) => ({ name: p.name.text, text: p.getText() })),
        });
    }
    return { out, sf, text: sf.text };
}

/** Re-declare each of `names` as a deprecated alias in the entry declaration `file`. */
function deprecateExports(typesDir, file, reexported, groups, removal) {
    const abs = join(typesDir, file);
    const { out: kinds, sf } = exportsOf(typesDir, file);
    let text = readFileSync(abs, 'utf8');
    const byName = new Map(groups.flatMap((g) => g.names.map((n) => [n, g])));
    const moduleOf = new Map();
    if (reexported) {
        // Take each name out of its `export { … } from '…'`; the alias below re-exports it.
        const edits = [];
        for (const stmt of sf.statements) {
            if (!ts.isExportDeclaration(stmt) || !stmt.exportClause || !ts.isNamedExports(stmt.exportClause) || !stmt.moduleSpecifier) continue;
            const elements = stmt.exportClause.elements;
            const kept = elements.filter((el) => !byName.has(el.name.text));
            if (kept.length === elements.length) continue;
            for (const el of elements) if (byName.has(el.name.text)) moduleOf.set(el.name.text, stmt.moduleSpecifier.text);
            const typeOnly = stmt.isTypeOnly ? 'type ' : '';
            const replacement = kept.length === 0 ? '' : `export ${typeOnly}{ ${kept.map((el) => el.getText(sf)).join(', ')} } from ${stmt.moduleSpecifier.getText(sf)};`;
            edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), replacement });
        }
        for (const e of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, e.start) + e.replacement + text.slice(e.end);
    } else {
        for (const name of byName.keys()) moduleOf.set(name, './core');
    }
    const lines = ['', '// Deprecated names (scripts/kernel/deprecations.json).'];
    for (const [name, group] of byName) {
        const kind = kinds.get(name);
        const from = moduleOf.get(name);
        if (!kind || !from) throw new Error(`deprecate-declarations: ${file} does not export "${name}"`);
        const alias = `__deprecated_${name}`;
        const doc = `/** @deprecated ${note(group, group.removal ?? removal)} */`;
        lines.push(`import ${kind.value ? '' : 'type '}{ ${name} as ${alias} } from '${from}';`);
        if (kind.value) lines.push(doc, `export declare const ${name}: typeof ${alias};`);
        if (kind.type) {
            const left = kind.params.length ? `<${kind.params.map((p) => p.text).join(', ')}>` : '';
            const right = kind.params.length ? `<${kind.params.map((p) => p.name).join(', ')}>` : '';
            lines.push(doc, `export type ${name}${left} = ${alias}${right};`);
        }
    }
    writeFileSync(abs, `${text.trimEnd()}\n${lines.join('\n')}\n`);
}

/** Tag every public member of `className` in `file` but those in `keep`. */
function deprecateMembers(typesDir, file, className, keep, message) {
    const abs = join(typesDir, file);
    const text = readFileSync(abs, 'utf8');
    const sf = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, true);
    const cls = sf.statements.find((s) => ts.isClassDeclaration(s) && s.name?.text === className);
    if (!cls) throw new Error(`deprecate-declarations: ${file} declares no class ${className}`);
    const edits = [];
    let marked = 0;
    for (const m of cls.members) {
        const mods = ts.getModifiers?.(m) ?? [];
        if (mods.some((x) => x.kind === ts.SyntaxKind.PrivateKeyword || x.kind === ts.SyntaxKind.ProtectedKeyword)) continue;
        const name = ts.isConstructorDeclaration(m) ? 'constructor' : m.name ? m.name.getText(sf) : null;
        if (!name || name.startsWith('#') || keep.includes(name)) continue;
        const start = m.getStart(sf);
        const indent = /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', start) + 1, start))[0];
        const docs = (ts.getLeadingCommentRanges(text, m.pos) ?? []).filter((r) => text.startsWith('/**', r.pos));
        const last = docs[docs.length - 1];
        if (!last) {
            edits.push({ at: start, insert: `/** @deprecated ${message} */\n${indent}` });
        } else {
            const close = last.end - 2; // the comment's `*/`
            if (text.slice(close, last.end) !== '*/') throw new Error(`deprecate-declarations: ${file}: ${name}'s comment does not end in */`);
            const lineStart = text.lastIndexOf('\n', close) + 1;
            if (/^\s*$/.test(text.slice(lineStart, close))) {
                edits.push({ at: lineStart, insert: `${indent} * @deprecated ${message}\n` });
            } else {
                edits.push({ at: close, insert: `\n${indent} * @deprecated ${message}\n${indent} ` });
            }
        }
        marked++;
    }
    let out = text;
    for (const e of edits.sort((a, b) => b.at - a.at)) out = out.slice(0, e.at) + e.insert + out.slice(e.at);
    writeFileSync(abs, out);
    return marked;
}

export function deprecateDeclarations(typesDir) {
    const spec = JSON.parse(readFileSync(DEPRECATIONS, 'utf8'));
    const byFile = new Map();
    for (const group of spec.exports) {
        const { file, reexported } = targetOf(group);
        if (!byFile.has(file)) byFile.set(file, { reexported, groups: [] });
        byFile.get(file).groups.push(group);
    }
    let names = 0;
    for (const [file, { reexported, groups }] of byFile) {
        deprecateExports(typesDir, file, reexported, groups, spec.removal);
        names += groups.reduce((n, g) => n + g.names.length, 0);
    }
    let members = 0;
    for (const [className, m] of Object.entries(spec.members ?? {})) {
        members += deprecateMembers(typesDir, m.file, className, m.keep, `${m.use} Leaves the package's published types in ${spec.removal}.`);
    }
    return { names, members };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const dir = process.argv[2];
    if (!dir) throw new Error('usage: deprecate-declarations.mjs <types dir>');
    const { names, members } = deprecateDeclarations(resolve(dir));
    console.log(`deprecate-declarations: ${names} names and ${members} members marked`);
}
