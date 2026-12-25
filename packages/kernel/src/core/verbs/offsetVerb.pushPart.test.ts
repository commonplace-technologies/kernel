/**
 * A push of a part of a flat face beside a face that leans, both ways it can
 * go (`sides`): the leaning face holding its plane, or the push going
 * straight. Measured against closed forms on a block 4 x 6 x 3 whose edge at
 * x = 4 is cut at 45 degrees from (4, 2) to (3, 3), so its top is 3 x 6.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel, offset } from '../../kernel/index';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { draw, meshVerbContext } from '../kernelApi';
import { Vector3 } from '../math/linear';

type Sides = 'straight' | 'follow' | undefined;
type At = [number, number];

const PROFILE: At[] = [[0, 0], [4, 0], [4, 2], [3, 3], [0, 3]];

function block(profile: At[] = PROFILE): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, profile.map(([x, z]) => new Vector3(x, 0, z)), -6);
    return mesh;
}

async function drawn(mesh: HalfEdgeMesh, points: At[]): Promise<HalfEdgeMesh> {
    const r = await draw.line(meshVerbContext(mesh), { points: points.map(([x, y]): [number, number, number] => [x, y, 3]) });
    expect(r.ok).toBe(true);
    return mesh;
}

/** The face of the top whose corners span these bounds. */
function topFace(mesh: HalfEdgeMesh, [x0, x1]: At, [y0, y1]: At): string {
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
    const found = [...mesh.faces.values()].filter((f) => {
        const ps = mesh.getFaceVertices(f, 'outer').map((v) => v.position);
        const [xs, ys] = [ps.map((p) => p.x), ps.map((p) => p.y)];
        return ps.every((p) => near(p.z, 3)) && near(Math.min(...xs), x0) && near(Math.max(...xs), x1) && near(Math.min(...ys), y0) && near(Math.max(...ys), y1);
    });
    expect(found).toHaveLength(1);
    return found[0].id;
}

async function push(mesh: HalfEdgeMesh, faceId: string, distance: number, sides?: Sides) {
    const before = computeSignedVolume(mesh);
    const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [faceId], distance }, { sides });
    if (r.ok) expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return { change: computeSignedVolume(mesh) - before, code: r.ok ? undefined : r.error.code };
}

beforeAll(async () => { await loadKernel(); });

describe('a push of half the top, cut off by a line across it', () => {
    const half = async (): Promise<[HalfEdgeMesh, string]> => {
        const mesh = await drawn(block(), [[0, 3], [3, 3]]);
        return [mesh, topFace(mesh, [0, 3], [0, 3])];
    };

    // Following, the half's section is a trapezoid 3 wide at the top; past the slope it is the slope and a slab 4 wide.
    it.each<[string, number, Sides, number]>([
        ['in, following: the slope runs on down', -0.6, 'follow', -3 * 0.6 * 3.3],
        ['in, straight: a ridge is left along the slope', -0.6, 'straight', -3 * 0.6 * 3],
        ['in, left out: straight', -0.6, undefined, -3 * 0.6 * 3],
        ['in past the slope, following: the slope beside it is gone', -1.6, 'follow', -3 * (3.5 + 0.6 * 4)],
        ['in past the slope, straight', -1.6, 'straight', -3 * 1.6 * 3],
        ['through the bottom, following', -4, 'follow', -3 * 11.5],
        ['out, following: the top narrows', 0.8, 'follow', 3 * 0.8 * 2.6],
        ['out, straight: a box', 0.8, 'straight', 3 * 0.8 * 3],
        ['out, left out: straight', 0.8, undefined, 3 * 0.8 * 3],
    ])('%s', async (_, distance, sides, change) => {
        const [mesh, id] = await half();
        expect((await push(mesh, id, distance, sides)).change).toBeCloseTo(change, 9);
    });

    it('out, following, joins the slope in one face', async () => {
        const [mesh, id] = await half();
        await push(mesh, id, 0.8, 'follow');
        const slopes = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.x + v.position.z - 6) < 1e-9));
        expect(slopes).toHaveLength(1);
    });

    it('out, following, lands on the line it narrows to, and is refused past it', async () => {
        const [mesh, id] = await half();
        const past = await push(mesh, id, 3.5, 'follow');
        expect(past).toEqual({ change: 0, code: 'too-far' });
        expect((await push(mesh, id, 3, 'follow')).change).toBeCloseTo(3 * 4.5, 9);
    });
});

