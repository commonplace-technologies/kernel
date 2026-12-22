/**
 * Plan 080 P7: a straight loose line lying in a box's top (both ends inside
 * the top, touching nothing). The top's cluster took in loose lines only
 * when a curve was among them, so a straight one was foreign geometry to
 * the next draw that met it: a line drawn on from its end along it, or a
 * rectangle with it along one side, went to the legacy draw. The cluster
 * takes it in now, and those draws route, with the edges and faces the
 * legacy draw made.
 */
import { afterEach, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeEulerPoincareCounts, validateMesh } from '../half-edge/MeshValidator';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';

afterEach(() => setEngineTally(null));

const P = (x: number, y: number) => new Vector3(x, y, 1);

for (const [what, draws, counts] of [
    ['a line drawn on from its end, along it', [[P(2, 1), P(3, 1)]], { V: 11, E: 14, F: 6 }],
    ['a rectangle with it along one side', [[P(2, 1), P(3, 1)], [P(3, 1), P(5, 1)], [P(5, 1), P(5, 2)], [P(5, 2), P(2, 2)], [P(2, 2), P(2, 1)]], { V: 13, E: 17, F: 7 }],
] as const) {
    it(`a loose line in a box's top, then ${what}: every draw routed`, () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(1, 0, 0), max: new Vector3(6, 3, 1) });
        const at = (p: Vector3): Vertex => mesh.findVertexAt(p, 1e-9) ?? mesh.addVertex(p);
        sketchDrawSegment(mesh, at(P(3, 1)), at(P(5, 1)));
        expect(validateMesh(mesh)).toEqual([]);
        const events: string[] = [];
        setEngineTally((e) => events.push(e));
        for (const [a, b] of draws) sketchDrawSegment(mesh, at(a), at(b));
        expect(events.filter((e) => e.startsWith('draw:'))).toEqual(draws.map(() => 'draw:routed'));
        expect(validateMesh(mesh)).toEqual([]);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject(counts);
    });
}
