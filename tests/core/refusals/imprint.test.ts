/**
 * Imprint's refusals no other test produced (testing audit 2027-01-01,
 * lane F), through the public API.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, imprint, loadKernel, query } from '@commonplace-technologies/kernel';
import { refuses } from './refusal';
import { faceAt } from './sheets';

beforeAll(async () => { await loadKernel(); });

describe('imprint', () => {
    it('on-boundary: a wall standing on a floor\'s edge, their crossing along that edge', async () => {
        const model = new Model();
        await draw.rectangle(model, { corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] });
        await draw.rectangle(model, { corners: [[0.5, 0, 0], [1.5, 0, 0], [1.5, 0, 1], [0.5, 0, 1]] });
        expect(query(model).faceIds()).toHaveLength(2);
        await refuses(model, 'on-boundary', (m) => imprint(m, { firstFaceId: faceAt(m, [0, 2, 0]), secondFaceId: faceAt(m, [0.5, 0, 1]) }));
    });
});