describe('a push of other parts', () => {
    it('a rectangle on the edge, in, following: a notch open to the slope', async () => {
        const mesh = await drawn(block(), [[3, 2], [1.4, 2], [1.4, 4], [3, 4]]);
        expect((await push(mesh, topFace(mesh, [1.4, 3], [2, 4]), -0.6, 'follow')).change).toBeCloseTo(-2 * 0.6 * 1.9, 9);
    });

    it('what is left round the rectangle, in, following', async () => {
        const mesh = await drawn(block(), [[3, 2], [1.4, 2], [1.4, 4], [3, 4]]);
        expect((await push(mesh, topFace(mesh, [0, 3], [0, 6]), -0.6, 'follow')).change).toBeCloseTo(-(6 * 0.6 * 3.3 - 2 * 0.6 * 1.9), 9);
    });

    // Below the slope the wall leans out again: the push goes on in its plane.
    it('in past the slope to a wall that leans the other way, following', async () => {
        const mesh = await drawn(block([[0, 0], [5, 0], [4, 2], [3, 3], [0, 3]]), [[0, 3], [3, 3]]);
        expect((await push(mesh, topFace(mesh, [0, 3], [0, 3]), -1.6, 'follow')).change).toBeCloseTo(-3 * (3.5 + 0.6 * 4.15), 9);
    });

    it('with a hole through it, out, following: the hole goes on up', async () => {
        const mesh = await drawn(await drawn(block(), [[0, 3], [3, 3]]), [[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]]);
        await push(mesh, topFace(mesh, [1, 2], [1, 2]), -4);
        expect((await push(mesh, topFace(mesh, [0, 3], [0, 3]), 0.8, 'follow')).change).toBeCloseTo(3 * 0.8 * 2.6 - 0.8, 9);
    });

    it('round a face drawn in it, out, following: that face stays', async () => {
        const mesh = await drawn(await drawn(block(), [[0, 3], [3, 3]]), [[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]]);
        expect((await push(mesh, topFace(mesh, [0, 3], [0, 3]), 0.8, 'follow')).change).toBeCloseTo(3 * 0.8 * 2.6 - 0.8, 9);
    });

    it('with an arc in its outline, following, is refused and nothing changes', async () => {
        const mesh = block();
        expect((await draw.arc(meshVerbContext(mesh), { start: [3, 2, 3], through: [2, 3, 3], end: [3, 4, 3] })).ok).toBe(true);
        const id = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f, 'outer').some((h) => h.curve.type !== 'line') && mesh.getFaceVertices(f, 'outer').every((v) => v.position.y > 1))!.id;
        expect(await push(mesh, id, -0.6, 'follow')).toEqual({ change: 0, code: 'cannot-build' });
    });
});

describe('a push of the whole top', () => {
    it.each<[string, number, Sides, number]>([
        ['in, following', -0.6, 'follow', -6 * 0.6 * 3.3],
        ['in, left out: following', -0.6, undefined, -6 * 0.6 * 3.3],
        ['in, straight', -0.6, 'straight', -6 * 0.6 * 3],
        ['in past the slope, straight', -1.6, 'straight', -6 * 1.6 * 3],
        ['out, following', 0.8, 'follow', 6 * 0.8 * 2.6],
        ['out, straight', 0.8, 'straight', 6 * 0.8 * 3],
    ])('%s', async (_, distance, sides, change) => {
        const mesh = block();
        expect((await push(mesh, topFace(mesh, [0, 3], [0, 6]), distance, sides)).change).toBeCloseTo(change, 9);
    });
});

it('takes `sides` in the options of a square push only', async () => {
    const mesh = block(), faceIds = [topFace(mesh, [0, 3], [0, 6])], ctx = meshVerbContext(mesh);
    const codeOf = async (r: ReturnType<typeof offset>) => { const done = await r; return done.ok ? undefined : done.error.code; };
    expect(await codeOf(offset(ctx, { mode: 'push', faceIds, distance: 1, shear: [1, 0, 0] }, { sides: 'follow' }))).toBe('invalid-operands');
    expect(await codeOf(offset(ctx, { mode: 'inset', faceIds, distance: 0.1 }, { sides: 'follow' }))).toBe('invalid-operands');
    expect(await codeOf(offset(ctx, { mode: 'push', faceIds, distance: 1, sides: 'follow' } as Parameters<typeof offset>[1]))).toBe('invalid-operands');
});
