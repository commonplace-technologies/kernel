#!/usr/bin/env node
// The kernel's `./internal` entry (plan 132 W5; `./step-support` before 0.3.0): the kernel names the
// packages beside the kernel import, re-exported from one module. Those
// packages import them by name, from `@commonplace-technologies/kernel/internal`
// (plan 132 W6), never by a path into the kernel's files, so the source is
// what ships: the build does not rewrite their imports.
//
//   node scripts/kernel/step-support.mjs           # check packages/kernel/src/kernel/internal.ts is current
//   node scripts/kernel/step-support.mjs --write   # regenerate it
//
// A change that imports a new name from the entry fails `check:kernel-package`
// until this is re-run; `--write` finds the kernel member that exports it,
// and drops a name nothing imports any more.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { PACKAGES_BESIDE, isBesideMember, isMember, memberFiles, resolveImport } from './packages.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const STEP_SUPPORT = 'packages/kernel/src/kernel/internal.ts';

/** The specifier the packages beside the kernel import kernel names from. */
export const STEP_SUPPORT_ENTRY = '@commonplace-technologies/kernel/internal';

/** Every non-test member file of the packages beside the kernel. */
const besideFiles = (root) => PACKAGES_BESIDE.flatMap((p) => memberFiles(root, p));

/**
 * The names the packages beside the kernel import from the kernel's
 * `./internal` entry, split into values and types (a name imported
 * both ways is a value).
 * @param {string} [root]
 * @returns {{ values: Set<string>, types: Set<string> }}
 */
export function entryNames(root = ROOT) {
    const values = new Set();
    const types = new Set();
    for (const from of besideFiles(root)) {
        const sf = ts.createSourceFile(from, readFileSync(join(root, from), 'utf8'), ts.ScriptTarget.ES2022, true);
        const visit = (n) => {
            if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)
                && n.moduleSpecifier.text === STEP_SUPPORT_ENTRY) {
                const clause = ts.isImportDeclaration(n) ? n.importClause : undefined;
                const allType = ts.isImportDeclaration(n) ? clause?.isTypeOnly === true : n.isTypeOnly;
                const list = clause?.namedBindings ?? (ts.isExportDeclaration(n) ? n.exportClause : undefined);
                if (!list || !(ts.isNamedImports(list) || ts.isNamedExports(list)) || clause?.name) {
                    throw new Error(`step-support: ${from} takes a default, namespace, star or bare import of ${STEP_SUPPORT_ENTRY}; name what it uses`);
                }
                for (const el of list.elements) (allType || el.isTypeOnly ? types : values).add((el.propertyName ?? el.name).text);
            } else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument) && ts.isStringLiteral(n.argument.literal)
                && n.argument.literal.text === STEP_SUPPORT_ENTRY && n.qualifier) {
                types.add(n.qualifier.getText().split('.')[0]);
            }
            ts.forEachChild(n, visit);
        };
        visit(sf);
    }
    for (const v of values) types.delete(v);
    return { values, types };
}

/**
 * The imports by relative path that a package beside the kernel makes of a
 * kernel member, as `from -> file` lines: each should name the entry instead.
 * @param {string} [root]
 */
export function kernelPathImports(root = ROOT) {
    const out = [];
    for (const from of besideFiles(root)) {
        const sf = ts.createSourceFile(from, readFileSync(join(root, from), 'utf8'), ts.ScriptTarget.ES2022, true);
        const visit = (n) => {
            let spec;
            if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) spec = n.moduleSpecifier.text;
            else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument) && ts.isStringLiteral(n.argument.literal)) spec = n.argument.literal.text;
            else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) spec = n.arguments[0].text;
            if (spec?.startsWith('.')) {
                const t = resolveImport(root, from, spec).file;
                if (t !== undefined && isMember(t) && !isBesideMember(t)) out.push(`${from} -> ${t}`);
            }
            ts.forEachChild(n, visit);
        };
        visit(sf);
    }
    return [...new Set(out)].sort();
}

/** The kernel file each name `packages/kernel/src/kernel/internal.ts` re-exports comes from, as it stands. */
function entryFiles(root) {
    const out = new Map();
    let text = '';
    try { text = readFileSync(join(root, STEP_SUPPORT), 'utf8'); } catch { return out; }
    for (const m of text.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
        const file = resolveImport(root, STEP_SUPPORT, m[2]).file;
        for (const n of m[1].split(',')) if (n.trim()) out.set(n.trim().split(/\s+as\s+/).pop(), file);
    }
    return out;
}

