/**
 * A saved surface whose knots are not clamped, or not as many as its
 * controls need, is refused at load; and the public `validate` reports a
 * rule that cannot read the model's data (here the same surface, read
 * without the load check) as a problem, not a throw.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import '../kernel';
import { loadKernel } from '../kernelLoad';
import { validate } from '../kernelApi';
import { loadModel } from '../modelApi';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshFromJSON } from './HalfEdgeMeshIO';

const FIXTURE = join(__dirname, '..', '..', '..', '..', '..', 'test-models', 'kernel', 'nist-ftc10-pole-corner-face.json');
const doc = () => JSON.parse(readFileSync(FIXTURE, 'utf8'));
const GRID = (d: { halfEdges: { curve: { surfaces: { grid: Record<string, number[]> }[] } }[] }) => d.halfEdges[8].curve.surfaces[0].grid;

describe('a saved surface with knots the kernel cannot read', () => {
    beforeAll(() => loadKernel());

    it('loads as saved', () => {
        expect(loadModel(doc()).ok).toBe(true);
    });

    it.each(['knotsU', 'knotsV'] as const)('is refused at load when %s is not clamped', (key) => {
        const d = doc();
        GRID(d)[key][0] = -5;
        expect(loadModel(d).ok).toBe(false);
    });

    it.each(['knotsU', 'knotsV'] as const)('is refused at load with a knot missing or extra in %s', (key) => {
        for (const edit of [(k: number[]) => k.splice(1, 1), (k: number[]) => k.splice(1, 0, k[1])]) {
            const d = doc();
            edit(GRID(d)[key]);
            expect(loadModel(d).ok).toBe(false);
        }
    });

    it.each(['knotsU', 'knotsV'] as const)('is reported by validate, not thrown, when %s is read without the load check', (key) => {
        const d = doc();
        GRID(d)[key][0] = -5;
        const mesh = new HalfEdgeMesh();
        meshFromJSON(mesh, d);
        const result = validate(mesh as never);
        expect(result.ok).toBe(false);
        expect(result.problems.some((p) => p.message.includes('validation stopped') && p.message.includes('not clamped'))).toBe(true);
    });
});
