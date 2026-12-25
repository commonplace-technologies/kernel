/**
 * A push on an open sheet that the sheet's own steps refuse as too far is
 * tried again on the sheet with its openings capped, as a closed solid's
 * push, the caps then taken out.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { eraseEntities } from '../verbs/eraseEntitiesVerb';
import { draw, offset } from '../../kernel';

type P = [number, number, number];
type Place = { x: number; y: number; z: number };

beforeAll(async () => { await loadKernel(); }, 60_000);

/** The one face of `mesh` whose corners all satisfy `on`. */
function faceWhere(mesh: HalfEdgeMesh, on: (p: Place) => boolean): string {
    const found = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => on(v.position)));
    expect(found).toHaveLength(1);
    return found[0].id;
}

/** Each face's corners, rounded, as a sorted list: the model's shape, ids aside. */
function shape(mesh: HalfEdgeMesh, leave: (corners: Place[]) => boolean = () => false): string[] {
    const r = (x: number) => Math.round(x * 1e6) / 1e6 + 0;
    return [...mesh.faces.values()]
        .map((f) => mesh.getFaceVertices(f).map((v) => v.position))
        .filter((corners) => !leave(corners))
        .map((corners) => corners.map((p) => `(${r(p.x)},${r(p.y)},${r(p.z)})`).sort().join(' '))
        .sort();
}

const onFloor = (p: Place) => Math.abs(p.z) < 1e-9;

/** A block 6 by 3 by 4, one top edge chamfered a unit each way; its floor erased when `open`. */
async function chamferedBlock(open: boolean) {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const end: P[] = [[0, 0, 0], [6, 0, 0], [6, 0, 3], [5, 0, 4], [0, 0, 4], [0, 0, 0]];
    expect((await draw.line(ctx, { points: end })).ok).toBe(true);
    const [profile] = [...mesh.faces.keys()];
    expect((await offset(ctx, { mode: 'push', faceIds: [profile], distance: 3 })).ok).toBe(true);
    if (open) expect((await eraseEntities(ctx, { entityIds: [faceWhere(mesh, onFloor)] })).ok).toBe(true);
    const top = faceWhere(mesh, (p) => Math.abs(p.z - 4) < 1e-9);
    return { mesh, ctx, top };
}

describe('Offset (push) of a face of an open sheet past where a face beside it goes away', () => {
    // Past -1 the chamfer goes away and the side beside it takes its place:
    // the sheet's own steps refuse that (an edge beside the faces would
    // shrink to nothing); the capped sheet's push builds it.
    it.each([-1.2, -2, -3.5])('the closed block\'s push, less its floor (%f)', async (distance) => {
        const open = await chamferedBlock(true);
        const r = await offset(open.ctx, { mode: 'push', faceIds: [open.top], distance });
        expect(r.ok, JSON.stringify(r.ok ? null : r.error)).toBe(true);
        expect(validateMesh(open.mesh)).toEqual([]);
        const sides = [...open.mesh.halfEdges.values()].filter((h) => !h.face).length;
        expect(sides).toBe(4);

        const closed = await chamferedBlock(false);
        expect((await offset(closed.ctx, { mode: 'push', faceIds: [closed.top], distance })).ok).toBe(true);
        expect(shape(open.mesh)).toEqual(shape(closed.mesh, (corners) => corners.every(onFloor)));
    }, 60_000);
});
