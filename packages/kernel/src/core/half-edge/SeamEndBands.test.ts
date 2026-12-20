/**
 * ABC 00069286, the corpus box subtract: a seam vertex on an imported
 * tolerant edge stands 1.5e-9 off the NURBS face the cut's curve is solved
 * on, and the solved end missed it. The end is put on the vertex only
 * within the vertex's band (twice its tube, ADR-041(b)), whether the
 * vertex has the band itself or borrows it from its seam partner, and
 * validator rule 28 reads an end node there in the same band.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { PATCH_INTERSECTION_IMPL } from './PatchIntersectionEdge';
import { seamEndsOntoBands } from './SeamEndBands';
import type { PatchIntersectionCurve, RationalBezierCubic } from './EdgeCurve';
import type { ParametricTrimCurve } from './ParametricTrim';
import type { RationalBezierBicubicPatchFaceSurface } from './FaceSurface';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

/** A 4×4 net: point (i, j) at `at(i / 3, j / 3)`. */
function grid(at: (a: number, b: number) => Vector3): RationalBezierBicubicPatchFaceSurface {
    const controls: Vector3[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(at(i / 3, j / 3));
    return { kind: 'rational-bezier-bicubic-patch', controls, weights: controls.map(() => 1) };
}

/** The line x = s/2, z = 0, y ∈ [0, s]: the floor z = 0 against the wall x = s/2. */
function seamCurve(s: number): PatchIntersectionCurve {
    const floor = grid((a, b) => new Vector3(a * s, b * s, 0));
    const wall = grid((a, b) => new Vector3(s / 2, b * s, (a - 0.5) * s));
    return {
        type: 'patch-intersection',
        surfaces: [{ grid: floor }, { grid: wall }] as unknown as PatchIntersectionCurve['surfaces'],
        nodes: [[0.5, 0, 0.5, 0], [0.5, 1, 0.5, 1]],
        points: [new Vector3(s / 2, 0, 0), new Vector3(s / 2, s, 0)],
    };
}

const trim = (tolerance: number): ParametricTrimCurve => ({
    type: 'parametric-rational-bezier-cubic',
    pieces: [{ controls: [[0, 0], [1 / 3, 0], [2 / 3, 0], [1, 0]], weights: [1, 1, 1, 1] }],
    tolerance,
});

/** The seam as a wire from a vertex `lift` above its start to its end. */
function wire(s: number, lift: number): { mesh: HalfEdgeMesh; h: HalfEdge } {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(s / 2, 0, lift));
    const h = mesh.makeEdgeVertex(a, new Vector3(s / 2, s, 0)).edge;
    const c = seamCurve(s);
    h.curve = c;
    h.twin!.curve = c;
    return { mesh, h };
}

const runs = (mesh: HalfEdgeMesh) => PATCH_INTERSECTION_IMPL.validate(mesh).filter((e) => /does not run between|is off its surfaces/.test(e));

for (const s of [1, 1e-2, 50]) {
    describe(`a seam end at a vertex standing off its face (scale ${s})`, () => {
        const lift = 2e-9 * s;

        it('slice puts the end on the vertex within the band given, and only then', () => {
            const c = seamCurve(s);
            const at = new Vector3(s / 2, 0, lift);
            expect(PATCH_INTERSECTION_IMPL.slice(c, 0, 1, [at, null])!.points[0].equals(at)).toBe(false);
            expect(PATCH_INTERSECTION_IMPL.slice(c, 0, 1, [at, null], [4 * lift, 0])!.points[0].equals(at)).toBe(true);
        });

        it('a borrowed tube puts the seam on its vertex, and rule 28 reads it in that band', () => {
            const { mesh, h } = wire(s, lift);
            const v = h.twin!.vertex;
            expect(runs(mesh).length).toBeGreaterThan(0);
            const lent = new Map([[v, 2 * lift]]);
            expect(seamEndsOntoBands([{ a: h, b: h, curve: h.curve }], lent, lent)).toBeGreaterThan(0);
            const c = h.curve as PatchIntersectionCurve;
            expect(c.points.some((p) => p.equals(v.position))).toBe(true);
            expect(runs(mesh)).toHaveLength(1); // the end node off the floor, past the band of a vertex with no tube
            expect(PATCH_INTERSECTION_IMPL.validate(mesh, lent).filter((e) => /does not run between|is off its surfaces/.test(e))).toEqual([]);
        });

        it('a vertex\'s own tube does the same', () => {
            const { mesh, h } = wire(s, lift);
            h.paramTrim = trim(2 * lift);
            expect(seamEndsOntoBands([{ a: h, b: h, curve: h.curve }], new Map(), new Map())).toBeGreaterThan(0);
            expect(runs(mesh)).toEqual([]);
        });

        // NIST CTC 02 rc, the push carve: a split vertex 3.75e-7 off the
        // solved end, past the snap reach (3.33e-7) but in its band (2.4e-7 more).
        it('reaches a vertex past the snap reach but within it plus the band', () => {
            const far = 1e-5 * s;
            const c = seamCurve(s);
            const at = new Vector3(s / 2, 0, far);
            expect(PATCH_INTERSECTION_IMPL.slice(c, 0, 1, [at, null])!.points[0].equals(at)).toBe(false);
            expect(PATCH_INTERSECTION_IMPL.slice(c, 0, 1, [at, null], [2 * far, 0])!.points[0].equals(at)).toBe(true);
        });

        it('leaves a vertex past its band alone', () => {
            const { mesh, h } = wire(s, 1e-6 * s);
            h.paramTrim = trim(2e-9 * s);
            const before = h.curve;
            expect(seamEndsOntoBands([{ a: h, b: h, curve: h.curve }], new Map(), new Map())).toBe(0);
            expect(h.curve).toBe(before);
            expect(runs(mesh).length).toBeGreaterThan(0);
        });
    });
}

