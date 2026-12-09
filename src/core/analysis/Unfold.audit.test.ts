/**
 * The strip unroll and the closed forms of
 * `Unfold.ts`, against shapes whose development is known.
 *
 * - An S-curve strip (a cylinder on an S-shaped rail) develops to a
 *   rectangle. The strip walk took each quad's side from the 3D dihedral,
 *   so it folded back over itself at the inflection, and it laid every
 *   second triangle mirrored, so even a plain cylinder curled.
 * - An oblique cylinder is not a rectangle: the right-cylinder closed form
 *   gave it `π·|ruling|` of area, 5.5 % too much here.
 */
import { describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve, BezierCurve } from '../half-edge/EdgeCurve';
import { unfoldFace, unfoldRuledStrip } from './Unfold';

function sStrip(height: number) {
    const mesh = new HalfEdgeMesh();
    const A: BezierCurve['controls'] = [new Vector3(0, 0, 0), new Vector3(1, 1, 0), new Vector3(2, -1, 0), new Vector3(3, 0, 0)];
    const B = A.map((p) => p.clone().add(new Vector3(0, 0, height))) as BezierCurve['controls'];
    const hA = mesh.makeBezierEdge(mesh.addVertex(A[0]), mesh.addVertex(A[3]), { type: 'bezier-cubic', controls: A }, true);
    const hB = mesh.makeBezierEdge(mesh.addVertex(B[0]), mesh.addVertex(B[3]), { type: 'bezier-cubic', controls: B }, true);
    return mesh.loftBetweenEdges(hA, hB.twin!)!;
}

/** A half-circle rail at `center` (radius 1, in the xy plane), lofted to one at `top`. */
function halfCircleLoft(top: Vector3) {
    const mesh = new HalfEdgeMesh();
    const rail = (c: Vector3) => {
        const arc: ArcCurve = {
            type: 'arc', center: c, normal: new Vector3(0, 0, 1), radius: 1,
            startAngle: Math.PI, sweepAngle: -Math.PI, refAxis: new Vector3(1, 0, 0),
        };
        return mesh.makeArcEdge(mesh.addVertex(c.clone().add(new Vector3(-1, 0, 0))), mesh.addVertex(c.clone().add(new Vector3(1, 0, 0))), arc, true);
    };
    const hA = rail(new Vector3(0, 0, 0));
    const hB = rail(top);
    return mesh.loftBetweenEdges(hA, hB.twin!)!;
}

const area = (ring: readonly Vector2[]) => {
    let s = 0;
    for (let i = 0; i < ring.length; i++) { const p = ring[i], q = ring[(i + 1) % ring.length]; s += p.x * q.y - p.y * q.x; }
    return Math.abs(s) / 2;
};

describe('strip unroll keeps the strip on one side of each ruling', () => {
    it('an S-curve cylinder develops to a rectangle, no foldover', () => {
        const face = sStrip(2);
        const r = unfoldRuledStrip(face, 32)!;
        expect(r.exact).toBe(false);
        // Rail A along a straight line, advancing every step; rail B 2 above it.
        for (let i = 1; i < r.railA2D.length; i++) {
            expect(r.railA2D[i].x).toBeGreaterThan(r.railA2D[i - 1].x);
            expect(Math.abs(r.railA2D[i].y)).toBeLessThan(1e-9);
            expect(r.railB2D[i].distanceTo(r.railA2D[i].clone().add(new Vector2(0, 2)))).toBeLessThan(1e-9);
        }
        // Its width is the rail's chord length at these samples.
        expect(r.railA2D[r.railA2D.length - 1].x).toBeCloseTo(r.railALength, 9);
    });
});

describe('closed forms only for right cylinders and right circular cones', () => {
    it('an oblique cylinder unrolls to its true area, not a rectangle', () => {
        const face = halfCircleLoft(new Vector3(1, 0, 2));
        const r = unfoldFace(face, 64)!;
        // ∫|A′ × d| over the half turn, d = (1, 0, 2): ∫₀^π √(4 + cos²θ) dθ.
        let want = 0;
        const M = 20000;
        for (let k = 0; k < M; k++) want += (Math.sqrt(4 + Math.cos((Math.PI * (k + 0.5)) / M) ** 2) * Math.PI) / M;
        expect(Math.abs(area(r.boundary) / want - 1)).toBeLessThan(5e-4);
        expect(r.exact).toBe(false);
    });

    it('a right cylinder on an arc is exact: its width is the arc length, not a chord sum', () => {
        const face = halfCircleLoft(new Vector3(0, 0, 2));
        const r = unfoldFace(face, 16)!;
        expect(r.exact).toBe(true);
        expect(r.railALength).toBeCloseTo(Math.PI, 12);
        expect(area(r.boundary)).toBeGreaterThan(0);
        const xs = r.railA2D.map((p) => p.x);
        expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(Math.PI, 12);
    });
});
