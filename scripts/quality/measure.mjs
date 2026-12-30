#!/usr/bin/env node
// Operation times and peak memory on fixed external models, for the
// release quality report (scripts/quality/README.md).
//
//   node scripts/quality/measure.mjs [--out <file.json>] [--repeat <n>] [--cases <list>]
//
// The models: NIST's eleven MBE PMI test parts (the corpus suite `nist`,
// fetched first with `node scripts/corpus/fetch.mjs nist`) and the
// OpenCASCADE-written STEP files committed in test-models/import/step/occt.
// Each case runs the corpus steps (read, `subtract-box`, `push-faces`) in a
// Node process of its own, so the process's peak resident memory is that
// one case's. --repeat runs each case that many times (default 1); every
// run's times count. Prints a summary and writes the whole measurement as
// JSON to --out (default quality-measures.json).
//
// --cases measures only the cases listed, comma-separated, each as
// `suite:id`, or `suite:id@op+op` to run only those operations
// (`import`, `subtract-box`, `push-faces`) after the read: the pull
// request check's short set (scripts/perf/pr-cases.txt).
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { cpus, homedir, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const out = opt('--out', 'quality-measures.json');
const repeat = Math.max(1, Number(opt('--repeat', '1')) || 1);
const caseMs = 1000 * (Number(process.env.CORPUS_CASE_SECONDS) || 1800);
const heapMb = Number(process.env.QUALITY_HEAP_MB) || 8192;
const cacheRoot = resolve(process.env.CORPUS_CACHE ?? join(homedir(), '.cache', 'kernel-corpus'));
const STEPS = [{ op: 'import' }, { op: 'subtract-box' }, { op: 'push-faces' }];
/** `suite id` → the operations to run (null: all), when --cases names the cases. */
const only = (() => {
    const list = opt('--cases', '');
    if (!list) return null;
    const m = new Map();
    for (const item of list.split(',').map((x) => x.trim()).filter(Boolean)) {
        const [where, ops] = item.split('@');
        const [suite, id] = where.split(':');
        m.set(`${suite} ${id}`, ops ? ops.split('+') : null);
    }
    return m;
})();
const wanted = (suite) => (e) => !only || only.has(`${suite} ${e.id}`);
const stepsOf = (suite, id) => {
    const ops = only?.get(`${suite} ${id}`);
    return ops ? STEPS.filter((s) => ops.includes(s.op)) : STEPS;
};

/** The suites measured: each a manifest path, the folder its files are in, and its cases. */
function suites() {
    const list = [];
    const nistManifest = join(ROOT, 'test-models/corpus/nist/manifest.json');
    const nist = JSON.parse(readFileSync(nistManifest, 'utf8'));
    const nistDir = join(cacheRoot, 'nist');
    const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
    const nistEntries = nist.entries.filter(wanted('nist'));
    const present = nistEntries.filter((e) => existsSync(join(nistDir, e.file)) && sha(join(nistDir, e.file)) === e.sha256);
    if (present.length < nistEntries.length) {
        throw new Error(`measure: ${nistEntries.length - present.length} NIST models are not in ${nistDir} as pinned; run node scripts/corpus/fetch.mjs nist first`);
    }
    // The NIST manifest's own steps, without the STL round trip (an export, not an edit).
    const nistTmp = join(mkdtempSync(join(tmpdir(), 'quality-')), 'manifest.json');
    writeFileSync(nistTmp, JSON.stringify({ ...nist, steps: STEPS, entries: nistEntries.map((e) => ({ ...e, steps: stepsOf('nist', e.id) })) }));
    list.push({ suite: 'nist', manifest: nistTmp, dir: nistDir, ids: nistEntries.map((e) => e.id) });

    const occtDir = join(ROOT, 'test-models/import/step/occt');
    const entries = readdirSync(occtDir).filter((f) => f.endsWith('.step')).sort()
        .map((file) => ({ id: file.replace(/\.step$/, ''), file }))
        .filter(wanted('occt-import'))
        .map((e) => ({ ...e, sha256: sha(join(occtDir, e.file)), steps: stepsOf('occt-import', e.id) }));
    const occtTmp = join(mkdtempSync(join(tmpdir(), 'quality-')), 'manifest.json');
    writeFileSync(occtTmp, JSON.stringify({ suite: 'occt-import', title: 'OpenCASCADE-written STEP files', steps: STEPS, entries }));
    list.push({ suite: 'occt-import', manifest: occtTmp, dir: occtDir, ids: entries.map((e) => e.id) });
    return list;
}

/** One case in a process of its own: its outcome line, or a timeout. */
function runOne(s, id) {
    return new Promise((done) => {
        const child = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, '--import', 'tsx', join(ROOT, 'scripts/corpus/worker.ts')], {
            cwd: ROOT,
            env: { ...process.env, TSX_TSCONFIG_PATH: join(ROOT, 'config/tsconfig.app.json'), CORPUS_SUITE_NAME: s.suite, CORPUS_MANIFEST: s.manifest, CORPUS_CACHE_DIR: s.dir },
            stdio: ['pipe', 'pipe', 'inherit'],
        });
        let result = null;
        const timer = setTimeout(() => { result = { id, timeout: true }; child.kill('SIGKILL'); }, caseMs);
        createInterface({ input: child.stdout }).on('line', (line) => {
            if (!line.startsWith('@@corpus ')) return;
            const msg = JSON.parse(line.slice(9));
            if (msg.ready) { child.stdin.write(`${id}\n`); child.stdin.end(); return; }
            result = msg;
        });
        child.on('exit', (code, signal) => { clearTimeout(timer); done(result ?? { id, died: `${signal ?? code}` }); });
    });
}

