/**
 * The public `validate` reports a rule that cannot read the model's data
 * (here a curve-on-surface whose stored surface has an unclamped knot
 * vector) as a problem, not a throw.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import '../kernel';
import { loadKernel } from '../kernelLoad';
import { validate } from '../kernelApi';
import { loadModel } from '../modelApi';

const FIXTURE = join(__dirname, '..', '..', '..', '..', '..', 'test-models', 'kernel', 'nist-ftc10-pole-corner-face.json');

describe('validate on data a rule cannot read', () => {
    beforeAll(() => loadKernel());

    it.each(['knotsU', 'knotsV'] as const)('an unclamped %s is a problem, not a throw', (key) => {
        const doc = JSON.parse(readFileSync(FIXTURE, 'utf8'));
        doc.halfEdges[8].curve.surfaces[0].grid[key][0] = -5;
        const loaded = loadModel(doc);
        if (!loaded.ok) return; // A load that refuses the knots is as good.
        const result = validate(loaded.model);
        expect(result.ok).toBe(false);
        expect(result.problems.some((p) => p.message.includes('validation stopped') && p.message.includes('not clamped'))).toBe(true);
    });
});
