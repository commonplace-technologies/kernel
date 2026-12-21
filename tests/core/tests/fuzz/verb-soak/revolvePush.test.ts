/**
 * Push, pull and the Offset modes on the faces next to a revolve's: its
 * caps, the end faces of a part turn, the turned walls, and the faces of
 * solids beside it in the same mesh (launch scope: the revolve-adjacent
 * push fuzz pin). The general verb fuzzer reaches these faces rarely (one
 * step in 30 is a revolve, and a push picks any face in the document);
 * here every sequence starts with a revolve and most pushes pick among
 * them (`near`). Same checks as `verbSoak.test.ts`, and the same pins
 * (`knownVerbBugs.ts`) are tolerated.
 *
 * `FUZZ_REVOLVE_PUSH_NUM_RUNS` / `_SEED` scale the PR property;
 * `FUZZ_REVOLVE_PUSH_SOAK=n` runs the soak (`npm run fuzz:revolve-push`).
 */
import * as fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { arbRevolvePushSequence } from './arbVerbSequence';
import { minimizeVerbSequence, runVerbSequence, type VerbFailure } from './VerbFuzzer';
import { KNOWN_VERB_BUGS } from './knownVerbBugs';

const int = (v: string | undefined, d: number) => (v ? Number.parseInt(v, 10) : d);
const NUM_RUNS = Math.max(1, int(process.env.FUZZ_REVOLVE_PUSH_NUM_RUNS, 8));
const SEED = int(process.env.FUZZ_REVOLVE_PUSH_SEED, 0x5E7015);
const SOAK_RUNS = Math.max(0, int(process.env.FUZZ_REVOLVE_PUSH_SOAK, 0));
const OPTS = { undoRedo: true };

const known = (f: VerbFailure) => KNOWN_VERB_BUGS.some((b) => f.signature.startsWith(b.signature));
const describeFailure = (f: VerbFailure) =>
    `${f.signature}\n  step ${f.index}: ${JSON.stringify(f.step)}\n  ${f.messages.slice(0, 4).join('\n  ').slice(0, 800)}`;

