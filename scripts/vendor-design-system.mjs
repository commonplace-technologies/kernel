#!/usr/bin/env node
// Copies the parts of a Commonplace design system release that the
// published pages use into vendor/design-system/, with their comments
// removed (the release's comments name the projects it came from).
//
//   node scripts/vendor-design-system.mjs <release checkout>/design-system
//
// It copies the tokens, the component classes, the fonts, and the 3D View
// modules the testbed imports with every module they import in turn, and
// writes VERSION. Nothing under vendor/design-system/ is edited by hand: a
// change to the house style comes as a new run of this script.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const release = process.argv[2];
if (!release || !existsSync(path.join(release, 'VERSION'))) {
    console.error('usage: node scripts/vendor-design-system.mjs <release checkout>/design-system');
    process.exit(2);
}
const out = new URL('../vendor/design-system/', import.meta.url).pathname;

/** The modules the testbed imports; each brings what it imports. */
const ENTRIES = ['view3d/src/stage.ts', 'view3d/src/displayList.ts', 'view3d/src/orbitCamera.ts'];

const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
function stripTs(file, text) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    return printer.printFile(source);
}
const stripCss = (text) => `${text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()}\n`;

/** Every relative module `file` imports or re-exports. */
function imports(file, text) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
    const found = [];
    for (const statement of source.statements) {
        const spec = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) ? statement.moduleSpecifier : undefined;
        if (spec && ts.isStringLiteral(spec) && spec.text.startsWith('.')) found.push(spec.text);
    }
    return found;
}

for (const dir of ['tokens', 'web', 'navigation', 'render', 'view3d']) rmSync(path.join(out, dir), { recursive: true, force: true });

const seen = new Set();
const queue = [...ENTRIES];
while (queue.length > 0) {
    const rel = queue.shift();
    if (seen.has(rel)) continue;
    seen.add(rel);
    const text = readFileSync(path.join(release, rel), 'utf8');
    for (const spec of imports(rel, text)) {
        let target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)).replace(/\.js$/, '');
        if (!target.endsWith('.ts')) target = existsSync(path.join(release, `${target}.ts`)) ? `${target}.ts` : `${target}/index.ts`;
        queue.push(target);
    }
    mkdirSync(path.join(out, path.dirname(rel)), { recursive: true });
    writeFileSync(path.join(out, rel), stripTs(rel, text));
}

for (const css of ['tokens/commonplace.css', 'web/src/house.css']) {
    mkdirSync(path.join(out, path.dirname(css)), { recursive: true });
    writeFileSync(path.join(out, css), stripCss(readFileSync(path.join(release, css), 'utf8')));
}

rmSync(path.join(out, 'fonts'), { recursive: true, force: true });
mkdirSync(path.join(out, 'fonts'));
for (const name of readdirSync(path.join(release, 'fonts'))) {
    if (/\.woff2$|^OFL.*\.txt$/.test(name)) cpSync(path.join(release, 'fonts', name), path.join(out, 'fonts', name));
}

writeFileSync(path.join(out, 'VERSION'), readFileSync(path.join(release, 'VERSION'), 'utf8'));
console.log(`vendor/design-system: ${readFileSync(path.join(out, 'VERSION'), 'utf8').trim()}, ${seen.size} modules`);
