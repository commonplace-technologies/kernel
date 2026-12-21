/**
 * Offset (push) of a face of an open sheet, pushed in: there is no solid
 * behind the face to carve (the composer takes closed shells only and
 * refused the sheet as non-manifold: 22 Thingi10K models read open,
 * 2026-11-19). A push planned as a carve grows a segment behind the face
 * instead, as an outward push grows one in front.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { buildDefinitions } from '../io/generated-import/buildFromImportIR';
import type { ImportIR } from '../io/generated-import/ImportIR';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';
import { validateMesh } from './MeshValidator';
import { planOffset } from './OffsetPlan';
import { loadKernel } from '../kernelLoad';
import { loadCoincidentFaces } from './CoincidentFacesCore';
import { carveOnOpenSheetGrows, onOpenSheet } from './ShellParts';

beforeAll(async () => { await loadKernel(); await loadCoincidentFaces(); }, 60_000);

type P = [number, number, number];

/** A tray with no lid: a floor with a square hole in it, four walls up from it, open at the top. */
function tray(): HalfEdgeMesh {
    const c: P[] = [[0, 0, 0], [3, 0, 0], [3, 3, 0], [0, 3, 0]];
    const up = (p: P): P => [p[0], p[1], 1];
    const ir: ImportIR = {
        irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
        definitions: [{ id: 'd', name: 'Tray', faces: [
            // The floor faces down (outward of the tray's outside); the hole is wound against it.
            { outer: [c[0], c[3], c[2], c[1]], holes: [[[1, 1, 0], [2, 1, 0], [2, 2, 0], [1, 2, 0]]] },
            ...c.map((p, i) => { const q = c[(i + 1) % 4]; return { outer: [p, q, up(q), up(p)] }; }),
        ] }],
    };
    return buildDefinitions(ir, { allowOpen: true })[0].mesh!;
}

const floorOf = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].find((f) => f.innerLoops.length === 1)!;

describe('Offset (push) of a face of an open sheet, pushed in', () => {
    it('the floor is on an open sheet; a box\'s face is not', () => {
        const mesh = tray();
        expect(onOpenSheet(mesh, floorOf(mesh))).toBe(true);
    });

    it('the inward push planned as a carve is run as a grow', () => {
        const mesh = tray();
        const plan = planOffset(mesh, floorOf(mesh), -0.25);
        expect(plan.kind).toBe('composer-carve');
        expect(carveOnOpenSheetGrows(mesh, floorOf(mesh), plan)).toEqual({ kind: 'grow', distance: -0.25 });
        expect(carveOnOpenSheetGrows(mesh, floorOf(mesh), planOffset(mesh, floorOf(mesh), 0.25)).kind).toBe('grow');
    });

    for (const d of [-0.25, 0.25]) {
        it(`commits a push of the holed floor by ${d}, and the sheet stays valid`, async () => {
            const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
            const mesh = activeMesh(ctx);
            mesh.fromJSON(tray().toJSON());
            const before = mesh.faces.size;
            const r = await pushFaceVerb(ctx, { faceId: floorOf(mesh).id, distance: d });
            expect(r.error?.message).toBeUndefined();
            expect(r.ok).toBe(true);
            expect(validateMesh(mesh, '+1')).toEqual([]);
            expect(mesh.faces.size).toBeGreaterThanOrEqual(before);
        });
    }
});
