#!/usr/bin/env node
// Write config/test-durations.json (seconds per test file, which the CI
// shards are split by: config/vitestSequencer.ts).
//
// Best from the CI logs of one run's four `test shard` jobs, since a
// runner's times are what the shards are balanced on:
//
//   npm run test:durations -- shard-1.log shard-2.log shard-3.log shard-4.log
//
// Each log line `✓ tests/… (N tests) 1234ms` gives a file's test time; each
// shard's `Duration … (transform …, setup …, import …)` line gives the time
// spent loading files, spread evenly over them as `perFileSeconds`.
//
// Hosted runners differ in speed from run to run (the same file can take
// half again as long), so the shard logs of several runs give steadier
// times: pass them all, and each file gets its median.
//
// Or from the JSON report of a full local run (its file times cover the
// tests only; the run's remaining worker time, elapsed × workers − the
// files' sum, is spread evenly):
//
//   npx vitest run --maxWorkers=4 --reporter=json --outputFile=/tmp/vitest.json
//   npm run test:durations -- /tmp/vitest.json
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const inputs = process.argv.slice(2);
if (inputs.length === 0) {
    console.error('usage: npm run test:durations -- <CI shard logs… | vitest JSON report>');
    process.exit(1);
}

const files = {};
const median = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
let perFileSeconds;
if (inputs.length === 1 && inputs[0].endsWith('.json')) {
    const { startTime, testResults } = JSON.parse(readFileSync(inputs[0], 'utf8'));
    for (const r of testResults) files[relative(ROOT, r.name).split('\\').join('/')] = (r.endTime - r.startTime) / 1000;
    const elapsed = Math.max(...testResults.map((r) => r.endTime)) - startTime;
    const sum = testResults.reduce((t, r) => t + (r.endTime - r.startTime), 0);
    perFileSeconds = Math.max(0, (elapsed * 4 - sum) / testResults.length) / 1000;
} else {
    let loading = 0;
    let seen = 0;
    const times = {};
    for (const log of inputs) {
        const text = readFileSync(log, 'utf8').replace(/\x1b\[[0-9;]*m/g, '');
        for (const m of text.matchAll(/[✓×❯↓] ((?:packages\/[^/\s]+\/src|tests)\/\S+\.test\.ts) \([^)]*\)(?: (\d+)ms)?/g)) {
            (times[m[1]] ??= []).push(Number(m[2] ?? 0) / 1000);
            seen++;
        }
        for (const m of text.matchAll(/Duration\s+[\d.]+s\s+\(transform ([\d.]+)(m?s), setup ([\d.]+)(m?s), import ([\d.]+)(m?s)/g)) {
            for (const [v, u] of [[m[1], m[2]], [m[3], m[4]], [m[5], m[6]]]) loading += u === 'ms' ? Number(v) / 1000 : Number(v);
        }
    }
    for (const [f, ts] of Object.entries(times)) files[f] = median(ts);
    perFileSeconds = loading / Math.max(1, seen);
}
// Only files this checkout has (a log of a merge run can name a file that
// a later change removed).
for (const f of Object.keys(files)) if (!existsSync(resolve(ROOT, f))) delete files[f];
const round = (s) => Math.round(s * 10) / 10;
const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, s]) => [f, round(s)]));
const out = {
    $comment: 'Seconds per test file from one full run; config/vitestSequencer.ts splits the CI shards by them. Refresh with `npm run test:durations` (see scripts/test-durations/write.mjs).',
    perFileSeconds: round(perFileSeconds),
    files: sorted,
};
writeFileSync(resolve(ROOT, 'config/test-durations.json'), `${JSON.stringify(out, null, 1)}\n`);
console.log(`test-durations: ${Object.keys(files).length} files, ${round(perFileSeconds)} s each to load`);
