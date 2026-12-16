#!/usr/bin/env node
// Write config/test-durations.json (seconds per test file, which the CI
// shards are split by: config/vitestSequencer.ts) from the JSON report of a
// full test run:
//
//   npx vitest run --maxWorkers=4 --reporter=json --outputFile=/tmp/vitest.json
//   npm run test:durations -- /tmp/vitest.json [workers, default 4]
//
// A report's file times cover the tests only, not loading the file and its
// setup, so the run's remaining worker time (elapsed × workers − the files'
// sum) is spread evenly over the files as `perFileSeconds`.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const report = process.argv[2];
if (!report) {
    console.error('usage: npm run test:durations -- <vitest JSON report>');
    process.exit(1);
}
const workers = Number(process.argv[3] ?? 4);
const { startTime, testResults } = JSON.parse(readFileSync(report, 'utf8'));
const files = {};
for (const r of testResults) {
    const file = relative(ROOT, r.name).split('\\').join('/');
    files[file] = Math.round((r.endTime - r.startTime) / 100) / 10;
}
const elapsed = Math.max(...testResults.map((r) => r.endTime)) - startTime;
const sum = testResults.reduce((t, r) => t + (r.endTime - r.startTime), 0);
const perFileSeconds = Math.round(Math.max(0, (elapsed * workers - sum) / testResults.length) / 100) / 10;
const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
const out = {
    $comment: 'Seconds per test file from one full run; config/vitestSequencer.ts splits the CI shards by them. Refresh with `npm run test:durations -- <vitest JSON report>`.',
    perFileSeconds,
    files: sorted,
};
writeFileSync(resolve(ROOT, 'config/test-durations.json'), `${JSON.stringify(out, null, 1)}\n`);
console.log(`test-durations: ${Object.keys(files).length} files, ${perFileSeconds} s each to load`);
