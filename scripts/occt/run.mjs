#!/usr/bin/env node
// The OpenCASCADE Boolean check: OpenCASCADE's own Boolean tests whose
// operands are primitives (boxes, cylinders, cones, spheres, tori, moved,
// turned and converted to NURBS), each run as a Boolean edit of the kernel
// and compared with OpenCASCADE's result. test-models/occt-boolean/README.md
// says how the operands are made and what a case checks.
//
//   node scripts/occt/run.mjs                 every case whose operands are in the cache
//   OCCT_ONLY=<id>[,<id>…] node scripts/occt/run.mjs
//   OCCT_WRITE=1 node scripts/occt/run.mjs    write this run's outcomes as the record
//
// OCCT_CACHE is the folder build.py wrote the operands into (default
// ~/.cache/kernel-occt). OCCT_JOBS processes run at once (default: the
// machine's cores); each case is held to OCCT_CASE_SECONDS (default 300),
// and a case past it has its process stopped and counts as `timeout`.
// OCCT_SHARD=<i>/<n> runs every n-th case from the i-th.
//
// The record (test-models/occt-boolean/record.json) holds each case's
// outcome on the last run that wrote it. The run fails when a case the
// record holds as `ok` comes out otherwise, or when an exact result comes
// out of the fallback engine or faceted; a case that does better is
// listed as improved. OCCT_SUMMARY=<file> writes every outcome as JSON;
// with GITHUB_STEP_SUMMARY set, a table goes into the job's summary.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MANIFEST = join(ROOT, 'test-models/occt-boolean/manifest.json');
const RECORD = join(ROOT, 'test-models/occt-boolean/record.json');
const env = process.env;
const cache = resolve(env.OCCT_CACHE ?? join(homedir(), '.cache', 'kernel-occt'));
const jobs = Math.max(1, Number(env.OCCT_JOBS) || availableParallelism());
const caseMs = 1000 * (Number(env.OCCT_CASE_SECONDS) || 300);

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
const only = env.OCCT_ONLY ? new Set(env.OCCT_ONLY.split(',').map((s) => s.trim())) : null;
let entries = manifest.entries.filter((e) => !only || only.has(e.id));
if (env.OCCT_SHARD) {
    const [i, n] = env.OCCT_SHARD.split('/').map(Number);
    entries = entries.filter((_, k) => k % n === i - 1);
}
// A case whose operands are missing, or not the file the manifest pins, is not run.
const missing = [];
const todo = entries.filter((e) => {
    const p = join(cache, e.file);
    const ok = existsSync(p) && createHash('sha256').update(readFileSync(p)).digest('hex') === e.sha256;
    if (!ok) missing.push(e.id);
    return ok;
});
if (missing.length) process.stderr.write(`occt: ${missing.length} cases left out, their operands not in ${cache} as pinned\n`);

const outcomes = new Map();
const queue = todo.map((e) => e.id);
const started = Date.now();

function worker() {
    return new Promise((done) => {
        let current = null;
        let timer = null;
        const child = spawn(process.execPath, ['--import', 'tsx', join(ROOT, 'scripts/occt/worker.ts')], {
            cwd: ROOT,
            env: { ...env, TSX_TSCONFIG_PATH: join(ROOT, 'tsconfig.app.json'), OCCT_MANIFEST: MANIFEST, OCCT_CACHE: cache },
            stdio: ['pipe', 'pipe', 'inherit'],
        });
        const next = () => {
            current = queue.shift() ?? null;
            if (current === null) { child.stdin.end(); return; }
            timer = setTimeout(() => {
                outcomes.set(current, { id: current, status: 'timeout', detail: `past ${caseMs / 1000} s`, ms: caseMs });
                current = null;
                child.kill('SIGKILL');
            }, caseMs);
            child.stdin.write(`${current}\n`);
        };
        createInterface({ input: child.stdout }).on('line', (line) => {
            if (!line.startsWith('@@occt ')) return;
            const msg = JSON.parse(line.slice(7));
            if (msg.ready) { next(); return; }
            clearTimeout(timer);
            outcomes.set(msg.id, msg);
            const n = outcomes.size;
            if (n % 50 === 0 || n === todo.length) process.stderr.write(`occt: ${n}/${todo.length} (${Math.round((Date.now() - started) / 1000)} s)\n`);
            current = null;
            next();
        });
        child.on('exit', (code, signal) => {
            clearTimeout(timer);
            // A process that died under a case: the case counts as `threw`; the rest go on in a new process.
            if (current !== null) outcomes.set(current, { id: current, status: 'threw', detail: `process ended (${signal ?? code})`, ms: 0 });
            done(queue.length > 0 ? worker() : undefined);
        });
    });
}

