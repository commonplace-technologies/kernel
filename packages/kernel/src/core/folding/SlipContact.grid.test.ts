/**
 * Slipping where the panels jam (`contact: 'slip'`): a 2 × 2 grid of
 * pleated hyperbolic paraboloids (six rings, each trapezoid split by a
 * diagonal) folded by its marks at 3% strain reaches 90° with slip as
 * with stop, and its step to 100° stops at contact with slip as with
 * stop, promptly. The slipping pairs there let the sheet creep on by
 * steps a millionth of a degree long, each projection stalling; the drive
 * crept for more than fifteen minutes before slipping stopped at a creep
 * and a stalled projection gave up early.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { Vector3 } from '../math/linear';
import { fold, markCrease } from '../verbs/foldVerb';
import grid from './SlipContact.grid.json';
import '../arrangement/ArrangementFaceSync';

/** The grid drawn 3 units a bay, its rings marked mountain and valley in turn from the outside. */
async function pleatedGrid() {
    const size = 3, n = grid.rings;
    const ox = (grid.rows - 1) / 2, oy = (grid.cols - 1) / 2;
    const mesh = new HalfEdgeMesh();
    const vs = grid.flat.map(([x, y]) => mesh.addVertex(new Vector3((x - ox) * size, (y - oy) * size, 0)));
    for (const [a, b] of grid.draw) mesh.makeFaceEdge(vs[a], vs[b]);
    const index = new Map(vs.map((v, i) => [v.id, i]));
    const halfOf = new Map<string, string>();
    for (const h of mesh.halfEdges.values()) if (h.face && h.twin?.face) halfOf.set(`${index.get(h.twin.vertex.id)} ${index.get(h.vertex.id)}`, h.id);
    const ring = (v: number) => {
        const [x, y] = grid.flat[v];
        return Math.round(Math.max(Math.abs(x - Math.floor(x + 0.5)), Math.abs(y - Math.floor(y + 0.5))) * 2 * n);
    };
    const mountains: string[] = [], valleys: string[] = [];
    for (const [a, b, kind] of grid.creases as [number, number, string][]) {
        const r = kind === 'ring' ? ring(a) : kind === 'diag' ? Math.min(ring(a), ring(b)) : 0;
        if (r !== 0) ((n - r) % 2 === 1 ? mountains : valleys).push(halfOf.get(`${a} ${b}`)!);
    }
    const ctx = meshVerbContext(mesh);
    await markCrease(ctx, { edgeIds: mountains, kind: 'mountain' });
    await markCrease(ctx, { edgeIds: valleys, kind: 'valley' });
    return { ctx, mesh };
}

describe('slip contact where the panels jam', () => {
    beforeEach(() => setMeshPostconditionGate(true));
    afterEach(() => _resetMeshPostconditionGate());

    for (const contact of ['stop', 'slip'] as const) {
        it(`a pleated grid at 3% reaches 90° and stops at contact on the way to 100° (${contact})`, async () => {
            const { ctx, mesh } = await pleatedGrid();
            const outcomes: string[] = [];
            for (const degrees of [90, 100]) {
                const r = await fold(ctx, { faceIds: [...mesh.faces.keys()], progress: degrees / 180, allowedStrain: 0.03, contact });
                outcomes.push(r.ok ? r.value.outcome : r.error.code);
            }
            expect(outcomes).toEqual(['reached', 'contact']);
            expect(validateMesh(mesh)).toEqual([]);
        }, 60_000);
    }
});
