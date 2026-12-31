#!/usr/bin/env node
// Calls that spread a list into their arguments. Read-only unless `--write`.
//
//   node scripts/kernel/ratchets/spread-calls.mjs            # the counts, by file
//   node scripts/kernel/ratchets/spread-calls.mjs --lines    # ... with the line of each
//   node scripts/kernel/ratchets/spread-calls.mjs --check    # fail if a count moved from its baseline
//   node scripts/kernel/ratchets/spread-calls.mjs --write    # lower the baseline to today's counts
//
// `out.push(...items)` and `Math.max(...values)` pass every element as an
// argument, and an engine takes only so many: past about 120,000 the call
// throws `RangeError` (stack overflow) however much memory is left. A
// list read from a file or built from a model has no such bound, so a
// large legitimate file fails. `pushAll`, `maxOf` and `minOf`
// (`packages/kernel/src/core/lists.ts`) do the same with a loop.
//
// Counted: a call or `new` with a spread argument whose type is not a
// tuple (a tuple's length is fixed by its type) and that is not an array
// literal, unless its line carries `// spread-bounded: <why>` (a list
// whose length a protocol or a format fixes). Test and test-utility
// files are left out.
//
// Two counts:
//
//   readers   in the reader packages and `packages/kernel/src/core/io/`, which take
//             files from anywhere. Held at zero.
//   total     every package.
//
// Both only go down: a count above the baseline (spread-calls.json beside
// this script) fails `--check`, and one below it asks for `--write` in the
// same change.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const BASELINE = join(HERE, 'spread-calls.json');
const READERS = /^packages\/(?:kernel-(?:stl|ifc|fold|cityjson|civil|3dm|dxf|step)\/src\/|kernel\/src\/core\/io\/)/;
const args = new Set(process.argv.slice(2));

const rel = (f) => relative(ROOT, f).split(sep).join('/');
const isTestFile = (f) => /\.(test|testutil|spec)\.tsx?$/.test(f) || f.includes('/tests/') || f.includes('/__tests__/');

function program() {
    const configPath = join(ROOT, 'config/tsconfig.app.json');
    const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
    return ts.createProgram(parsed.fileNames.filter((f) => !isTestFile(rel(f))), { ...parsed.options, noEmit: true });
}

/** Every unbounded spread call in the program, as `{file, line}`. */
export function spreadCalls() {
    const p = program();
    const checker = p.getTypeChecker();
    const calls = [];
    for (const sf of p.getSourceFiles()) {
        const file = rel(sf.fileName);
        if (!/^packages\/[^/]+\/src\//.test(file) || isTestFile(file)) continue;
        const visit = (node) => {
            if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.arguments) {
                for (const a of node.arguments) {
                    if (!ts.isSpreadElement(a)) continue;
                    if (checker.isTupleType(checker.getTypeAtLocation(a.expression))) continue;
                    let e = a.expression;
                    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression;
                    if (ts.isArrayLiteralExpression(e)) continue;
                    if (checker.isTupleType(checker.getTypeAtLocation(e))) continue;
                    const { line } = sf.getLineAndCharacterOfPosition(a.getStart(sf));
                    // A call whose list is bounded by something other than its type says why on its line.
                    if (/\/\/ spread-bounded: \S/.test(sf.text.split('\n')[line])) continue;
                    calls.push({ file, line: line + 1 });
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return calls;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const calls = spreadCalls();
    const numbers = { readers: calls.filter((c) => READERS.test(c.file)).length, total: calls.length };
    if (!args.has('--check')) {
        const byFile = new Map();
        for (const c of calls) byFile.set(c.file, [...(byFile.get(c.file) ?? []), c.line]);
        for (const [file, list] of [...byFile].sort((a, b) => b[1].length - a[1].length)) {
            console.log(`  ${String(list.length).padStart(3)}  ${file}${args.has('--lines') ? `: ${list.join(', ')}` : ''}`);
        }
    }
    const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
    const rose = Object.keys(numbers).filter((k) => numbers[k] > (baseline.numbers[k] ?? 0));
    const fell = Object.keys(numbers).filter((k) => numbers[k] < (baseline.numbers[k] ?? 0));
    if (args.has('--write')) {
        writeFileSync(BASELINE, `${JSON.stringify({ ...baseline, numbers }, null, 4)}\n`);
        console.log('\nspread-calls: baseline written');
    } else {
        console.log(`spread-calls: ${Object.entries(numbers).map(([k, v]) => `${k} ${v}/${baseline.numbers[k] ?? 0}`).join(', ')} (now/baseline)`);
        for (const k of rose) console.error(`spread-calls: ${k} rose from ${baseline.numbers[k] ?? 0} to ${numbers[k]}. Use pushAll, maxOf or minOf (packages/kernel/src/core/lists.ts) instead of spreading a list into a call; \`node scripts/kernel/ratchets/spread-calls.mjs --lines\` lists them`);
        for (const k of fell) console.log(`spread-calls: ${k} fell to ${numbers[k]}; lower the baseline with \`node scripts/kernel/ratchets/spread-calls.mjs --write\``);
        if (args.has('--check') && (rose.length || fell.length)) process.exit(1);
    }
}
