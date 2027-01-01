/**
 * Fold Up Net's sheet refusals no other test produced (testing audit
 * 2027-01-01, lane F), through the public API.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, foldUpNet, loadKernel } from '@commonplace-technologies/kernel';
import { refuses } from './refusal';
import { allFaces, creasedSquare, edgeBetween } from './sheets';

beforeAll(async () => { await loadKernel(); });

describe('foldUpNet', () => {
    it('not-connected: faces in two separate sheets', async () => {
        const model = new Model();
        const { crease } = await creasedSquare(model, 0);
        await creasedSquare(model, 5);
        await refuses(model, 'not-connected', (m) => foldUpNet(m, { faceIds: allFaces(m), angles: [{ edgeId: crease, degrees: 90 }] }));
    });

    it('not-a-disk: the faces of a closed box', async () => {
        const model = new Model();
        await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] }, height: 2 });
        const edge = edgeBetween(model, [0, 0, 0], [2, 0, 0]);
        await refuses(model, 'not-a-disk', (m) => foldUpNet(m, { faceIds: allFaces(m), angles: [{ edgeId: edge, degrees: 90 }] }));
    });

    it('branching-edge: a fin standing on the crease, three faces on one edge', async () => {
        const model = new Model();
        const { crease } = await creasedSquare(model);
        expect((await draw.rectangle(model, { corners: [[1, 0, 0], [1, 2, 0], [1, 2, 1], [1, 0, 1]] })).ok).toBe(true);
        await refuses(model, 'branching-edge', (m) => foldUpNet(m, { faceIds: allFaces(m), angles: [{ edgeId: edgeBetween(m, [1, 0, 0], [1, 2, 0]), degrees: 90 }] }));
        expect(crease).toBeDefined();
    });
});
