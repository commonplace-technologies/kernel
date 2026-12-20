/**
 * Angles in degrees (rows d1-d14 of the 12-15 word review): an operand
 * given in degrees draws what its earlier radian name drew, and values
 * that gave radians give degrees, with the radians under the earlier name
 * until 0.2.0.
 */
import { describe, expect, it } from 'vitest';
import { meshVerbContext } from './commands/MeshHistory';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { draw } from './kernelApi';
import { paperFit } from '../../../kernel-stl/src/paperFitApi';

const shape = (m: HalfEdgeMesh) => [...m.vertices.values()].map((v) => [v.position.x, v.position.y, v.position.z].map((x) => x.toFixed(9)).join(',')).sort();

describe('angles in degrees', () => {
    it('draw.arcCenterRadius: sweepDegrees draws what sweep (radians) drew', async () => {
        const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
        const r1 = await draw.arcCenterRadius(meshVerbContext(a), { center: [0, 0, 0], start: [1, 0, 0], sweepDegrees: 90 });
        const r2 = await draw.arcCenterRadius(meshVerbContext(b), { center: [0, 0, 0], start: [1, 0, 0], sweep: Math.PI / 2 });
        expect(r1.ok && r2.ok).toBe(true);
        expect(shape(a)).toEqual(shape(b));
        const both = await draw.arcCenterRadius(meshVerbContext(new HalfEdgeMesh()), { center: [0, 0, 0], start: [1, 0, 0], sweepDegrees: 90, sweep: 1 } as never);
        expect(both.error?.code).toBe('invalid-operands');
    });

    it('draw.cuboid: a sector of 360 degrees is the whole disc 2π drew', async () => {
        const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
        const base = { kind: 'sector' as const, center: [0, 0, 0] as const, rim: [1, 0, 0] as const, normal: [0, 0, 1] as const };
        const r1 = await draw.cuboid(meshVerbContext(a), { base: { ...base, sweepDegrees: 360 }, height: 1 });
        const r2 = await draw.cuboid(meshVerbContext(b), { base: { ...base, sweep: 2 * Math.PI }, height: 1 });
        expect(r1.ok && r2.ok).toBe(true);
        expect(a.faces.size).toBe(b.faces.size);
        expect(shape(a)).toEqual(shape(b));
    });

    it('paperFit refuses sharpDegrees with its earlier name beside it', () => {
        const patch = { points: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }], triangles: [[0, 1, 2]] as const };
        expect(() => paperFit(patch, { gap: 0.01, sharpDegrees: 30, sharpAngle: 30 })).toThrow(/sharpDegrees/);
        expect(paperFit(patch, { gap: 0.01, sharpDegrees: 30 }).ok).toBe(true);
    });
});
