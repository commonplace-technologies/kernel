/**
 * Fold Layers' sheet refusals no other test produced (testing audit
 * 2027-01-01, lane F), through the public API. A flat sheet is a stack
 * of one layer, so the sheet's checks are reached on it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, fold, foldLayers, loadKernel, loadModel, query, saveModel } from '@commonplace-technologies/kernel';
import { refuses } from './refusal';
import { allFaces, creasedSquare, faceAt, vertexAt } from './sheets';

beforeAll(async () => { await loadKernel(); });

/** Fold the layers of `faceIds` along x = 0.5, the part toward x = 0 to the front. */
const alongHalf = (model: Model, faceIds: readonly string[], layerFaceIds = faceIds) =>
    foldLayers(model, { faceIds, layerFaceIds, from: [0.5, 0, 0], to: [0.5, 2, 0], moving: [0.2, 1, 0], kind: 'to-front' });

describe('foldLayers', () => {
    it('not-connected: faces in two separate sheets', async () => {
        const model = new Model();
        await creasedSquare(model, 0);
        await creasedSquare(model, 5);
        await refuses(model, 'not-connected', (m) => alongHalf(m, allFaces(m)));
    });

    it('not-a-disk: the faces of a closed box', async () => {
        const model = new Model();
        await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] }, height: 2 });
        await refuses(model, 'not-a-disk', (m) => alongHalf(m, allFaces(m)));
    });

    it('branching-edge: a fin standing on the crease, three faces on one edge', async () => {
        const model = new Model();
        await creasedSquare(model);
        expect((await draw.rectangle(model, { corners: [[1, 0, 0], [1, 2, 0], [1, 2, 1], [1, 0, 1]] })).ok).toBe(true);
        await refuses(model, 'branching-edge', (m) => alongHalf(m, allFaces(m)));
    });

    it('has-holes: a sheet with a hole in a panel', async () => {
        const model = new Model();
        await creasedSquare(model);
        expect((await draw.rectangle(model, { corners: [[1.25, 0.75, 0], [1.75, 0.75, 0], [1.75, 1.25, 0], [1.25, 1.25, 0]] })).ok).toBe(true);
        const sheet = allFaces(model).filter((f) => !query(model).face(f)!.outline.includes(vertexAt(model, [1.25, 0.75, 0])));
        await refuses(model, 'has-holes', (m) => alongHalf(m, sheet));
    });

    it('curved-sides: a sheet with a curved side', async () => {
        const model = new Model();
        expect((await draw.line(model, { points: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] })).ok).toBe(true);
        expect((await draw.arc(model, { start: [0, 2, 0], through: [-0.5, 1, 0], end: [0, 0, 0] })).ok).toBe(true);
        await refuses(model, 'curved-sides', (m) => alongHalf(m, allFaces(m)));
    });

    it('layers-unknown: a stack folded flat whose file kept no fold steps and no crease marks', async () => {
        const folded = new Model();
        const { crease } = await creasedSquare(folded);
        const ground = faceAt(folded, [0, 0, 0]);
        expect((await fold(folded, { faceIds: allFaces(folded), groundFaceId: ground, angles: [{ edgeId: crease, degrees: -180 }] })).ok).toBe(true);
        const doc = saveModel(folded) as unknown as { mesh: { halfEdges: { foldSteps?: unknown }[] } };
        let stripped = 0;
        for (const h of doc.mesh.halfEdges) if (h.foldSteps !== undefined) { delete h.foldSteps; stripped++; }
        expect(stripped).toBeGreaterThan(0);
        const loaded = loadModel(doc);
        if (!loaded.ok) throw new Error(loaded.error.message);
        await refuses(loaded.model, 'layers-unknown', (m) => alongHalf(m, allFaces(m), [ground]));
    });
});
