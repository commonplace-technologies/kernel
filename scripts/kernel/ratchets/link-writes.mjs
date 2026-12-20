#!/usr/bin/env node
// Who writes the mesh's links. Read-only unless `--write`.
//
//   node scripts/kernel/ratchets/link-writes.mjs            # the counts, and every write outside the half-edge folder
//   node scripts/kernel/ratchets/link-writes.mjs --lines    # ... with the line of each
//   node scripts/kernel/ratchets/link-writes.mjs --check    # fail if a count moved from its baseline
//   node scripts/kernel/ratchets/link-writes.mjs --write    # lower the baseline to today's counts
//
// A link write is an assignment to a half-edge's `vertex`, `twin`, `next`,
// `prev`, `rotationNext`, `radialNext` or `face`, a vertex's `halfEdge`, or a
// face's `outerLoop` or `innerLoops`, found with the type checker (the
// object's type is `HalfEdge`, `Vertex` or `Face` from
// `packages/kernel/src/core/half-edge/HalfEdgeMesh.ts`, or one of the journaled classes), so a
// linked list of something else (`CacheBudget`'s, the arrangement's darts)
// is not counted. Test and test-utility files are left out.
//
// Two counts:
//
//   outside   writes in files outside `packages/kernel/src/core/half-edge/`: code that splices
//             the mesh by hand instead of calling a kernel primitive
//             (`LinkSplice.ts`). Held at zero.
//   total     every write, inside the half-edge folder or not. Moving a
//             splice into a primitive keeps it level; a new hand splice
//             anywhere raises it.
//
// Both only go down: a count above the baseline (link-writes.json beside
// this script) fails `--check`, and one below it asks for `--write` in the
// same change, so the ground gained cannot be lost later.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const BASELINE = join(HERE, 'link-writes.json');
const KERNEL_DIR = 'packages/kernel/src/core/half-edge/';
const args = new Set(process.argv.slice(2));

/** The link fields of each entity type. */
const LINKS = {
    HalfEdge: new Set(['vertex', 'twin', 'next', 'prev', 'rotationNext', 'radialNext', 'face']),
    Vertex: new Set(['halfEdge']),
    Face: new Set(['outerLoop', 'innerLoops']),
};
const ENTITY_OF = {
    HalfEdge: 'HalfEdge', JournaledHalfEdge: 'HalfEdge',
    Vertex: 'Vertex', JournaledVertex: 'Vertex',
    Face: 'Face', JournaledFace: 'Face',
};
const ASSIGN = new Set([
    ts.SyntaxKind.EqualsToken,
    ts.SyntaxKind.QuestionQuestionEqualsToken,
    ts.SyntaxKind.BarBarEqualsToken,
    ts.SyntaxKind.AmpersandAmpersandEqualsToken,
]);

const rel = (f) => relative(ROOT, f).split(sep).join('/');
const isTestFile = (f) => /\.(test|testutil|spec)\.tsx?$/.test(f) || f.includes('/tests/') || f.includes('/__tests__/');

function program() {
    const configPath = join(ROOT, 'config/tsconfig.app.json');
    const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
    return ts.createProgram(parsed.fileNames.filter((f) => !isTestFile(rel(f))), { ...parsed.options, noEmit: true });
}

/** The kernel entity a type is, or null (a union counts when any member is one). */
function entityOf(type) {
    for (const t of type.isUnion() ? type.types : [type]) {
        const sym = t.getSymbol() ?? t.aliasSymbol;
        const name = sym?.getName();
        if (!name || !(name in ENTITY_OF)) continue;
        const decl = sym.getDeclarations()?.[0];
        if (decl && rel(decl.getSourceFile().fileName).startsWith(KERNEL_DIR)) return ENTITY_OF[name];
    }
    return null;
}

/** Every link write in the program, as `file:line field`. */
export function linkWrites() {
    const p = program();
    const checker = p.getTypeChecker();
    const writes = [];
    for (const sf of p.getSourceFiles()) {
        const file = rel(sf.fileName);
        if (!/^(?:packages\/[^/]+\/src|tests)\//.test(file) || isTestFile(file)) continue;
        const visit = (node) => {
            if (ts.isBinaryExpression(node) && ASSIGN.has(node.operatorToken.kind)) {
                // `a.b = c.d = x` assigns both: walk the chain of left sides.
                let lhs = node.left;
                while (ts.isParenthesizedExpression(lhs)) lhs = lhs.expression;
                if (ts.isPropertyAccessExpression(lhs)) {
                    const field = lhs.name.text;
                    const entity = entityOf(checker.getTypeAtLocation(lhs.expression));
                    if (entity && LINKS[entity].has(field)) {
                        const { line } = sf.getLineAndCharacterOfPosition(lhs.getStart(sf));
                        writes.push({ file, line: line + 1, field: `${entity}.${field}` });
                    }
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return writes;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const writes = linkWrites();
    const outside = writes.filter((w) => !w.file.startsWith(KERNEL_DIR));
    const numbers = { outside: outside.length, total: writes.length };
    if (!args.has('--check')) {
        console.log(`link writes: ${numbers.outside} outside ${KERNEL_DIR}, ${numbers.total - numbers.outside} inside\n`);
        const byFile = new Map();
        for (const w of outside) byFile.set(w.file, [...(byFile.get(w.file) ?? []), `${w.line} ${w.field}`]);
        for (const [file, list] of [...byFile].sort((a, b) => b[1].length - a[1].length)) {
            console.log(`  ${String(list.length).padStart(3)}  ${file}`);
            if (args.has('--lines')) for (const l of list) console.log(`         ${l}`);
        }
    }
    const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
    const rose = Object.keys(numbers).filter((k) => numbers[k] > (baseline.numbers[k] ?? 0));
    const fell = Object.keys(numbers).filter((k) => numbers[k] < (baseline.numbers[k] ?? 0));
    if (args.has('--write')) {
        writeFileSync(BASELINE, `${JSON.stringify({ ...baseline, numbers }, null, 4)}\n`);
        console.log('\nlink-writes: baseline written');
    } else {
        console.log(`link-writes: ${Object.entries(numbers).map(([k, v]) => `${k} ${v}/${baseline.numbers[k] ?? 0}`).join(', ')} (now/baseline)`);
        for (const k of rose) console.error(`link-writes: ${k} rose from ${baseline.numbers[k] ?? 0} to ${numbers[k]}. Splice through a kernel primitive in packages/kernel/src/core/half-edge/ instead; \`node scripts/kernel/ratchets/link-writes.mjs --lines\` lists the writes`);
        for (const k of fell) console.log(`link-writes: ${k} fell to ${numbers[k]}; lower the baseline with \`node scripts/kernel/ratchets/link-writes.mjs --write\``);
        if (args.has('--check') && (rose.length || fell.length)) process.exit(1);
    }
}
