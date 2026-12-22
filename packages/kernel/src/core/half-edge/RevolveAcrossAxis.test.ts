/**
 * ADR-108 Layer 4 — `RevolveAcrossAxis.ts`: a profile its axis crosses is
 * revolved as the union of what each side sweeps.
 *
 * Three frames: axis-aligned at the origin; rotated about a skew axis and
 * off the origin; building scale, tilted and off the origin. Volumes are
 * the faceted closed forms: a profile edge at radius `R` revolved through
 * `θ` in `N` segments sweeps `(N/2)·sin(θ/N)·R²` per unit height.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { planRevolveAcrossAxis, revolveAcrossAxis, wireMeetsAxis, REVOLVE_ACROSS_AXIS_MESSAGES } from './RevolveAcrossAxis';
import { FRAMES, handFace, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { OPTS, topo } from './MeshCheck.testutil';

const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);

function flat(mesh: HalfEdgeMesh, f: Frame, pts: Vector3[]): Face {
    return handFace(mesh, pts.map((p) => f.map(p)), () => ({ kind: 'planar' }));
}

/** The local z axis, from z = −1. */
const zAxis = (f: Frame) => ({ origin: f.map(v3(0, 0, -1)), direction: f.dir(v3(0, 0, 1)) });

/** Faceted volume of a rectangle r ∈ [0, R], height 1, revolved through θ in N segments. */
const wedge = (R: number, theta: number, N: number) => (N / 2) * Math.sin(theta / N) * R * R;

