/**
 * The verb fuzzer (`VerbFuzzer.ts`): random sequences of the public
 * verbs (the Booleans `unite` / `subtract` / `intersect` and rigid `move`,
 * `offset` push and pull and its `move` / `wall` / `inset` modes, `skin`,
 * `imprint`, `fold`, `revolve`, `sweep` along a path and `loft`, straight
 * and circular profiles) on solids drawn on a coarse grid, each step
 * checked (validator, volume bounds, every face it makes paper unless it
 * warned of the loss, refusals that change nothing, undo and redo byte
 * for byte).
 *
 *   - A fixed-seed property runs on every PR (`FUZZ_VERB_NUM_RUNS`, default
 *     8 sequences; `FUZZ_VERB_SEED` overrides the seed). It fails on the
 *     first failure whose class is not pinned in `knownVerbBugs.ts`.
 *   - `FUZZ_VERB_SOAK=<n>` (`npm run fuzz:verbs`, and `npm run fuzz:soak`)
 *     adds a sweep over `n` sequences that does not stop at the first
 *     failure: it reports every class it meets, each minimized to the
 *     fewest steps, and fails on any class not pinned.
 *   - `FUZZ_VERB_FRAMES=1` with the soak runs every Boolean again on its
 *     operands moved by a rigid motion and swapped (`frameChecks.ts`, as
 *     the hunt's `verbs/frame` target) and reports only the `frame`
 *     classes; other classes are the plain soak's and the hunt's.
 *   - `FUZZ_VERB_JUDGE=1` with the soak judges every Boolean a second way,
 *     by point membership and inclusion–exclusion (`secondJudge.ts`, as the
 *     hunt's `verbs/judge` target), and reports only the `judge` classes.
 *
 * A class found by the soak is pinned in `knownVerbBugs.ts` with its
 * minimal sequence, as an `it.fails` below, until its fix lands; then the
 * pin is deleted and the gate covers the class again. A pinned `paper`
 * class does not stop a sequence: it is counted and the steps go on.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { minimizeVerbSequence, runVerbSequence, type VerbFailure, type VerbStep } from './VerbFuzzer';
import { arbVerbSequence } from './arbVerbSequence';
import { KNOWN_VERB_BUGS } from './knownVerbBugs';

const NUM_RUNS = process.env.FUZZ_VERB_NUM_RUNS ? Math.max(1, Number.parseInt(process.env.FUZZ_VERB_NUM_RUNS, 10)) : 8;
const SEED = process.env.FUZZ_VERB_SEED ? Number.parseInt(process.env.FUZZ_VERB_SEED, 10) : 0xC0FFEE;
const SOAK_RUNS = process.env.FUZZ_VERB_SOAK ? Math.max(0, Number.parseInt(process.env.FUZZ_VERB_SOAK, 10)) : 0;
const OPTS = { undoRedo: true };
const FRAMES = process.env.FUZZ_VERB_FRAMES === '1';
const JUDGE = process.env.FUZZ_VERB_JUDGE === '1';
/** The one failure kind a checking soak reports, and the fuzzer name its log lines carry. */
const ONLY = FRAMES ? 'frame' : JUDGE ? 'judge' : null;

const known = (f: VerbFailure) => KNOWN_VERB_BUGS.some((b) => f.signature.startsWith(b.signature));

const describeFailure = (f: VerbFailure) =>
    `${f.signature}\n  step ${f.index}: ${JSON.stringify(f.step)}\n  ${f.messages.slice(0, 4).join('\n  ').slice(0, 800)}`;

