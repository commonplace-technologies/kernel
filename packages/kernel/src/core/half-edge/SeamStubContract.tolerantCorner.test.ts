/**
 * `contractSeamStubs` at a tolerant corner of the other solid. Two faces
 * that meet along a tolerant edge are each cut where a plane crosses them;
 * the imprint puts both cuts' ends on one vertex of the edge when they lie
 * within its band (`vertexBand`: the vertex's tolerance and twice the
 * tube of the trimmed edges at it), while the flat side cuts them at two
 * points and joins those with a short line. That line is a stub: it is
 * contracted when its ends lie within the band the imprint read, and when
 * it is a loose wire between loose wires (a cut not yet dividing its
 * face). ABC 00068663, subtract-box#0: a box across a thread's patch
 * seam, seven such stubs 2e-6 to 1.04e-5 long at tubes of about 7.4e-6.
 * A stub at an exact vertex is a real short seam, and stays.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { contractSeamStubs } from './SeamStubContract';
import { vertexTolerance } from './TouchBand';
import { validateMesh } from './MeshValidator';

/** Loose wires `far0 → p → q → far1`: the cut on the flat side, `p → q` its stub. */
function flatSide(p: Vector3, q: Vector3, far0: Vector3, far1: Vector3) {
    const mesh = new HalfEdgeMesh();
    const a = mesh.makeEdgeVertex(mesh.addVertex(far0), p);
    const stub = mesh.makeEdgeVertex(a.vertex, q);
    const b = mesh.makeEdgeVertex(stub.vertex, far1);
    return { mesh, seams: [a.edge, stub.edge, b.edge], stub: stub.edge, p: a.vertex };
}

/** Loose wires `far0 ← v → far1`: the other solid's two cuts, ending on one vertex `v` at `at`. */
function curvedSide(at: Vector3, far0: Vector3, far1: Vector3): { mesh: HalfEdgeMesh; seams: HalfEdge[]; v: Vertex } {
    const mesh = new HalfEdgeMesh();
    const v = mesh.addVertex(at);
    const a = mesh.makeEdgeVertex(v, far0);
    const b = mesh.makeEdgeVertex(v, far1);
    return { mesh, seams: [a.edge, b.edge], v };
}

describe('contractSeamStubs at a tolerant corner', () => {
    const tol = 1.6e-7;
    const at = new Vector3(0, 0, 0), far0 = new Vector3(-0.02, 0.04, 0), far1 = new Vector3(0.02, 0.04, 0);

    it('contracts a loose stub within the vertex tolerance', () => {
        const other = curvedSide(at, far0, far1);
        other.v.tol = 3e-6;
        const side = flatSide(at.clone(), new Vector3(2e-6, 0, 0), far0, far1);
        expect(contractSeamStubs(side.mesh, [side.stub], side.seams, other.seams, tol)).toBe(1);
        expect(side.mesh.vertices.size).toBe(3);
        expect(side.mesh.halfEdges.size).toBe(4);
        expect([...side.mesh.halfEdges.values()].filter((h) => h.twin!.vertex === side.p)).toHaveLength(2);
        expect(validateMesh(side.mesh).map(String)).toEqual([]);
    });

    it('reads the tube of the trimmed edges at the vertex, as the imprint did', () => {
        const other = curvedSide(at, far0, far1);
        // A trimmed edge at the vertex held to a tube of 5e-6: its band is 1e-5, its tolerance 0.
        const trimmed = other.mesh.makeEdgeVertex(other.v, new Vector3(0, -0.04, 0)).edge;
        trimmed.paramTrim = { tolerance: 5e-6 } as HalfEdge['paramTrim'];
        expect(vertexTolerance(other.v)).toBe(0);
        const side = flatSide(at.clone(), new Vector3(8e-6, 0, 0), far0, far1);
        expect(contractSeamStubs(side.mesh, [side.stub], side.seams, other.seams, tol)).toBe(1);
        // The cut that ended at the stub's far end runs on from the kept vertex, held to the distance it moved.
        expect(vertexTolerance(side.p)).toBeCloseTo(8e-6, 12);
    });

    it('contracts a stub no longer than two bands that its neighbors miss their partners by', () => {
        // ABC 0007 00075507: each seam beside the stub misses its partner's far end by the stub's length, 1.01 bands, so
        // neither end can be kept at the band alone.
        const t = 1e-7, s = 1.5e-7;
        const other = curvedSide(at, far0, far1);
        other.v.tol = t;
        const side = flatSide(at.clone(), new Vector3(s, 0, 0), far0.clone().add(new Vector3(0, s, 0)), far1.clone().add(new Vector3(0, s, 0)));
        expect(contractSeamStubs(side.mesh, [side.stub], side.seams, other.seams, t)).toBe(1);
    });

    it('keeps a stub at an exact vertex: a real short seam', () => {
        const other = curvedSide(at, far0, far1);
        const side = flatSide(at.clone(), new Vector3(2e-6, 0, 0), far0, far1);
        expect(contractSeamStubs(side.mesh, [side.stub], side.seams, other.seams, tol)).toBe(0);
        expect(side.mesh.halfEdges.size).toBe(6);
    });
});
