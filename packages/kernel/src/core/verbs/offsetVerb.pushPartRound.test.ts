/**
 * A push of a part of a flat face, the faces that lean beside it holding
 * their surfaces (`sides: 'follow'`), where an arc bounds the part or a cone
 * leans beside it (`roundPartSolid`). Volumes against the integral of the
 * part's area at each height.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel, offset, revolve } from '../../kernel/index';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { draw, meshVerbContext } from '../kernelApi';
import { Vector3 } from '../math/linear';

beforeAll(async () => { await loadKernel(); }, 60_000);

const volumeOf = (mesh: HalfEdgeMesh): number => computeMassProperties(mesh).volume;

/** What the push changes the volume by, or the code it is refused with. */
async function push(mesh: HalfEdgeMesh, face: Face, distance: number): Promise<number | string> {
    const before = volumeOf(mesh);
    const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [face.id], distance }, { sides: 'follow' });
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    if (r.ok) return volumeOf(mesh) - before;
    expect(volumeOf(mesh)).toBe(before);
    return r.error.code;
}

/** The integral of `area` from 0 to `d` (Simpson's rule). */
function swept(area: (h: number) => number, d: number): number {
    const n = 2000;
    let sum = area(0) + area(d);
    for (let i = 1; i < n; i++) sum += (i % 2 ? 4 : 2) * area(d * i / n);
    return sum * d / n / 3;
}

describe('a part an arc bounds, beside a slope', () => {
    /** A block 4 x 6 x 3, its edge cut at 45 degrees so the top is 3 x 6, and a half circle of radius 1 about (3, 3) drawn on the top from the slope back to it. */
    async function block(): Promise<{ mesh: HalfEdgeMesh; half: Face; rest: Face }> {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, [[0, 0], [4, 0], [4, 2], [3, 3], [0, 3]].map(([x, z]) => new Vector3(x, 0, z)), -6);
        expect((await draw.arc(meshVerbContext(mesh), { start: [3, 2, 3], through: [2, 3, 3], end: [3, 4, 3] })).ok).toBe(true);
        const round = [...mesh.faces.values()].filter((f) => mesh.getFaceHalfEdges(f, 'outer').some((h) => h.curve.type === 'arc'));
        const half = round.find((f) => mesh.getFaceVertices(f, 'outer').every((v) => v.position.y > 1))!;
        return { mesh, half, rest: round.find((f) => f !== half)! };
    }
    /** The part of the unit disc left of x = 3 - h, where the slope stands at height h over the top. */
    const cut = (h: number): number => Math.PI / 2 - h * Math.sqrt(1 - h * h) - Math.asin(h);

    it.each([-1, -0.95, -0.6, 0.6])('the half circle, by %f', async (d) => {
        const { mesh, half } = await block();
        expect(await push(mesh, half, d)).toBeCloseTo(swept(cut, d), Math.abs(d) < 0.7 ? 7 : 4);
    });

    it.each([-0.6, 0.6])('what is left round it, by %f', async (d) => {
        const { mesh, rest } = await block();
        expect(await push(mesh, rest, d)).toBeCloseTo(swept((h) => 6 * (3 - h) - cut(h), d), 7);
    });

    it('past the foot of the slope is refused, and nothing changes', async () => {
        const { mesh, half } = await block();
        expect(await push(mesh, half, -1.6)).toBe('cannot-build');
    });
});

describe('a quarter of a tube\'s end, a cone beside it', () => {
    async function quarter(profile: [number, number][]): Promise<[HalfEdgeMesh, Face]> {
        const mesh = new HalfEdgeMesh(), ctx = meshVerbContext(mesh);
        expect((await draw.line(ctx, { points: [...profile, profile[0]].map(([x, z]): [number, number, number] => [x, 0, z]) })).ok).toBe(true);
        expect((await revolve(ctx, { profile: { kind: 'face', faceId: [...mesh.faces.keys()][0] }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 })).ok).toBe(true);
        const ends = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - 6) < 1e-9));
        expect(ends).toHaveLength(4);
        return [mesh, ends[0]];
    }

    it.each([-1, -0.6, 0.6])('the chamfer round it, by %f', async (d) => {
        const [mesh, end] = await quarter([[2, 0], [4, 0], [4, 5], [3, 6], [2, 6]]);
        expect(await push(mesh, end, d)).toBeCloseTo(swept((h) => Math.PI / 4 * ((3 - h) ** 2 - 4), d), 6);
    });

    it.each([-0.6, 0.6])('the flare of its bore, by %f', async (d) => {
        const [mesh, end] = await quarter([[2, 0], [5, 0], [5, 6], [3, 6], [2, 5]]);
        expect(await push(mesh, end, d)).toBeCloseTo(swept((h) => Math.PI / 4 * (25 - (3 + h) ** 2), d), 6);
    });
});