beforeAll(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterAll(() => { _resetMeshPostconditionGate(); });

describe('verb fuzzer — Booleans, push and pull, revolve, sweep, loft', () => {
    it(`runs random verb sequences with no new failure class (numRuns=${NUM_RUNS})`, async () => {
        let tolerated = 0;
        await fc.assert(
            fc.asyncProperty(arbVerbSequence(8), async (steps) => {
                const { failure } = await runVerbSequence(steps, OPTS);
                if (!failure) return;
                if (known(failure)) { tolerated++; return; }
                throw new Error(`verb fuzz failure: ${describeFailure(failure)}`);
            }),
            { numRuns: NUM_RUNS, seed: SEED },
        );
        if (process.env.FUZZ_PRINT_TELEMETRY) console.log(`verb fuzz: ${NUM_RUNS} sequences, ${tolerated} known failures`);
    }, Math.max(120_000, NUM_RUNS * 20_000));

    it('a sequence of every verb runs clean', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'box', root: false, at: [0, 0, 0], size: [4, 4, 4], turn: 0, jitter: 0 },
            { op: 'box', root: false, at: [2, 2, 2], size: [4, 4, 4], turn: 0, jitter: 0 },
            { op: 'combine', kind: 'unite', a: 0, b: 0 },
            { op: 'cylinder', root: false, at: [1, 1, 0], radius: 2, height: 8, axis: 0, wedge: 0, jitter: 0 },
            { op: 'combine', kind: 'subtract', a: 0, b: 1 },
            { op: 'push', face: 0, steps: 1, reach: 0 },
            { op: 'revolve', inner: 1, width: 2, height: 2, degrees: 360 },
            { op: 'sweep', size: 1, path: [[2, 0, 0], [0, 2, 0]] },
            { op: 'loft', size: [2, 2, 2], top: [0, 0, 1], turn: 0 },
            { op: 'undo' },
        ], OPTS);
        expect(failure && describeFailure(failure)).toBeNull();
        for (const op of ['box', 'cylinder', 'combine', 'push', 'revolve', 'sweep', 'loft']) expect(outcomes.get(`${op}/ok`) ?? 0).toBeGreaterThan(0);
    }, 120_000);

    // The verbs the random sequences reach least often, each at least once.
    const EVERY_MESH_VERB: VerbStep[] = [
        // Two loose shells in the root that cross: the imprint draws where their faces meet; a skin joins two edges.
        { op: 'box', root: true, at: [0, 0, 10], size: [4, 4, 4], turn: 0, jitter: 0 },
        { op: 'box', root: true, at: [2, 1, 11], size: [4, 2, 2], turn: 0, jitter: 0 },
        { op: 'imprint', a: 2, b: 6 },
        { op: 'skin', a: 0, b: 5 },
        { op: 'box', root: false, at: [0, 0, 0], size: [4, 4, 4], turn: 0, jitter: 0 },
        { op: 'cylinder', root: false, at: [2, 2, 1], radius: 2, height: 6, axis: 0, wedge: 0, jitter: 0 },
        { op: 'combine', kind: 'subtract', a: 0, b: 0 },
        { op: 'move', solid: 1, turn: 1, by: [8, 0, 0], scale: false },
        { op: 'move', solid: 1, turn: 0, by: [0, 0, 0], scale: true },
        { op: 'mirror', solid: 0, axis: 3, by: [1, 0, 0], copy: false, gap: 0 },
        { op: 'mirror', solid: 1, axis: 0, by: [0, 0, 0], copy: true, gap: 1 },
        { op: 'offset', mode: 'move', face: 2, steps: 1, reach: 0 },
        { op: 'offset', mode: 'inset', face: 0, steps: 1, reach: 1 },
        { op: 'fold', size: [4, 2, 0], crease: 1, degrees: 90 },
        { op: 'revolve', inner: 1, width: 2, height: 2, degrees: 270, circle: true },
        { op: 'sweep', size: 1, path: [[2, 0, 0], [0, 2, 0]], circle: true },
        { op: 'loft', size: [2, 2, 2], top: [0, 0, 1], turn: 0, circle: true },
        { op: 'undo' },
    ];

    it('a sequence of the mesh, sheet and curved-profile verbs runs clean', async () => {
        const { failure, outcomes } = await runVerbSequence(EVERY_MESH_VERB, OPTS);
        expect(failure && describeFailure(failure)).toBeNull();
        if (process.env.FUZZ_PRINT_TELEMETRY) console.log([...outcomes].sort().map(([k, v]) => `  ${v}\t${k}`).join('\n'));
        for (const op of ['combine', 'move', 'mirror', 'offset', 'imprint', 'skin', 'fold', 'revolve', 'sweep', 'loft']) expect(outcomes.get(`${op}/ok`) ?? 0, op).toBeGreaterThan(0);
        expect(outcomes.get('move/not-rigid')).toBe(1);
    }, 120_000);
});

