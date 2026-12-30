/**
 * A flat face of an open sheet pushed in through a wall to the pocket beyond
 * it: a block with its floor taken away and two pockets in its top, the
 * smaller one's side pushed into the larger. A closed block builds it, and
 * so does the open one, its open edge as it was. The floor may be curved
 * (its edges bow down), when no flat cap closes the block, or torn: what is
 * left of it is two triangles that lie over each other in part, as a scan's
 * may, so its open edge crosses itself and no cap closes that either.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { exactBoolean } from '../bsp/ExactBoolean';
import { withOperandWeld } from '../bsp/BooleanScale';
import { meshVerbContext } from '../commands/MeshHistory';
import { addCurvedPolygonPrismShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import { meshUnionOfParts } from '../half-edge/DisjointShells';
import { computeFaceMoments } from '../half-edge/FaceArea';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { capSheetLoops, deleteFacesAndLeftovers } from '../half-edge/SheetCaps';
import { M_Q } from '../half-edge/SurfaceMoments';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { draw } from '../../kernel';
import { pushCappedSheet } from './CappedSheetSlab';
import { importRailSweep } from './railSweepImport';

beforeAll(async () => { await loadKernel(); }, 120_000);

type P = readonly [number, number, number];

function box(lo: P, hi: P): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, [[lo[0], lo[1]], [hi[0], lo[1]], [hi[0], hi[1]], [lo[0], hi[1]]].map(([x, y]) => new Vector3(x, y, lo[2])), hi[2] - lo[2]);
    return mesh;
}

/** The 5 × 1 × 3 block, its floor bowed down by a cubic Bézier. */
function bowed(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh(), line: EdgeCurveJSON = { type: 'line' };
    const floor: EdgeCurveJSON = { type: 'bezier-cubic', controls: [[0, 0, 0], [1.5, 0, -0.5], [3.5, 0, -0.5], [5, 0, 0]] };
    addCurvedPolygonPrismShell(mesh, [[0, 0], [5, 0], [5, 3], [0, 3]].map(([x, z]) => new Vector3(x, 0, z)), [floor, line, line, line], -1);
    return mesh;
}

function less(a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh {
    const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
    if (r.kind === 'refused') throw new Error(r.message);
    return r.mesh;
}

const faceOn = (mesh: HalfEdgeMesh, test: (p: Vector3) => boolean) => [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => test(v.position)))!.id;

/** The smaller pocket's side at x = 2, the face to push. */
const pocketSide = (mesh: HalfEdgeMesh) => faceOn(mesh, (p) => Math.abs(p.x - 2) < 1e-9);

/** The block with both pockets, closed. */
function twoPockets(bow: boolean): HalfEdgeMesh {
    return less(less(bow ? bowed() : box([0, 0, 0], [5, 1, 3]), box([3, 0.2, 1], [4, 0.8, 4])), box([1, 0.3, 2], [2, 0.6, 4]));
}

/** The block with both pockets, its floor taken away. */
function openBlock(bow: boolean): { mesh: HalfEdgeMesh; faceId: string } {
    const mesh = twoPockets(bow);
    deleteFacesAndLeftovers(mesh, new Set([faceOn(mesh, (p) => Math.abs(p.z) < 1e-9)]));
    return { mesh, faceId: pocketSide(mesh) };
}

/** The volume between the faces and the origin; a push that leaves the open edge as it is changes it by what it cuts. */
const volume = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].reduce((a, f) => a + computeFaceMoments(mesh, f, new Vector3())[M_Q] / 3, 0);
const openEdges = (mesh: HalfEdgeMesh) => [...mesh.halfEdges.values()].filter((h) => !h.face).map((h) => h.vertex.position.toArray().join()).sort();

/** The open block with a triangle of its floor left at each end, their tips drawn past each other. */
async function tornBlock(): Promise<{ mesh: HalfEdgeMesh; faceId: string }> {
    const mesh = twoPockets(false), ctx = meshVerbContext(mesh);
    for (const points of [[[0, 0, 0], [1, 0.6, 0], [0, 1, 0]], [[5, 0, 0], [4, 0.4, 0], [5, 1, 0]]] as [P, P, P][]) {
        expect((await draw.line(ctx, { points })).ok).toBe(true);
    }
    const floor = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) < 1e-9));
    expect(floor.map((f) => mesh.getFaceVertices(f).length).sort()).toEqual([3, 3, 6]);
    deleteFacesAndLeftovers(mesh, new Set([floor.find((f) => mesh.getFaceVertices(f).length === 6)!.id]));
    for (const v of mesh.vertices.values()) if (v.position.z === 0 && v.position.y % 1 !== 0) v.position.x = 5 - v.position.x;
    mesh.fromJSON(mesh.toJSON()); // The tips were written past the mesh's own edits: read afresh.
    return { mesh, faceId: pocketSide(mesh) };
}