/** The kernel members that declare an export named `name`. */
function declaringMembers(root, name) {
    const found = [];
    for (const file of memberFiles(root)) {
        if (isBesideMember(file)) continue;
        const text = readFileSync(join(root, file), 'utf8');
        if (!text.includes(name)) continue;
        const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, false);
        const declares = sf.statements.some((s) => {
            const exported = ts.canHaveModifiers(s) && (ts.getModifiers(s) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
            if (exported && 'name' in s && s.name && ts.isIdentifier(s.name) && s.name.text === name) return true;
            if (exported && ts.isVariableStatement(s)) return s.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name);
            return ts.isExportDeclaration(s) && !s.moduleSpecifier && s.exportClause && ts.isNamedExports(s.exportClause)
                && s.exportClause.elements.some((e) => e.name.text === name);
        });
        if (declares) found.push(file);
    }
    return found;
}

/**
 * What the packages beside the kernel import through the entry, by the
 * kernel file each name comes from: kernel file → its names, split into
 * values and types. A name keeps the file the entry takes it from today; a
 * new name is looked up among the kernel members that export it, and must
 * be found in exactly one.
 * @param {string} [root]
 * @returns {Map<string, { values: Set<string>, types: Set<string> }>}
 */
export function stepKernelNames(root = ROOT) {
    const { values, types } = entryNames(root);
    const known = entryFiles(root);
    const out = new Map();
    const add = (name, kind) => {
        let file = known.get(name);
        if (file === undefined) {
            const found = declaringMembers(root, name);
            if (found.length !== 1) {
                throw new Error(`step-support: ${name} is exported by ${found.length === 0 ? 'no kernel member' : found.join(' and ')}; add it to ${STEP_SUPPORT} by hand`);
            }
            file = found[0];
        }
        if (!out.has(file)) out.set(file, { values: new Set(), types: new Set() });
        out.get(file)[kind].add(name);
    };
    for (const v of values) add(v, 'values');
    for (const t of types) add(t, 'types');
    return new Map([...out].sort(([a], [b]) => a.localeCompare(b)));
}

/** The names `packages/kernel/src/kernel/internal.ts` re-exports, values and types together. */
export function stepSupportExports(root = ROOT) {
    const text = readFileSync(join(root, STEP_SUPPORT), 'utf8');
    const names = new Set();
    for (const m of text.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s*from/g)) {
        for (const n of m[1].split(',')) if (n.trim()) names.add(n.trim().split(/\s+as\s+/).pop());
    }
    return names;
}

/** The module's text. */
export function renderStepSupport(root = ROOT) {
    const lines = [
        '// GENERATED by `node scripts/kernel/step-support.mjs --write`: do not edit.',
        '//',
        '// The kernel\'s `./internal` entry (plan 132 W5; `./step-support` before 0.3.0,',
        '// still an alias of it for one release): every kernel name the',
        '// STEP, IFC, FOLD, STL, DXF, 3DM, 3MF, glTF, OBJ and civil packages (`@commonplace-technologies/kernel-step`,',
        '// `@commonplace-technologies/kernel-ifc`, `@commonplace-technologies/kernel-fold`,',
        '// `@commonplace-technologies/kernel-stl`, `@commonplace-technologies/kernel-dxf`,',
        '// `@commonplace-technologies/kernel-3dm`, `@commonplace-technologies/kernel-3mf`,',
        '// `@commonplace-technologies/kernel-gltf`, `@commonplace-technologies/kernel-obj`,',
        '// `@commonplace-technologies/kernel-civil`)',
        '// import, so they are built against this entry and never reach into the',
        '// kernel\'s files. Not a supported surface and outside the stability',
        '// promise: for those packages only (every name is @internal, or',
        '// @experimental where a package re-exports it).',
    ];
    const names = stepKernelNames(root);
    const relOf = (file) => {
        const spec = posix.relative(posix.dirname(STEP_SUPPORT), file).replace(/\.tsx?$/, '');
        return spec.startsWith('.') ? spec : `./${spec}`;
    };
    // Modules the STEP package loads for their registrations alone.
    for (const [file, { values, types }] of names) if (values.size === 0 && types.size === 0) lines.push(`import '${relOf(file)}';`);
    for (const [file, { values, types }] of names) {
        const rel = relOf(file);
        if (values.size > 0) lines.push(`export { ${[...values].sort().join(', ')} } from '${rel}';`);
        if (types.size > 0) lines.push(`export type { ${[...types].sort().join(', ')} } from '${rel}';`);
    }
    return `${lines.join('\n')}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    const want = renderStepSupport();
    let have = '';
    try { have = readFileSync(join(ROOT, STEP_SUPPORT), 'utf8'); } catch { /* not yet written */ }
    if (process.argv.includes('--write')) {
        writeFileSync(join(ROOT, STEP_SUPPORT), want);
        console.log(`step-support: wrote ${STEP_SUPPORT}`);
    } else if (have !== want) {
        console.error(`step-support: ${STEP_SUPPORT} is out of date; run \`node scripts/kernel/step-support.mjs --write\``);
        process.exitCode = 1;
    } else {
        console.log(`step-support: ${STEP_SUPPORT} is current`);
    }
}