describe('verb fuzzer — fixed classes stay fixed', () => {
    // The last step draws out a sliver of the cylinder's top (a chord and a
    // rim arc shorter than the render deviation). Its normal was read off the chord alone, which wound it upside
    // down, so the pull sank into the solid and, at the solid's height, landed on the sliver under it (rule 36).
    it('a sliver between a chord and the rim pulls outward', async () => {
        const { failure } = await runVerbSequence([
            { op: 'cylinder', root: true, at: [5, 0, 6], radius: 5, height: 6, axis: 1, wedge: 1, jitter: 1 },
            { op: 'box', root: true, at: [1, 4, 4], size: [5, 4, 4], turn: 1, jitter: 0 },
            { op: 'revolve', inner: 0, width: 1, height: 2, degrees: 180 },
            { op: 'push', face: 186, steps: -5, reach: 1 },
            { op: 'push', face: 149, steps: 6, reach: 0 },
            { op: 'push', face: 361, steps: -3, reach: 3 },
            { op: 'push', face: 245, steps: 4, reach: 1 },
        ], OPTS);
        expect(failure && describeFailure(failure)).toBeNull();
    }, 120_000);

    // Soak seed 2, 2026-11-19: a cylinder (a 270° wedge) whose base lies on a wall of a box in the same mesh. Its
    // outline went through face detection, became a hole in the wall, and the wall was raised in its place
    // (`closeBottomFromNullFaceLoop` threw). The outline is now laid as loose wires, as a box's base is.
    it('a cylinder based on a wall of a solid beside it is its own shell', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'box', root: true, at: [3, 4, 1], size: [6, 2, 6], turn: 3, jitter: 0 },
            { op: 'push', face: 475, steps: -1, reach: 0 },
            { op: 'cylinder', root: true, at: [6, 5, 5], radius: 1, height: 2, axis: 2, wedge: 3, jitter: 1 },
        ], OPTS);
        expect(failure && describeFailure(failure)).toBeNull();
        expect(outcomes.get('cylinder/ok')).toBe(1);
    }, 120_000);

    // Soak seeds 2 and 3, 2026-11-19: a push beside a face a self-crossing sweep left with no area threw
    // `DegenerateFaceNormal` (isSubRegionFace) out of the verb; it is the typed refusal `degenerate-face`.
    // Since the sweep along a run too short to miter is built in pieces (#1766), it leaves no face with no
    // area: the sweep is whole, and the push beside it runs without a throw.
    it('a push beside what a self-crossing sweep left runs, typed', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'cylinder', root: false, at: [1, 5, 2], radius: 4, height: 4, axis: 1, wedge: 2, jitter: 3 },
            { op: 'sweep', size: 1, path: [[-3, -3, -1], [2, 2, 1], [-3, -1, -1]] },
            { op: 'push', face: 200, steps: -5, reach: 3 },
        ], OPTS);
        expect(failure && describeFailure(failure)).toBeNull();
        expect(outcomes.get('sweep/ok')).toBe(1);
        expect(outcomes.get('push/degenerate-face')).toBeUndefined();
    }, 120_000);

    // Soak seed 4, 2026-11-29: a solid cut by a cylinder's wedge, then intersected with that wedge. The two only
    // touch, and the exact engine found nothing kept; the BSP engine was asked anyway, and its soup of the faces
    // the two share did not close (`numerical-failure`). The exact engine's empty result now stands.
    it('a cut intersected with the solid that cut it is empty', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'box', root: true, at: [2, 2, 0], size: [1, 2, 6], turn: 1, jitter: 3 },
            { op: 'cylinder', root: false, at: [0, 4, 0], radius: 6, height: 4, axis: 1, wedge: 3, jitter: 1 },
            { op: 'combine', kind: 'subtract', a: 41, b: 19 },
            { op: 'combine', kind: 'intersect', a: 59, b: 0 },
        ], OPTS);
        expect(failure && describeFailure(failure)).toBeNull();
        expect(outcomes.get('combine/empty-result')).toBe(1);
    }, 120_000);

    // Soak seed 5, 2026-11-30 (and the headless property at seed 6): two boxes in one place, then a skin from an
    // edge of one onto an edge of the other. The new use of the edge would overlap a face already on it
    // (`EdgeUseRejection`); since the verbs' refusal codes were typed its kernel tag came back as `threw`.
    // Skin reports it as `cannot-build`, as it does a pair `loftBetweenEdges` returns `null` for.
    it('a skin whose new edge use would overlap a face is refused, typed', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'box', root: false, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
            { op: 'box', root: false, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
            { op: 'skin', a: 10, b: 409 },
        ], OPTS);
        expect(failure && describeFailure(failure)).toBeNull();
        expect(outcomes.get('skin/cannot-build')).toBe(1);
    }, 120_000);
});

