// Regression for docs/limitations/retired/a-revolve-whose-profile-crossed-its-axis-was-refused-or-built-as-bow-t.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts, computeSignedVolume } from '../MeshValidator';

describe('regression: a Revolve whose profile crossed its axis was refused, or built as bow-tie strips (found 2026-10-15) — CLOSED 2026-10-15', () => {
    it('CLOSED 2026-10-15: a rectangle across its axis is two closed solids wound outward, the union\'s faceted volume', async () => {
        const { planRevolveAcrossAxis, revolveAcrossAxis } = await import('../RevolveAcrossAxis');
        const { handFace } = await import('../../math/CurveSurfaceIntersection.testutil');
        const mesh = new HalfEdgeMesh();
        const face = handFace(mesh, [new Vector3(-1, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 0, 1), new Vector3(-1, 0, 1)], () => ({ kind: 'planar' }));
        const axis = { origin: new Vector3(0, 0, -1), direction: new Vector3(0, 0, 1) };
        const plan = planRevolveAcrossAxis(mesh, { kind: 'face', face }, axis);
        if (plan.kind !== 'plan') throw new Error(plan.message);
        revolveAcrossAxis(mesh, plan.plan, axis, 24, 2 * Math.PI);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.C).toBe(2);
        const wedge = (R: number) => 12 * Math.sin(Math.PI / 12) * R * R;
        expect(computeSignedVolume(mesh)).toBeCloseTo(wedge(2) + wedge(1), 9);
    });
});