describe.each(FRAMES)('RevolveAcrossAxis — $name', (f: Frame) => {
    it.each([
        { name: 'a full turn', theta: 2 * Math.PI, V: 100, E: 240, F: 144 },
        { name: 'a quarter turn', theta: Math.PI / 2, V: 104, E: 248, F: 148 },
    ])('a rectangle straddling its axis, $name: two closed solids, each wound outward, the closed-form volume', ({ theta, V, E, F }) => {
        const mesh = new HalfEdgeMesh();
        // x ∈ [−1, 2], z ∈ [0, 1] in the plane y = 0: radius 2 on one side, 1 on the other.
        const face = flat(mesh, f, [v3(-1, 0, 0), v3(2, 0, 0), v3(2, 0, 1), v3(-1, 0, 1)]);
        const plan = planRevolveAcrossAxis(mesh, { kind: 'face', face }, zAxis(f));
        expect(plan.kind).toBe('plan');
        if (plan.kind !== 'plan') return;
        expect(plan.plan.chains.map((c) => c.length)).toEqual([4, 4]);
        const made = revolveAcrossAxis(mesh, plan.plan, zAxis(f), 24, theta);
        expect(made.pieces).toBe(2);
        // The profile is consumed; two shells, sharing nothing.
        expect(mesh.faces.has(face.id)).toBe(false);
        expect(topo(mesh)).toEqual({ V, E, F, H: 0, C: 2 });
        expect(validateMesh(mesh, '+1', { ...OPTS, expectClosed: true })).toEqual([]);
        const k3 = f.k ** 3;
        expect(computeSignedVolume(mesh) / k3).toBeCloseTo(wedge(2, theta, 24) + wedge(1, theta, 24), 9);
    });

    it('a wire through its axis is revolved in two pieces, each with a pole where it met the axis', () => {
        const mesh = new HalfEdgeMesh();
        const pts = [v3(-2, 0, 6), v3(-1, 0, 7), v3(1, 0, 8), v3(2, 0, 9)];
        const verts = pts.map((p) => mesh.addVertex(f.map(p)));
        const edgeIds: string[] = [];
        for (let i = 1; i < verts.length; i++) edgeIds.push(mesh.makeFaceEdge(verts[i - 1], verts[i]).id);
        expect(wireMeetsAxis(verts.map((v) => v.position), zAxis(f))).toBe(true);
        const plan = planRevolveAcrossAxis(mesh, { kind: 'wire', vertices: verts, edgeIds }, zAxis(f));
        if (plan.kind !== 'plan') throw new Error(plan.message);
        // Cut at (0, 0, 7.5): two pieces of three points, each ending on the axis.
        expect(plan.plan.chains.map((c) => c.length)).toEqual([3, 3]);
        const meet = plan.plan.chains[0][2];
        const local = meet.clone().sub(f.map(v3(0, 0, 0)));
        expect(local.distanceTo(f.dir(v3(0, 0, 7.5)).multiplyScalar(f.k))).toBeLessThan(1e-9 * f.k * 10);
        revolveAcrossAxis(mesh, plan.plan, zAxis(f), 24, 2 * Math.PI);
        // Each piece: a band (24 quads) and a fan (24 triangles) on 49 vertices.
        expect(topo(mesh)).toEqual({ V: 98, E: 192, F: 96, H: 0, C: 2 });
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a wire touching its axis at a corner (not through it) is revolved in two pieces, where revolveOpenProfile refused the interior pole', () => {
        const mesh = new HalfEdgeMesh();
        const verts = [v3(1, 0, 0), v3(0, 0, 1), v3(1, 0, 2)].map((p) => mesh.addVertex(f.map(p)));
        expect(wireMeetsAxis(verts.map((v) => v.position), zAxis(f))).toBe(true);
        const plan = planRevolveAcrossAxis(mesh, { kind: 'wire', vertices: verts, edgeIds: [] }, zAxis(f));
        if (plan.kind !== 'plan') throw new Error(plan.message);
        expect(plan.plan.chains.map((c) => c.length)).toEqual([2, 2]);
        revolveAcrossAxis(mesh, plan.plan, zAxis(f), 24, 2 * Math.PI);
        // Two cones, apex to apex, each 24 triangles on 25 vertices.
        expect(topo(mesh)).toEqual({ V: 50, E: 96, F: 48, H: 0, C: 2 });
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a wire clear of its axis meets it nowhere, so it is revolved whole', () => {
        const pts = [v3(1, 0, 0), v3(2, 0, 1), v3(1, 0, 2)].map((p) => f.map(p));
        expect(wireMeetsAxis(pts, zAxis(f))).toBe(false);
        // Ends ON the axis are poles, not crossings.
        expect(wireMeetsAxis([v3(0, 0, 0), v3(1, 0, 1), v3(0, 0, 2)].map((p) => f.map(p)), zAxis(f))).toBe(false);
    });

    it('refused, with the sentence: an axis through the face out of its plane, a profile sharing an edge (an outline it crosses four times is planned)', () => {
        const pierced = new HalfEdgeMesh();
        const sq = flat(pierced, f, [v3(-1, -1, 0), v3(1, -1, 0), v3(1, 1, 0), v3(-1, 1, 0)]);
        expect(planRevolveAcrossAxis(pierced, { kind: 'face', face: sq }, zAxis(f)))
            .toEqual({ kind: 'refused', reason: 'axis-pierces-face', message: REVOLVE_ACROSS_AXIS_MESSAGES['axis-pierces-face'] });

        // A U in the plane y = 0, its two arms crossed by an axis along x at z = 2.
        const u = new HalfEdgeMesh();
        const U = flat(u, f, [v3(-2, 0, 0), v3(2, 0, 0), v3(2, 0, 3), v3(1, 0, 3), v3(1, 0, 1), v3(-1, 0, 1), v3(-1, 0, 3), v3(-2, 0, 3)]);
        const xAxis = { origin: f.map(v3(-5, 0, 2)), direction: f.dir(v3(1, 0, 0)) };
        // Planned since issue 871: four runs, the notch's foot nested in the base below the axis.
        const four = planRevolveAcrossAxis(u, { kind: 'face', face: U }, xAxis);
        if (four.kind !== 'plan') throw new Error(four.message);
        expect(four.plan.chains).toHaveLength(4);
        expect([...four.plan.nesting!].map((n) => n.depth).sort()).toEqual([0, 0, 0, 1]);
        // The same U about the vertical axis through its middle is crossed twice: fine.
        expect(planRevolveAcrossAxis(u, { kind: 'face', face: U }, zAxis(f)).kind).toBe('plan');

        // Two rectangles drawn edge to edge (sharing the edge x = 2).
        const shared = new HalfEdgeMesh();
        const p = [v3(-1, 0, 0), v3(2, 0, 0), v3(2, 0, 1), v3(-1, 0, 1), v3(3, 0, 0), v3(3, 0, 1)]
            .map((q) => shared.addVertex(f.map(q)));
        for (const [i, j] of [[0, 1], [1, 2], [2, 3], [3, 0], [1, 4], [4, 5], [5, 2]]) shared.makeFaceEdge(p[i], p[j]);
        expect(shared.faces.size).toBe(2);
        const left = [...shared.faces.values()].find((x) => shared.getFaceVertices(x).some((v) => v === p[0]))!;
        expect(planRevolveAcrossAxis(shared, { kind: 'face', face: left }, zAxis(f)))
            .toMatchObject({ kind: 'refused', reason: 'profile-shares-edges' });
    });
});
