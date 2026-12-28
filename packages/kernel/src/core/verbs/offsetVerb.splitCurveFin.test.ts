/**
 * Sweep one piece of a curve that was split where it crosses a swept
 * sheet's foot. At the crossing the piece, the other piece and the fin's
 * post all stand in the one gap beside the sheet; with the other piece
 * between the two, the fin's edges were drawn and its face was not, and
 * the sweep still returned ok.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { drawCurve, drawCurveParams } from './curveVerb';
import { offsetParams, offsetVerb } from './offsetVerb';
import { activeMesh } from './VerbCore';

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

const A = [[24.75, 31, 6], [19.795, 22.946, 6], [27.707, 17.422, 6], [36.227, 13.146, 6]];
const B = [[30.522, 39.999, 6], [22.165, 37.156, 6], [22.05, 31, 6], [23.434, 25.186, 6]];
const UP_A = [-7.658, -8.439, 42];
const UP_B = [-15.145, -1.044, 30];

async function sheetAndCrossingCurve() {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const curve = async (controls: number[][]): Promise<string[]> => {
        const r = await drawCurve(ctx, drawCurveParams.parse({ controls }));
        if (!r.ok) throw new Error(`curve refused: ${r.error?.code}`);
        return r.value.edgeIds;
    };
    const sweep = async (edgeId: string, vector: number[]): Promise<string[]> => {
        const r = await offsetVerb(ctx, offsetParams.parse({ mode: 'ladder', edgeIds: [edgeId], vector }));
        if (!r.ok) throw new Error(`sweep refused: ${r.error?.code}`);
        return r.value.ids;
    };
    await sweep((await curve(A))[0], UP_A);
    const [sheet] = activeMesh(ctx).faces.keys();
    return { mesh: () => activeMesh(ctx), sheet, sweep, pieces: await curve(B) };
}

describe('sweep a piece of a curve split at a swept sheet\'s foot', () => {
    it.each([[[0]], [[1]], [[0, 1]], [[1, 0]]])('pieces %j each make a fin; the sheet keeps its outline', async (order) => {
        const { mesh, sheet, sweep, pieces } = await sheetAndCrossingCurve();
        expect(pieces).toHaveLength(2);
        const outline = mesh().getFaceHalfEdges(mesh().faces.get(sheet)!, 'all').length;
        for (const i of order) expect(await sweep(pieces[i], UP_B)).toHaveLength(1);
        expect(mesh().faces.size).toBe(1 + order.length);
        expect(mesh().getFaceHalfEdges(mesh().faces.get(sheet)!, 'all')).toHaveLength(outline);
        expect(validateMesh(mesh())).toEqual([]);
    }, 120_000);
});
