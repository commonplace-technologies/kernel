#!/usr/bin/env node
// Mutation testing, sampled: would the tests notice a wrong change?
//
// For one source file, this plants small faults one at a time (a `<` made
// `<=`, a condition negated, a call dropped), runs the tests that import
// the file, and records whether any test fails. A fault no test notices
// "survived": that line could be wrong and the suite would still pass.
// The weekly mutation workflow (.github/workflows/mutation.yml) runs it
// over the files listed in targets.json beside this script.
//
//   node scripts/mutation/run.mjs <file> --list [--count 40] [--seed 1]   # the sample, nothing run
//   node scripts/mutation/run.mjs <file> --lines 104,672 --tests <file>,<file>   # the sites on those lines
//   node scripts/mutation/run.mjs <file> [--count 40] [--seed 1] [--out <dir>]
//                                        [--tests <file>,<file>] [--max-tests 25] [--workers 2]
//   node scripts/mutation/run.mjs <file> --all [--shard 3/12]             # every site once, or one share of them
//
// The faults (mutation operators):
//
//   operator     a comparison, arithmetic or logical operator swapped for
//                its neighbor: < <=, > >=, === !==, + -, * /, && ||
//   negate-if    an `if` condition negated
//   flip-return  `return true` and `return false` swapped
//   drop-call    a call statement removed
//   number       a numeric literal changed: 0 to 1, 1 to 2, n to 2n
//
// `--count` faults are drawn from the file's sites by a seeded generator,
// so a seed names the same sample for as long as the file is unchanged.
// Types, imports and string concatenation are left alone.
//
// The tests run are those that import the file by a relative or `@/`
// path, or those named by `--tests` (a `*` in a file name stands for any
// run of characters); they must pass before any fault is
// planted. A file half the suite imports would take hours a fault, so at
// most `--max-tests` files run: first the tests named after the file
// (its name, then `.test` or `.<case>.test`), then the rest in path
// order. Each fault gets three times the clean run's time: a run past
// that counts as noticed (a fault that hangs the tests is not silent).
//
// A survivor is a lead, not a verdict. Some faults change nothing a
// caller could observe (an equivalent mutant), and some only make a
// guard more cautious. Each is worth a look; not each is worth a test.
//
// The file is edited in place and restored at the end, also when a run
// is interrupted. Use a checkout with no work in it.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const target = argv[0];
const option = (name, fallback) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : fallback;
};
if (!target || target.startsWith('--')) {
    console.error('usage: node scripts/mutation/run.mjs <file> [--count 40] [--seed 1] [--out <dir>] [--tests a,b] [--max-tests 25] [--workers 2]');
    process.exit(2);
}
const count = Number(option('--count', 40));
const workers = option('--workers', '2');
const outDir = option('--out');
const seed = Number(option('--seed', 1)) >>> 0;
let state = seed;
/** A linear congruential generator (the Numerical Recipes constants): the same seed, the same sample. */
const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;

const file = resolve(ROOT, target);
const source = readFileSync(file, 'utf8');

// --- the tests that import the file ------------------------------------------

function testFiles(dir, out = []) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) testFiles(path, out);
        else if (entry.name.endsWith('.test.ts')) out.push(path);
    }
    return out;
}

function importers() {
    const stem = file.replace(/\.ts$/, '');
    const found = [];
    for (const test of [...testFiles(join(ROOT, 'packages')), ...testFiles(join(ROOT, 'tests'))]) {
        const text = readFileSync(test, 'utf8');
        for (const [, spec] of text.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)) {
            const to = spec.startsWith('@/')
                ? join(ROOT, 'packages/kernel/src', spec.slice(2))
                : spec.startsWith('.')
                  ? resolve(dirname(test), spec)
                  : null;
            if (to === stem || to === file) {
                found.push(relative(ROOT, test).split('\\').join(posix.sep));
                break;
            }
        }
    }
    const own = basename(file, '.ts');
    const named = (test) => (basename(test).startsWith(`${own}.`) ? 0 : 1);
    return found.sort((a, b) => named(a) - named(b) || a.localeCompare(b));
}

