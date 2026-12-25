/**
 * The fuzz hunt (plan item 2; `README.md` beside this file). Skipped in
 * `npm test`: it runs only when `FUZZ_HUNT_OUT` names an output file, as
 * the hunt workflow's shards do (`.github/workflows/fuzz-hunt.yml`).
 *
 * Unlike the nightly soak (the launch gate, `../fuzz.test.ts` through
 * `fuzz-nightly.yml`), which stops each property at its first failure,
 * the hunt runs every case it draws and keeps every failure, sorted into
 * root-cause buckets (`signature.ts`). It draws batches from each target
 * in turn, a new seed per batch (more than one batch for a target
 * faster than its slice), until 80% of its time is spent, then
 * shrinks one case per bucket (`shrink.ts`) with the rest.
 *
 * Environment:
 *   FUZZ_HUNT_OUT           output JSON file (required to run)
 *   FUZZ_HUNT_SEED          base seed (the workflow passes its run number)
 *   FUZZ_HUNT_SHARD         this shard's index, from 0
 *   FUZZ_HUNT_SHARDS        shard count
 *   FUZZ_HUNT_MINUTES       wall-clock budget (default 10)
 *   FUZZ_HUNT_BATCH         cases per batch (default 100)
 *   FUZZ_HUNT_BATCH_SECONDS  a batch ends early past this (default 180), so a
 *                           slow target (seconds a case) does not starve the rest
 *   FUZZ_HUNT_SLICE_SECONDS  each target's least time in a round (default 5): a
 *                           target whose batch ends sooner draws more batches,
 *                           so fast kernel targets are not held to the slow
 *                           verb targets' case count
 *   FUZZ_HUNT_TARGETS       comma-separated target names (default: all)
 *   FUZZ_HUNT_SHRINK_SECONDS  cap per bucket on shrinking (default 120)
 *   FUZZ_HUNT_GENERATOR     the generators' version (the workflow passes the
 *                           git tree hash of tests/core/tests/fuzz)
 *
 * The output is rewritten after every batch, and the case being run is
 * written beside it (`<out>.inflight.json`) before it runs, so a shard
 * the job timeout kills still reports what it found and which case hung.
 */
import { describe, it } from 'vitest';
import { createHash } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import * as fc from 'fast-check';
import { HUNT_TARGETS } from './targets';
import { bucketId, bucketKey, geometryTags, type BucketKey } from './signature';
import { shrinkCase } from './shrink';
import type { HuntFailure, HuntSeverity, HuntTarget } from './HuntTarget';

const OUT = process.env.FUZZ_HUNT_OUT;
const num = (name: string, fallback: number) => {
    const v = Number(process.env[name]);
    return Number.isFinite(v) && process.env[name] !== '' && process.env[name] !== undefined ? v : fallback;
};

interface Example {
    target: string;
    seed: number;
    index: number;
    case: unknown;
    size: number;
}

interface Bucket {
    id: string;
    key: BucketKey;
    severity: HuntSeverity;
    count: number;
    targets: Record<string, number>;
    tags: string[];
    errors: string[];
    stack?: string;
    /** The first example drawn, and the smallest (by JSON length). */
    first: Example;
    smallest: Example;
    shrunk?: {
        target: string;
        case: unknown;
        runs: number;
        dropped: number;
        simplified: number;
        outOfBudget: boolean;
        errors: string[];
        step: number;
    };
}

const SEVERITY_ORDER: HuntSeverity[] = ['wrong-result', 'invalid', 'crash', 'refusal'];

/** A 32-bit seed from the parts, spread so neighboring batches share nothing. */
function batchSeed(...parts: (string | number)[]): number {
    return createHash('sha1').update(parts.join('/')).digest().readUInt32LE(0) & 0x7fffffff;
}

function writeAtomic(path: string, data: unknown): void {
    writeFileSync(`${path}.tmp`, JSON.stringify(data, null, 1));
    renameSync(`${path}.tmp`, path);
}

function headCommit(): string {
    try {
        return process.env.GITHUB_SHA ?? execSync('git rev-parse HEAD', { encoding: 'utf-8' }).trim();
    } catch {
        return 'unknown';
    }
}

