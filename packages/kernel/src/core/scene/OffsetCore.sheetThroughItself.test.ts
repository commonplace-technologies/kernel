/**
 * An inward push on an open box (a solid with one face erased) whose walls
 * would run through the box's own floor: the floor leans up from the
 * pushed end, and the face pushed is the part of the end below a diagonal
 * line. A closed solid pushed so is cut by the slab the face sweeps
 * (#860); an open surface has no inside to cut, and the commit's imprint
 * used to close the part past the floor into a shell of its own, wound
 * inside out (Modeler's tool soak, seed 29, 2026-12-24; #1214). The push is
 * refused, the mesh as it was; pushed out, it is built.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { misdrawnFaces } from '../half-edge/RenderedOrientation.testutil';
import { loadKernel } from '../kernelLoad';
import { eraseEntities } from '../verbs/eraseEntitiesVerb';
import { draw, offset } from '../../kernel';

type P = [number, number, number];

beforeAll(async () => { await loadKernel(); }, 60_000);

/** Face of `mesh` whose corners all satisfy `on`. */
function faceWhere(mesh: HalfEdgeMesh, on: (p: { x: number; y: number; z: number }) => boolean, corners?: number): string {
    const found = [...mesh.faces.values()].filter((f) => {
        const vs = mesh.getFaceVertices(f);
        return vs.every((v) => on(v.position)) && (corners === undefined || vs.length === corners);
    });
    expect(found).toHaveLength(1);
    return found[0].id;
}

/**
 * A sheared box: its end at y = 0 a square in x, z; its floor rising half
 * a unit in z for each unit in y. Its far end erased when `open`, and its
 * near end divided by a diagonal line, from the floor's corner up.
 * `face`: the triangle of the near end on the floor.
 */
async function leaningBox(open: boolean) {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const end: [P, P, P, P] = [[0, 0, 0], [2, 0, 0], [2, 0, 2], [0, 0, 2]];
    expect((await draw.rectangle(ctx, { corners: end })).ok).toBe(true);
    const [square] = [...mesh.faces.keys()];
    const raised = await offset(ctx, { mode: 'push', faceIds: [square], distance: 4, shear: [0, 0, 2] });
    expect(raised.ok).toBe(true);
    if (open) expect((await eraseEntities(ctx, { entityIds: [faceWhere(mesh, (p) => Math.abs(p.y - 4) < 1e-9)] })).ok).toBe(true);
    expect((await draw.line(ctx, { points: [[0, 0, 0], [2, 0, 2]] })).ok).toBe(true);
    const face = faceWhere(mesh, (p) => Math.abs(p.y) < 1e-9 && p.z <= p.x + 1e-9, 3);
    return { mesh, ctx, face };
}

describe('Offset (push) of a face whose walls would run through its own floor', () => {
    it('on an open box: refused, the mesh as it was', async () => {
        const { mesh, ctx, face } = await leaningBox(true);
        const before = JSON.stringify(mesh.toJSON());
        const r = await offset(ctx, { mode: 'push', faceIds: [face], distance: -0.5 });
        expect(r.ok).toBe(false);
        expect(r.ok ? null : r.error?.code).toBe('reaches-far-wall');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    }, 60_000);

    it('on an open box pushed out: built, nothing drawn inside out', async () => {
        const { mesh, ctx, face } = await leaningBox(true);
        const r = await offset(ctx, { mode: 'push', faceIds: [face], distance: 0.5 });
        expect(r.ok, JSON.stringify(r.ok ? null : r.error)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        expect(misdrawnFaces(mesh)).toEqual([]);
    }, 60_000);

    it('on the closed box: cut by the slab, nothing drawn inside out', async () => {
        const { mesh, ctx, face } = await leaningBox(false);
        const r = await offset(ctx, { mode: 'push', faceIds: [face], distance: -0.5 });
        expect(r.ok, JSON.stringify(r.ok ? null : r.error)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        expect(misdrawnFaces(mesh)).toEqual([]);
    }, 60_000);
});
