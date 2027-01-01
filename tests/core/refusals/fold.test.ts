/**
 * Fold's sheet and reshape refusals no other test produced (testing
 * audit 2027-01-01, lane F), through the public API.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, fold, loadKernel, query } from '@commonplace-technologies/kernel';
import { refuses } from './refusal';
import { allFaces, creasedSquare, edgeBetween, threeCreaseSquare, vertexAt } from './sheets';

beforeAll(async () => { await loadKernel(); });

describe('fold', () => {
    it('not-connected: faces in two separate sheets', async () => {
        const model = new Model();
        const { crease } = await creasedSquare(model, 0);
        await creasedSquare(model, 5);
        await refuses(model, 'not-connected', (m) => fold(m, { faceIds: allFaces(m), angles: [{ edgeId: crease, degrees: 45 }] }));
    });

    it('not-a-disk: the faces of a closed box', async () => {
        const model = new Model();
        await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] }, height: 2 });
        const edge = edgeBetween(model, [0, 0, 0], [2, 0, 0]);
        await refuses(model, 'not-a-disk', (m) => fold(m, { faceIds: allFaces(m), angles: [{ edgeId: edge, degrees: 45 }] }));
    });

    it('branching-edge: a fin standing on the crease, three faces on one edge', async () => {
        const model = new Model();
        const { crease } = await creasedSquare(model);
        expect((await draw.rectangle(model, { corners: [[1, 0, 0], [1, 2, 0], [1, 2, 1], [1, 0, 1]] })).ok).toBe(true);
        expect(allFaces(model)).toHaveLength(3);
        await refuses(model, 'branching-edge', (m) => fold(m, { faceIds: allFaces(m), angles: [{ edgeId: edgeBetween(m, [1, 0, 0], [1, 2, 0]), degrees: 45 }] }));
        expect(crease).toBeDefined();
    });

    it('has-holes: a reshape of a sheet with a hole in a panel', async () => {
        const model = new Model();
        await creasedSquare(model);
        expect((await draw.rectangle(model, { corners: [[0.25, 0.75, 0], [0.75, 0.75, 0], [0.75, 1.25, 0], [0.25, 1.25, 0]] })).ok).toBe(true);
        const sheet = allFaces(model).filter((f) => !query(model).face(f)!.outline.includes(vertexAt(model, [0.25, 0.75, 0])));
        await refuses(model, 'has-holes', (m) => fold(m, { faceIds: sheet, reshape: { vertexId: vertexAt(m, [2, 2, 0]), to: [2, 2, 0.5] } }));
    });

    it('curved-sides: a reshape of a sheet with a curved side', async () => {
        const model = new Model();
        expect((await draw.line(model, { points: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] })).ok).toBe(true);
        expect((await draw.arc(model, { start: [0, 2, 0], through: [-0.5, 1, 0], end: [0, 0, 0] })).ok).toBe(true);
        expect((await draw.line(model, { points: [[1, 0, 0], [1, 2, 0]] })).ok).toBe(true);
        expect(allFaces(model)).toHaveLength(2);
        await refuses(model, 'curved-sides', (m) => fold(m, { faceIds: allFaces(m), reshape: { vertexId: vertexAt(m, [2, 2, 0]), to: [2, 2, 0.5] } }));
    });

    it('odd-vertex: a flat-foldable reshape of a sheet where three creases meet', async () => {
        const model = new Model();
        await threeCreaseSquare(model);
        await refuses(model, 'odd-vertex', (m) => fold(m, { faceIds: allFaces(m), reshape: { vertexId: vertexAt(m, [4, 0, 0]), to: [4, 0, 0.5], flatFoldable: true } }));
    });
});
