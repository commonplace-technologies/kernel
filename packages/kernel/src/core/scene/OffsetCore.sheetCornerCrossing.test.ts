/**
 * A push on an open sheet whose walls cross the sheet only along lines
 * that start at corners the two share: the crossing is found, and the push
 * is the closed solid's, less the faces the sheet lacks.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { deleteFacesAndLeftovers } from '../half-edge/SheetCaps';
import { loadKernel } from '../kernelLoad';
import { draw, offset } from '../../kernel';

type P = [number, number, number];
type Place = { x: number; y: number; z: number };

beforeAll(async () => { await loadKernel(); }, 60_000);

/** The one face of `mesh` whose corners all satisfy `on` (and number `corners`, when given). */
function faceWhere(mesh: HalfEdgeMesh, on: (p: Place) => boolean, corners?: number): string {
    const found = [...mesh.faces.values()].filter((f) => {
        const vs = mesh.getFaceVertices(f);
        return vs.every((v) => on(v.position)) && (corners === undefined || vs.length === corners);
    });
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

const farEnd = (p: Place) => Math.abs(p.y - 4) < 1e-9;
const side = (p: Place) => Math.abs(p.x) < 1e-9;

/**
 * A sheared box: its end at y = 0 a square in x, z; its floor rising half
 * a unit in z for each unit in y; a triangle drawn on that end, its base
 * the end's bottom edge, its apex at the middle. When `open`, the far end
 * and the side at x = 0 taken out, with the edge between them.
 */
async function leaningBox(open: boolean) {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const end: [P, P, P, P] = [[0, 0, 0], [2, 0, 0], [2, 0, 2], [0, 0, 2]];
    expect((await draw.rectangle(ctx, { corners: end })).ok).toBe(true);
    const [square] = [...mesh.faces.keys()];
    expect((await offset(ctx, { mode: 'push', faceIds: [square], distance: 4, shear: [0, 0, 2] })).ok).toBe(true);
    if (open) deleteFacesAndLeftovers(mesh, new Set([faceWhere(mesh, farEnd), faceWhere(mesh, side)]));
    expect((await draw.line(ctx, { points: [[0, 0, 0], [1, 0, 1], [2, 0, 0]] })).ok).toBe(true);
    const face = faceWhere(mesh, (p) => Math.abs(p.y) < 1e-9 && p.z <= 1 - Math.abs(p.x - 1) + 1e-9, 3);
    return { mesh, ctx, face };
}

describe('Offset (push) of a face of an open sheet whose walls cross the sheet from shared corners', () => {
    // At -3.5 the pocket's end lies wholly below the floor, so every
    // crossing of the floor starts at a corner of the pushed face.
    it.each([-0.5, -3.5])('the closed box\'s cut, less those faces (%f)', async (distance) => {
        const open = await leaningBox(true);
        const r = await offset(open.ctx, { mode: 'push', faceIds: [open.face], distance });
        expect(r.ok, JSON.stringify(r.ok ? null : r.error)).toBe(true);
        expect(validateMesh(open.mesh, '+1', { checkFacesMeet: true })).toEqual([]);
        // Nothing below the floor.
        expect([...open.mesh.vertices.values()].every((v) => v.position.z >= v.position.y / 2 - 1e-9)).toBe(true);

        const closed = await leaningBox(false);
        expect((await offset(closed.ctx, { mode: 'push', faceIds: [closed.face], distance })).ok).toBe(true);
        expect(shape(open.mesh)).toEqual(shape(closed.mesh, (corners) => corners.every(farEnd) || corners.every(side)));
    }, 60_000);
});