describe.each([['flat', false], ['bowed', true]] as const)('a pocket side pushed in on a block with its %s floor taken away', (_name, bow) => {
    // The wall between the pockets is 1 thick, the larger pocket 1 across, the smaller 0.3 wide and 1 deep.
    it.each([
        ['into the wall', 0.5, 0.5],
        ['into the next pocket', 1.5, 1],
        ['through it into the wall past it', 2.5, 1.5],
    ] as const)('%s (%s)', async (_where, d, wall) => {
        const { mesh, faceId } = openBlock(bow), before = volume(mesh), rim = openEdges(mesh);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId, distance: -d });
        expect(r.ok ? null : r.error).toBeNull();
        expect(validateMesh(mesh)).toEqual([]);
        expect(volume(mesh) - before).toBeCloseTo(-0.3 * wall, 9);
        expect(openEdges(mesh)).toEqual(rim);
    });
});

it.each([[0.5, 0.5], [1.5, 1], [2.5, 1.5]])('a pocket side pushed in by %s on a block whose floor is torn', async (d, wall) => {
    const { mesh, faceId } = await tornBlock(), before = volume(mesh), rim = openEdges(mesh);
    expect(rim).toHaveLength(6);
    expect(validateMesh(mesh)).toEqual([]);
    expect(capSheetLoops(mesh.clone(), faceId)).toBeNull();
    const r = await pushFaceVerb(meshVerbContext(mesh), { faceId, distance: -d });
    expect(r.ok ? null : r.error).toBeNull();
    expect(validateMesh(mesh)).toEqual([]);
    expect(volume(mesh) - before).toBeCloseTo(-0.3 * wall, 9);
    expect(openEdges(mesh)).toEqual(rim);
});

it('an open sheet that takes no cap is cut by a slab as it is', async () => {
    const { mesh, faceId } = openBlock(true), before = volume(mesh);
    expect(capSheetLoops(mesh.clone(), faceId)).toBeNull();
    const [, drill] = await importRailSweep();
    expect(pushCappedSheet(mesh, faceId, -1.5, drill, () => ({ mesh: box([2, 0.3, 2], [3.5, 0.6, 3]) }))).toBe(true);
    expect(validateMesh(mesh)).toEqual([]);
    expect(volume(mesh) - before).toBeCloseTo(-0.3, 9);
});

describe('with another open sheet and a solid beside it in the model', () => {
    /** The open block, a box with no top at x = 10 and a closed box at x = 20. */
    function model(bow: boolean): { mesh: HalfEdgeMesh; faceId: string } {
        const { mesh: block, faceId } = openBlock(bow), tray = box([10, 0, 0], [11, 1, 1]);
        const top = [...tray.faces.values()].find((f) => tray.getFaceVertices(f).every((v) => v.position.z === 1))!;
        deleteFacesAndLeftovers(tray, new Set([top.id]));
        return { mesh: meshUnionOfParts(block, [tray, box([20, 0, 0], [21, 1, 1])]), faceId };
    }

    it.each([['flat', false], ['bowed', true]] as const)('the side is pushed into the next pocket, the rest as it was (%s floor)', async (_name, bow) => {
        const { mesh, faceId } = model(bow), before = volume(mesh), rim = openEdges(mesh);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId, distance: -1.5 });
        expect(r.ok ? null : r.error).toBeNull();
        expect(validateMesh(mesh)).toEqual([]);
        expect(volume(mesh) - before).toBeCloseTo(-0.3, 9);
        expect(openEdges(mesh)).toEqual(rim);
    });

    it('a slab cuts the sheet alone', async () => {
        const { mesh, faceId } = model(true), before = volume(mesh), rim = openEdges(mesh);
        const [, drill] = await importRailSweep();
        expect(pushCappedSheet(mesh, faceId, -1.5, drill, () => ({ mesh: box([2, 0.3, 2], [3.5, 0.6, 3]) }))).toBe(true);
        expect(volume(mesh) - before).toBeCloseTo(-0.3, 9);
        expect(openEdges(mesh)).toEqual(rim);
    });
});
