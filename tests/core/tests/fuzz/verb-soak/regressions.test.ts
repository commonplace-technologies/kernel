/**
 * Failure classes the verb soaks found from November to December 2026,
 * kept as the soak's own minimal sequences so they stay fixed. Each also
 * has a kernel regression of its own beside the code it fixed; these hold
 * the soak's checks (validator, volume bounds, paper, undo and redo) to
 * the whole sequence. A sequence whose class needed a scene Boolean (a
 * Boolean that places its result in a new Context) is not here: the
 * public verbs work in one mesh.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { developabilityCertificate, isPaperCertificate } from '../../../../../packages/kernel/src/core/analysis/DevelopabilityCertificate';
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { chordGap, runVerbSequence, type VerbFailure, type VerbStep } from './VerbFuzzer';

const OPTS = { undoRedo: true };
const describeFailure = (f: VerbFailure | null) => f && `${f.signature} ${f.messages[0]}`;

beforeAll(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterAll(() => { _resetMeshPostconditionGate(); });

describe('verb soak finds, November 2026', () => {
    // 2026-11-25: a 0.5-wide wall face inset by 0.25, half its width,
    // collapsed the inner face to a segment, which the validator's
    // zero-area rule refused after the inset was built. It refused up
    // front as too far, and now builds the frame alone
    // (`verbs/offsetVerb.frameClose.test.ts`).
    it('a frame inset to a face\'s half-width builds the frame alone, not an invalid result', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'box', root: false, at: [5, 6, 2], size: [2, 3, 2], turn: 3, jitter: 4 },
            { op: 'push', face: 140, steps: 1, reach: 2 },
            { op: 'push', face: 492, steps: -5, reach: 2 },
            { op: 'offset', mode: 'inset', face: 277, steps: 1, reach: 1 },
        ], OPTS);
        expect(describeFailure(failure)).toBeNull();
        expect(outcomes.get('offset/ok')).toBe(1);
    }, 120_000);

    // Soak run 3, 2026-11-28: a circle swept round a corner sharper than its
    // radius allows on the segment before it. One wall pinches where the
    // miter reaches back past the segment's start, and the tessellator wound
    // that wall inside out (`half-edge/Sweep.pinchedMiter.test.ts`).
    it('a circle swept round a corner that pinches a wall of the short segment before it', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'sweep', size: 2, path: [[-1, 0, 0], [2, -1, 2], [0, -3, -1]], circle: true },
        ], OPTS);
        expect(describeFailure(failure)).toBeNull();
        expect(outcomes.get('sweep/ok')).toBe(1);
    }, 120_000);

    // Nightly soak, 2026-11-30: a box whose vertical edge touches a
    // cylinder's wall, intersected with it, then united back with the
    // cylinder. The cut through the touching point made no vertex there
    // (`ImprintTouchSplit.ts`), and the BSP fallback left the wall faceted.
    it('the box ∩ cylinder, united back into the cylinder, loses nothing', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'box', root: false, at: [0, 0, 2], size: [2, 3, 2], turn: 1, jitter: 3 },
            { op: 'cylinder', root: false, at: [0, 3, 3], radius: 3, height: 2, axis: 2, wedge: 0, jitter: 3 },
            { op: 'push', face: 458, steps: 6, reach: 2 },
            { op: 'combine', kind: 'intersect', a: 34, b: 40 },
            { op: 'combine', kind: 'unite', a: 47, b: 26 },
        ], OPTS);
        expect(describeFailure(failure)).toBeNull();
        expect(outcomes.get('combine/ok')).toBe(2);
    }, 120_000);

    it('a soup gap that finer chords do not close is still a disagreement', () => {
        // Seed 8's sliver: the soup at sags 1e-5 and 1e-6 of each radius.
        expect(chordGap(3.1753915e-7, 3.1388822e-7, 3.1714991e-7)).toBe('agrees');
        // A surface whose soup converges elsewhere: the gap stays.
        expect(chordGap(3.1753915e-7, 3.1388822e-7, 3.1390000e-7)).toBe('diverges');
        // Halved but still outside the measure's tolerance: look finer again.
        expect(chordGap(1, 0.98, 0.99)).toBe('closing');
    });
});

describe('verb soak finds, 2–7 December 2026', () => {
    // Seed 7: a square swept round a right-angled corner as far past it as
    // the square is half wide. The faceted sweep's last strip left two of
    // the square's corners in the end's plane, and a wall folded flat onto
    // the end cap. It was refused, typed; since a run too short to miter is
    // built in pieces (#1766), it is built whole.
    it('a sweep whose profile stalls round a tight corner is built whole', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'sweep', size: 2, path: [[-2, 0, 1], [0, -1, 0]], circle: false },
        ], OPTS);
        expect(describeFailure(failure)).toBeNull();
        expect(outcomes.get('sweep/ok')).toBe(1);
    }, 120_000);

    // Seed 7: a push on one strip of a faceted sweep moved the corners of
    // the strips beside it, and three of them twisted off paper. The push
    // now carves the face instead, and every face stays paper.
    it('a push beside a sweep\'s strips keeps them paper', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'sweep', size: 3, path: [[-2, -1, -2], [-1, -1, -2]], circle: false },
            { op: 'push', face: 472, steps: -6, reach: 2 },
        ], OPTS);
        expect(describeFailure(failure)).toBeNull();
        expect(outcomes.get('push/ok')).toBe(1);
    }, 120_000);

    // Seed 8 (V5): a sweep through a box's walls leaves a stub of the sweep
    // standing out of each hole, one closed shell with the box. Walked by
    // outer loops only, each stub read as a solid of its own, and a unite
    // was handed an open stub. The fuzzer's shells follow every loop.
    it('a stub of a sweep standing out of a box wall is not a solid of its own', async () => {
        const { failure } = await runVerbSequence([
            { op: 'box', root: true, at: [5, 2, 2], size: [2, 5, 6], turn: 1, jitter: 2 },
            { op: 'box', root: true, at: [5, 3, 4], size: [2, 5, 2], turn: 2, jitter: 3 },
            { op: 'push', face: 108, steps: 2, reach: 0 },
            { op: 'sweep', size: 2, path: [[2, -3, 3], [-1, 2, 2], [3, -1, -1]], circle: false },
            { op: 'combine', kind: 'unite', a: 61, b: 31 },
        ], OPTS);
        expect(describeFailure(failure)).toBeNull();
    }, 120_000);

    // Seed 9: a loft's twisted side carried a notch the subtract cut; the
    // pull of the loft's top moved the side's corners, and its surface
    // moved out from under the notch. The pull now grows a segment on the
    // top instead.
    it('a pull beside a twisted side with a notch in it leaves the notch on the side', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'cylinder', root: true, at: [0, 6, 2], radius: 2, height: 6, axis: 1, wedge: 0, jitter: 4 },
            { op: 'loft', size: [2, 6, 6], top: [-1, 0, 2], turn: 2, circle: false },
            { op: 'combine', kind: 'subtract', a: 21, b: 30 },
            { op: 'push', face: 4, steps: 1, reach: 2 },
        ], OPTS);
        expect(describeFailure(failure)).toBeNull();
        expect(outcomes.get('push/ok')).toBe(1);
    }, 120_000);

    // Revolve-push seed 8: a push whose first try was rolled back inside
    // the edit left the replaced edges counted in the kept index cell
    // size, which then disagreed with a load's.
    it('a push after a rolled-back try keeps the index cell size a load gives', async () => {
        const { failure } = await runVerbSequence([
            { op: 'revolve', inner: 2, width: 3, height: 3, degrees: 90, circle: true, root: true, at: [0, 1] },
            { op: 'push', face: 75, steps: 4, reach: 3, near: true },
            { op: 'push', face: 216, steps: 4, reach: 3, near: true },
            { op: 'push', face: 315, steps: 2, reach: 2, near: true },
        ], OPTS);
        expect(describeFailure(failure)).toBeNull();
    }, 120_000);

    // Revolve-push seed 13: a push on a faceted revolve's end, one unit in,
    // slid the end's inner corner past the far end of the last segment's
    // inner arc, and the flat faces on it folded over themselves. The push
    // now carves instead.
    it('a push on a revolve\'s end past its last inner arc carves', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'revolve', inner: 3, width: 5, height: 5, degrees: 90, circle: false, root: true, at: [6, 3] },
            { op: 'push', face: 96, steps: -2, reach: 0, near: true },
        ], OPTS);
        expect(describeFailure(failure)).toBeNull();
        expect(outcomes.get('push/ok')).toBe(1);
    }, 120_000);
});

/** Run `steps`; the faces that are not paper after the last, as `<kind> <certificate>`. */
async function notPaperAfter(steps: VerbStep[]): Promise<string[]> {
    let last: ReadonlyMap<string, HalfEdgeMesh> | null = null;
    const { failure, outcomes } = await runVerbSequence(steps, {
        afterStep: (meshes, i) => { if (i === steps.length - 1) last = meshes; },
    });
    expect(describeFailure(failure)).toBeNull();
    expect(outcomes.get(`${steps[steps.length - 1].op}/ok`)).toBeGreaterThan(0);
    const out: string[] = [];
    for (const mesh of (last as ReadonlyMap<string, HalfEdgeMesh> | null)?.values() ?? []) {
        for (const f of mesh.faces.values()) {
            const c = developabilityCertificate(mesh, f);
            if (!isPaperCertificate(c)) out.push(`${f.surface.kind} ${c}`);
        }
    }
    return out;
}

