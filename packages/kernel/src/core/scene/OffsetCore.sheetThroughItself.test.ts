/**
 * An inward push on an open box (a solid with one face erased) whose walls
 * run through the box's own floor, the floor leaning up from the pushed
 * end. A closed solid pushed so is cut by the slab the face sweeps (#860);
 * the open box is cut the same way, less the face it does not have: its
 * floor is notched where the walls cross it, and what lies past the floor
 * is gone. The commit's imprint used to close that part into a shell of
 * its own, wound inside out (#1214: a host modeler's tool soak, seed 29,
 * 2026-12-24).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadFacesMeet } from '../half-edge/FacesMeetCore';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { misdrawnFaces } from '../half-edge/RenderedOrientation.testutil';
import { loadKernel } from '../kernelLoad';
import { eraseEntities } from '../verbs/eraseEntitiesVerb';
import { deleteFacesAndLeftovers } from '../half-edge/SheetCaps';
import { draw, offset } from '../../kernel';
import { PUSHED, SEED_29 } from './OffsetCore.sheetThroughItself.fixture.testutil';

type P = [number, number, number];
type Place = { x: number; y: number; z: number };

beforeAll(async () => { await loadKernel(); await loadFacesMeet(); }, 60_000);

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

/**
 * A sheared box: its end at y = 0 a square in x, z; its floor rising half
 * a unit in z for each unit in y. Its far end erased when `open`, and a
 * triangle drawn on its near end, its base along the floor: its tip at
 * the top's middle, or when `flush` at the top's corner over the side
 * x = 2, the triangle's side on that side wall. `face`: that triangle.
 */
async function leaningBox(open: boolean, flush = false, sideless = false) {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const end: [P, P, P, P] = [[0, 0, 0], [2, 0, 0], [2, 0, 2], [0, 0, 2]];
    expect((await draw.rectangle(ctx, { corners: end })).ok).toBe(true);
    const [square] = [...mesh.faces.keys()];
    expect((await offset(ctx, { mode: 'push', faceIds: [square], distance: 4, shear: [0, 0, 2] })).ok).toBe(true);
    // Sideless: its side at x = 0 taken out with the far end (and the edge between them), so the opening is not flat.
    if (sideless) deleteFacesAndLeftovers(mesh, new Set([faceWhere(mesh, (p) => Math.abs(p.y - 4) < 1e-9), faceWhere(mesh, (p) => Math.abs(p.x) < 1e-9)]));
    else if (open) expect((await eraseEntities(ctx, { entityIds: [faceWhere(mesh, (p) => Math.abs(p.y - 4) < 1e-9)] })).ok).toBe(true);
    const line: P[] = flush ? [[0, 0, 0], [2, 0, 2]] : [[0, 0, 0], [1, 0, 1], [2, 0, 0]];
    expect((await draw.line(ctx, { points: line })).ok).toBe(true);
    const below = (p: Place) => p.z <= (flush ? p.x : 1 - Math.abs(p.x - 1)) + 1e-9;
    const face = faceWhere(mesh, (p) => Math.abs(p.y) < 1e-9 && below(p), 3);
    return { mesh, ctx, face };
}

/** Whether every corner is on the floor's side of the box or on it (z ≥ y / 2). */
const aboveFloor = (mesh: HalfEdgeMesh) => [...mesh.vertices.values()].every((v) => v.position.z >= v.position.y / 2 - 1e-9);

/**
 * A square pocket in the flat face with corner `at` and sides `u`, `v`, its bottom then
 * dragged by `by` out through another side: `mesh` runs through itself there, as a scan may.
 */
async function pocketThroughSide(mesh: HalfEdgeMesh, ctx: ReturnType<typeof meshVerbContext>, at: P, u: P, v: P, by: number) {
    const corner = (i: number, j: number): P => [0, 1, 2].map((k) => at[k] + i * u[k] + j * v[k]) as P;
    const corners: [P, P, P, P] = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
    expect((await draw.rectangle(ctx, { corners })).ok).toBe(true);
    const mouth = faceWhere(mesh, (p) => corners.some((c) => Math.hypot(p.x - c[0], p.y - c[1], p.z - c[2]) < 1e-9), 4);
    expect((await offset(ctx, { mode: 'push', faceIds: [mouth], distance: -0.3 })).ok).toBe(true);
    for (const w of mesh.getFaceVertices(mesh.faces.get(mouth)!)) w.position.x += by;
    mesh.fromJSON(mesh.toJSON()); // The corners were written past the mesh's own edits: read afresh.
}

