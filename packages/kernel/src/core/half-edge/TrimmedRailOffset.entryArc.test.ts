/**
 * A blind hole whose entry a second circle on the top crosses: the top
 * holds a lens of that circle beside the hole, bounded by arcs that end
 * on the hole's rim. A push of the hole's wall moves those ends, and the
 * direct op left the arcs where they were: the result was rolled back as
 * invalid (#949: DeepCAD 0091-00917120). The sweep now takes that wall.
 *
 * Ground truth: the block less a cylinder of radius `R − d` and depth `D`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { draw, offset, subtract, validate } from '@commonplace-technologies/kernel';
import { computeMassProperties, meshVerbContext } from '../kernelApi';
import { kernelQuery } from './KernelQuery';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { findSolidShells } from './DisjointShells';
import { loadKernel } from '../kernelLoad';

/** A block 4 by 4 by 4; a hole of radius `R` and depth `D` down from its top; a circle of radius `RC` at `(CX, 0)` on the top. */
const R = 1, D = 2, CX = 0.9, RC = 0.6;

async function prism(points: [number, number, number][], length: number): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    expect((await draw.line(ctx, { points: [...points, points[0]] })).ok).toBe(true);
    const q = kernelQuery(mesh);
    const f = q.faceIds()[0];
    expect((await offset(ctx, { mode: 'push', faceIds: [f], distance: (Math.sign(q.face(f)!.normal![2]) || 1) * length })).ok).toBe(true);
    return mesh;
}

async function holed(): Promise<{ mesh: HalfEdgeMesh; wall: string }> {
    const mesh = await prism([[-2, -2, 0], [2, -2, 0], [2, 2, 0], [-2, 2, 0]], 4);
    const ctx = meshVerbContext(mesh);
    expect((await draw.arc(ctx, { start: [CX + RC, 0, 4], through: [CX, RC, 4], end: [CX - RC, 0, 4] })).ok).toBe(true);
    expect((await draw.arc(ctx, { start: [CX - RC, 0, 4], through: [CX, -RC, 4], end: [CX + RC, 0, 4] })).ok).toBe(true);
    const rod = new HalfEdgeMesh();
    const rc = meshVerbContext(rod);
    expect((await draw.circle(rc, { center: [0, 0, 4 - D], radius: R, normal: [0, 0, 1] })).ok).toBe(true);
    const disk = kernelQuery(rod).faceIds()[0];
    expect((await offset(rc, { mode: 'push', faceIds: [disk], distance: Math.sign(kernelQuery(rod).face(disk)!.normal![2]) * (D + 1) })).ok).toBe(true);
    expect((await subtract(ctx, { other: rod })).ok).toBe(true);
    const q = kernelQuery(mesh);
    const walls = q.faceIds().filter((id) => !q.face(id)!.flat);
    expect(walls).toHaveLength(1);
    expect(q.face(walls[0])!.surface).toBe('trimmed-rail');
    return { mesh, wall: walls[0] };
}

beforeAll(async () => {
    await loadKernel();
});

describe('a push of a hole wall whose entry another circle crosses', () => {
    it('starts as the block less the hole, the lens on its top', async () => {
        const { mesh } = await holed();
        expect(validate(mesh, { expectClosed: true }).problems).toEqual([]);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(64 - Math.PI * R * R * D, 9);
    });

    // In (+): the hole narrows and the lens's arcs run on to its new rim.
    // Out (−): the hole widens over part of the lens; at −0.5 it reaches
    // the far side of the lens.
    it.each([0.3, 0.9, -0.3, -0.5])('by %s leaves a hole of radius R − d', async (d) => {
        const { mesh, wall } = await holed();
        const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [wall], distance: d });
        expect(r.ok, JSON.stringify(r.error)).toBe(true);
        expect(validate(mesh, { expectClosed: true }).problems).toEqual([]);
        expect(findSolidShells(mesh).solids).toHaveLength(1);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(64 - Math.PI * (R - d) ** 2 * D, 9);
    });
});
