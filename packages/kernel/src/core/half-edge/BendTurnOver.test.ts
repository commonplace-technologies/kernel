/**
 * ADR-100 D6 twist, decision 2026-10-24 (fold only when it would turn
 * over): a bent quad whose bilinear twist would turn over is creased
 * instead, along its inside diagonal, and every other bent quad still
 * twists.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { FRAMES } from './PlaneResolve.testutil';
import { D, sheet } from './BendResolve.testutil';
import { bilinearTurnsOver, resolveMoveBend } from './BendResolve';
import { applyFold } from './FoldBend';
import { validateMesh } from './MeshValidator';
import { TOLERANCES } from '../math/KernelTolerances';

const v3 = (x: number, y: number, z = 0) => new Vector3(x, y, z);

describe('bilinearTurnsOver', () => {
    it('is false for a square, flat or with a corner lifted', () => {
        expect(bilinearTurnsOver([v3(0, 0), v3(1, 0), v3(1, 1), v3(0, 1)])).toBe(false);
        expect(bilinearTurnsOver([v3(0, 0), v3(1, 0), v3(1, 1, 0.8), v3(0, 1)])).toBe(false);
    });
    it('is true for a concave quad, flat or bent, either way round', () => {
        const dart = [v3(0, 0), v3(2, 1), v3(0, 2), v3(0.6, 1)];
        expect(bilinearTurnsOver(dart)).toBe(true);
        expect(bilinearTurnsOver([...dart].reverse())).toBe(true);
        expect(bilinearTurnsOver([v3(0, 0), v3(2, 1, 0.5), v3(0, 2), v3(0.6, 1)])).toBe(true);
    });
    it('is true for a convex quad with a corner pushed through the far diagonal', () => {
        expect(bilinearTurnsOver([v3(0, 0), v3(1, 0), v3(-0.5, -0.5, 0.2), v3(0, 1)])).toBe(true);
    });
});

describe.each(FRAMES)('a bending Move under twist — $name', (f) => {
    // A dart: its reflex corner is the fourth.
    const DART = [[0, 0], [2, 1], [0, 2], [0.6, 1]] as const;

    it('folds a concave quad along its inside diagonal', () => {
        const { mesh, vertices } = sheet(f, DART);
        const tip = vertices[1];
        const d = D(f, 0, 0, 0.5);
        const r = resolveMoveBend(mesh, [tip.id], d, { mode: 'twist' });
        expect(r.kind).toBe('translate');
        if (r.kind !== 'translate') return;
        expect(r.twistedFaceIds).toEqual([]);
        expect(r.chords?.map((c) => [...c].sort())).toEqual([[tip.id, vertices[3].id].sort()]);

        applyFold(mesh, r.chords!);
        tip.position.add(d);
        expect(mesh.faces.size).toBe(2);
        for (const face of mesh.faces.values()) {
            expect(mesh.isFaceOuterLoopPlanar(face, TOLERANCES.facePlanarity)).toBe(true);
        }
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('still twists a convex quad', () => {
        const { mesh, vertices } = sheet(f, [[0, 0], [2, 0], [2, 2], [0, 2]]);
        const r = resolveMoveBend(mesh, [vertices[2].id], D(f, 0, 0, 0.5), { mode: 'twist' });
        expect(r.kind).toBe('translate');
        if (r.kind !== 'translate') return;
        expect(r.chords).toBeUndefined();
        expect(r.twistedFaceIds).toHaveLength(1);
    });
});
