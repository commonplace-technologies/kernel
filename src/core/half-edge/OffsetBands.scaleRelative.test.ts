/**
 * ADR-083 Phase 2, Wave 2 — Offset's remaining length bands read the
 * face's own size: `planOffset`'s through-cut back-off and wall-ray floor
 * (`WALL_BACKOFF_REL`, 1e-9 of the footprint) and sample-ray nudge
 * (`SAMPLE_NUDGE_REL`), and `offsetSurface`'s below-the-plane bands
 * (`OFFSET_PLANE_REL`). Each is its old absolute value at unit extent.
 * The normal guards test the unit band (Note S).
 *
 * Before: a push 1e-11 short of a 2 mm box's far wall (5e-9 of it) was a
 * through-cut, and one 5e-8 short of a 100 m box's (5e-10 of it) was a
 * translate; at unit size they are a translate and a through-cut.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { planOffset } from './OffsetPlan';

/** A cube of side `s` off the origin and its top face. */
function cube(s: number) {
    const mesh = new HalfEdgeMesh();
    const o = new Vector3(3, -2, 1).multiplyScalar(s);
    addCuboidShell(mesh, { min: o.clone(), max: o.clone().addScalar(s) });
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - (o.z + s)) < 1e-9 * s))!;
    return { mesh, top };
}

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('Offset bands at %s scale behave as at unit scale', (_label, s) => {
    it('a push 5e-9 of the side short of the far wall is a translate', () => {
        const { mesh, top } = cube(s);
        expect(planOffset(mesh, top, -(1 - 5e-9) * s).kind).toBe('translate');
    });

    it('a push 5e-10 of the side short of the far wall is a through-cut', () => {
        const { mesh, top } = cube(s);
        expect(planOffset(mesh, top, -(1 - 5e-10) * s).kind).toBe('through-cut');
    });

    it('half way is a translate', () => {
        const { mesh, top } = cube(s);
        expect(planOffset(mesh, top, -0.5 * s).kind).toBe('translate');
    });
});
