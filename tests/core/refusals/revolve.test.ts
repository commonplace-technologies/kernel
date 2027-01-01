/**
 * Revolve's refusals no other test produced (testing audit 2027-01-01,
 * lane F), each through the public API on a model a user could build or
 * load.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, loadModel, query, revolve, saveModel } from '@commonplace-technologies/kernel';
import { refuses, twoCornerFace } from './refusal';

beforeAll(async () => { await loadKernel(); });

const Z_AXIS = { from: [0, 0, 0], to: [0, 0, 1] } as const;

describe('revolve', () => {
    it('has-holes: a face with a hole in it is not a profile', async () => {
        const model = new Model();
        await draw.rectangle(model, { corners: [[2, 0, 0], [6, 0, 0], [6, 0, 4], [2, 0, 4]] });
        await draw.rectangle(model, { corners: [[3, 0, 1], [4, 0, 1], [4, 0, 2], [3, 0, 2]] });
        const holed = query(model).faceIds().find((id) => query(model).face(id)!.holes.length > 0);
        expect(holed).toBeDefined();
        await refuses(model, 'has-holes', (m) => revolve(m, { profile: { kind: 'face', faceId: holed! }, axis: Z_AXIS, degrees: 90 }));
    });

    it('curve-meets-axis: an arc bowed onto the axis between its ends', async () => {
        const model = new Model();
        const arc = await draw.arc(model, { start: [1, 0, 0], through: [0, 0, 1], end: [1, 0, 2] });
        expect(arc.ok).toBe(true);
        await refuses(model, 'curve-meets-axis', (m) => revolve(m, { profile: { kind: 'wire', edgeIds: arc.value!.edgeIds }, axis: Z_AXIS, degrees: 90 }));
    });

    it('curve-not-revolvable: a quartic Bézier, as a loaded file can hold', async () => {
        const drawn = new Model();
        expect((await draw.curve(drawn, { controls: [[1, 0, 0], [2, 0, 1], [2, 0, 2], [1, 0, 3]] })).ok).toBe(true);
        const doc = saveModel(drawn) as unknown as { mesh: { halfEdges: { curve: unknown }[] } };
        const quartic = { type: 'bezier-general', controls: [[1, 0, 0], [2, 0, 0.75], [2.5, 0, 1.5], [2, 0, 2.25], [1, 0, 3]] };
        for (const h of doc.mesh.halfEdges) h.curve = quartic;
        const loaded = loadModel(doc);
        if (!loaded.ok) throw new Error(`load refused: ${JSON.stringify(loaded)}`);
        const edge = query(loaded.model).edgeIds()[0];
        await refuses(loaded.model, 'curve-not-revolvable', (m) => revolve(m, { profile: { kind: 'wire', edgeIds: [edge] }, axis: Z_AXIS, degrees: 90 }));
    });

    it('too-few-corners: a face of two straight edges, as a loaded file can hold', async () => {
        const { model, faceId } = await twoCornerFace();
        await refuses(model, 'too-few-corners', (m) => revolve(m, { profile: { kind: 'face', faceId }, axis: Z_AXIS, degrees: 90 }));
    });
});
