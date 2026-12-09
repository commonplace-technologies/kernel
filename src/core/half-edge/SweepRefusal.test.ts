import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { sweepProfileAlongPath } from './Sweep';
import { SweepRefusal } from './SweepRefusal';

/** A disc of radius 0.5 in z = 0 and a free polyline path in its own mesh. */
function discAndPath(points: Vector3[]): { mesh: HalfEdgeMesh; path: HalfEdge[]; json: () => string } {
    const mesh = new HalfEdgeMesh();
    mesh.makeCircleEdge(new Vector3(), 0.5, new Vector3(0, 0, 1));
    let at = mesh.addVertex(points[0]);
    const path: HalfEdge[] = [];
    for (const p of points.slice(1)) {
        const { edge, vertex } = mesh.makeEdgeVertex(at, p);
        path.push(edge.vertex === vertex ? edge : edge.twin!);
        at = vertex;
    }
    return { mesh, path, json: () => JSON.stringify(mesh.toJSON()) };
}

const refusal = (f: () => unknown): SweepRefusal => {
    try { f(); } catch (e) { if (e instanceof SweepRefusal) return e; throw e; }
    throw new Error('did not refuse');
};

describe('Sweep along path typed refusals', () => {
    it('a curved profile with a set station count is not supported yet', () => {
        const { mesh, path, json } = discAndPath([new Vector3(0, 0, 2), new Vector3(4, 0, 2)]);
        const disc = [...mesh.faces.values()][0];
        const before = json();
        const r = refusal(() => sweepProfileAlongPath(mesh, disc, path, 4));
        expect(r.reason).toBe('sweep.curved-profile-path');
        expect(r.message).toMatch(/not supported yet/);
        expect(json()).toBe(before);
    });

    it('a path that turns straight back on itself is refused before the mesh changes', () => {
        const { mesh, path, json } = discAndPath([new Vector3(0, 0, 2), new Vector3(0, 0, 6), new Vector3(0, 0, 4)]);
        const disc = [...mesh.faces.values()][0];
        const before = json();
        expect(refusal(() => sweepProfileAlongPath(mesh, disc, path)).reason).toBe('sweep.path-folds-back');
        expect(json()).toBe(before);
    });
});
