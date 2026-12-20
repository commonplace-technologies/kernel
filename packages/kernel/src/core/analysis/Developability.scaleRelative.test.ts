/**
 * ADR-083 Phase 2, Wave 2 — the analysis gates read the face's own size.
 *
 * - `analyzeDevelopability` answers the same at every scale. Its verdict on
 *   a general ruled face is the development's torsal test (a volume sine,
 *   scale-free); its curvature fallback bounds `|K| · L²` (`L` the rails'
 *   extent), not `|K|`: Gaussian curvature is a length⁻², so the absolute
 *   `1e-4` read a 2 mm patch ~10⁵ times too curved and a 100 m one ~10⁴
 *   times too flat.
 * - `unfoldFace`'s apex estimate compares the rulings' sin², not the raw
 *   `|d0|²|d1|² sin²θ` (a length⁴), so a 2 mm cone's rulings no longer
 *   read as parallel and unfold as a rectangle.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { isRuledSurface } from '../half-edge/FaceSurface';
import { analyzeDevelopability } from './Developability';
import { unfoldFace } from './Unfold';

/** Two semicircles of radius `s`, the second `2s` up and tilted by `tilt` about x, lofted. */
function tiltedLoft(s: number, tilt: number): Face {
    const mesh = new HalfEdgeMesh();
    const o = new Vector3(3, -2, 1).multiplyScalar(s);
    const arc = (c: Vector3, n: Vector3): ArcCurve => ({
        type: 'arc', center: c.clone().multiplyScalar(s).add(o), normal: n, radius: s,
        startAngle: Math.PI, sweepAngle: -Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    const at = (x: number, z: number) => new Vector3(x, 0, z).multiplyScalar(s).add(o);
    const hA = mesh.makeArcEdge(mesh.addVertex(at(-1, 0)), mesh.addVertex(at(1, 0)), arc(new Vector3(0, 0, 0), new Vector3(0, 0, 1)), true);
    const nB = new Vector3(0, -Math.sin(tilt), Math.cos(tilt));
    const hB = mesh.makeArcEdge(mesh.addVertex(at(-1, 2)), mesh.addVertex(at(1, 2)), arc(new Vector3(0, 0, 2), nB), true);
    return mesh.loftBetweenEdges(hA, hB.twin!)!;
}

/** A half cone: a half-disc of radius `s` extruded `2s` with a 0.5 taper. */
function halfCone(s: number): Face {
    const mesh = new HalfEdgeMesh();
    const o = new Vector3(3, -2, 1).multiplyScalar(s);
    const v1 = mesh.addVertex(new Vector3(-s, 0, 0).add(o));
    const v2 = mesh.addVertex(new Vector3(s, 0, 0).add(o));
    mesh.makeFaceEdge(v1, v2);
    mesh.makeArcEdge(v1, v2, {
        type: 'arc', center: o.clone(), normal: new Vector3(0, 0, 1), radius: s,
        startAngle: Math.PI, sweepAngle: -Math.PI, refAxis: new Vector3(1, 0, 0),
    }, false, true);
    const digon = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === 2)!;
    mesh.extrudeFace(digon, 2 * s, undefined, 0.5);
    return [...mesh.faces.values()].find((f) => isRuledSurface(f.surface))!;
}

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('analysis at %s scale behaves as at unit scale', (_label, s) => {
    it('a loft twisted by 0.6 rad is not developable', () => {
        expect(analyzeDevelopability(tiltedLoft(s, 0.6)).isDevelopable).toBe(false);
    });

    it('a loft twisted by 0.1 rad is not developable either', () => {
        // The verdict is the development's
        // torsal test, the one the flat pattern unrolls by. `|K|·L² ≤ 1e-4`
        // on eight samples used to call this face developable.
        expect(analyzeDevelopability(tiltedLoft(s, 0.1)).isDevelopable).toBe(false);
    });

    it('an untilted loft (a half cylinder) is developable', () => {
        expect(analyzeDevelopability(tiltedLoft(s, 0)).isDevelopable).toBe(true);
    });

    it('a cone unfolds to an annular sector (its inner rail half the outer)', () => {
        const r = unfoldFace(halfCone(s))!;
        expect(r).not.toBeNull();
        const len = (pts: { distanceTo(p: unknown): number }[]) =>
            pts.slice(1).reduce((acc, p, i) => acc + p.distanceTo(pts[i]), 0);
        expect(len(r.railB2D) / len(r.railA2D)).toBeCloseTo(0.5, 2);
    });
});
