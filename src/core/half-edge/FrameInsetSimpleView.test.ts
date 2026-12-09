/**
 * ADR-048 frame inset (`offsetFace`) — the inset face's SIMPLE view.
 *
 * ## The finding
 *
 * After a frame inset on a cuboid's top quad, every face read 4/4
 * under `getFaceVertices(f).length` vs `getFaceHalfEdges(f).length`
 * except the new inner face, which read **1/4**. `validateMesh`
 * passed. Every consumer of the simple-view walk (`getFaceVertices`,
 * `getFaceEdges`) — hover picking, face fill,
 * centroid indexing, and `offsetFace` itself (a second frame inset of
 * the inner face bailed on `n < 3`) — saw a one-vertex face.
 *
 * ## The cause
 *
 * Stale ADR-058 Path Y `innerLoopMembership` labels, not the
 * `isSimpleCache`. `offsetFace` built the inner ring one edge at a
 * time and stamped `h1.face = innerFace` straight after linking each
 * edge. `linkEdgePairAtVertex` runs `runSlitHandlingPass`, which reads
 * a face-less edge beside a face-bound one as a slit dangling into
 * that face and labels it. So when edge i was linked at the corner it
 * shares with edge i-1 (already `innerFace`'s), it was labeled as a
 * slit — n-1 of the ring's n half-edges carried labels 0, 1, 2…, and
 * the simple view, which filters labeled half-edges, kept only edge 0.
 * The threaded loop was intact and labels are not a topology rule, so
 * no validator rule could see it.
 *
 * The fix links the whole ring as wires first, then claims it for
 * `innerFace`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';

function cuboidTopFace(mesh: HalfEdgeMesh): Face {
    addCuboidShell(mesh, { min: new Vector3(-1, -1, 0), max: new Vector3(1, 1, 2) });
    const top = [...mesh.faces.values()].find((f) =>
        mesh.getFaceVertices(f).every((v) => v.position.z === 2),
    );
    if (!top) throw new Error('cuboidTopFace: no +Z face on the cuboid');
    return top;
}

function regularPolygonSheet(mesh: HalfEdgeMesh, n: number, r = 3): Face {
    const first = mesh.addVertex(new Vector3(r, 0, 0));
    let prev = first;
    for (let i = 1; i < n; i++) {
        const t = (i / n) * Math.PI * 2;
        prev = mesh.makeEdgeVertex(prev, new Vector3(Math.cos(t) * r, Math.sin(t) * r, 0)).vertex;
    }
    mesh.makeFaceEdge(prev, first);
    return [...mesh.faces.values()][0];
}

/** Every face's simple view must be its whole threaded loop — no slits exist here. */
function expectSimpleViewMatchesThreaded(mesh: HalfEdgeMesh): void {
    for (const f of mesh.faces.values()) {
        const threaded = mesh.getFaceHalfEdges(f, 'outer').length;
        expect(mesh.getFaceVertices(f).length, `face ${f.id} vertices`).toBe(threaded);
        expect(mesh.getFaceEdges(f).length, `face ${f.id} edges`).toBe(threaded);
    }
    // No edge has the same face on both sides (a slit would, under
    // ADR-058 Path Y; since ADR-109 phase 4 a slit is a wire).
    const doubled = [...mesh.halfEdges.values()].filter((h) => h.face !== null && h.twin?.face === h.face);
    expect(doubled).toHaveLength(0);
}

describe('offsetFace (ADR-048 frame inset) — the inset face is not read as slits', () => {
    it('gives the inner face of a cuboid-top inset all four of its vertices', () => {
        const mesh = new HalfEdgeMesh();
        const res = mesh.offsetFace(cuboidTopFace(mesh), 0.3);
        expect(res).not.toBeNull();

        expect(mesh.getFaceVertices(res!.face)).toHaveLength(4);
        expect(mesh.getFaceVertices(res!.face)).toEqual(res!.vertices.slice(1).concat(res!.vertices[0]));
        expectSimpleViewMatchesThreaded(mesh);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('lets the inner face be frame-inset again (it used to bail on n < 3)', () => {
        const mesh = new HalfEdgeMesh();
        const first = mesh.offsetFace(cuboidTopFace(mesh), 0.3);
        expect(first).not.toBeNull();

        const second = mesh.offsetFace(first!.face, 0.2);
        expect(second).not.toBeNull();
        expectSimpleViewMatchesThreaded(mesh);
        expect(validateMesh(mesh, undefined, { checkRotationClosure: true })).toEqual([]);
    });

    it.each([3, 5, 6])('keeps the inner face whole on a free %i-gon sheet', (n) => {
        const mesh = new HalfEdgeMesh();
        const res = mesh.offsetFace(regularPolygonSheet(mesh, n), 0.4);
        expect(res).not.toBeNull();
        expect(mesh.getFaceVertices(res!.face)).toHaveLength(n);
        expectSimpleViewMatchesThreaded(mesh);
    });
});
