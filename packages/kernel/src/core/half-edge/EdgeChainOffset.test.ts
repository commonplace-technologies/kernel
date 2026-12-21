/**
 * ADR-101 Phase 4 — the offset curve of an edge chain.
 *
 * Three frames per case (axis-aligned; rotated, tilted, off-origin;
 * building scale). Expected corners are closed-form in the chain's own
 * frame.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { isPlaneResolveRejection } from './PlaneResolve';
import {
    edgeChainOffsetArcs,
    edgeChainOffsetCrosses,
    edgeChainOffsetDistanceTo,
    edgeChainOffsetFeasible,
    edgeChainOffsetPositions,
    planEdgeChainOffset,
} from './EdgeChainOffset';
import type { ArcCurve } from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { FRAMES, P, Z, type Frame } from './PlaneResolve.testutil';

const chain = (f: Frame, xy: Array<[number, number]>) => xy.map(([x, y]) => P(f, x, y, 0));
const normalOf = (f: Frame) => Z.clone().transformDirection(f.m);
const local = (f: Frame, p: Vector3) => p.clone().applyMatrix4(f.m.clone().invert());
const reasonOf = (run: () => unknown) => {
    try { run(); } catch (e) { return isPlaneResolveRejection(e) ? e.reason : 'other-error'; }
    return 'did-not-throw';
};

describe.each(FRAMES)('planEdgeChainOffset — $name', (f) => {
    const expectCorners = (got: Vector3[], want: Array<[number, number]>) => {
        expect(got.length).toBe(want.length);
        got.forEach((p, i) => {
            const l = local(f, p);
            expect(l.distanceTo(new Vector3(want[i][0], want[i][1], 0))).toBeLessThan(1e-9);
        });
    };

    it('one edge: a parallel copy to its left (positive) or right (negative), ends square', () => {
        const plan = planEdgeChainOffset(chain(f, [[0, 0], [3, 0]]), normalOf(f));
        expectCorners(edgeChainOffsetPositions(plan, 0.5 * f.s), [[0, 0.5], [3, 0.5]]);
        expectCorners(edgeChainOffsetPositions(plan, -0.5 * f.s), [[0, -0.5], [3, -0.5]]);
        expect(plan.min).toBeNull();
        expect(plan.max).toBeNull();
    });

    it('an L: the corner is mitered, each segment lands exactly the distance away, the ends stay square', () => {
        const plan = planEdgeChainOffset(chain(f, [[0, 0], [3, 0], [3, 2]]), normalOf(f));
        expectCorners(edgeChainOffsetPositions(plan, 0.5 * f.s), [[0, 0.5], [2.5, 0.5], [2.5, 2]]);
        expectCorners(edgeChainOffsetPositions(plan, -0.5 * f.s), [[0, -0.5], [3.5, -0.5], [3.5, 2]]);
        // Inside the corner the shorter leg (2 long) vanishes first; outside nothing does.
        expect(plan.max!).toBeCloseTo(2 * f.s, 5 - Math.log10(f.s));
        expect(plan.min).toBeNull();
        expect(edgeChainOffsetFeasible(plan, 1.9 * f.s)).toBe(true);
        expect(edgeChainOffsetFeasible(plan, 2.1 * f.s)).toBe(false);
    });

    it('an oblique corner: the miter lies on both offset lines', () => {
        const pts: Array<[number, number]> = [[0, 0], [4, 0], [6, 3]];
        const plan = planEdgeChainOffset(chain(f, pts), normalOf(f));
        const d = 0.4;
        const copy = edgeChainOffsetPositions(plan, d * f.s).map((p) => local(f, p));
        // Distance from the copy's corner to each original line is exactly d.
        const lineDistance = (p: Vector3, a: [number, number], b: [number, number]) => {
            const ab = new Vector3(b[0] - a[0], b[1] - a[1], 0);
            return new Vector3().crossVectors(ab, p.clone().sub(new Vector3(a[0], a[1], 0))).z / ab.length();
        };
        expect(lineDistance(copy[1], pts[0], pts[1])).toBeCloseTo(d, 9);
        expect(lineDistance(copy[1], pts[1], pts[2])).toBeCloseTo(d, 9);
        expect(Math.abs(copy[1].z)).toBeLessThan(1e-9);
    });

    it('a U offset inward stops when its base vanishes; segments in line offset as one', () => {
        const u = planEdgeChainOffset(chain(f, [[0, 0], [4, 0], [4, 3], [0, 3]]), normalOf(f));
        expectCorners(edgeChainOffsetPositions(u, 1 * f.s), [[0, 1], [3, 1], [3, 2], [0, 2]]);
        expect(u.max!).toBeCloseTo(1.5 * f.s, 5 - Math.log10(f.s));
        const straight = planEdgeChainOffset(chain(f, [[0, 0], [1, 0], [3, 0]]), normalOf(f));
        expectCorners(edgeChainOffsetPositions(straight, 0.25 * f.s), [[0, 0.25], [1, 0.25], [3, 0.25]]);
    });

    it('a chain that curls back within the distance: the strip would cross itself', () => {
        const plan = planEdgeChainOffset(chain(f, [[0, 0], [5, 0], [5, 2], [1, 2], [1, 0.5]]), normalOf(f));
        expect(edgeChainOffsetFeasible(plan, 0.8 * f.s)).toBe(true);
        expect(edgeChainOffsetCrosses(plan, 0.3 * f.s)).toBe(false);
        expect(edgeChainOffsetCrosses(plan, 0.8 * f.s)).toBe(true);
        expect(edgeChainOffsetCrosses(plan, -0.8 * f.s)).toBe(false);
    });

    it('refusals: one point, a zero-length edge, a chain off its plane, a chain that doubles back', () => {
        const n = normalOf(f);
        expect(reasonOf(() => planEdgeChainOffset(chain(f, [[0, 0]]), n))).toBe('nothing-to-move');
        expect(reasonOf(() => planEdgeChainOffset(chain(f, [[0, 0], [0, 0], [1, 0]]), n))).toBe('unsupported-face');
        expect(reasonOf(() => planEdgeChainOffset([P(f, 0, 0, 0), P(f, 1, 0, 0), P(f, 1, 1, 0.3)], n))).toBe('unsupported-face');
        expect(reasonOf(() => planEdgeChainOffset(chain(f, [[0, 0], [2, 0], [1, 0]]), n))).toBe('coplanar-neighbor');
    });
});

/**
 * 2026-10-04 — an arc offsets as a polyline does.
 * An arc piece offsets CONCENTRIC (same center, radius r ∓ d), its ends
 * radial; corners solve where the offset pieces meet.
 */
