/**
 * Plates that leave room for each other do not stop a fold: plates that
 * meet only at a vertex are tested as their faces there (their corners
 * overlap as soon as the vertex folds), and a small panel trimmed deep by
 * its hinges keeps its skin inside what is left of it. The plain pleated
 * hyperbolic paraboloid (six rings) at 3% strain stopped at 120° with
 * 0.1 mm plates and at its first step with 3 mm and more, though the
 * panels that share no vertex are still 62 mm apart at 140°.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { Vector3 } from '../math/linear';
import { fold, markCrease } from '../verbs/foldVerb';
import { drawPattern } from './FoldSheet.testutil';
import { planFold } from './planFold';
import type { SheetMaterial } from './SheetPlate';
import bay from './PlateContact.bay.json';
import '../arrangement/ArrangementFaceSync';

const hinge = (thickness: number): SheetMaterial => ({ thickness, side: 'middle', joint: 'hinge', maxFold: 170 });

/** The bay drawn 3 units wide without its diagonals, its rings marked mountain and valley in turn from the outside. */
async function plainBay() {
    const size = 3, n = bay.rings;
    const mesh = new HalfEdgeMesh();
    const vs = bay.flat.map(([x, y]) => mesh.addVertex(new Vector3(x * size, y * size, 0)));
    const key = (a: number, b: number) => (a < b ? `${a} ${b}` : `${b} ${a}`);
    const diagonals = new Set((bay.creases as [number, number, string][]).filter(([, , kind]) => kind === 'tri').map(([a, b]) => key(a, b)));
    for (const [a, b] of bay.draw) if (!diagonals.has(key(a, b))) mesh.makeFaceEdge(vs[a], vs[b]);
    const index = new Map(vs.map((v, i) => [v.id, i]));
    const halfOf = new Map<string, string>();
    for (const h of mesh.halfEdges.values()) if (h.face && h.twin?.face) halfOf.set(`${index.get(h.twin.vertex.id)} ${index.get(h.vertex.id)}`, h.id);
    const ring = (v: number) => {
        const [x, y] = bay.flat[v];
        return Math.round(Math.max(Math.abs(x), Math.abs(y)) * 2 * n);
    };
    const mountains: string[] = [], valleys: string[] = [];
    for (const [a, b, kind] of bay.creases as [number, number, string][]) {
        const r = kind === 'ring' ? ring(a) : kind === 'diag' ? Math.min(ring(a), ring(b)) : 0;
        if (r !== 0) ((n - r) % 2 === 1 ? mountains : valleys).push(halfOf.get(`${a} ${b}`)!);
    }
    const ctx = meshVerbContext(mesh);
    await markCrease(ctx, { edgeIds: mountains, kind: 'mountain' });
    await markCrease(ctx, { edgeIds: valleys, kind: 'valley' });
    return { ctx, mesh };
}

describe('plates that leave room for each other', () => {
    beforeEach(() => setMeshPostconditionGate(true));
    afterEach(() => _resetMeshPostconditionGate());

    for (const thickness of [0.0001, 0.01]) {
        it(`a plain pleated bay at 3% folds to 140° in ${thickness * 1000} mm plates`, async () => {
            const { ctx, mesh } = await plainBay();
            const outcomes: string[] = [];
            for (const degrees of [10, 60, 100, 140]) {
                const r = await fold(ctx, { faceIds: [...mesh.faces.keys()], progress: degrees / 180, allowedStrain: 0.03, material: hinge(thickness) });
                outcomes.push(r.ok ? r.value.outcome : r.error.code);
            }
            expect(outcomes).toEqual(['reached', 'reached', 'reached', 'reached']);
            expect(validateMesh(mesh)).toEqual([]);
        }, 60_000);
    }

    it('a pleat whose middle panel is narrower than its plates are thick folds', () => {
        // Creases 0.04 apart; 0.05 plates are trimmed at both hinges past the middle panel's width.
        const { q, sheet } = drawPattern(
            [[-1, -1], [-0.02, -1], [0.02, -1], [1, -1], [1, 1], [0.02, 1], [-0.02, 1], [-1, 1]],
            [0, 1, 2, 3, 4, 5, 6, 7],
            [[1, 6], [2, 5]],
        );
        const [left, right] = [...sheet.creases].sort((a, b) => sheet.positions[3 * a.start] - sheet.positions[3 * b.start]);
        for (const degrees of [10, 30]) {
            const plan = planFold(q, { faceIds: q.faceIds(), angles: [{ edgeId: left.edgeId, degrees }, { edgeId: right.edgeId, degrees: -degrees }], material: hinge(0.05) });
            expect(plan.ok && plan.outcome, `${degrees}°`).toBe('reached');
        }
    });
});
