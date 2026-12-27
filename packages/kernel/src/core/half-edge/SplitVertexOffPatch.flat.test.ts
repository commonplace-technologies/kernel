/**
 * `tolerateSplitOffPatch` beside a flat face: a cut's corner solved within
 * the Boolean's tolerance (of the whole part) but off a small face's plane
 * by more than that face's own band is a tolerant vertex, so the face
 * still holds its points (ABC 00067966, both of its flank pushes: every
 * later curve on the face was skipped as outside it).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { pointInFaceTrimmedTriState } from './PointLocation';
import { tolerateSplitOffPatch } from './SplitVertexOffPatch';

/** The tolerance of a Boolean on a part 130 across. */
const TOL = 1.3e-4;

/** A 5 × 5 × 5 block, one top edge split at a point `off` above the top. */
function split(off: number): { mesh: HalfEdgeMesh; h: HalfEdge; v: Vertex; inTop: () => string } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(5, 5, 5) });
    for (const f of mesh.faces.values()) f.surface = { kind: 'planar' };
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === 5))!;
    const h = mesh.getFaceHalfEdges(top, 'outer')[0];
    const v = mesh.splitEdge(h, h.vertex.position.clone().add(h.twin!.vertex.position).multiplyScalar(0.5));
    v.position.z += off;
    return { mesh, h, v, inTop: () => pointInFaceTrimmedTriState(mesh, new Vector3(2, 3, 5), top) };
}

describe('tolerateSplitOffPatch beside a flat face', () => {
    it('gives the vertex its standoff, and the face holds its points again', () => {
        const { mesh, h, v, inTop } = split(1.5e-4);
        expect(inTop()).toBe('outside');
        tolerateSplitOffPatch(mesh, h, v, TOL);
        expect(v.tol).toBeGreaterThan(5e-5);
        expect(v.tol).toBeLessThanOrEqual(1.5e-4);
        expect(inTop()).toBe('inside');
    });

    it('leaves a vertex on the plane exact', () => {
        const { mesh, h, v } = split(0);
        tolerateSplitOffPatch(mesh, h, v, TOL);
        expect(v.tol).toBeUndefined();
    });

    it('leaves one farther off than the welds allow', () => {
        const { mesh, h, v } = split(0.1);
        tolerateSplitOffPatch(mesh, h, v, TOL);
        expect(v.tol).toBeUndefined();
    });
});
