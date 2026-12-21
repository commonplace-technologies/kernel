/**
 * Plan 080 P4c: an erase off the z = 0 sketch plane goes through its own
 * plane's arrangement (the cluster of faces on the edge's plane), and a
 * selection that mixes edges needing a merge with edges that merge
 * nothing is split: the merges through the arrangement, then the rest by
 * the plain kill (`BoundaryErase`). Before, both went to the legacy
 * per-edge erase.
 *
 * On a tilted plane the arrangement works in the plane's own frame, so
 * corners in a line in 3D come out off it by rounding. It tested "in a
 * line" exactly and kept the split corners a removed line left on the
 * outline; it now tests the distance from the chord within the plane
 * tolerance, and heals them as the legacy erase did.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { setEngineTally } from '../arrangement/EngineTally';
import { eraseEdges } from './EraseController';

// A tilted frame off the origin: nothing lies on the z = 0 sketch plane.
const u = new Vector3(0.62, 0.71, 0.33).normalize();
const n = u.clone().cross(new Vector3(-0.4, 0.2, 0.9)).normalize();
const w = n.clone().cross(u).normalize();
const at = (x: number, y: number) => new Vector3(13.75, -6.25, 4.5).addScaledVector(u, x).addScaledVector(w, y);

/** A 4 × 3 rectangle on the tilted plane, divided by a line at y = 1, with a wire off its plane from (2, 3). */
function dividedSheet(): { mesh: HalfEdgeMesh; vertex: (x: number, y: number) => Vertex } {
    const mesh = new HalfEdgeMesh();
    const vertex = (x: number, y: number) => mesh.findVertexAt(at(x, y), 1e-6) ?? mesh.addVertex(at(x, y));
    const draw = (a: Vertex, b: Vertex) => sketchDrawSegment(mesh, a, b);
    const ring: Array<[number, number]> = [[0, 0], [4, 0], [4, 1], [4, 3], [2, 3], [0, 3], [0, 1]];
    for (let i = 0; i < ring.length; i++) draw(vertex(...ring[i]), vertex(...ring[(i + 1) % ring.length]));
    draw(vertex(0, 1), vertex(4, 1));
    const off = mesh.addVertex(at(2, 3).addScaledVector(n, 2));
    draw(vertex(2, 3), off);
    return { mesh, vertex };
}

function edgeBetween(mesh: HalfEdgeMesh, a: Vertex, b: Vertex): HalfEdge {
    const h = [...mesh.halfEdges.values()].find((x) => x.twin?.vertex === a && x.vertex === b);
    if (!h) throw new Error('no edge');
    return h;
}

function tallied(run: () => void): Record<string, number> {
    const counts: Record<string, number> = {};
    setEngineTally((e) => { counts[e] = (counts[e] ?? 0) + 1; });
    try { run(); } finally { setEngineTally(null); }
    return counts;
}

describe('one erase: off the sketch plane, and mixed selections', () => {
    it('a line dividing a tilted sheet merges its faces and heals its ends on the outline', () => {
        const { mesh, vertex } = dividedSheet();
        expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size]).toEqual([8, 9, 2]);
        const bar = edgeBetween(mesh, vertex(0, 1), vertex(4, 1));
        const counts = tallied(() => {
            expect(eraseEdges(mesh, new Set([bar.id]))).toEqual({ edgesErased: 1, facesMerged: 1, facesDeleted: 0 });
        });
        expect(counts['erase:routed']).toBe(1);
        expect(counts['erase:legacy']).toBeUndefined();
        // (0, 1) and (4, 1) are healed; (2, 3) keeps its wire.
        expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size]).toEqual([6, 6, 1]);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('the dividing line and the wire off the plane, in one selection, in either order', () => {
        for (const wireFirst of [false, true]) {
            const { mesh, vertex } = dividedSheet();
            const bar = edgeBetween(mesh, vertex(0, 1), vertex(4, 1)).id;
            const wire = [...mesh.halfEdges.values()].find((h) => h.twin?.vertex === vertex(2, 3) && h.face === null && h.twin.face === null)!.id;
            const counts = tallied(() => {
                const r = eraseEdges(mesh, new Set(wireFirst ? [wire, bar] : [bar, wire]));
                expect(r).toEqual({ edgesErased: 2, facesMerged: 1, facesDeleted: 0 });
            });
            expect(counts['erase:legacy']).toBeUndefined();
            // The outline's own corners only: the rectangle.
            expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size]).toEqual([4, 4, 1]);
            expect(validateMesh(mesh)).toEqual([]);
        }
    });
});