describe.runIf(KNOWN_VERB_BUGS.length > 0)('verb fuzzer — known bugs (each fails until its fix lands)', () => {
    for (const bug of KNOWN_VERB_BUGS) {
        it.fails(`${bug.signature} (${bug.note})`, async () => {
            // A pinned paper loss goes on by default (`knownPaper`): here it must stop the sequence.
            const { failure } = await runVerbSequence(bug.steps, { ...OPTS, knownPaper: () => false });
            // Fails while the bug is alive: the pinned sequence still shows its class.
            expect(failure?.signature.startsWith(bug.signature) ?? false).toBe(false);
        }, 120_000);
    }
});

describe.runIf(SOAK_RUNS > 0)('verb fuzzer — soak', () => {
    const SOAK_OPTS = FRAMES ? { frames: true } : JUDGE ? { judge: true } : OPTS;
    it(`reports every ${ONLY ? `${ONLY} ` : ''}failure class over ${SOAK_RUNS} sequences`, async () => {
        const seqs = fc.sample(arbVerbSequence(10), { numRuns: SOAK_RUNS, seed: SEED });
        const classes = new Map<string, { count: number; first: VerbFailure; steps: typeof seqs[number] }>();
        const outcomes = new Map<string, number>();
        // The BSP engine's answers, as the corpus report counts them (scripts/corpus/bspCount.mjs).
        const bsp = { calls: 0, cases: 0, alone: 0, fallback: 0, codes: new Map<string, number>() };
        for (const steps of seqs) {
            const r = await runVerbSequence(steps, SOAK_OPTS);
            for (const [k, v] of r.outcomes) outcomes.set(k, (outcomes.get(k) ?? 0) + v);
            const fallback = Object.values(r.bsp.fallback).reduce((a, n) => a + n, 0);
            if (r.bsp.alone + fallback > 0) bsp.cases++;
            bsp.alone += r.bsp.alone;
            bsp.fallback += fallback;
            bsp.calls += r.bsp.alone + fallback;
            for (const [code, n] of Object.entries(r.bsp.fallback)) bsp.codes.set(code, (bsp.codes.get(code) ?? 0) + n);
            if (!r.failure || (ONLY && r.failure.kind !== ONLY)) continue;
            const c = classes.get(r.failure.signature);
            if (c) c.count++;
            else classes.set(r.failure.signature, { count: 1, first: r.failure, steps });
        }
        const fresh: string[] = [];
        for (const [sig, c] of classes) {
            if (known(c.first)) continue;
            const minimal = await minimizeVerbSequence(c.steps, sig, SOAK_OPTS);
            fresh.push(`${c.count}× ${describeFailure(c.first)}\n  minimal: ${JSON.stringify(minimal)}`);
            // One line a class, for tools that read the log.
            console.log(`FUZZ_CLASS ${JSON.stringify({ fuzzer: ONLY ? `verbs/${ONLY}` : 'verbs', seed: SEED, signature: sig, kind: c.first.kind, count: c.count, steps: minimal })}`);
        }
        if (process.env.FUZZ_PRINT_TELEMETRY) {
            // One line for the nightly count of BSP answers, as the corpus report prints it.
            const suite = ONLY ? `verbs/${ONLY}` : 'verbs';
            const sha = process.env.GITHUB_SHA ?? null;
            const codes = Object.fromEntries([...bsp.codes].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)));
            const counts = { calls: bsp.calls, cases: bsp.cases, alone: bsp.alone, fallback: bsp.fallback };
            console.log(`bsp-count ${JSON.stringify({ source: 'fuzz', suite, sha, ...counts, codes })}`);
            console.log(`bsp-count-total ${JSON.stringify({ source: 'fuzz', sha, suites: 1, ...counts })}`);
            console.log(`verb soak: ${SOAK_RUNS} sequences, ${classes.size} failure classes`);
            for (const [sig, c] of classes) console.log(`  ${c.count}\t${sig}`);
            console.log([...outcomes].sort().map(([k, v]) => `  ${v}\t${k}`).join('\n'));
        }
        expect(fresh, fresh.join('\n\n')).toEqual([]);
    }, 6 * 3_600_000);
});
