/**
 * Fold Curved Crease's refusals no other test produced (testing audit
 * 2027-01-01, lane F), through the public API.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, foldCurvedCrease, loadKernel, query } from '@commonplace-technologies/kernel';
import { refuses } from './refusal';

beforeAll(async () => { await loadKernel(); });

describe('foldCurvedCrease', () => {
    it('not-two-panels: a panel beside the crease with a hole in it', async () => {
        const model = new Model();
        await draw.rectangle(model, { corners: [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]] });
        const arc = await draw.arc(model, { start: [1, 0, 0], through: [2, 2, 0], end: [1, 4, 0] });
        await draw.rectangle(model, { corners: [[3, 1.5, 0], [3.5, 1.5, 0], [3.5, 2.5, 0], [3, 2.5, 0]] });
        expect(query(model).faceIds()).toHaveLength(3);
        await refuses(model, 'not-two-panels', (m) => foldCurvedCrease(m, { creaseEdgeId: arc.value!.edgeIds[0], degrees: 30 }));
    });
});
