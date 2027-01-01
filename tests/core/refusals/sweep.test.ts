/**
 * Sweep's refusals no other test produced (testing audit 2027-01-01,
 * lane F), through the public API.
 */
import { beforeAll, describe, it } from 'vitest';
import { Model, draw, loadKernel, query, sweep } from '@commonplace-technologies/kernel';
import { refuses } from './refusal';

beforeAll(async () => { await loadKernel(); });

describe('sweep', () => {
    it('translation-path: a profile kept upright along a path that turns to run along its plane', async () => {
        const model = new Model();
        await draw.rectangle(model, { corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] });
        const profile = query(model).faceIds()[0];
        const path = await draw.line(model, { points: [[5, 5, 0], [5, 5, 2], [7, 5, 2]] });
        await refuses(model, 'translation-path', (m) => sweep(m, { profileFaceId: profile, pathEdgeIds: path.value!.halfEdgeIds }, { orientation: 'keep' }));
    });
});
