#!/usr/bin/env node
// Run the push-depths check (scripts/corpus/push-depths.ts) over a suite,
// one part a process so that a part which runs out of memory or time costs
// only itself:
//
//   node scripts/corpus/push-depths-run.mjs <suite> [<suite> …]
//
// PD_JOBS parts run at once (default 4); each is held to PD_PART_SECONDS
// (default 900), and one stopped for it is written down as `stopped`.
// PD_SLICE=<i>/<n> takes every n-th part of each suite from the i-th (the
// nightly run takes one slice a day, so the corpus comes round once a
// week). PD_OUT is the JSON-lines file every part's lines go to (default
// push-depths.jsonl). Every other PD_ setting passes through to the check.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const env = process.env;
const jobs = Math.max(1, Number(env.PD_JOBS) || 4);
const partMs = 1000 * (Number(env.PD_PART_SECONDS) || 900);
const out = resolve(env.PD_OUT ?? 'push-depths.jsonl');
const [si, sn] = (env.PD_SLICE ?? '1/1').split('/').map(Number);

const queue = [];
for (const suite of process.argv.slice(2)) {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'test-models/corpus', suite, 'manifest.json'), 'utf8'));
    manifest.entries.forEach((e, k) => { if (k % sn === si - 1) queue.push({ suite, id: e.id }); });
}

function runPart({ suite, id }) {
    return new Promise((done) => {
        const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/corpus/push-depths.ts', suite], {
            cwd: ROOT,
            env: { ...env, CORPUS_ONLY: id, PD_OUT: out, PD_SHARD: '', TSX_TSCONFIG_PATH: 'config/tsconfig.app.json' },
            stdio: ['ignore', 'ignore', 'ignore'],
        });
        const timer = setTimeout(() => child.kill('SIGKILL'), partMs);
        child.on('exit', (code, signal) => {
            clearTimeout(timer);
            if (code !== 0) appendFileSync(out, `${JSON.stringify({ id, suite, status: 'stopped', detail: signal ?? `exit ${code}` })}\n`);
            done();
        });
    });
}

let next = 0;
const start = Date.now();
await Promise.all(Array.from({ length: jobs }, async () => {
    while (next < queue.length) {
        const part = queue[next++];
        await runPart(part);
        process.stdout.write(`${part.suite} ${part.id} (${next} of ${queue.length}, ${Math.round((Date.now() - start) / 1000)} s)\n`);
    }
}));
