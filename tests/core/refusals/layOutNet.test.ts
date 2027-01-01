/**
 * Lay Out Net's refusals no other test produced (testing audit
 * 2027-01-01, lane F), through the public API.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, layOutNet, loadKernel, query, revolve } from '@commonplace-technologies/kernel';
import { refuses } from './refusal';

beforeAll(async () => { await loadKernel(); });

const faces = (model: Model) => query(model).faceIds();

describe('layOutNet', () => {
    it('has-holes: a face with a hole in it', async () => {
        const model = new Model();
        await draw.rectangle(model, { corners: [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]] });
        await draw.rectangle(model, { corners: [[1, 1, 0], [2, 1, 0], [2, 2, 0], [1, 2, 0]] });
        const holed = faces(model).find((f) => query(model).face(f)!.holes.length > 0)!;
        expect(holed).toBeDefined();
        await refuses(model, 'has-holes', (m) => layOutNet(m, { faceIds: [holed] }));
    });

    it('refused-face: a sphere, which no net lays flat', async () => {
        const model = new Model();
        const arc = await draw.arc(model, { start: [0, 0, -1], through: [1, 0, 0], end: [0, 0, 1] });
        expect((await revolve(model, { profile: { kind: 'wire', edgeIds: arc.value!.edgeIds }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 })).ok).toBe(true);
        const r = await refuses(model, 'refused-face', (m) => layOutNet(m, { faceIds: faces(m) }));
        expect(r.error!.message).toMatch(/cannot be unfolded/);
    });

    it('curved-fold: with a material, a fold along an arc', async () => {
        const model = new Model();
        await draw.rectangle(model, { corners: [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]] });
        await draw.arc(model, { start: [1, 0, 0], through: [2, 2, 0], end: [1, 4, 0] });
        expect(faces(model)).toHaveLength(2);
        await refuses(model, 'curved-fold', (m) => layOutNet(m, { faceIds: faces(m), material: { thickness: 0.05 } }));
    });

    it('corner-relief: with a material, an open box whose folds meet at its corners', async () => {
        const model = new Model();
        await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] }, height: 2 });
        const open = faces(model).filter((f) => !(query(model).face(f)!.normal![2] > 0.9));
        expect(open).toHaveLength(5);
        await refuses(model, 'corner-relief', (m) => layOutNet(m, { faceIds: open, material: { thickness: 0.1 } }));
    });
});
