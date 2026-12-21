#!/usr/bin/env node
// The test files a change can affect (plan 132 W9), for a pull request's CI
// run. Prints `all` when every test must run, or else the test files, one per
// line (possibly none).
//
//   node scripts/kernel/affected-tests.mjs [<base>]   # changes since <base>, default HEAD^1
//
// Only a change confined to the packages beside the kernel is narrowed: every
// changed file is in a `packages/kernel-<name>/` folder. A change anywhere
// else (the kernel, the repository's tests and their setup, scripts,
// configurations, the lock file, docs) runs everything. A narrowed run keeps
// - every test file in a changed package's folder (they read its fixtures);
// - every other test file whose imports reach a changed file, through any
//   chain of relative imports, `@/` paths and package names (resolved as
//   config/tsconfig.app.json resolves them), so the packages that depend on a
//   changed one, and kernel or repository tests that drive it, run too;
// - every test file that names a changed package's folder in its text
//   (a test that reads the package's README, say);
// - every test that checks the whole tree: one that walks `packages`, or
//   imports a repository check from scripts/ or eslint-rules/ (the package
//   guard, the message and tolerance rules).
// The merge queue and main always run everything.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, posix, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TEST = /\.test\.ts$/;
/** A package beside the kernel: its folder, `packages/kernel-<name>`. */
const BESIDE = /^(packages\/kernel-[^/]+)\//;

/** Every file under `dir`, repo-relative and posix. */
function walk(dir, out = []) {
    if (!existsSync(join(ROOT, dir))) return out;
    for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
        if (e.name === 'node_modules') continue;
        const rel = posix.join(dir, e.name);
        if (e.isDirectory()) walk(rel, out);
        else out.push(rel);
    }
    return out;
}

/** The package names and `@/` paths config/tsconfig.app.json resolves, as [prefix, target, exact]. */
function aliases() {
    const text = readFileSync(join(ROOT, 'config/tsconfig.app.json'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const { paths } = JSON.parse(text).compilerOptions;
    return Object.entries(paths).map(([key, [target]]) => {
        const to = posix.normalize(target.replace(/^\.\//, ''));
        return key.endsWith('/*') ? [key.slice(0, -1), to.slice(0, -1), false] : [key, to, true];
    });
}

/** The repository file a specifier names, if it names one. */
function resolveSpec(from, spec, table) {
    let base;
    if (spec.startsWith('.')) base = posix.normalize(posix.join(posix.dirname(from), spec));
    else {
        const hit = table.find(([key, , exact]) => (exact ? spec === key : spec.startsWith(key)));
        if (!hit) return undefined;
        base = hit[2] ? hit[1] : hit[1] + spec.slice(hit[0].length);
    }
    const stem = base.replace(/\.(m?js|tsx?)$/, '');
    for (const c of [base, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`]) {
        const abs = join(ROOT, c);
        if (existsSync(abs) && statSync(abs).isFile()) return c;
    }
    return undefined;
}

/**
 * The test files that changes to `changed` can affect, or `'all'`.
 * @param {string[]} changed repo-relative posix paths
 * @returns {'all' | string[]}
 */
export function affectedTests(changed) {
    if (changed.length === 0 || !changed.every((f) => BESIDE.test(f))) return 'all';
    const folders = [...new Set(changed.map((f) => f.match(BESIDE)[1]))];
    const sources = [...walk('packages'), ...walk('tests'), ...walk('examples')].filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts'));
    const table = aliases();
    // Who imports each file: the reverse of the import graph.
    const importers = new Map();
    const wholeTree = new Set();
    for (const file of sources) {
        const text = readFileSync(join(ROOT, file), 'utf8');
        const { importedFiles } = ts.preProcessFile(text, true, true);
        if (TEST.test(file) && (/['"`]packages['"`]/.test(text) || importedFiles.some(({ fileName }) => /(^|\/)(scripts|eslint-rules)\//.test(fileName)))) wholeTree.add(file);
        for (const { fileName } of importedFiles) {
            const target = resolveSpec(file, fileName, table);
            if (target === undefined) continue;
            if (!importers.has(target)) importers.set(target, new Set());
            importers.get(target).add(file);
        }
    }
    // Everything that reaches a changed file, by a breadth-first search up the importers.
    const reached = new Set(changed);
    const queue = [...changed];
    while (queue.length > 0) {
        for (const up of importers.get(queue.pop()) ?? []) {
            if (!reached.has(up)) { reached.add(up); queue.push(up); }
        }
    }
    const tests = sources.filter((f) => TEST.test(f));
    return tests.filter((f) =>
        reached.has(f)
        || wholeTree.has(f)
        || folders.some((d) => f.startsWith(`${d}/`))
        || folders.some((d) => readFileSync(join(ROOT, f), 'utf8').includes(d))).sort();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    const base = process.argv[2] ?? 'HEAD^1';
    const changed = execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { cwd: ROOT, encoding: 'utf8' })
        .split('\n').filter(Boolean).map((f) => f.split(sep).join('/'));
    const out = affectedTests(changed);
    console.log(out === 'all' ? 'all' : out.join('\n'));
    if (out !== 'all') console.error(`affected-tests: ${changed.length} changed files in packages beside the kernel; ${out.length} test files can be affected`);
}
