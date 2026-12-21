/**
 * (#354) A ball intersected with a cone whose apex is the ball's center:
 * the sector's cone faces are `trimmed-rail` faces whose rail on the ball
 * is a `patch-intersection` curve. That rail held the same control points
 * as the copy of the curve on the edge beside it. The move carried the
 * edge first, moving those points in place, and then took the rail's image
 * from the moved points, so the rail moved twice. A translation or a turn
 * about y left the cone faces' boundaries up to 0.23 off their surfaces
 * (the move was refused), and a turn about z changed the volume by 4e-5.
 * Each rail's image is now taken before any edge moves.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4 } from '../../kernel/math';
import { draw, intersect, loadKernel, revolve, transformEntities, type MeshVerbContext } from '../../kernel';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeMassProperties, meshVerbContext } from '../kernelApi';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

interface Model { mesh: HalfEdgeMesh; ctx: MeshVerbContext }

function model(): Model {
    const mesh = new HalfEdgeMesh();
    return { mesh, ctx: meshVerbContext(mesh) };
}

/** The ball of radius 10 about the origin: a half circle revolved about z. */
async function ball(): Promise<Model> {
    const m = model();
    const arc = await draw.arcCenterRadius(m.ctx, { center: [0, 0, 0], start: [0, 0, -10], sweepDegrees: 180, normal: [0, 1, 0] });
    if (!arc.ok) throw new Error(arc.error?.code);
    const r = await revolve(m.ctx, { profile: { kind: 'wire', edgeIds: arc.value!.edgeIds }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 });
    if (!r.ok) throw new Error(r.error?.code);
    return m;
}

/** The cone of half-angle 45° with its apex at the origin, opening up to z = 15. */
async function cone(): Promise<Model> {
    const m = model();
    const d = await draw.line(m.ctx, { points: [[0, 0, 15], [15, 0, 15], [0, 0, 0]], closed: true });
    if (!d.ok) throw new Error(d.error?.code);
    const r = await revolve(m.ctx, { profile: { kind: 'face', faceId: [...m.mesh.faces.keys()][0] }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 });
    if (!r.ok) throw new Error(r.error?.code);
    return m;
}

/** The ball's 45° sector about +z. */
async function sector(): Promise<Model> {
    const s = await ball();
    const r = await intersect(s.ctx, { other: (await cone()).mesh });
    if (!r.ok) throw new Error(r.error?.code);
    return s;
}

describe('a ball-and-cone sector moved', () => {
    const motions: Array<[string, Matrix4]> = [
        ['moved by (3, 4, 5)', new Matrix4().makeTranslation(3, 4, 5)],
        ['turned 60° about y', new Matrix4().makeRotationY(Math.PI / 3)],
        ['turned 1° about y', new Matrix4().makeRotationY(Math.PI / 180)],
        ['turned 60° about z', new Matrix4().makeRotationZ(Math.PI / 3)],
    ];
    for (const [name, matrix] of motions) {
        it(`${name}: moves, and keeps its volume`, async () => {
            const s = await sector();
            const before = computeMassProperties(s.mesh).volume ?? NaN;
            const r = await transformEntities(s.ctx, { entityIds: [...s.mesh.faces.keys()], matrix });
            expect(r.ok ? 'ok' : r.error?.code).toBe('ok');
            const after = computeMassProperties(s.mesh).volume ?? NaN;
            expect(Math.abs(after - before) / before).toBeLessThan(1e-8);
        }, 120_000);
    }
});
