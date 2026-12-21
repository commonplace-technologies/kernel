/**
 * Erasing the edge between two flat faces heals them into one only when
 * they lie on one plane, read as the arrangement reads a cluster: every
 * loop vertex within the scale-relative plane tolerance. Normals agreeing
 * within `coplanarNormalDot` (about 2.56°) alone let two faces meeting at
 * 2.5° merge, and the heal then dropped the two corners on the shared
 * edge: on a 1000-unit sheet they ended 21.8 units off the merged face.
 * Faces at an angle now go, as `docs/kernel/ERASE.md` says (and as they
 * did from 2.57° up).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { erase, meshVerbContext } from '../kernelApi';

type P = [number, number, number];

/** Two `size` squares sharing the edge x = size, the second turned up `deg` about it; tilted 0.3 rad about x when `tilt`. */
function crease(size: number, deg: number, tilt: boolean): { mesh: HalfEdgeMesh; shared: string } {
    const mesh = new HalfEdgeMesh();
    const weld = (p: P): Vertex => mesh.findVertexAt(new Vector3(...p), 1e-9 * size) ?? mesh.addVertex(new Vector3(...p));
    const t = (deg * Math.PI) / 180;
    const c = Math.cos(0.3), s = Math.sin(0.3);
    const place = (p: P): P => (tilt ? [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c] : p);
    const far = size + size * Math.cos(t), up = size * Math.sin(t);
    const a: P[] = [[0, 0, 0], [size, 0, 0], [size, size, 0], [0, size, 0]];
    const b: P[] = [[size, 0, 0], [far, 0, up], [far, size, up], [size, size, 0]];
    for (const loop of [a, b]) for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, weld(place(loop[i])), weld(place(loop[(i + 1) % 4])));
    const [e0, e1] = [place([size, 0, 0]), place([size, size, 0])].map((p) => new Vector3(...p));
    const near = (p: Vector3, q: Vector3) => p.distanceTo(q) <= 1e-9 * size;
    const h = [...mesh.halfEdges.values()].find((x) => x.face && x.twin?.face && near(x.twin.vertex.position, e0) && near(x.vertex.position, e1));
    if (!h) throw new Error('no shared edge');
    return { mesh, shared: h.id };
}

beforeAll(async () => {
    await loadCurveIntersectionSolver();
});

describe('erase of the edge between two flat faces', () => {
    for (const size of [1, 1000]) {
        for (const tilt of [false, true]) {
            it(`heals faces in one plane (size ${size}, tilted ${tilt})`, async () => {
                for (const deg of [0, 1e-7]) {
                    const { mesh, shared } = crease(size, deg, tilt);
                    const done = await erase(meshVerbContext(mesh), { entityIds: [shared] });
                    expect(done.ok).toBe(true);
                    expect(mesh.faces.size).toBe(1);
                    expect(validateMesh(mesh)).toEqual([]);
                }
            });

            it(`takes both faces when they meet at an angle (size ${size}, tilted ${tilt})`, async () => {
                for (const deg of [1e-3, 0.5, 2.5, 3]) {
                    const { mesh, shared } = crease(size, deg, tilt);
                    const done = await erase(meshVerbContext(mesh), { entityIds: [shared] });
                    expect(done.ok).toBe(true);
                    if (!done.ok) continue;
                    expect(done.value.facesMerged).toBe(0);
                    expect(done.value.facesDeleted).toBe(2);
                    expect(mesh.faces.size).toBe(0);
                    // Every corner stays where it was: the other edges are lines now.
                    expect(mesh.vertices.size).toBe(6);
                    expect(validateMesh(mesh)).toEqual([]);
                }
            });
        }
    }
});
