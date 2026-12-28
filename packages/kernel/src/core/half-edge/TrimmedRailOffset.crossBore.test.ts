/**
 * A counterbore crossed by a blind cross-bore that ends inside it: the
 * cross-bore's floor is cut by the counterbore into two slivers, one each
 * side, that touch the counterbore's wall but not the cross-bore's main
 * face. Pushed in, the counterbore's wall was refused at any distance
 * (#949: DeepCAD 0090-00901884): each sliver was read as a void of its
 * own, unbounded past its plane. Each now caps the cross-bore's inside.
 *
 * Ground truth: the same part built with the counterbore's radius
 * already changed (block, counterbore, then cross-bore, each by an exact
 * Boolean), compared by volume.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { draw, offset, subtract, validate } from '@commonplace-technologies/kernel';
import { computeMassProperties, meshVerbContext } from '../kernelApi';
import { kernelQuery } from './KernelQuery';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { findSolidShells } from './DisjointShells';
import { loadKernel } from '../kernelLoad';

type P3 = [number, number, number];

/** The counterbore: radius `R` about the z axis, from the block's top (z = 6) down to z = 2. */
const R = 1;
/** The cross-bore: radius `RC` along y from the block's side (y = 2) to its floor at `Y_END`, its axis at z = 3. */
const RC = 0.95, Y_END = -0.5;

async function rod(center: P3, along: P3, radius: number, length: number): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    expect((await draw.circle(ctx, { center, radius, normal: along })).ok).toBe(true);
    const f = kernelQuery(mesh).faceIds()[0];
    const n = kernelQuery(mesh).face(f)!.normal!;
    const s = Math.sign(n[0] * along[0] + n[1] * along[1] + n[2] * along[2]) || 1;
    expect((await offset(ctx, { mode: 'push', faceIds: [f], distance: s * length })).ok).toBe(true);
    return mesh;
}

/** A 4 by 4 by 6 block with the counterbore (radius `r`) and the cross-bore. */
async function part(r: number): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    expect((await draw.line(ctx, { points: [[-2, -2, 0], [2, -2, 0], [2, 2, 0], [-2, 2, 0], [-2, -2, 0]] })).ok).toBe(true);
    const base = kernelQuery(mesh).faceIds()[0];
    expect((await offset(ctx, { mode: 'push', faceIds: [base], distance: (Math.sign(kernelQuery(mesh).face(base)!.normal![2]) || 1) * 6 })).ok).toBe(true);
    expect((await subtract(ctx, { other: await rod([0, 0, 2], [0, 0, 1], r, 5) })).ok).toBe(true);
    expect((await subtract(ctx, { other: await rod([0, Y_END, 3], [0, 1, 0], RC, 4) })).ok).toBe(true);
    return mesh;
}

/** The counterbore's wall: the curved face that reaches the top. */
function wallOf(mesh: HalfEdgeMesh): string {
    const q = kernelQuery(mesh);
    const top = (id: string): number => Math.max(...mesh.getFaceVertices(mesh.faces.get(id)!, 'all').map((v) => v.position.z));
    const walls = q.faceIds().filter((id) => !q.face(id)!.flat && top(id) > 6 - 1e-9);
    expect(walls).toHaveLength(1);
    expect(q.face(walls[0])!.surface).toBe('trimmed-rail');
    return walls[0];
}

beforeAll(async () => {
    await loadKernel();
});

describe('a push of a counterbore wall a blind cross-bore ends in', () => {
    it('starts with the cross-bore floor in two slivers', async () => {
        const mesh = await part(R);
        expect(validate(mesh, { expectClosed: true }).problems).toEqual([]);
        const q = kernelQuery(mesh);
        const floors = q.faceIds().filter((id) => q.face(id)!.flat && Math.abs(q.face(id)!.normal![1]) > 1 - 1e-9
            && mesh.getFaceVertices(mesh.faces.get(id)!, 'all').every((v) => Math.abs(v.position.y - Y_END) < 1e-9));
        expect(floors).toHaveLength(2);
    }, 120_000);

    // In (+): the counterbore narrows, the cross-bore still cut through
    // the new material up to its floor. Out (−) already built.
    it.each([0.3, 0.6, -0.3])('by %s leaves the part with a counterbore of radius R − d', async (d) => {
        const mesh = await part(R);
        const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [wallOf(mesh)], distance: d });
        expect(r.ok, JSON.stringify(r.error)).toBe(true);
        expect(validate(mesh, { expectClosed: true }).problems).toEqual([]);
        expect(findSolidShells(mesh).solids).toHaveLength(1);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(computeMassProperties(await part(R - d)).volume, 9);
    }, 240_000);
});
