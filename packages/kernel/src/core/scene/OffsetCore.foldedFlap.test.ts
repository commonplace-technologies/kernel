/**
 * A sheet folded square along a crease, and the floor beside the flap pushed
 * up along it: the flap is the new walls' fourth side, joined to them, and a
 * side pushed in afterward leaves the box as open below as it was.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { draw, fold, offset } from '../../kernel';

beforeAll(async () => { await loadKernel(); }, 60_000);

/** A sheet 2 by 1 folded up square along x = 1, its floor pushed up by `height`. */
async function floorUpTheFlap(height: number) {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    expect((await draw.rectangle(ctx, { corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] })).ok).toBe(true);
    expect((await draw.line(ctx, { points: [[1, 0, 0], [1, 1, 0]] })).ok).toBe(true);
    const crease = [...mesh.halfEdges.values()].find((h) => h.face && h.twin?.face)!.id;
    expect((await fold(ctx, { faceIds: [...mesh.faces.keys()], angles: [{ edgeId: crease, degrees: -90 }] })).ok).toBe(true);
    const floor = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) < 1e-9))!;
    expect((await offset(ctx, { mode: 'push', faceIds: [floor.id], distance: height })).ok).toBe(true);
    return { mesh, ctx };
}

/** The open sides of `mesh`'s sheet: how many edges have a face on one half only. */
const open = (mesh: HalfEdgeMesh): number => [...mesh.halfEdges.values()].filter((h) => h.face && !h.twin?.face).length;

describe('a folded sheet, its floor pushed up along the flap', () => {
    it.each([[1, 5], [1.5, 6]])('by %f: one sheet of %i faces, open below only', async (height, faces) => {
        const { mesh } = await floorUpTheFlap(height);
        expect(mesh.faces.size).toBe(faces);
        expect(open(mesh)).toBe(4);
        expect(validateMesh(mesh, '+1')).toEqual([]);
    });

    it.each([1, 1.5])('by %f, then the flap pushed in: still open below', async (height) => {
        const { mesh, ctx } = await floorUpTheFlap(height);
        const flap = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.x - 1) < 1e-9 && v.position.z < 1 + 1e-9))!;
        const r = await offset(ctx, { mode: 'push', faceIds: [flap.id], distance: -0.5 });
        expect(r.ok, JSON.stringify(r.ok ? null : r.error)).toBe(true);
        expect(open(mesh)).toBe(4);
        expect(validateMesh(mesh, '+1')).toEqual([]);
    });
});