const crossings = (mesh: HalfEdgeMesh) => validateMesh(mesh, undefined, { checkFacesMeet: true }).filter((e) => e.includes('rule 45'));

describe('Offset (push) through its own solid, where the solid already runs through itself elsewhere', () => {
    it('pushed out: the square on a slot\'s floor joins the slot\'s leaning roof', async () => {
        /** A bar with a slot along it, the slot's roof leaning; pushed up from the floor, a square meets the roof partway. */
        const slotted = async (crossed: boolean) => {
            const mesh = new HalfEdgeMesh(), ctx = meshVerbContext(mesh);
            const side: P[] = [[0, 0, 0], [4, 0, 0], [4, 0, 3], [0, 0, 3], [0, 0, 2], [3, 0, 1.5], [3, 0, 1], [0, 0, 1], [0, 0, 0]];
            expect((await draw.line(ctx, { points: side })).ok).toBe(true);
            expect((await offset(ctx, { mode: 'push', faceIds: [[...mesh.faces.keys()][0]], distance: 2 })).ok).toBe(true);
            const y = Math.min(...[...mesh.vertices.values()].map((v) => v.position.y));
            if (crossed) await pocketThroughSide(mesh, ctx, [3.4, y + 0.8, 3], [0.4, 0, 0], [0, 0.4, 0], 0.6);
            expect((await draw.rectangle(ctx, { corners: [[1, y + 0.8, 1], [1.5, y + 0.8, 1], [1.5, y + 1.2, 1], [1, y + 1.2, 1]] })).ok).toBe(true);
            return { mesh, ctx, face: faceWhere(mesh, (p) => Math.abs(p.z - 1) < 1e-9 && p.x > 0.9 && p.x < 1.6, 4) };
        };
        const bar = await slotted(true), plain = await slotted(false);
        const before = crossings(bar.mesh);
        expect(before.length).toBeGreaterThan(0);
        for (const b of [bar, plain]) {
            const v0 = computeMassProperties(b.mesh).volume!;
            const r = await offset(b.ctx, { mode: 'push', faceIds: [b.face], distance: 0.8 });
            expect(r.ok, JSON.stringify(r.ok ? null : r.error)).toBe(true);
            expect(validateMesh(b.mesh, '+1', { expectClosed: true })).toEqual([]);
            // The square's 0.2 by the height to the roof, 1 - x / 6, or to 0.8 where the roof is higher (x < 1.2).
            expect(computeMassProperties(b.mesh).volume! - v0).toBeCloseTo(0.4 * (0.2 * 0.8 + 0.3 * (1 - 1.35 / 6)), 9);
        }
        expect(crossings(bar.mesh).sort()).toEqual(before.sort());
        expect(crossings(plain.mesh)).toEqual([]);
    }, 60_000);

    it('pushed in, on an open box: cut as the box that does not', async () => {
        const box = await leaningBox(true), plain = await leaningBox(true);
        await pocketThroughSide(box.mesh, box.ctx, [1.4, 3, 3.5], [0.4, 0, 0], [0, 0.4, 0.2], 0.6);
        const before = crossings(box.mesh), corners = [...box.mesh.vertices.values()].map((v) => v.position.clone()).filter((p) => p.y > 1);
        expect(before.length).toBeGreaterThan(0);
        for (const b of [box, plain]) {
            const r = await offset(b.ctx, { mode: 'push', faceIds: [b.face], distance: -0.5 });
            expect(r.ok, JSON.stringify(r.ok ? null : r.error)).toBe(true);
            expect(validateMesh(b.mesh)).toEqual([]);
        }
        // The near end is cut as the plain box's is; at the far end nothing is lost, and nothing new crosses.
        const near = (mesh: HalfEdgeMesh) => shape(mesh, (cs) => cs.some((p) => p.y > 1 && p.y < 3.9) || cs.every((p) => p.y > 1));
        expect(near(box.mesh)).toEqual(near(plain.mesh));
        expect(crossings(box.mesh).filter((c) => !before.includes(c))).toEqual([]);
        for (const p of corners) expect([...box.mesh.vertices.values()].some((v) => v.position.distanceTo(p) < 1e-9)).toBe(true);
    }, 60_000);
});

