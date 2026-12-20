/**
 * A revolve whose profile has free wires hanging off its corners (lines
 * drawn from a corner out in the profile's plane) keeps each wire in its
 * corner's vertex ring, whichever way the solid comes out wound. When the
 * sweep leads with the profile's back, the built solid is turned over
 * (`turnFacesOver`); that rewrote the corners' rings from the turned
 * loops, which do not name the wires, and left each wire's entry leading
 * to a half-edge that now leaves the edge's other end (fuzz hunt bucket
 * 7552245d59: the next ring read threw `foreign-member`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { revolveProfileFaceted } from './Revolve';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { collectVertexRing, isDetachedWire } from './VertexRing';

/** A unit square in the XZ plane, 5 from the z axis, wound one way or the other, with its corners in drawing order. */
function square(mesh: HalfEdgeMesh, reversed: boolean): { face: Face; corners: Vertex[] } {
    const pts = [[4.5, -0.5], [5.5, -0.5], [5.5, 0.5], [4.5, 0.5]].map(([x, z]) => new Vector3(x, 0, z));
    if (reversed) pts.reverse();
    const corners = [mesh.addVertex(pts[0])];
    for (let i = 1; i < pts.length; i++) corners.push(mesh.makeEdgeVertex(corners[i - 1], pts[i]).vertex);
    const face = mesh.makeFaceEdge(corners[3], corners[0]).face!;
    return { face, corners };
}

/** A wire from `v` out to `to` (in the profile's plane, outside the square). */
function wire(mesh: HalfEdgeMesh, v: Vertex, to: [number, number]): void {
    mesh.makeEdgeVertex(v, new Vector3(to[0], 0, to[1]));
}

const WIRES: { name: string; ends: [number, number][] }[] = [
    { name: 'one corner', ends: [[5.5, 1.5]] },
    // Both ends of the top edge: one up, one along the edge's line.
    { name: 'both ends of an edge', ends: [[5.5, 1.5], [3.5, 0.5]] },
    { name: 'every corner', ends: [[4.5, -1.5], [5.5, -1.5], [5.5, 1.5], [4.5, 1.5]] },
];

describe('a revolve keeps the wires at its profile\'s corners in their rings', () => {
    for (const reversed of [false, true]) {
        for (const dir of [1, -1]) {
            for (const { name, ends } of WIRES) {
                it(`${name}, ${reversed ? 'reversed' : 'as drawn'}, axis ${dir > 0 ? '+z' : '−z'}`, () => {
                    const mesh = new HalfEdgeMesh();
                    const { face, corners } = square(mesh, reversed);
                    // Each wire leaves the corner it is nearest.
                    for (const [x, z] of ends) {
                        const from = corners.reduce((a, b) => (Math.hypot(a.position.x - x, a.position.z - z) <= Math.hypot(b.position.x - x, b.position.z - z) ? a : b));
                        wire(mesh, from, [x, z]);
                    }
                    revolveProfileFaceted(mesh, face, { origin: new Vector3(), direction: new Vector3(0, 0, dir) }, 4, Math.PI / 2);
                    const wires = new Set<string>();
                    for (const v of mesh.vertices.values()) {
                        const ring = collectVertexRing(v, mesh.loopWalkBound(), 'test');
                        for (const h of ring) if (isDetachedWire(h)) wires.add(h.id);
                    }
                    // Every wire is still in the ring at both its ends.
                    expect(wires.size).toBe(2 * ends.length);
                    expect(computeSignedVolume(mesh)).toBeGreaterThan(0);
                    expect(validateMesh(mesh)).toEqual([]);
                });
            }
        }
    }
});
