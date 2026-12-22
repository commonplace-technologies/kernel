/**
 * Plan 080 P7: a segment that leaves the faces of its plane. A line from
 * inside a box's top out past its edge, or one across the whole top from
 * outside to outside, used to go to the legacy draw: the top's plane
 * declines a segment partly outside its faces, and the edge-crossing split
 * skipped the top's edges as the plane's own. It is now split where it
 * crosses the top's edge, and each piece takes a route; the edges and
 * faces are the ones the legacy draw made.
 */
import { afterEach, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeEulerPoincareCounts, validateMesh } from '../half-edge/MeshValidator';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';

afterEach(() => setEngineTally(null));

const P = (x: number, y: number, z: number) => new Vector3(x, y, z);

for (const [what, a, b, counts] of [
    ['from inside the top out past its edge', P(1, 1, 1), P(1, 3, 1), { V: 11, E: 15, F: 6 }],
    ['across the top from outside to outside', P(-1, 1, 1), P(3, 1, 1), { V: 12, E: 17, F: 7 }],
] as const) {
    it(`a line ${what} is split at the top's edges and routed`, () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: P(0, 0, 0), max: P(2, 2, 1) });
        const end = (p: Vector3): Vertex => mesh.addVertex(p);
        const v1 = end(a);
        const v2 = end(b);
        const events: string[] = [];
        setEngineTally((e) => events.push(e));
        sketchDrawSegment(mesh, v1, v2);
        expect(events).toContain('draw:routed');
        expect(events).not.toContain('draw:legacy');
        expect(validateMesh(mesh)).toEqual([]);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject(counts);
    });
}
