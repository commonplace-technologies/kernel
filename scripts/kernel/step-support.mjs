#!/usr/bin/env node
// The kernel's `./step-support` entry (plan 132 W5): the kernel names the
// STEP package imports, re-exported from one module, so `kernel-step` is
// built against the kernel's entries and never reaches into its files
// (no `./internal/*`).
//
//   node scripts/kernel/step-support.mjs           # check src/kernel/step-support.ts is current
//   node scripts/kernel/step-support.mjs --write   # regenerate it
//
// `node scripts/kernel/step-support.mjs` counts the names a STEP member imports that the
// entry does not carry (`internalImports`), so a STEP change that needs a
// new kernel name fails `check:kernel-package` until this is re-run.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { config, isCivilMember, isDxfMember, isFoldMember, isIfcMember, isMember, isStepMember, isStlMember, memberFiles, resolveImport } from '../../eslint-rules/kernel-package.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const STEP_SUPPORT = 'src/kernel/step-support.ts';

/**
 * What the STEP members import from kernel members: kernel file → the
 * names it is asked for, split into values and types (a name imported both
 * ways is a value). An import for side effects alone leaves the file with
 * no names.
 * @param {string} [root]
 * @returns {Map<string, { values: Set<string>, types: Set<string> }>}
 */
export function stepKernelNames(root = ROOT) {
    const out = new Map();
    const entry = (file) => {
        if (!out.has(file)) out.set(file, { values: new Set(), types: new Set() });
        return out.get(file);
    };
    // The IFC, FOLD, STL, DXF and civil packages import the kernel through this entry too, the import code they share with the STEP package included.
    for (const from of [...memberFiles(root, config.stepPackage), ...memberFiles(root, config.ifcPackage), ...memberFiles(root, config.foldPackage), ...memberFiles(root, config.stlPackage), ...memberFiles(root, config.dxfPackage), ...memberFiles(root, config.civilPackage)]) {
        const sf = ts.createSourceFile(from, readFileSync(join(root, from), 'utf8'), ts.ScriptTarget.ES2022, true);
        const kernelFile = (spec) => {
            if (!spec?.startsWith('.')) return undefined;
            const t = resolveImport(root, from, spec).file;
            return t !== undefined && isMember(t) && !isStepMember(t) && !isIfcMember(t) && !isFoldMember(t) && !isStlMember(t) && !isDxfMember(t) && !isCivilMember(t) ? t : undefined;
        };
        const visit = (n) => {
            if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
                const file = kernelFile(n.moduleSpecifier.text);
                if (file) {
                    const e = entry(file);
                    const clause = ts.isImportDeclaration(n) ? n.importClause : undefined;
                    const allType = ts.isImportDeclaration(n) ? clause?.isTypeOnly === true : n.isTypeOnly;
                    if (clause?.name || (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings))
                        || (ts.isExportDeclaration(n) && n.exportClause === undefined)) {
                        throw new Error(`step-support: ${from} takes a default, namespace or star import of ${file}; name what it uses`);
                    }
                    const list = clause?.namedBindings ?? (ts.isExportDeclaration(n) ? n.exportClause : undefined);
                    if (list && (ts.isNamedImports(list) || ts.isNamedExports(list))) {
                        for (const el of list.elements) (allType || el.isTypeOnly ? e.types : e.values).add((el.propertyName ?? el.name).text);
                    }
                }
            } else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument) && ts.isStringLiteral(n.argument.literal)) {
                const file = kernelFile(n.argument.literal.text);
                if (file && n.qualifier) entry(file).types.add(n.qualifier.getText().split('.')[0]);
            } else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
                const arg = n.arguments[0];
                if (arg && ts.isStringLiteral(arg) && kernelFile(arg.text)) {
                    throw new Error(`step-support: ${from} loads ${arg.text} with import(); a STEP member loads kernel code through a kernel loader`);
                }
            }
            ts.forEachChild(n, visit);
        };
        visit(sf);
    }
    for (const e of out.values()) for (const v of e.values) e.types.delete(v);
    return new Map([...out].sort(([a], [b]) => a.localeCompare(b)));
}

/** The names `src/kernel/step-support.ts` re-exports, values and types together. */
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
        '// The kernel\'s `./step-support` entry (plan 132 W5): every kernel name the',
        '// STEP, IFC, FOLD, STL, DXF and civil packages (`@commonplace-technologies/kernel-step`,',
        '// `@commonplace-technologies/kernel-ifc`, `@commonplace-technologies/kernel-fold`,',
        '// `@commonplace-technologies/kernel-stl`, `@commonplace-technologies/kernel-dxf`,',
        '// `@commonplace-technologies/kernel-civil`)',
        '// import, so they are built against this entry and never reach into the',
        '// kernel\'s files. Not a supported surface: for those packages only (every',
        '// name is @internal, or @experimental where a package re-exports it).',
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
