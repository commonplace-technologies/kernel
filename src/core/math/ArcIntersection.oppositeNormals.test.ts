/**
 * `intersectArcArc` opposite-normal coplanar arcs.
 *
 * Two coplanar arcs that share the same plane but were authored with
 * antiparallel `normal` vectors (`arc1.normal · arc2.normal ≈ -1`)
 * must produce the same point-set intersections as a matched-normal
 * authoring of the same physical curves.
 *
 * Coverage:
 *  1. The canonical case — two unit circles in the X-Y
 *     plane, one with `+Z` normal, one with `-Z`, geometrically
 *     crossing at two points.
 *  2. `arcFromThreePoints`-derived realistic case — arcs constructed
 *     from natural three-point winding in opposite orders produce
 *     opposite normals; intersections must still be reported.
 *  3. Tangent case (one touch point).
 *  4. Non-crossing case despite opposite normals (radii too large /
 *     centers too far).
 *  5. Near-antiparallel but not exactly antiparallel — still routes to
 *     coplanar (within tolerance) and returns the correct hit count.
 *  6. Representation invariance — the same physical curve authored
 *     with `(normal, sweepAngle)` or `(−normal, −sweepAngle)` must
 *     produce identical hit COUNTS and identical hit POINTS (up to
 *     floating-point round-off).
 *
 * Per Hoschek & Lasser, "Fundamentals of CAGD" §3.6: planar curve
 * intersection should factor out orientation and operate on the
 * point-set intersection, not on the parameterization. This suite
 * pins that invariant on `intersectArcArc`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import { intersectArcArc, arcFromThreePoints } from './ArcMath';
import type { ArcCurve } from '../half-edge/EdgeCurve';

function expectVec3Close(actual: Vector3, expected: Vector3) {
    expect(actual.x).toBeCloseTo(expected.x, 5);
    expect(actual.y).toBeCloseTo(expected.y, 5);
    expect(actual.z).toBeCloseTo(expected.z, 5);
}

describe('intersectArcArc — opposite-normal coplanar arcs', () => {
    // ── Test 1: the canonical reproducer. ──────────────────
    it('two unit semicircles with opposite normals crossing at two points', () => {
        // arcA: upper unit semicircle at origin, normal +Z.
        // refAxis +X and sweep +π means binormal = +Z × +X = +Y, so
        // the arc traces UPPER half (apex at (0, 1, 0)).
        const arcA: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            refAxis: new Vector3(1, 0, 0),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
        };
        // arcB_opposite: tracing the LOWER half (apex at (0, -0.5, 0))
        // relative to its own center at (0, 0.5, 0). With normal -Z and
        // refAxis +X, binormal = -Z × +X = -Y, so the arc traces
        // downward from (1, 0.5, 0) through (0, -0.5, 0) to (-1, 0.5, 0).
        // The two arcs DO physically cross at y = 0.25 on both sides:
        // arcA's range is y ∈ [0, 1] (includes 0.25); arcB's range is
        // y ∈ [-0.5, 0.5] (includes 0.25).
        const arcB_opposite: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0.5, 0),
            normal: new Vector3(0, 0, -1),
            refAxis: new Vector3(1, 0, 0),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
        };

        // arc1.normal · arc2.normal = -1 (perfectly antiparallel).
        expect(arcA.normal.dot(arcB_opposite.normal)).toBeCloseTo(-1, 10);

        const hits = intersectArcArc(arcA, arcB_opposite);
        expect(hits.length).toBe(2);

        // The circles' radical line lies at y = 0.25; intersection
        // points are (±√(1 − 0.0625), 0.25, 0) = (±0.9682..., 0.25, 0).
        const sortedX = hits.map((h) => h.point.x).sort((a, b) => a - b);
        expect(sortedX[0]).toBeCloseTo(-0.9682458, 5);
        expect(sortedX[1]).toBeCloseTo(0.9682458, 5);

        for (const hit of hits) {
            expect(hit.point.y).toBeCloseTo(0.25, 5);
            expect(hit.point.z).toBeCloseTo(0, 5);
            // Hit is on arc1's circle (radius 1, center origin).
            expect(hit.point.distanceTo(arcA.center)).toBeCloseTo(1, 5);
            // Hit is on arc2's circle (radius 1, center (0, 0.5, 0)).
            expect(hit.point.distanceTo(arcB_opposite.center)).toBeCloseTo(1, 5);
        }
    });

    // ── Test 2: realistic user-facing case. ───────────────────────
    // The `arcFromThreePoints` factory produces opposite normals for
    // arcs drawn in opposite winding orders. This is the most common
    // user-facing source of opposite-normal arc pairs.
    it('arcFromThreePoints arcs with opposite winding produce opposite normals and still intersect', () => {
        // arcA: upper semicircle, drawn (-1,0,0) → (0,1,0) → (1,0,0).
        const arcA = arcFromThreePoints(
            new Vector3(-1, 0, 0),
            new Vector3(0, 1, 0),
            new Vector3(1, 0, 0),
        );
        // arcB: lower semicircle of a circle centered at (0, 1.5, 0),
        // drawn (-1,1.5,0) → (0,0.5,0) → (1,1.5,0). Both arcs trace
        // through the lens region around y ∈ [0.5, 1]; they cross at
        // y = 0.75.
        const arcB = arcFromThreePoints(
            new Vector3(-1, 1.5, 0),
            new Vector3(0, 0.5, 0),
            new Vector3(1, 1.5, 0),
        );

        // `arcFromThreePoints` chooses normals based on the cross
        // product of the chord vectors; opposite-winding gestures end
        // up with antiparallel normals. Empirically: arcA.normal = -Z,
        // arcB.normal = +Z (per the kernel's current convention).
        expect(arcA.normal.dot(arcB.normal)).toBeLessThan(-1 + 1e-6);

        const hits = intersectArcArc(arcA, arcB);
        expect(hits.length).toBe(2);

        // Crossings at (±√0.4375, 0.75, 0) ≈ (±0.6614, 0.75, 0).
        const sortedX = hits.map((h) => h.point.x).sort((a, b) => a - b);
        expect(sortedX[0]).toBeCloseTo(-0.6614378, 5);
        expect(sortedX[1]).toBeCloseTo(0.6614378, 5);
        for (const hit of hits) {
            expect(hit.point.y).toBeCloseTo(0.75, 5);
        }
    });

    // ── Test 3: tangent case (one crossing). ──────────────────────
    it('opposite-normal arcs that are externally tangent return exactly one hit', () => {
        // Two unit circles externally tangent at (1, 0, 0): centers at
        // (0,0,0) and (2,0,0), each radius 1. With opposite normals,
        // both arcs must sweep through (1, 0, 0).
        const arcA: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            refAxis: new Vector3(1, 0, 0),
            radius: 1,
            startAngle: -Math.PI / 2,
            sweepAngle: Math.PI, // sweep from y=-1 through x=+1 to y=+1
        };
        const arcB: ArcCurve = {
            type: 'arc',
            center: new Vector3(2, 0, 0),
            normal: new Vector3(0, 0, -1),
            refAxis: new Vector3(-1, 0, 0),
            radius: 1,
            // With normal -Z and refAxis -X, binormal = -Z × -X = (0,1,0).
            // sweep +π from startAngle 0: t=0 at (-1,0,0)+center = (1,0,0),
            // t=1 at (1,0,0)+center = (3,0,0). Sweeps through (2, 1, 0)
            // at t=0.5. Includes the tangent point (1, 0, 0) at t=0.
            startAngle: 0,
            sweepAngle: Math.PI,
        };

        expect(arcA.normal.dot(arcB.normal)).toBeCloseTo(-1, 10);

        const hits = intersectArcArc(arcA, arcB);
        expect(hits.length).toBe(1);
        expectVec3Close(hits[0].point, new Vector3(1, 0, 0));
    });

    // ── Test 4: opposite normals, no geometric crossing. ──────────
    it('opposite-normal arcs whose circles are too far apart return zero hits', () => {
        // Centers at (0,0,0) and (10,0,0), both radius 1 → no
        // intersection regardless of normals.
        const arcA: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            refAxis: new Vector3(1, 0, 0),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
        };
        const arcB: ArcCurve = {
            type: 'arc',
            center: new Vector3(10, 0, 0),
            normal: new Vector3(0, 0, -1),
            refAxis: new Vector3(1, 0, 0),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
        };
        expect(arcA.normal.dot(arcB.normal)).toBeCloseTo(-1, 10);
        expect(intersectArcArc(arcA, arcB).length).toBe(0);
    });

    // ── Test 5: near-antiparallel but not exactly. ────────────────
    it('near-antiparallel normals (within tolerance) still route to coplanar', () => {
        // Tiny tilt: 1e-9 rotation around X-axis applied to arc2's
        // normal. The plane distance is still 0 (both centers in the
        // X-Y plane), so the coplanar gate (using the default 1e-8
        // tolerance) must accept the pair and return 2 hits.
        const tilt = 1e-9;
        const arcA: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            refAxis: new Vector3(1, 0, 0),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
        };
        const tiltedNormal = new Vector3(0, Math.sin(tilt), -Math.cos(tilt));
        const arcB: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0.5, 0),
            normal: tiltedNormal,
            refAxis: new Vector3(1, 0, 0),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
        };
        // dot ≈ -cos(1e-9) ≈ -1, well within the tolerance band.
        const dot = arcA.normal.dot(arcB.normal);
        expect(dot).toBeLessThan(-1 + 1e-6);

        const hits = intersectArcArc(arcA, arcB);
        // Should be 2 (still effectively coplanar within tolerance).
        expect(hits.length).toBe(2);
    });

    // ── Test 6: representation invariance. ────────────────────────
    // A given physical arc curve can be authored with either
    // `(normal, sweepAngle)` or `(−normal, −sweepAngle)`. These two
    // representations trace identical physical points, so
    // `intersectArcArc` results must be identical (up to floating-
    // point round-off in the candidate computation).
    it('intersection result is invariant to the (normal, sweep) sign convention chosen for arc2', () => {
        // arcA — matched control, traces UPPER semicircle of unit
        // circle at origin.
        const arcA: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            refAxis: new Vector3(1, 0, 0),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
        };
        // arcB representation 1: matched-normal authoring of the
        // lower half of unit circle at (0, 0.5, 0).
        const arcB_repr1: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0.5, 0),
            normal: new Vector3(0, 0, 1),
            refAxis: new Vector3(1, 0, 0),
            radius: 1,
            startAngle: 0,
            sweepAngle: -Math.PI,
        };
        // arcB representation 2: opposite-normal authoring of the
        // SAME physical curve (flip normal AND flip sweepAngle —
        // preserves the (cos θ · refAxis + sin θ · binormal) trace).
        const arcB_repr2: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0.5, 0),
            normal: new Vector3(0, 0, -1),
            refAxis: new Vector3(1, 0, 0),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
        };

        const hits1 = intersectArcArc(arcA, arcB_repr1);
        const hits2 = intersectArcArc(arcA, arcB_repr2);
        expect(hits1.length).toBe(hits2.length);
        expect(hits1.length).toBe(2);

        // Each hit point must match between the two representations
        // (same physical curve → same intersection points).
        const sort1 = hits1.slice().sort((a, b) => a.point.x - b.point.x);
        const sort2 = hits2.slice().sort((a, b) => a.point.x - b.point.x);
        for (let i = 0; i < 2; i++) {
            expectVec3Close(sort1[i].point, sort2[i].point);
        }
    });

    // ── Test 7: arc1 with negative sweep × arc2 with opposite normal.
    // Ensures the rewrite logic correctly handles arc1 also being in
    // a non-default sweep direction. The rewrite only modifies arc2;
    // arc1's parameterization is left untouched. This pins that the
    // dispatch logic is symmetric under the rewrite.
    it('arc1 with negative sweep × opposite-normal arc2 still intersects', () => {
        // arcA: traces upper semicircle but via NEGATIVE sweep with
        // refAxis = -X. binormal = +Z × -X = -Y. Sweep -π from start
        // angle 0: at t=0, (-1,0,0); at t=0.5, cos(-π/2)*(-1,0,0) +
        // sin(-π/2)*(0,-1,0) = (0,1,0). UPPER apex.
        const arcA: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            refAxis: new Vector3(-1, 0, 0),
            radius: 1,
            startAngle: 0,
            sweepAngle: -Math.PI,
        };
        // arcB: opposite normal (-Z), traces upper-relative apex of
        // circle at (0, 1.5, 0): binormal = -Z × +X = -Y. Sweep -π:
        // at t=0.5, cos(-π/2)*(1,0,0) + sin(-π/2)*(0,-1,0) = (0,1,0).
        // World: (0, 2.5, 0). UPPER apex.
        //
        // Wait — this doesn't cross arcA. Let me use a layout that
        // does: arcB at (0, 0.5, 0) tracing LOWER (so binormal +Y
        // doesn't help; need binormal -Y for lower). With normal -Z
        // and refAxis +X, binormal = -Z × +X = -Y. Sweep +π traces
        // LOWER apex (0, -0.5, 0). Crosses arcA at y = 0.25.
        const arcB: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0.5, 0),
            normal: new Vector3(0, 0, -1),
            refAxis: new Vector3(1, 0, 0),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
        };

        const hits = intersectArcArc(arcA, arcB);
        expect(hits.length).toBe(2);
        for (const hit of hits) {
            expect(hit.point.y).toBeCloseTo(0.25, 5);
            expect(Math.abs(hit.point.x)).toBeCloseTo(0.9682458, 5);
        }
    });

    // ── Test 7: a non-zero start angle (ABC 00078866). ────────────
    it('an opposite-normal arc starting off its reference axis keeps its own half', () => {
        // arcB: the RIGHT half of a radius-1 circle about (1.3, 0),
        // authored with normal -Z (binormal = -Z × +X = -Y) from a quarter
        // turn back: (1.3, 1) → (2.3, 0) → (1.3, -1). Negating the sweep
        // alone mirrored it onto the LEFT half, which crosses arcA (the
        // right half of the unit circle) at two points on neither arc.
        const arcA: ArcCurve = {
            type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0),
            radius: 1, startAngle: -Math.PI / 2, sweepAngle: Math.PI,
        };
        const arcB: ArcCurve = {
            type: 'arc', center: new Vector3(1.3, 0, 0), normal: new Vector3(0, 0, -1), refAxis: new Vector3(1, 0, 0),
            radius: 1, startAngle: -Math.PI / 2, sweepAngle: Math.PI,
        };
        expect(intersectArcArc(arcA, arcB)).toHaveLength(0);
        // The same arc on the left of its center does cross arcA twice.
        const left: ArcCurve = { ...arcB, startAngle: Math.PI / 2 };
        const hits = intersectArcArc(arcA, left);
        expect(hits).toHaveLength(2);
        for (const h of hits) expect(h.point.x).toBeCloseTo(0.65, 5);
    });
});

