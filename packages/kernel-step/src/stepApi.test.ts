import { Vector3 } from '@commonplace-technologies/kernel/step-support';
import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { addCuboidShell } from '../../kernel/src/core/half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { readStep, writeStep } from './stepApi';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';
import { modelOf } from '../../kernel/src/core/Model';

describe('the STEP package surface (plan 132 step 6b)', () => {
    it('writeStep writes bodies at their placements, and readStep reads them back', async () => {
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 3) });
        const shift = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1];
        const file = writeStep([{ model: modelOf(box) }, { model: modelOf(box), matrix: shift }], { name: 'two boxes', timestamp: new Date(0) });
        expect(file.text.match(/MANIFOLD_SOLID_BREP\(/g)).toHaveLength(2);
        // The ledger: every face on its exact plane, every edge on its exact line, in meters.
        expect(file.ok).toBe(true);
        expect(file.ledger.every((e) => e.stage === 'write')).toBe(true);
        expect(file.ledger.filter((e) => e.effect !== 'kept')).toEqual([]);
        expect(file.ledger.find((e) => e.subject === 'faces')).toMatchObject({ count: 12, detail: 'Written on their exact surfaces.' });
        expect(file.ledger.find((e) => e.subject === 'units')?.detail).toBe('Lengths are written in meters.');
        expect(file.text).toContain('two boxes');
        // The same options write the same file.
        expect(writeStep([{ model: modelOf(box) }, { model: modelOf(box), matrix: shift }], { name: 'two boxes', timestamp: new Date(0) }).text).toBe(file.text);

        const read = await readStep(new TextEncoder().encode(file.text));
        if (!read.ok) throw new Error(read.error.message);
        const volume = read.bodies.reduce((sum, b) => sum + (computeMassProperties(meshOf(b.model)).volume ?? 0), 0);
        expect(volume).toBeCloseTo(12, 9);
    });
});
