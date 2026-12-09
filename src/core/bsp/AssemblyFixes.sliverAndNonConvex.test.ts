/**
 * Two BSP assembly defects found by ADR-026 §G slice 4 (the Offset sweep),
 * both independent of it.
 *
 * **1. A zero-area sliver folded into the wrong neighbor.** The
 * T-junction pass leaves needle triangles: three collinear vertices. A
 * needle lies on one line, which is in the plane of every face it touches,
 * so the coplanar merge folded it into whichever neighbor it met first.
 * Folded across its SHORT edge into a face of another plane, that face's
 * loop runs out to the needle's far vertex and back: a zero-area spur
 * lying across the face that really owns the stretch. Seen where a flat
 * annulus meets a faceted wall (a pipe's end): the wall facet picked up a
 * spur across the annulus, out to the other wall. `MergeController` now
 * folds a sliver across the edge that spans it first.
 *
 * **2. A coplanar fragment against a NON-CONVEX opposing face was taken
 * whole.** `CoplanarResolve` clips an on-plane fragment by the opposing
 * coplanar extent only when that extent is one convex region; otherwise it
 * applied the coincident rule to the whole fragment, dropping the part of
 * it that overlaps nothing (a box standing on a notched top face and
 * overhanging the notch lost its floor there). The fragment is now clipped
 * by the opposing fragments one at a time (each is convex).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh, computeSignedVolume, computeEulerPoincareCounts } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { meshDifference, meshUnion, meshIntersection } from './MeshBoolean';

const T = 240_000;

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}
const cylinder = (r: number, z0: number, z1: number): HalfEdgeMesh =>
    buildMonogonSolid({ radius: r, height: z1 - z0, center: new Vector3(0, 0, z0) }).mesh;

/** Does a face's loop double back on itself at a vertex (a zero-area spur)? */
function hasSpur(mesh: HalfEdgeMesh, face: Face): boolean {
    const loops = [mesh.getFaceHalfEdges(face, 'outer')];
    for (let i = 0; i < face.innerLoops.length; i++) loops.push(mesh.getFaceHalfEdges(face, i));
    for (const loop of loops) {
        if (loop.some((h) => h.curve.type !== 'line')) continue;
        for (let k = 0; k < loop.length; k++) {
            const a = loop[(k - 1 + loop.length) % loop.length].vertex.position;
            const b = loop[k].vertex.position;
            const c = loop[(k + 1) % loop.length].vertex.position;
            const into = new Vector3().subVectors(b, a), out = new Vector3().subVectors(c, b);
            if (into.lengthSq() === 0 || out.lengthSq() === 0) continue;
            // Straight back the way it came.
            if (into.normalize().dot(out.normalize()) < -0.999999) return true;
        }
    }
    return false;
}

describe('BSP assembly — a zero-area sliver folds across the edge that spans it', () => {
    it('a pipe cut from two cylinders has no facet with a spur across its end annulus', () => {
        const r = meshDifference(cylinder(5.5, -1, 9), cylinder(4, -2, 10));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(r.mesh).G).toBe(1);
        const spurred = [...r.mesh.faces.values()].filter((f) => hasSpur(r.mesh, f));
        expect(spurred.length).toBe(0);
        // Every vertex of a wall facet stands on its own wall: within a
        // chord's sag of radius 4 or 5.5, never a facet of one reaching the other.
        for (const f of r.mesh.faces.values()) {
            const radii = r.mesh.getFaceVertices(f, 'outer').map((v) => Math.hypot(v.position.x, v.position.y));
            const flatEnd = r.mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - (-1)) < 1e-9)
                || r.mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - 9) < 1e-9);
            if (flatEnd) continue;
            const spread = Math.max(...radii) - Math.min(...radii);
            expect(spread).toBeLessThan(0.1);
        }
    }, T);

    it('with the curved re-fit on, the pipe comes back as two walls and two annuli', () => {
        const r = meshDifference(cylinder(5.5, -1, 9), cylinder(4, -2, 10), { refitCurvedFaces: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(r.mesh.faces.size).toBe(4);
        const want = Math.PI * (5.5 ** 2 - 4 ** 2) * 10;
        expect(Math.abs(computeSignedVolume(r.mesh) - want) / want).toBeLessThan(5e-3);
    }, T);
});

describe('BSP assembly — a coplanar fragment is clipped by a non-convex opposing face', () => {
    /** A 10 × 10 × 8 block with a notch down through its top on the +y side:
     * the top face is a U, not convex. */
    const notched = (): HalfEdgeMesh => {
        const r = meshDifference(box([-5, -5, 0], [5, 5, 8]), box([-1.5, 3, 4.8], [1.5, 7, 10]));
        if (!r.ok) throw new Error('fixture failed');
        return r.mesh;
    };
    const NOTCHED = 800 - 3 * 2 * 3.2;

    it('union with a box standing on the top face and overhanging the notch', () => {
        // Its floor lies in the top face's plane: over the U it is
        // coincident (and dissolves), over the notch it is a real face.
        const r = meshUnion(notched(), box([-4, -4, 8], [4, 4.5, 10]));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(NOTCHED + 8 * 8.5 * 2, 6);
    }, T);

    it('union with a box flush INSIDE the top face, reaching across the notch', () => {
        // Its top lies in the top face's plane, same way up; it fills the
        // notch between x = ±1 down to z = 5.
        const r = meshUnion(notched(), box([-1, -4, 5], [1, 4.5, 8]));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        // Added: the part of the box inside the notch, x ∈ [−1, 1], y ∈ [3, 4.5], z ∈ [5, 8].
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(NOTCHED + 2 * 1.5 * 3, 6);
    }, T);

    it('difference and intersection with the same boxes', () => {
        const d = meshDifference(notched(), box([-4, -4, 6], [4, 4.5, 8]));
        expect(d.ok).toBe(true);
        if (d.ok) {
            expect(validateMesh(d.mesh, '+1', { expectClosed: true })).toEqual([]);
            // Removed: the box where the block is — all of it but the notch's share.
            expect(computeSignedVolume(d.mesh)).toBeCloseTo(NOTCHED - (8 * 8.5 * 2 - 3 * 1.5 * 2), 6);
        }
        const i = meshIntersection(notched(), box([-4, -4, 6], [4, 4.5, 8]));
        expect(i.ok).toBe(true);
        if (i.ok) {
            expect(validateMesh(i.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(i.mesh)).toBeCloseTo(8 * 8.5 * 2 - 3 * 1.5 * 2, 6);
        }
    }, T);
});
