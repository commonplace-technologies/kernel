/**
 * A plate with one corner rounded, the round pushed in. The smaller round
 * never reaches the planes of the sides it ran tangent into, so the push
 * steps where it met them, as beside the wall's own surface. This was
 * refused: the sweep cut its band all the way round the axis, through the
 * plate (#949: DeepCAD 0095-00956792).
 *
 * Ground truth: the plate, less a quarter of the annulus between the two
 * radii.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { draw, offset, subtract, validate } from '@commonplace-technologies/kernel';
import { computeMassProperties, meshVerbContext } from '../kernelApi';
import { kernelQuery } from './KernelQuery';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { findSolidShells } from './DisjointShells';
import { loadKernel } from '../kernelLoad';

const L = 4, R = 1, H = 0.5;
const PLATE = (L * L - R * R + (Math.PI * R * R) / 4) * H;

async function prism(mesh: HalfEdgeMesh, length: number): Promise<void> {
    const q = kernelQuery(mesh);
    const f = q.faceIds()[0];
    const up = Math.sign(q.face(f)!.normal![2]) || 1;
    expect((await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [f], distance: up * length })).ok).toBe(true);
}

/** The plate, its corner at (L, L) rounded; its bottom cut off by a Boolean, as a part's would be. */
async function plate(): Promise<{ mesh: HalfEdgeMesh; round: string }> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const c = L - R, s = Math.SQRT1_2 * R;
    expect((await draw.line(ctx, { points: [[L - R, L, -0.5], [0, L, -0.5], [0, 0, -0.5], [L, 0, -0.5], [L, L - R, -0.5]] })).ok).toBe(true);
    expect((await draw.arc(ctx, { start: [L, L - R, -0.5], through: [c + s, c + s, -0.5], end: [L - R, L, -0.5] })).ok).toBe(true);
    await prism(mesh, H + 0.5);
    const below = new HalfEdgeMesh();
    expect((await draw.line(meshVerbContext(below), { points: [[-1, -1, -1], [L + 1, -1, -1], [L + 1, L + 1, -1], [-1, L + 1, -1], [-1, -1, -1]] })).ok).toBe(true);
    await prism(below, 1);
    expect((await subtract(ctx, { other: below })).ok).toBe(true);
    const q = kernelQuery(mesh);
    const curved = q.faceIds().filter((id) => !q.face(id)!.flat);
    expect(curved).toHaveLength(1);
    expect(q.face(curved[0])!.surface).toBe('trimmed-rail');
    return { mesh, round: curved[0] };
}

beforeAll(async () => {
    await loadKernel();
});

describe('a push in of the rounded corner of a plate', () => {
    it('holds the plate to start', async () => {
        const { mesh } = await plate();
        expect(computeMassProperties(mesh).volume).toBeCloseTo(PLATE, 9);
    });

    it.each([0.3, 0.7])('by %s steps where the round met its sides', async (d) => {
        const { mesh, round } = await plate();
        const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [round], distance: -d });
        expect(r.ok, JSON.stringify(r.error)).toBe(true);
        expect(validate(mesh, { expectClosed: true }).problems).toEqual([]);
        expect(findSolidShells(mesh).solids).toHaveLength(1);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(PLATE - (Math.PI / 4) * (R * R - (R - d) * (R - d)) * H, 9);
    });
});