describe('a Bézier seam whose ends stand just off its vertices (ABC 00069438)', () => {
    const bezierWire = (gap: number) => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const h = mesh.makeEdgeVertex(a, new Vector3(1, 0, 0)).edge;
        const c: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            // From h's vertex back to its origin, so the ends are matched by place, not order.
            controls: [new Vector3(1, gap, 0), new Vector3(2 / 3, 0.2, 0), new Vector3(1 / 3, 0.2, 0), new Vector3(0, 0, gap)],
            weights: [1, 0.9, 0.9, 1],
        };
        h.curve = c;
        h.twin!.curve = c;
        return { h, c };
    };

    it('puts each end control on its vertex within the band, and the twin shares the curve', () => {
        const { h, c } = bezierWire(1e-12);
        const lent = new Map([[h.vertex, 1e-11], [h.twin!.vertex, 1e-11]]);
        expect(seamEndsOntoBands([{ a: h, b: h, curve: c }], lent, lent)).toBe(1);
        const out = h.curve as RationalBezierCubic;
        expect(out.controls[0].equals(h.vertex.position)).toBe(true);
        expect(out.controls[3].equals(h.twin!.vertex.position)).toBe(true);
        expect(out.controls[1]).toBe(c.controls[1]);
        expect(out.weights).toEqual(c.weights);
        expect(h.twin!.curve).toBe(out);
    });

    it('leaves an end off by more than the band', () => {
        const { h, c } = bezierWire(1e-6);
        const lent = new Map([[h.vertex, 1e-11], [h.twin!.vertex, 1e-11]]);
        expect(seamEndsOntoBands([{ a: h, b: h, curve: c }], lent, lent)).toBe(0);
        expect(h.curve).toBe(c);
    });
});

describe('a Bézier seam and its partner on the other solid', () => {
    const curve = (from: Vector3, to: Vector3): RationalBezierCubic => ({
        type: 'rational-bezier-cubic',
        controls: [from.clone(), new Vector3(1 / 3, 0.2, 0), new Vector3(2 / 3, 0.2, 0), to.clone()],
        weights: [1, 0.9, 0.9, 1],
    });
    const wireOf = (from: Vector3, to: Vector3, c: RationalBezierCubic) => {
        const mesh = new HalfEdgeMesh();
        const h = mesh.makeEdgeVertex(mesh.addVertex(from), to).edge;
        h.curve = c;
        h.twin!.curve = c;
        return h;
    };
    const o = new Vector3(0, 0, 0), e = new Vector3(1, 0, 0);

    // NIST STC 08 AP242-e3: the host's edge copied onto the cutter's cap,
    // ending on the host's vertex, 4.7e-11 from the cutter's own corner.
    it('an end on the partner\'s vertex moves onto its own, as far off as the two vertices are', () => {
        const off = new Vector3(0, 4.7e-11, 0);
        const ha = wireOf(o, e, curve(o, e));
        const hb = wireOf(off, e, curve(o, e));
        expect(seamEndsOntoBands([{ a: ha, b: hb, curve: ha.curve }], new Map(), new Map())).toBe(1);
        const out = hb.curve as RationalBezierCubic;
        expect(out.controls[0].equals(off)).toBe(true);
        expect(out.controls[3].equals(e)).toBe(true);
        expect(ha.curve.type === 'rational-bezier-cubic' && ha.curve.controls[0].equals(o)).toBe(true);
    });

    // ABC 00060526: the cutter's copy of the host's rim cut 7e-10 along the
    // rim from the vertex solved on the host's edge, where the cut meets the
    // rim almost tangentially.
    it('a half cut apart from its vertex takes the partner\'s curve, which ends on it', () => {
        const ca = curve(o, e);
        const cb = curve(o, new Vector3(1 - 7e-10, 0, 0));
        const ha = wireOf(o, e, ca);
        const hb = wireOf(o, e, cb);
        expect(seamEndsOntoBands([{ a: ha, b: hb, curve: ca }], new Map(), new Map())).toBe(1);
        const out = hb.curve as RationalBezierCubic;
        expect(out).not.toBe(ca);
        expect(out.controls.every((p, i) => p.equals(ca.controls[i]))).toBe(true);
        expect(out.weights).toEqual(ca.weights);
        expect(hb.twin!.curve).toBe(out);
        expect(ha.curve).toBe(ca);
    });

    it('neither half moves when the partner does not end on the vertices either', () => {
        const cb = curve(o, new Vector3(1 - 7e-10, 0, 0));
        const ha = wireOf(o, e, curve(o, new Vector3(1 - 5e-10, 0, 0)));
        const hb = wireOf(o, e, cb);
        const ca = ha.curve;
        expect(seamEndsOntoBands([{ a: ha, b: hb, curve: ca }], new Map(), new Map())).toBe(0);
        expect(hb.curve).toBe(cb);
        expect(ha.curve).toBe(ca);
    });
});