/** The value at fraction q of the sorted values, by the nearest-rank method. */
function nearestRank(sorted, q) {
    if (!sorted.length) return null;
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

const results = [];
for (const s of suites()) {
    for (const id of s.ids) {
        for (let r = 0; r < repeat; r++) {
            const o = await runOne(s, id);
            const statuses = Object.fromEntries(Object.entries(o.steps ?? {}).map(([k, v]) => [k, v.status]));
            results.push({ suite: s.suite, id, run: r, times: o.times ?? {}, peakRss: o.peakRss ?? null, ms: o.ms ?? null, statuses, ...(o.timeout ? { timeout: true } : {}), ...(o.died ? { died: o.died } : {}) });
            process.stderr.write(`${s.suite} ${id}: ${o.ms ?? '-'} ms, peak ${o.peakRss ? Math.round(o.peakRss / 2 ** 20) : '-'} MB${o.timeout ? ' (timeout)' : ''}${o.died ? ` (process ended: ${o.died})` : ''}\n`);
        }
    }
}

// Each operation's times, every model and run together.
const ops = {};
for (const r of results) for (const [op, ms] of Object.entries(r.times)) (ops[op] ??= []).push(ms);
const summary = {};
for (const [op, list] of Object.entries(ops)) {
    const sorted = [...list].sort((a, b) => a - b);
    summary[op] = { n: sorted.length, median: nearestRank(sorted, 0.5), p95: nearestRank(sorted, 0.95), max: sorted[sorted.length - 1] };
}
const rss = results.filter((r) => r.peakRss).map((r) => r.peakRss).sort((a, b) => a - b);
const worst = results.filter((r) => r.peakRss).sort((a, b) => b.peakRss - a.peakRss)[0];
const commit = (() => { try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return ''; } })();
const measurement = {
    commit,
    date: new Date().toISOString(),
    machine: { cpu: cpus()[0]?.model ?? '', cores: cpus().length, memoryGB: Math.round(totalmem() / 2 ** 30), node: process.version, platform: process.platform },
    repeat,
    models: { nist: results.filter((r) => r.suite === 'nist' && r.run === 0).length, 'occt-import': results.filter((r) => r.suite === 'occt-import' && r.run === 0).length },
    operations: summary,
    peakRss: { n: rss.length, median: nearestRank(rss, 0.5), p95: nearestRank(rss, 0.95), max: rss[rss.length - 1] ?? null, maxCase: worst ? `${worst.suite} ${worst.id}` : null },
    unfinished: results.filter((r) => r.timeout || r.died).map((r) => `${r.suite} ${r.id}`),
    results,
};
writeFileSync(out, `${JSON.stringify(measurement, null, 1)}\n`);
for (const [op, s] of Object.entries(summary)) console.log(`${op}: n ${s.n}, median ${s.median} ms, 95th percentile ${s.p95} ms, max ${s.max} ms`);
console.log(`peak memory: median ${Math.round(measurement.peakRss.median / 2 ** 20)} MB, max ${Math.round((measurement.peakRss.max ?? 0) / 2 ** 20)} MB (${measurement.peakRss.maxCase})`);
