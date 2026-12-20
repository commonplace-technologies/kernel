/**
 * Plan 080 P3: a merge after an edit goes through the planar arrangement,
 * and a face the arrangement makes by joining two keeps the id of the
 * larger (`SplitSourceFace.joinedFace`), as an erase of the line between
 * them does, rather than a third id.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { MergeController } from '../controller/MergeController';
import { arrangementMergeKill } from './ArrangementMerge';
import { erase, meshVerbContext } from '../kernelApi';

type P = [number, number, number];

/**
 * A 3 × 1 rectangle split at x = 2 into a 2 × 1 face and a 1 × 1 face,
 * each with a corner on its bottom side so neither is a four-sided
 * (ruled) face, which the merge does not take.
 */
function split(): { mesh: HalfEdgeMesh; line: string; big: string; small: string } {
    const mesh = new HalfEdgeMesh();
    const weld = (p: P): Vertex => mesh.findVertexAt(new Vector3(...p), 1e-9) ?? mesh.addVertex(new Vector3(...p));
    const outline: P[] = [[0, 0, 0], [1, 0, 0], [2.5, 0, 0], [3, 0, 0], [3, 1, 0], [0, 1, 0]];
    for (let i = 0; i < outline.length; i++) sketchDrawSegment(mesh, weld(outline[i]), weld(outline[(i + 1) % outline.length]));
    sketchDrawSegment(mesh, weld([2, 0, 0]), weld([2, 1, 0]));
    const h = [...mesh.halfEdges.values()].find((x) => x.vertex.position.x === 2 && x.twin?.vertex.position.x === 2)!;
    const area = (id: string) => {
        const vs = mesh.getFaceVertices(mesh.faces.get(id)!);
        return Math.max(...vs.map((v) => v.position.x)) - Math.min(...vs.map((v) => v.position.x));
    };
    const [a, b] = [h.face!.id, h.twin!.face!.id];
    return { mesh, line: h.id, big: area(a) > area(b) ? a : b, small: area(a) > area(b) ? b : a };
}

beforeAll(async () => {
    await loadCurveIntersectionSolver();
});

describe('the merge through the arrangement (plan 080 P3)', () => {
    it('an erase of the line between two faces keeps the larger face', async () => {
        const { mesh, line, big } = split();
        const done = await erase(meshVerbContext(mesh), { entityIds: [line] });
        expect(done.ok).toBe(true);
        expect([...mesh.faces.keys()]).toEqual([big]);
        expect(validateMesh(mesh)).toEqual([]);
    });

    for (const side of ['big', 'small'] as const) {
        it(`a merge across the line keeps the larger face, killed from the ${side} side`, () => {
            const s = split();
            const h = mesh0(s, side);
            const into = new Map<string, string>();
            new MergeController(s.mesh).mergeCoplanarFaces(new Set([h]), into, { killEdge: arrangementMergeKill(s.mesh) });
            expect([...s.mesh.faces.keys()]).toEqual([s.big]);
            expect(into.get(s.small)).toBe(s.big);
            expect(validateMesh(s.mesh)).toEqual([]);
        });
    }
});

/** The half of the split line on the `side` face. */
function mesh0(s: ReturnType<typeof split>, side: 'big' | 'small'): string {
    const h = s.mesh.halfEdges.get(s.line)!;
    return h.face!.id === s[side] ? h.id : h.twin!.id;
}
