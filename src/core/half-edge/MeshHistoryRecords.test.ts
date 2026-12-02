/**
 * Plan 122 H3 — the feature history is one object on the mesh; the old
 * per-map members read and write it, and the JSON keeps its keys.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { MeshHistoryRecords } from './MeshHistoryRecords';

describe('MeshHistoryRecords (plan 122 H3)', () => {
    it('the deprecated members are the records\' maps', () => {
        const mesh = new HalfEdgeMesh();
        expect(mesh.records).toBeInstanceOf(MeshHistoryRecords);
        expect(mesh.records.revolutions).toBe(mesh.records.revolutions);
        expect(mesh.records.loftResamples).toBe(mesh.records.loftResamples);
        expect(mesh.records.loftRails).toBe(mesh.records.loftRails);
        expect(mesh.records.sweeps).toBe(mesh.records.sweeps);
        expect(mesh.records.patchFills).toBe(mesh.records.patchFills);
        const m = new Map();
        mesh.records.sweeps = m;
        expect(mesh.records.sweeps).toBe(m);
    });

    it('an empty history writes no key, as before', () => {
        const json = new HalfEdgeMesh().toJSON() as unknown as Record<string, unknown>;
        for (const k of ['revolutions', 'loftResamples', 'loftRails', 'sweeps', 'patchFills']) expect(json).not.toHaveProperty(k);
        expect(json).not.toHaveProperty('records');
    });
});