const named = option('--tests');
const listOnly = argv.includes('--list');
/** A `--tests` entry, or every file its one `*` stands for in the file name (`…/MeshValidator*.test.ts`). */
function namedTests(entry) {
    if (!entry.includes('*')) return [entry];
    const [before, after] = basename(entry).split('*');
    const dir = dirname(entry);
    return readdirSync(join(ROOT, dir)).filter((n) => n.startsWith(before) && n.endsWith(after) && n.length >= before.length + after.length).sort().map((n) => posix.join(dir, n));
}
const tests = named ? [...new Set(named.split(',').flatMap(namedTests))] : listOnly ? [] : importers().slice(0, Number(option('--max-tests', 25)));
if (tests.length === 0 && !listOnly) {
    console.error(`no test imports ${target}: name some with --tests`);
    process.exit(2);
}

function runTests(timeoutMs) {
    const started = Date.now();
    const run = spawnSync('npx', ['vitest', 'run', '--bail=1', '--reporter=dot', `--maxWorkers=${workers}`, ...tests], {
        cwd: ROOT,
        timeout: timeoutMs,
        encoding: 'utf8',
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024 * 1024,
    });
    return {
        passed: run.status === 0,
        timedOut: run.error?.code === 'ETIMEDOUT' || run.signal === 'SIGKILL',
        ms: Date.now() - started,
        tail: (run.stdout ?? '').slice(-2000),
    };
}

// --- the sites ---------------------------------------------------------------

const K = ts.SyntaxKind;
const SWAP = new Map([
    [K.LessThanToken, '<='],
    [K.LessThanEqualsToken, '<'],
    [K.GreaterThanToken, '>='],
    [K.GreaterThanEqualsToken, '>'],
    [K.EqualsEqualsEqualsToken, '!=='],
    [K.ExclamationEqualsEqualsToken, '==='],
    [K.PlusToken, '-'],
    [K.MinusToken, '+'],
    [K.AsteriskToken, '/'],
    [K.SlashToken, '*'],
    [K.AmpersandAmpersandToken, '||'],
    [K.BarBarToken, '&&'],
]);
const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
const isText = (node) => ts.isStringLiteralLike(node) || ts.isTemplateExpression(node);
function inTypeOrImport(node) {
    for (let p = node; p; p = p.parent) {
        if (ts.isTypeNode(p) || ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p) || ts.isImportDeclaration(p) || ts.isEnumDeclaration(p)) return true;
    }
    return false;
}
const sites = [];
function visit(node) {
    if (!inTypeOrImport(node)) {
        if (ts.isBinaryExpression(node) && SWAP.has(node.operatorToken.kind)) {
            const concatenation = node.operatorToken.kind === K.PlusToken && (isText(node.left) || isText(node.right));
            if (!concatenation) sites.push({ kind: 'operator', start: node.operatorToken.getStart(tree), end: node.operatorToken.end, text: SWAP.get(node.operatorToken.kind) });
        }
        if (ts.isIfStatement(node)) {
            sites.push({ kind: 'negate-if', start: node.expression.getStart(tree), end: node.expression.end, text: `!(${node.expression.getText(tree)})` });
        }
        if (ts.isReturnStatement(node) && node.expression && (node.expression.kind === K.TrueKeyword || node.expression.kind === K.FalseKeyword)) {
            sites.push({ kind: 'flip-return', start: node.expression.getStart(tree), end: node.expression.end, text: node.expression.kind === K.TrueKeyword ? 'false' : 'true' });
        }
        if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) && ts.isBlock(node.parent)) {
            sites.push({ kind: 'drop-call', start: node.getStart(tree), end: node.end, text: ';' });
        }
        if (ts.isNumericLiteral(node) && !ts.isElementAccessExpression(node.parent)) {
            sites.push({ kind: 'number', start: node.getStart(tree), end: node.end, text: node.text === '0' ? '1' : node.text === '1' ? '2' : `(${node.text} * 2)` });
        }
    }
    ts.forEachChild(node, visit);
}
visit(tree);