describe.each(FRAMES)('planEdgeChainOffset with arcs — $name', (f) => {
    const s = f.s;
    const n = normalOf(f);
    const tol = 1e-9 * Math.max(1, s);
    const arcIn = (cx: number, cy: number, r: number, a0: number, sweep: number): ArcCurve => ({
        type: 'arc',
        center: P(f, cx, cy, 0),
        normal: n.clone(),
        refAxis: new Vector3(1, 0, 0).transformDirection(f.m).normalize(),
        radius: r * s,
        startAngle: a0,
        sweepAngle: sweep,
    });
    const expectAt = (got: Vector3, x: number, y: number) =>
        expect(local(f, got).distanceTo(new Vector3(x, y, 0))).toBeLessThan(1e-9);
    const expectArc = (arc: ArcCurve | null, cx: number, cy: number, r: number, from: Vector3, to: Vector3) => {
        expect(arc).not.toBeNull();
        expect(arc!.center.distanceTo(P(f, cx, cy, 0))).toBeLessThan(tol);
        expect(arc!.radius).toBeCloseTo(r * s, 9);
        expect(pointOnArc(arc!, 0).distanceTo(from)).toBeLessThan(1e-7 * Math.max(1, s));
        expect(pointOnArc(arc!, 1).distanceTo(to)).toBeLessThan(1e-7 * Math.max(1, s));
    };

    it('one arc: the concentric copy on either side, ends radial; toward the center it stops at the radius', () => {
        // (2, 0) → (−2, 0), counter-clockwise through (0, 2): its left is the center.
        const plan = planEdgeChainOffset(chain(f, [[2, 0], [-2, 0]]), n, [arcIn(0, 0, 2, 0, Math.PI)]);
        const inward = edgeChainOffsetPositions(plan, 0.5 * s);
        expectAt(inward[0], 1.5, 0);
        expectAt(inward[1], -1.5, 0);
        expectArc(edgeChainOffsetArcs(plan, 0.5 * s)[0], 0, 0, 1.5, inward[0], inward[1]);
        expect(Math.abs(edgeChainOffsetArcs(plan, 0.5 * s)[0]!.sweepAngle)).toBeCloseTo(Math.PI, 9);
        const outward = edgeChainOffsetPositions(plan, -0.5 * s);
        expectAt(outward[0], 2.5, 0);
        expectArc(edgeChainOffsetArcs(plan, -0.5 * s)[0], 0, 0, 2.5, outward[0], outward[1]);
        // The copy's midpoint is on the crown: concentric, not translated.
        expectAt(pointOnArc(edgeChainOffsetArcs(plan, -0.5 * s)[0]!, 0.5), 0, 2.5);
        expect(plan.max!).toBeCloseTo(2 * s, 4);
        expect(plan.min).toBeNull();
        expect(edgeChainOffsetFeasible(plan, 2.1 * s)).toBe(false);
        expect(edgeChainOffsetCrosses(plan, 0.5 * s)).toBe(false);
        expect(edgeChainOffsetCrosses(plan, -0.5 * s)).toBe(false);
        // The reading is the change of radius: the pointer 0.6 outside the crown reads −0.6.
        expect(edgeChainOffsetDistanceTo(plan, 0, P(f, 0, 2.6, 0)) - edgeChainOffsetDistanceTo(plan, 0, P(f, 0, 2, 0)))
            .toBeCloseTo(-0.6 * s, 9);
    });

    it('a line, an arc and a line meeting tangent (a U): the lines parallel, the arc concentric', () => {
        // Up, clockwise over the top, down: its left is outside.
        const plan = planEdgeChainOffset(
            chain(f, [[-2, -2], [-2, 0], [2, 0], [2, -2]]),
            n,
            [null, arcIn(0, 0, 2, Math.PI, -Math.PI), null],
        );
        const c = edgeChainOffsetPositions(plan, 0.5 * s);
        [[-2.5, -2], [-2.5, 0], [2.5, 0], [2.5, -2]].forEach(([x, y], i) => expectAt(c[i], x, y));
        const arcs = edgeChainOffsetArcs(plan, 0.5 * s);
        expect(arcs[0]).toBeNull();
        expect(arcs[2]).toBeNull();
        expectArc(arcs[1], 0, 0, 2.5, c[1], c[2]);
        expect(plan.min!).toBeCloseTo(-2 * s, 4);
        expect(plan.max).toBeNull();
    });

    it('a line meeting an arc square: the corner is where the offset line meets the offset circle', () => {
        // (4, 0) → (2, 0), then counter-clockwise about the origin to (0, 2).
        const plan = planEdgeChainOffset(chain(f, [[4, 0], [2, 0], [0, 2]]), n, [null, arcIn(0, 0, 2, 0, Math.PI / 2)]);
        const d = 0.5;
        const c = edgeChainOffsetPositions(plan, d * s);
        expectAt(c[0], 4, -d);
        expectAt(c[1], Math.sqrt((2 - d) ** 2 - d * d), -d);
        expectAt(c[2], 0, 2 - d);
        expectArc(edgeChainOffsetArcs(plan, d * s)[1], 0, 0, 2 - d, c[1], c[2]);
        // The other side, past the corner: the offset line meets the grown circle.
        const o = edgeChainOffsetPositions(plan, -d * s);
        expectAt(o[1], Math.sqrt((2 + d) ** 2 - d * d), d);
    });

    it('two arcs reversing curvature (an S): one grows, one shrinks, the join moves square to the tangent', () => {
        const plan = planEdgeChainOffset(
            chain(f, [[-2, 0], [0, 0], [2, 0]]),
            n,
            [arcIn(-1, 0, 1, Math.PI, -Math.PI), arcIn(1, 0, 1, Math.PI, Math.PI)],
        );
        const c = edgeChainOffsetPositions(plan, 0.3 * s);
        expectAt(c[0], -2.3, 0);
        expectAt(c[1], 0.3, 0);
        expectAt(c[2], 1.7, 0);
        const arcs = edgeChainOffsetArcs(plan, 0.3 * s);
        expectArc(arcs[0], -1, 0, 1.3, c[0], c[1]);
        expectArc(arcs[1], 1, 0, 0.7, c[1], c[2]);
        expect(plan.max!).toBeCloseTo(1 * s, 4);
        expect(plan.min!).toBeCloseTo(-1 * s, 4);
        expect(edgeChainOffsetCrosses(plan, 0.3 * s)).toBe(false);
    });

    it('a chain of straight edges is planned exactly as before when every arc entry is null', () => {
        const pts = chain(f, [[0, 0], [3, 0], [3, 2]]);
        const plain = planEdgeChainOffset(pts, n);
        const nulls = planEdgeChainOffset(pts, n, [null, null]);
        expect(nulls.curved).toBeUndefined();
        expect(edgeChainOffsetPositions(nulls, 0.5 * s)).toEqual(edgeChainOffsetPositions(plain, 0.5 * s));
        expect([nulls.min, nulls.max]).toEqual([plain.min, plain.max]);
    });

    it('refusals: an arc off the plane, an arc that does not run between its corners, a full circle', () => {
        const tilted: ArcCurve = {
            ...arcIn(0, 0, 2, 0, Math.PI),
            normal: new Vector3(1, 0, 0).transformDirection(f.m).normalize(),
            refAxis: n.clone(),
        };
        expect(reasonOf(() => planEdgeChainOffset(chain(f, [[2, 0], [-2, 0]]), n, [tilted]))).toBe('unsupported-face');
        expect(reasonOf(() => planEdgeChainOffset(chain(f, [[2, 0], [0, 2]]), n, [arcIn(0, 0, 2, 0, Math.PI)])))
            .toBe('unsupported-face');
        expect(reasonOf(() => planEdgeChainOffset(chain(f, [[2, 0], [2, 0]]), n, [arcIn(0, 0, 2, 0, 2 * Math.PI)])))
            .toBe('unsupported-face');
    });
});
