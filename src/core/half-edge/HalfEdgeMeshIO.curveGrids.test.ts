/**
 * A save writes the surfaces its `patch-intersection` edges carry once,
 * in `curveGrids`, when writing them per edge would not fit in a string:
 * ABC 0007 73794 read exactly (6,606 half-edges between B-spline faces of
 * 4 × 807 control points) came to 856 MB and `JSON.stringify` threw. A
 * save below the limit is written as before, with no `curveGrids`.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { PatchIntersectionCurve } from './EdgeCurve';

/** A bicubic NURBS net of 4 × `n` control points: a strip waved along v. */
function strip(n: number, z: number) {
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < n; j++) { controls.push(new Vector3(i, j / (n - 1), z + 0.01 * Math.sin(j))); weights.push(1); }
    const knotsV = [0, 0, 0, ...Array.from({ length: n - 2 }, (_, k) => k / (n - 3)), 1, 1, 1];
    return { kind: 'nurbs-surface-bicubic' as const, surface: { degreeU: 3, degreeV: 3, uCount: 4, vCount: n, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV } };
}

/** A wire of `edges` edges, each carrying both strips by value (their own descriptors, as a read gives them). */
function wire(edges: number, n: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const a = strip(n, 0), b = strip(n, 1);
    let v = mesh.addVertex(new Vector3(0, 0, 0));
    for (let k = 0; k < edges; k++) {
        const p = new Vector3(k + 1, 0, 0);
        const { edge, vertex } = mesh.makeEdgeVertex(v, p);
        const c: PatchIntersectionCurve = {
            type: 'patch-intersection',
            surfaces: [{ grid: { ...a, surface: { ...a.surface } } }, { grid: { ...b, surface: { ...b.surface } } }],
            nodes: [[0, 0, 0, 0], [1, 1, 1, 1]],
            points: [v.position.clone(), p.clone()],
        };
        edge.curve = c;
        edge.twin!.curve = c;
        v = vertex;
    }
    return mesh;
}

const gridsOf = (m: HalfEdgeMesh) => [...m.halfEdges.values()].flatMap((e) => (e.curve.type === 'patch-intersection' ? e.curve.surfaces.map((s) => ('grid' in s ? s.grid : null)) : []));

describe('a save shares the surfaces its edges carry once they are too many to write out', () => {
    it('writes a small model as before, with no curveGrids', () => {
        const json = wire(3, 50).toJSON() as Record<string, unknown>;
        expect(json.curveGrids).toBeUndefined();
    });

    it('writes each surface once past the limit, and reads the same model back', () => {
        // Loaded once first: a load lends each surface's arrays to every edge that carries it, as a read part's are.
        const first = new HalfEdgeMesh();
        first.fromJSON(JSON.parse(JSON.stringify(wire(80, 1000).toJSON())));
        const json = first.toJSON() as { curveGrids?: unknown[]; halfEdges: { curve?: { surfaces?: unknown[] } }[] };
        expect(json.curveGrids).toHaveLength(2);
        expect(json.halfEdges[0].curve?.surfaces).toEqual([{ gridRef: 0 }, { gridRef: 1 }]);
        const text = JSON.stringify(json);
        expect(text.length).toBeLessThan(2_000_000);
        const back = new HalfEdgeMesh();
        back.fromJSON(JSON.parse(text));
        expect(back.halfEdges.size).toBe(first.halfEdges.size);
        expect(JSON.stringify(gridsOf(back))).toBe(JSON.stringify(gridsOf(first)));
    });
});