beforeAll(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterAll(() => { _resetMeshPostconditionGate(); });

describe('verb fuzzer — push next to revolved faces', () => {
    it(`runs revolve-adjacent push sequences with no new failure class (numRuns=${NUM_RUNS})`, async () => {
        let pushes = 0;
        await fc.assert(
            fc.asyncProperty(arbRevolvePushSequence(), async (steps) => {
                const { failure, outcomes } = await runVerbSequence(steps, OPTS);
                for (const [k, v] of outcomes) if (/^(push|offset)\/ok$/.test(k)) pushes += v;
                if (!failure || known(failure)) return;
                throw new Error(`revolve-adjacent push failure: ${describeFailure(failure)}`);
            }),
            { numRuns: NUM_RUNS, seed: SEED },
        );
        // The property is vacuous if no push next to a revolve commits.
        expect(pushes).toBeGreaterThan(0);
    }, Math.max(120_000, NUM_RUNS * 20_000));
});

describe('verb fuzzer — revolve-adjacent fixed classes stay fixed', () => {
    // Weekly soak seed 3, 2026-11-28: undoing a revolve leaves the
    // profile it turned, a face that bounds no solid. A push into it lays a
    // slab behind it (here 1 × 3 × 3), which the check read as a push that
    // gained volume. The check now bounds a free face's push by its slab.
    it('a push on the profile left after its revolve is undone lays a slab', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'revolve', inner: 0, width: 2, height: 6, degrees: 360, circle: false, root: true, at: [2, 4] },
            { op: 'undo' },
            { op: 'push', face: 353, steps: -6, reach: 0 },
        ], OPTS);
        expect(failure && describeFailure(failure)).toBeNull();
        expect(outcomes.get('push/ok')).toBe(1);
    }, 120_000);

    // Same soak: a circle revolved touching its axis held a copy of the
    // touching point per station, joined by edges of no length. A push on
    // it welded them to one point the solid touches itself at, and the
    // Boolean refused (`offset.composer-failed`, three times in 120). The
    // revolve now refuses the profile, typed (`corner-touches-axis`).
    it('a circle revolved touching its axis is refused, so no push meets the pinch', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'revolve', inner: 0, width: 3, height: 3, degrees: 360, circle: true, root: true, at: [2, 2] },
            { op: 'push', face: 9, steps: -3, reach: 1, near: true },
        ], OPTS);
        expect(failure && describeFailure(failure)).toBeNull();
        expect(outcomes.get('revolve/corner-touches-axis')).toBe(1);
        expect(outcomes.get('push/offset.composer-failed')).toBeUndefined();
    }, 120_000);

    // Soak seed 5, 2026-11-30: the second revolve's rectangle runs off the
    // annulus the first left on the ground, along a line already drawn into
    // it. The non-manifold policy refused the edge (ADR-034), and the draw
    // verb came back as `threw`; it declared `non-manifold`, and since the
    // drawing fixes of 2026-12-05 the revolve refuses the profile first, as
    // one that shares edges with the model (`profile-shares-edges`).
    it('a profile drawn off a face along a slit is refused, typed', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'revolve', inner: 1, width: 5, height: 3, degrees: 360, circle: false, root: true, at: [6, 3] },
            { op: 'revolve', inner: 3, width: 2, height: 2, degrees: 270, circle: false, root: true, at: [1, 3] },
        ], OPTS);
        expect(failure && describeFailure(failure)).toBeNull();
        expect(outcomes.get('revolve/profile-shares-edges')).toBe(1);
    }, 120_000);

    // Nightly soak seed 6, 2026-11-30: a circle drawn in the plane of a half
    // ring's end cap, across the cap's edge, met the edge at two points of
    // the ring's inner wall. The arc outside the cap was threaded into that
    // wall (it held both ends), leaving the wall a corner 0.75 off its
    // surface, and the postcondition refused the draw. A curved face with an
    // end of the arc off its surface is no host for it now; the revolve
    // refuses the profile, typed.
    it('a circle drawn across a ring cap\'s edge does not split the wall below', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'revolve', inner: 2, width: 5, height: 5, degrees: 180, circle: false, root: true, at: [4, 3] },
            { op: 'revolve', inner: 3, width: 5, height: 2, degrees: 360, circle: true, root: true, at: [0, 3] },
        ], OPTS);
        expect(failure && describeFailure(failure)).toBeNull();
        expect(outcomes.get('revolve/postcondition-refused')).toBeUndefined();
        expect(outcomes.get('revolve/profile-shares-edges')).toBe(1);
    }, 120_000);
});

describe.runIf(SOAK_RUNS > 0)('verb fuzzer — revolve-adjacent push soak', () => {
    it(`reports every failure class over ${SOAK_RUNS} sequences`, async () => {
        const seqs = fc.sample(arbRevolvePushSequence(), { numRuns: SOAK_RUNS, seed: SEED });
        const classes = new Map<string, { count: number; first: VerbFailure; steps: typeof seqs[number] }>();
        const outcomes = new Map<string, number>();
        for (const steps of seqs) {
            const r = await runVerbSequence(steps, OPTS);
            for (const [k, v] of r.outcomes) outcomes.set(k, (outcomes.get(k) ?? 0) + v);
            if (!r.failure) continue;
            const c = classes.get(r.failure.signature);
            if (c) c.count++;
            else classes.set(r.failure.signature, { count: 1, first: r.failure, steps });
        }
        const fresh: string[] = [];
        for (const [sig, c] of classes) {
            if (known(c.first)) continue;
            const minimal = await minimizeVerbSequence(c.steps, sig, OPTS);
            fresh.push(`${c.count}× ${describeFailure(c.first)}\n  minimal: ${JSON.stringify(minimal)}`);
            console.log(`FUZZ_CLASS ${JSON.stringify({ fuzzer: 'revolve-push', seed: SEED, signature: sig, kind: c.first.kind, count: c.count, steps: minimal })}`);
        }
        if (process.env.FUZZ_PRINT_TELEMETRY) {
            console.log(`revolve-adjacent push soak: ${SOAK_RUNS} sequences (seed ${SEED}), ${classes.size} failure classes`);
            for (const [sig, c] of classes) console.log(`  ${c.count}\t${sig}`);
            console.log([...outcomes].sort().map(([k, v]) => `  ${v}\t${k}`).join('\n'));
        }
        expect(fresh, fresh.join('\n\n')).toEqual([]);
    }, 6 * 3_600_000);
});
