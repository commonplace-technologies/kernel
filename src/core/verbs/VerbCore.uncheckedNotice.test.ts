/**
 * A verb committed on a model too large for the write-time check says so
 * in its notices (`postcondition-skipped`), so a host reads it off the
 * result instead of installing a global skip handler.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    _resetMeshPostconditionGate,
    _setMeshPostconditionMaxVertices,
    _setMeshPostconditionScoped,
    setMeshPostconditionGate,
    setMeshPostconditionSkipHandler,
} from '../commands/MeshPostconditionGate';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadKernel } from '../kernelLoad';
import { draw } from '../kernelApi';

const points = (n: number) => Array.from({ length: n }, (_, i) => [i % 50, Math.floor(i / 50), 0] as [number, number, number]);

describe('postcondition-skipped notice', () => {
    beforeEach(async () => {
        await loadKernel();
        setMeshPostconditionGate(true);
        setMeshPostconditionSkipHandler(() => {});
    });
    afterEach(() => _resetMeshPostconditionGate());

    it('is absent while the model is checked', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const r = await draw.points(ctx, { points: points(3) });
        expect(r.ok).toBe(true);
        expect(r.notices.map((n) => n.code)).not.toContain('postcondition-skipped');
    });

    it('is on every committed step once the model is past the check', async () => {
        _setMeshPostconditionScoped(false);
        _setMeshPostconditionMaxVertices(20);
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const first = await draw.points(ctx, { points: points(30) });
        expect(first.ok).toBe(true);
        const second = await draw.points(ctx, { points: [[100, 100, 0]] });
        expect(second.ok).toBe(true);
        for (const r of [first, second]) {
            const n = r.notices.find((x) => x.code === 'postcondition-skipped');
            expect(n?.level).toBe('warning');
            expect(n?.message).toBe('The model is too large to check after each edit, so this edit was not checked.');
        }
    });
});