describe('Offset (push) of a face whose walls run through its own floor', () => {
    it('on an open box: the closed box\'s cut, less the erased end', async () => {
        const open = await leaningBox(true);
        const r = await offset(open.ctx, { mode: 'push', faceIds: [open.face], distance: -0.5 });
        expect(r.ok, JSON.stringify(r.ok ? null : r.error)).toBe(true);
        expect(validateMesh(open.mesh)).toEqual([]);
        expect(misdrawnFaces(open.mesh)).toEqual([]);
        expect(aboveFloor(open.mesh)).toBe(true);

        const closed = await leaningBox(false);
        expect((await offset(closed.ctx, { mode: 'push', faceIds: [closed.face], distance: -0.5 })).ok).toBe(true);
        expect(validateMesh(closed.mesh)).toEqual([]);
        expect(misdrawnFaces(closed.mesh)).toEqual([]);
        const farEnd = (corners: Place[]) => corners.every((p) => Math.abs(p.y - 4) < 1e-9);
        expect(shape(open.mesh)).toEqual(shape(closed.mesh, farEnd));
    }, 60_000);

    // A wall of the push lies flat on the side wall, so the part past the
    // floor does not close into a shell of its own (#1218).
    it.each([-0.5, -3.5])('on an open box, its pocket\'s wall on a side wall (%f): the closed box\'s cut, less the erased end', async (distance) => {
        const open = await leaningBox(true, true);
        const r = await offset(open.ctx, { mode: 'push', faceIds: [open.face], distance });
        expect(r.ok, JSON.stringify(r.ok ? null : r.error)).toBe(true);
        expect(validateMesh(open.mesh)).toEqual([]);
        expect(misdrawnFaces(open.mesh)).toEqual([]);
        expect(aboveFloor(open.mesh)).toBe(true);

        const closed = await leaningBox(false, true);
        expect((await offset(closed.ctx, { mode: 'push', faceIds: [closed.face], distance })).ok).toBe(true);
        const farEnd = (corners: Place[]) => corners.every((p) => Math.abs(p.y - 4) < 1e-9);
        expect(shape(open.mesh)).toEqual(shape(closed.mesh, farEnd));
    }, 60_000);

    // The opening runs round the far end and a side wall: it is capped by triangles between its corners.
    it.each([-0.5, -3.5])('on a box open at its far end and a side, its pocket\'s wall on the other side wall (%f): the closed box\'s cut, less those', async (distance) => {
        const open = await leaningBox(true, true, true);
        const r = await offset(open.ctx, { mode: 'push', faceIds: [open.face], distance });
        expect(r.ok, JSON.stringify(r.ok ? null : r.error)).toBe(true);
        expect(validateMesh(open.mesh)).toEqual([]);
        expect(misdrawnFaces(open.mesh)).toEqual([]);

        const closed = await leaningBox(false, true);
        expect((await offset(closed.ctx, { mode: 'push', faceIds: [closed.face], distance })).ok).toBe(true);
        const gone = (corners: Place[]) => corners.every((p) => Math.abs(p.y - 4) < 1e-9) || corners.every((p) => Math.abs(p.x) < 1e-9);
        expect(shape(open.mesh)).toEqual(shape(closed.mesh, gone));
    }, 60_000);

    it('on an open box pushed out: built, nothing drawn inside out', async () => {
        const { mesh, ctx, face } = await leaningBox(true);
        const r = await offset(ctx, { mode: 'push', faceIds: [face], distance: 0.5 });
        expect(r.ok, JSON.stringify(r.ok ? null : r.error)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        expect(misdrawnFaces(mesh)).toEqual([]);
    }, 60_000);

    it('seed 29: a triangle on the floor at one corner only, its notch\'s tip on that corner', async () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(SEED_29);
        const ctx = meshVerbContext(mesh);
        // The floor: z = 0 at y = -4.5, falling to the pushed end's lower corners.
        const low = [...mesh.vertices.values()].reduce((a, v) => (v.position.z < a.position.z ? v : a)).position;
        const slope = low.z / (low.y + 4.5);
        const r = await offset(ctx, { mode: 'push', faceIds: [PUSHED], distance: -1.25 });
        expect(r.ok, JSON.stringify(r.ok ? null : r.error)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        expect(misdrawnFaces(mesh)).toEqual([]);
        // Nothing is left below the floor.
        expect([...mesh.vertices.values()].every((v) => v.position.z >= slope * (v.position.y + 4.5) - 1e-9)).toBe(true);
        expect(mesh.faces.size).toBe(10);
    }, 60_000);
});
