/**
 * Two 45° sectors of a ball of radius 10, their apexes at its center, one
 * turned 60° about y: their common solid (brep-bench's
 * `singular/sectors-sharing-an-apex`). The cones' faces meet along two
 * lines through the shared apex. Traced, each line held its rail
 * parameter on both faces, but neither face's chart could follow it into
 * the apex, where both rail pairs collapse to a point, so the curve had
 * no exact form and the BSP engine answered with 823 facets, 0.28% short.
 * A traced curve that is a ruling of both faces, straight between its
 * ends, is now that segment.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4 } from '../../kernel/math';
import { draw, intersect, loadKernel, revolve, transformEntities, type MeshVerbContext } from '../../kernel';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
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

describe('two ball sectors sharing an apex', () => {
    it('meet exactly, in the volume two independent kernels agree on', async () => {
        const turned = await sector();
        const t = await transformEntities(turned.ctx, { entityIds: [...turned.mesh.faces.keys()], matrix: new Matrix4().makeRotationY(Math.PI / 3) });
        expect(t.ok).toBe(true);
        const s = await sector();
        const r = await intersect(s.ctx, { other: turned.mesh });
        expect(r.ok && r.value?.engine).toBe('exact');
        const want = 146.51640605521118;
        expect(Math.abs((computeMassProperties(s.mesh).volume ?? NaN) - want) / want).toBeLessThan(1e-6);
    }, 300_000);
});