describe.runIf(OUT)('fuzz hunt', () => {
    it('hunts every registered target and buckets every failure', async () => {
        const out = OUT!;
        const inflightPath = `${out}.inflight.json`;
        const baseSeed = num('FUZZ_HUNT_SEED', 1);
        const shard = num('FUZZ_HUNT_SHARD', 0);
        const shards = num('FUZZ_HUNT_SHARDS', 1);
        const budgetMs = num('FUZZ_HUNT_MINUTES', 10) * 60_000;
        const batch = Math.max(1, num('FUZZ_HUNT_BATCH', 100));
        const batchMs = num('FUZZ_HUNT_BATCH_SECONDS', 180) * 1000;
        const shrinkCapMs = num('FUZZ_HUNT_SHRINK_SECONDS', 120) * 1000;
        const sliceMs = num('FUZZ_HUNT_SLICE_SECONDS', 5) * 1000;
        const only = (process.env.FUZZ_HUNT_TARGETS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
        const targets = only.length ? HUNT_TARGETS.filter((t) => only.includes(t.name)) : HUNT_TARGETS;
        if (targets.length === 0) throw new Error(`fuzz hunt: FUZZ_HUNT_TARGETS matched no target (${only.join(', ')})`);

        const started = Date.now();
        const huntUntil = started + budgetMs * 0.8;
        const buckets = new Map<string, Bucket>();
        const stats: Record<string, { cases: number; failing: number; batches: number; ms: number; slowestMs: number; harnessErrors: number }> = {};
        const meta = { commit: headCommit(), generator: process.env.FUZZ_HUNT_GENERATOR ?? 'local', baseSeed, shard, shards, budgetMs, batch, startedAt: new Date(started).toISOString() };
        // Every failing case by where it was drawn, so two runs on one seed
        // can be compared case by case (a case rebuilds from its target,
        // seed and index).
        const finds: Array<{ bucket: string; target: string; seed: number; index: number }> = [];
        const save = (phase: string) => writeAtomic(out, {
            meta: { ...meta, phase, elapsedMs: Date.now() - started },
            stats,
            buckets: [...buckets.values()],
            finds,
        });

        for (const t of targets) {
            await t.setup?.();
            stats[t.name] = { cases: 0, failing: 0, batches: 0, ms: 0, slowestMs: 0, harnessErrors: 0 };
        }

        const record = (t: HuntTarget, seed: number, index: number, c: unknown, f: HuntFailure) => {
            const key = bucketKey(f);
            const id = bucketId(key);
            const size = JSON.stringify(c).length;
            const example: Example = { target: t.name, seed, index, case: c, size };
            finds.push({ bucket: id, target: t.name, seed, index });
            const b = buckets.get(id);
            if (!b) {
                buckets.set(id, {
                    id, key, severity: f.severity, count: 1, targets: { [t.name]: 1 },
                    tags: geometryTags(c, f), errors: f.errors.slice(0, 5),
                    stack: f.stack?.split('\n').slice(0, 16).join('\n'),
                    first: example, smallest: example,
                });
                return;
            }
            b.count++;
            b.targets[t.name] = (b.targets[t.name] ?? 0) + 1;
            for (const tag of geometryTags(c, f)) if (!b.tags.includes(tag)) b.tags.push(tag);
            if (SEVERITY_ORDER.indexOf(f.severity) < SEVERITY_ORDER.indexOf(b.severity)) b.severity = f.severity;
            if (size < b.smallest.size) b.smallest = example;
        };

        // Hunt: batches from each target in turn, a new seed per batch. A
        // target keeps drawing batches until it has had its slice of the
        // round: one batch of a verb target takes minutes, one of a kernel
        // target a fraction of a second, and equal case counts left the
        // kernel targets under 1% of the hunt's time.
        for (let round = 0; Date.now() < huntUntil; round++) {
            for (const t of targets) {
                const sliceUntil = Date.now() + sliceMs;
                for (let sub = 0; sub === 0 || Date.now() < sliceUntil; sub++) {
                    if (Date.now() >= huntUntil) break;
                    // The first batch keeps the seed it had before slices, so old
                    // runs' cases rebuild the same way.
                    const seed = sub === 0 ? batchSeed(baseSeed, shard, round, t.name) : batchSeed(baseSeed, shard, round, t.name, sub);
                    const cases = fc.sample(t.arbitrary(), { seed, numRuns: batch });
                    const s = stats[t.name];
                    s.batches++;
                    const batchUntil = Date.now() + batchMs;
                    for (let index = 0; index < cases.length; index++) {
                        const c = cases[index];
                        writeFileSync(inflightPath, JSON.stringify({ target: t.name, seed, index, case: c, startedAt: new Date().toISOString() }));
                        const t0 = Date.now();
                        let f: HuntFailure | null;
                        try {
                            f = await t.run(c);
                        } catch (err) {
                            // A target must return its findings; a throw is a harness
                            // fault, but it is still kept, as its own bucket.
                            s.harnessErrors++;
                            f = {
                                kind: 'harness-threw', step: -1, op: t.name,
                                errors: [err instanceof Error ? err.message : String(err)],
                                stack: err instanceof Error ? err.stack : undefined, severity: 'crash',
                            };
                        }
                        const ms = Date.now() - t0;
                        s.cases++;
                        s.ms += ms;
                        s.slowestMs = Math.max(s.slowestMs, ms);
                        if (f) {
                            s.failing++;
                            record(t, seed, index, c, f);
                        }
                        if (Date.now() >= huntUntil || Date.now() >= batchUntil) break;
                    }
                    save('hunting');
                }
            }
        }
        rmSync(inflightPath, { force: true });

        // Shrink one case per bucket, worst first, in the time left.
        const order = [...buckets.values()].sort((a, b) =>
            SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || b.count - a.count);
        for (let i = 0; i < order.length; i++) {
            const b = order[i];
            const left = started + budgetMs - Date.now();
            if (left <= 0) break;
            const t = targets.find((x) => x.name === b.smallest.target)!;
            const share = Math.min(shrinkCapMs, left / (order.length - i));
            let last: HuntFailure | null = null;
            const sameBucket = async (c: unknown) => {
                const f = await t.run(c);
                if (f && bucketId(bucketKey(f)) === b.id) {
                    last = f;
                    return true;
                }
                return false;
            };
            const r = await shrinkCase(b.smallest.case, sameBucket, { budgetMs: share });
            // Re-run the result for the messages it ends with.
            last = null;
            await sameBucket(r.case);
            const end = last as HuntFailure | null;
            if (!end) (b as Bucket & { flaky?: boolean }).flaky = true;
            if (end) {
                b.shrunk = {
                    target: t.name, case: r.case, runs: r.runs, dropped: r.dropped, simplified: r.simplified,
                    outOfBudget: r.outOfBudget, errors: end.errors.slice(0, 5), step: end.step,
                };
            }
            save('shrinking');
        }
        save('done');
    }, 24 * 3600 * 1000);
});