describe('a Boolean cut keeps its paper certificate', () => {
    // A loft wall turned a hair (1e-7 rad) reads `constructed`, and its
    // pieces after a union are `trimmed-rail` pieces of its rails, which the
    // plane test read at rounding and called `none`.
    it('a hair-turned loft wall, cut by a unite', async () => {
        expect(await notPaperAfter([
            { op: 'box', root: false, at: [1, 3, 3], size: [4, 3, 2], turn: 1, jitter: 2 },
            { op: 'loft', size: [2, 3, 3], top: [1, 1, 4], turn: 3, circle: false },
            { op: 'combine', kind: 'unite', a: 38, b: 46 },
        ])).toEqual([]);
    }, 120_000);
    // A box a millionth off another (past the weld on x, inside it on y
    // and z): the weld moves a corner of one box's side onto the other's,
    // up to the weld off the side's plane. The side is still flat; ruled
    // through that corner it read as a twisted quad (fuzz hunt bucket
    // e74f40cac1). The unite is the exact engine's sew; the subtract, which
    // the exact engine refuses, the BSP engine's re-tag.
    it('a box side moved by the weld, exact unite', async () => {
        expect(await notPaperAfter([
            { op: 'box', root: false, at: [0, 0, -1], size: [1, 1, 1], turn: 0, jitter: 0 },
            { op: 'box', root: false, at: [0, 0, 0], size: [1, 1, -1], turn: 0, jitter: 3 },
            { op: 'combine', kind: 'unite', a: 0, b: 0 },
        ])).toEqual([]);
    }, 120_000);
    // A Boolean that consumes its operands imprints them in place, so the
    // flat check read each cut piece against itself: a piece of the folded
    // net's top the weld had moved a corner of (3e-7 off z = 0, beside a
    // quarter cylinder 1e-6 off the grid) read as a twisted quad it was
    // before the cut (hunt run 14).
    it('a box side moved by the weld, operands consumed', async () => {
        expect(await notPaperAfter([
            { op: 'cylinder', root: true, at: [0, 4, 0], radius: 1, height: 4, axis: 1, wedge: 3, jitter: 3 },
            { op: 'net', size: [2, 1, 3], turn: 3 },
            { op: 'combine', kind: 'intersect', a: 41, b: 34 },
        ])).toEqual([]);
    }, 120_000);
    // The BSP fallback left 15 facets of a pushed cylinder wall; one, a
    // needle 5e-5 long, is ruled through corners 8e-7 off one plane. A
    // stated facet was not a paper loss (hunt run 14). Since 2026-12-18 a
    // faceted answer is refused instead (no faceted answer), so the second
    // intersect was refused; since 2026-12-27 it has an exact answer, the
    // hair faces along the pushed wall folded away.
    it('a cut along a pushed cylinder wall is exact, not a paper loss', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'box', root: true, at: [5, 5, 2], size: [3, 2, 1], turn: 1, jitter: 1 },
            { op: 'cylinder', root: true, at: [1, 6, 2], radius: 2, height: 4, axis: 2, wedge: 0, jitter: 1 },
            { op: 'net', size: [6, 3, 4], turn: 1 },
            { op: 'cylinder', root: false, at: [5, 3, 3], radius: 2, height: 5, axis: 1, wedge: 0, jitter: 4 },
            { op: 'combine', kind: 'intersect', a: 34, b: 3 },
            { op: 'push', face: 305, steps: 5, reach: 3 },
            { op: 'combine', kind: 'intersect', a: 0, b: 60 },
        ], { knownPaper: () => false });
        expect(describeFailure(failure)).toBeNull();
        expect(outcomes.get('combine/ok')).toBe(2);
    }, 120_000);
    // The cutter covers the lower box's upper half (it once covered all of
    // it, which left only slivers thinner than the weld: an empty result
    // now, on either engine).
    it('a box side moved by the weld, BSP subtract', async () => {
        expect(await notPaperAfter([
            { op: 'box', root: false, at: [0, 0, -2], size: [1, 1, 2], turn: 0, jitter: 0 },
            { op: 'box', root: false, at: [0, 0, -1], size: [1, 1, 2], turn: 0, jitter: 3 },
            { op: 'combine', kind: 'subtract', a: 0, b: 0 },
        ])).toEqual([]);
    }, 120_000);
    // A sheet skinned across a loft box joins its edges; pulling a box face
    // carries the sheet's edge with it (ADR-110 Q6). The push's separation of
    // touching solids (hunt run 33) must not split such a sheet off: left
    // behind, it lay inside the grown box (offset.invalid-result).
    it('a pull carries a sheet skinned onto the solid', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'loft', size: [1, 1, 1], top: [0, 0, 0], turn: 0, circle: false },
            { op: 'skin', a: 0, b: 7 },
            { op: 'push', face: 0, steps: 1, reach: 0 },
        ], OPTS);
        expect(describeFailure(failure)).toBeNull();
        expect(outcomes.get('push/ok')).toBe(1);
    }, 120_000);
});

describe('verb soak finds, December 2026', () => {
    // Revolve-push soak, 2026-12-13: the revolve's circle lies in the plane
    // of a box face turned 1e-7 rad; its first point resolved onto the
    // face's bottom edge 5e-8 off the circle, and the arcs missed that
    // vertex (rule 31): the draw was refused, untyped. The vertex takes the
    // gap as its tolerance.
    it('a revolved circle beside a hair-turned box face', async () => {
        const { failure, outcomes } = await runVerbSequence([
            { op: 'box', root: true, at: [3, 2, 2], size: [6, 2, 3], turn: 3, jitter: 1 },
            { op: 'revolve', inner: 1, width: 4, height: 4, degrees: 270, circle: true, root: true, at: [3, 4] },
        ], OPTS);
        expect(describeFailure(failure)).toBeNull();
        // The circle shares the box edge, so the revolve refuses it, typed.
        expect(outcomes.get('revolve/profile-shares-edges')).toBe(1);
    }, 120_000);
});
