/**
 * A planar face's outer loop is read with its curved edges densified, a
 * Bézier edge as an arc is. Read as their chords, the Bézier edges cut off
 * the strip between each curve and its chord: a point there was `outside`.
 *
 * NIST CTC 02 AP242-e2 (the corpus box subtract): a flat ledge bounded by
 * rational cubic quarter-circles; the exact Boolean clipped the cutter's
 * plane line to the ledge, dropped the stretch across that strip, and left
 * the line and the cut through the round beside it as dangling wires on
 * both solids (the post-imprint check: Euler–Poincaré genus 11.5).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { RationalBezierCubic } from './EdgeCurve';
import { pointInFaceTrimmedTriState } from './PointLocation';

/**
 * The exact quarter circle of radius 1 about the origin, (1, 0) to (0, 1),
 * as a rational cubic: the rational quadratic (weights 1, √½, 1) raised a degree.
 */
function quarterCircle(): RationalBezierCubic {
    const w1 = Math.SQRT1_2;
    const p0 = new Vector3(1, 0, 0), p1 = new Vector3(1, 1, 0), p2 = new Vector3(0, 1, 0);
    const wa = (1 + 2 * w1) / 3, wb = (2 * w1 + 1) / 3;
    const qa = p0.clone().add(p1.clone().multiplyScalar(2 * w1)).divideScalar(3 * wa);
    const qb = p1.clone().multiplyScalar(2 * w1).add(p2).divideScalar(3 * wb);
    return { type: 'rational-bezier-cubic', controls: [p0, qa, qb, p2], weights: [1, wa, wb, 1] };
}

/** The quarter disc: two radii and the arc between them, the arc a rational cubic. */
function quarterDisc(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const o = mesh.addVertex(new Vector3(0, 0, 0));
    const a = mesh.makeEdgeVertex(o, new Vector3(1, 0, 0)).vertex;
    const b = mesh.makeEdgeVertex(a, new Vector3(0, 1, 0)).vertex;
    mesh.makeFaceEdge(b, o);
    const face = [...mesh.faces.values()][0];
    const arc = mesh.getFaceHalfEdges(face, 'outer').find((h) => {
        const ends = [h.twin!.vertex, h.vertex];
        return ends.includes(a) && ends.includes(b);
    })!;
    const curve = quarterCircle();
    arc.curve = curve;
    arc.twin!.curve = curve;
    return { mesh, face };
}

describe('planar containment: Bézier edges are read as curves, not chords', () => {
    it('the curve really is the quarter circle', () => {
        const c = quarterCircle();
        const at = (t: number) => {
            const b = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3].map((x, i) => x * c.weights[i]);
            const s = b.reduce((x, y) => x + y, 0);
            return c.controls.reduce((p, q, i) => p.add(q.clone().multiplyScalar(b[i] / s)), new Vector3());
        };
        for (const t of [0.1, 0.3, 0.5, 0.8]) expect(at(t).length()).toBeCloseTo(1, 12);
    });

    it('a point between the arc and its chord is inside', () => {
        const { mesh, face } = quarterDisc();
        // 0.85 from the center, 0.2 past the chord x + y = 1.
        expect(pointInFaceTrimmedTriState(mesh, new Vector3(0.6, 0.6, 0), face)).toBe('inside');
        expect(pointInFaceTrimmedTriState(mesh, new Vector3(0.95, 0.2, 0), face)).toBe('inside');
    });

    it('a point past the arc is outside, and one inside the chord is inside', () => {
        const { mesh, face } = quarterDisc();
        expect(pointInFaceTrimmedTriState(mesh, new Vector3(0.75, 0.75, 0), face)).toBe('outside');
        expect(pointInFaceTrimmedTriState(mesh, new Vector3(0.3, 0.3, 0), face)).toBe('inside');
    });
});
