/**
 * Angles in degrees (rows d1-d14 of the 12-15 word review): an operand
 * gives its angle in degrees, and the earlier radian names, removed in
 * 0.2.0, are refused.
 */
import { describe, expect, it } from 'vitest';
import { meshVerbContext } from './commands/MeshHistory';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { draw } from './kernelApi';
import { paperFit } from '../../../kernel-stl/src/paperFitApi';

describe('angles in degrees', () => {
    it('draw.arcCenterRadius: sweepDegrees draws a quarter circle; sweep is refused', async () => {
        const a = new HalfEdgeMesh();
        const r1 = await draw.arcCenterRadius(meshVerbContext(a), { center: [0, 0, 0], start: [1, 0, 0], sweepDegrees: 90 });
        expect(r1.ok).toBe(true);
        const ends = [...a.vertices.values()].map((v) => [v.position.x, v.position.y].map((x) => Math.round(x * 1e9) / 1e9 + 0));
        expect(ends).toContainEqual([0, 1]);
        const earlier = await draw.arcCenterRadius(meshVerbContext(new HalfEdgeMesh()), { center: [0, 0, 0], start: [1, 0, 0], sweep: Math.PI / 2 } as never);
        expect(earlier.error?.code).toBe('invalid-operands');
    });

    it('draw.cuboid: a sector of 360 degrees is the whole disc; sweep is refused', async () => {
        const base = { kind: 'sector' as const, center: [0, 0, 0] as const, rim: [1, 0, 0] as const, normal: [0, 0, 1] as const };
        const a = new HalfEdgeMesh();
        expect((await draw.cuboid(meshVerbContext(a), { base: { ...base, sweepDegrees: 360 }, height: 1 })).ok).toBe(true);
        expect(a.faces.size).toBeGreaterThan(0);
        const earlier = await draw.cuboid(meshVerbContext(new HalfEdgeMesh()), { base: { ...base, sweep: 2 * Math.PI }, height: 1 } as never);
        expect(earlier.ok).toBe(false);
    });

    it('paperFit refuses sharpAngle, the earlier name of sharpDegrees', () => {
        const patch = { points: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }], triangles: [[0, 1, 2]] as const };
        expect(() => paperFit(patch, { gap: 0.01, sharpAngle: 30 } as never)).toThrow(/sharpDegrees/);
        expect(paperFit(patch, { gap: 0.01, sharpDegrees: 30 }).ok).toBe(true);
    });
});