const lineOf = (site) => tree.getLineAndCharacterOfPosition(site.start).line + 1;
const wasOf = (site) => source.slice(site.start, Math.min(site.end, site.start + 80)).replace(/\s+/g, ' ');

// `--lines 104,672`: every site on those lines, in place of a drawn
// sample (a survivor tried again, against other tests).
// `--all`: every site of the file once, in file order, for the whole list
// of what no test notices. `--shard k/n` keeps every n-th of them, from the
// k-th, so n runs cover the file between them and none takes a site twice.
const lines = option('--lines');
const everySite = argv.includes('--all');
const shard = /^(\d+)\/(\d+)$/.exec(option('--shard', '1/1'));
if (!shard || Number(shard[1]) < 1 || Number(shard[1]) > Number(shard[2])) {
    console.error('--shard takes k/n, with k from 1 to n');
    process.exit(2);
}
sites.forEach((site, i) => { site.n = i; });
const pool = [...sites];
const sample = [];
if (lines) {
    const wanted = new Set(lines.split(',').map(Number));
    sample.push(...sites.filter((site) => wanted.has(lineOf(site))));
} else if (everySite) {
    sample.push(...sites.filter((site) => site.n % Number(shard[2]) === Number(shard[1]) - 1));
} else {
    while (sample.length < count && pool.length > 0) sample.push(pool.splice(Math.floor(random() * pool.length), 1)[0]);
}

// `--list`: the sample as JSON (and the tests `--tests` names), and nothing run.
if (listOnly) {
    console.log(JSON.stringify({ file: target, tests, sites: sites.length, sample: sample.map((site) => ({ n: site.n, line: lineOf(site), kind: site.kind, was: wasOf(site), became: site.text })) }));
    process.exit(0);
}

// --- run ---------------------------------------------------------------------

const clean = runTests(20 * 60_000);
if (!clean.passed) {
    console.error(`the tests of ${target} do not pass before any fault is planted:\n${clean.tail}`);
    process.exit(2);
}
const budget = Math.max(60_000, clean.ms * 3);
const restore = () => writeFileSync(file, source);
process.on('SIGINT', () => {
    restore();
    process.exit(130);
});
process.on('SIGTERM', () => {
    restore();
    process.exit(143);
});

const results = [];
try {
    for (const site of sample) {
        writeFileSync(file, source.slice(0, site.start) + site.text + source.slice(site.end));
        const run = runTests(budget);
        const line = lineOf(site);
        const was = wasOf(site);
        const verdict = run.timedOut ? 'timed-out' : run.passed ? 'survived' : 'noticed';
        results.push({ n: site.n, line, kind: site.kind, was, became: site.text.slice(0, 80), verdict });
        console.error(`${target}:${line} ${site.kind} ${verdict} (${Math.round(run.ms / 1000)} s)`);
    }
} finally {
    restore();
}

const survived = results.filter((r) => r.verdict === 'survived');
const report = {
    file: target,
    seed,
    tests: tests.length,
    sites: sites.length,
    planted: results.length,
    noticed: results.length - survived.length,
    survived: survived.length,
    cleanSeconds: Math.round(clean.ms / 1000),
    results,
};
console.log(`${target}: ${report.noticed} of ${report.planted} faults noticed (${tests.length} test files, ${sites.length} sites)`);
for (const r of survived) console.log(`  survived  line ${r.line}  ${r.kind}  ${r.was}`);
// The whole list goes to the log as well, one line a machine can read: a hosted run's log can be fetched where its files cannot.
if (everySite) console.log(`VERDICTS ${JSON.stringify(results.map((r) => [r.n, r.line, r.kind, r.was, r.became, r.verdict]))}`);
if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, `${basename(target, '.ts')}.json`), `${JSON.stringify(report, null, 2)}\n`);
}