await Promise.all(Array.from({ length: Math.min(jobs, Math.max(1, queue.length)) }, worker));

// Compare with the record.
const record = existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, 'utf8')).cases : {};
const regressed = [], improved = [];
const rank = (o) => (o?.status === 'ok' ? 2 : o?.status === 'wrong' ? 0 : 1);
for (const o of outcomes.values()) {
    const was = record[o.id];
    if (!was) continue;
    if (was.status === 'ok' && o.status !== 'ok') regressed.push([o, `was ok, now ${o.status}${o.detail ? `: ${o.detail}` : ''}`]);
    else if (was.status === 'ok' && was.engine === 'exact' && o.engine === 'bsp') regressed.push([o, 'was exact, now from the fallback engine']);
    else if (was.status === 'ok' && (o.faceted ?? 0) > (was.faceted ?? 0)) regressed.push([o, `faceted faces ${was.faceted ?? 0} → ${o.faceted}`]);
    else if (rank(o) > rank(was) || (o.status === 'ok' && was.status === 'ok' && was.engine === 'bsp' && o.engine === 'exact')) improved.push([o, `was ${was.status}, now ${o.status}${o.engine ? ` (${o.engine})` : ''}`]);
}

const tally = {};
for (const o of outcomes.values()) tally[o.status] = (tally[o.status] ?? 0) + 1;
const exact = [...outcomes.values()].filter((o) => o.status === 'ok' && o.engine === 'exact').length;
const order = ['ok', 'wrong', 'refused', 'read-failed', 'threw', 'timeout'];
const line = order.filter((s) => tally[s]).map((s) => `${tally[s]} ${s}`).join(', ');
const secs = Math.round((Date.now() - started) / 1000);
console.log(`occt: ${outcomes.size} cases in ${secs} s: ${line}; ${exact} ok from the exact engine`);
for (const [o, why] of regressed) console.log(`  REGRESSED ${o.id}: ${why}`);
for (const [o, why] of improved) console.log(`  improved ${o.id}: ${why}`);

if (env.OCCT_SUMMARY) writeFileSync(env.OCCT_SUMMARY, `${JSON.stringify({ cases: outcomes.size, tally, exact, regressed: regressed.map(([o]) => o.id), outcomes: [...outcomes.values()] }, null, 1)}\n`);
if (env.GITHUB_STEP_SUMMARY) {
    const rows = (list) => list.map(([o, why]) => `| \`${o.id}\` | ${why.replace(/\\/g, '\\\\').replace(/\|/g, '\\|')} |`).join('\n');
    let md = `## OpenCASCADE Boolean check\n\n${outcomes.size} cases in ${secs} s: ${line}. ${exact} of the ok results came from the exact engine.`;
    if (missing.length) md += ` ${missing.length} cases were not run: their operands were not in the cache.`;
    md += `\n\n${regressed.length} regressed against the record, ${improved.length} improved.\n`;
    if (regressed.length) md += `\n### Regressed\n\n| Case | |\n|---|---|\n${rows(regressed)}\n`;
    if (improved.length) md += `\n### Improved\n\n| Case | |\n|---|---|\n${rows(improved)}\n`;
    // What does not pass and is recorded so, by case.
    const held = [...outcomes.values()].filter((o) => o.status !== 'ok' && record[o.id]?.status === o.status).sort((a, b) => a.id.localeCompare(b.id));
    if (held.length) md += `\n<details><summary>${held.length} cases do not pass, as recorded</summary>\n\n| Case | |\n|---|---|\n${rows(held.map((o) => [o, `${o.status}${o.detail ? `: ${o.detail}` : ''}`]))}\n\n</details>\n`;
    appendFileSync(env.GITHUB_STEP_SUMMARY, md);
}
if (env.OCCT_WRITE === '1') {
    const cases = { ...record };
    for (const o of outcomes.values()) {
        const { id, ms: _ms, ...kept } = o;
        cases[id] = kept;
    }
    // One line a case, so a change to the record reads as one line a case in a diff.
    const lines = Object.keys(cases).sort().map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(cases[k])}`);
    const comment = JSON.stringify('Written by `OCCT_WRITE=1 node scripts/occt/run.mjs`: each case\'s outcome on the run that wrote it.');
    writeFileSync(RECORD, `{\n "$comment": ${comment},\n "cases": {\n${lines.join(',\n')}\n }\n}\n`);
    console.log(`occt: record written (${outcomes.size} cases)`);
}
process.exitCode = regressed.length > 0 || (todo.length === 0 && !only) ? 1 : 0;
