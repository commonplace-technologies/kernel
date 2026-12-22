/**
 * Plan 2026-11-24 T8 — a face's fill before the tessellation core's lazy
 * chunk (the curve evaluator) loads: a flat face has its flat fill, and a
 * curved face has none (the flat fill would chord its surface), while the
 * load starts. Simulated by making the eager registry report "not
 * loaded" to the fill only.
 */
import { describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';

vi.mock('./HostPatchCore', async (importOriginal) => {
    const mod = await importOriginal<typeof import('./HostPatchCore')>();
    return { ...mod, hostPatchImplOrNull: () => null, loadHostPatchImpl: vi.fn(() => Promise.resolve()) };
});

import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { loadHostPatchImpl } from './HostPatchCore';
import { faceFillTriangles } from './FaceFillTriangles';
import { fillArea } from './CoreFill.testutil';

describe('faceFillTriangles before the curve evaluator loads', () => {
    it('fills a box face flat, with its true area', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 3, 4) });
        const areas = [...mesh.faces.values()].map((f) => fillArea(faceFillTriangles(mesh, f)!)).sort((a, b) => a - b);
        expect(areas.map((a) => Math.round(a * 1e9) / 1e9)).toEqual([6, 6, 8, 8, 12, 12]);
    });

    it('has no fill for a curved face, and starts the load', () => {
        const mesh = new HalfEdgeMesh();
        const controls: Vector3[] = [];
        for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(new Vector3(i, j, (i === 1 || i === 2) && (j === 1 || j === 2) ? 1 : 0));
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, Array(16).fill(1));
        expect(face).not.toBeNull();
        vi.mocked(loadHostPatchImpl).mockClear();
        expect(faceFillTriangles(mesh, face!)).toBeNull();
        expect(loadHostPatchImpl).toHaveBeenCalled();
    });
});
