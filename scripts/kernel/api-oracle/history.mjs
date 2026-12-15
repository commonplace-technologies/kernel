#!/usr/bin/env node
// Scores every release tag (v*) and this checkout with the current ruleset and
// writes scripts/kernel/api-oracle/history.json: the drift line. Run it after a
// release, and again whenever RULESET changes, so every point is scored alike.
//
//   node scripts/kernel/api-oracle/history.mjs [--calls <file>]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const tags = git('tag', '--list', 'v*', '--sort=v:refname').split('\n').filter(Boolean);
const calls = (() => { const i = process.argv.indexOf('--calls'); return i > 0 ? process.argv[i + 1] : undefined; })();
const tmp = mkdtempSync(join(tmpdir(), 'api-oracle-'));
const score = (dir, extra = []) => {
    const out = join(tmp, 'result');
    execFileSync(process.execPath, [join(here, 'oracle.mjs'), '--root', dir, '--json', out, ...extra], { stdio: 'ignore' });
    return JSON.parse(readFileSync(out, 'utf8'));
};
const point = (label, date, r) => ({
    label, version: r.version, date, ruleset: r.ruleset, size: r.size,
    consensus: +(100 * r.consensus).toFixed(1), house: +(100 * r.house).toFixed(1),
    rules: Object.fromEntries(r.results.filter((x) => !x.skipped).map((x) => [x.id, { score: +(100 * x.score).toFixed(1), violations: x.violationCount, items: x.items }])),
});
const points = [];
try {
    for (const tag of tags) {
        const dir = join(tmp, tag);
        git('worktree', 'add', '--detach', dir, tag);
        try {
            if (existsSync(join(root, 'node_modules'))) symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
            points.push(point(tag, git('log', '-1', '--format=%cs', tag), score(dir)));
        } finally {
            git('worktree', 'remove', '--force', dir);
        }
        console.log(`${tag}: consensus ${points.at(-1).consensus}, house ${points.at(-1).house}`);
    }
    points.push(point('main', git('log', '-1', '--format=%cs', 'HEAD'), score(root, calls ? ['--calls', calls] : [])));
    console.log(`main: consensus ${points.at(-1).consensus}, house ${points.at(-1).house}`);
} finally {
    rmSync(tmp, { recursive: true, force: true });
}
const file = join(here, 'history.json');
writeFileSync(file, `${JSON.stringify({ $comment: 'The API oracle run on every release with one ruleset (history.mjs writes it). Layer scores leave out the call checks, which past releases cannot run.', points }, null, 2)}\n`);
console.log(`wrote ${file}`);
