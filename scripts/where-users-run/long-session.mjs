#!/usr/bin/env node
// The long-session check (tests/core/tests/fuzz/long-session/longSession.test.ts),
// both halves:
//   1. The session: LONG_SESSION_SEQUENCES verb sequences in one process,
//      each run twice, the second time after all the others. Its digests
//      are written to <out>/long-session-answers.json.
//   2. A sample of the same sequences, each alone in a fresh process,
//      compared with the session's digest.
//
//   node scripts/where-users-run/long-session.mjs [--sequences 300] [--fresh 20] [--out long-session-out]
//
// Exits non-zero when any answer differs; the differences are in the
// vitest output above the summary.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(name); return i < 0 ? fallback : args[i + 1]; };
const sequences = Number(flag('--sequences', '300'));
const fresh = Math.min(sequences, Number(flag('--fresh', '20')));
const out = resolve(flag('--out', 'long-session-out'));
mkdirSync(out, { recursive: true });
const FILE = 'tests/core/tests/fuzz/long-session/longSession.test.ts';
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

const vitest = (env) => spawnSync(npx, ['vitest', 'run', FILE], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, LONG_SESSION_SEQUENCES: String(sequences), ...env },
}).status;

const session = join(out, 'long-session-answers.json');
console.log(`long-session: ${sequences} sequences in one process, each twice`);
const failed = [];
if (vitest({ LONG_SESSION_OUT: session }) !== 0) failed.push('the session');

// Evenly spread over the session, so early and late sequences are both sampled.
const sample = [...new Set(Array.from({ length: fresh }, (_, k) => Math.floor((k * sequences) / fresh)))];
for (const i of sample) {
    console.log(`long-session: sequence ${i} alone in a fresh process`);
    if (vitest({ LONG_SESSION_ONLY: String(i), LONG_SESSION_EXPECT: session }) !== 0) failed.push(`sequence ${i} alone`);
}
if (failed.length > 0) {
    console.error(`long-session: answers differ in ${failed.join(', ')}`);
    process.exit(1);
}
console.log(`long-session: ${sequences} sequences agree run again in one process, and ${sample.length} agree alone in a fresh process`);
