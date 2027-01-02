/**
 * A line that splits a flat face through a loose vertex standing on one of
 * its straight sides, placed there through the edit layer without splitting
 * the side: the face gets a corner there and is split. It was refused, "this
 * line would run off the face it starts in".
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { computeFaceSurfaceArea } from './FaceArea';
import { HalfEdgeMesh, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { NonManifoldRejection } from './NonManifoldSanitizer';

beforeAll(async () => { await loadKernel(); }, 60_000);

const at = (mesh: HalfEdgeMesh, x: number, y: number, z: number): Vertex => mesh.addVertex(new Vector3(x, y, z));

/** A 4 by 3 rectangle at z = 0, or the bottom of a box on it. */
function floor(box: boolean): { mesh: HalfEdgeMesh; corners: Vertex[] } {
    const mesh = new HalfEdgeMesh();
    const ring = (z: number): Vertex[] => [[0, 0], [4, 0], [4, 3], [0, 3]].map(([x, y]) => at(mesh, x, y, z));
    const low = ring(0);
    low.forEach((v, i) => mesh.makeFaceEdge(v, low[(i + 1) % 4]));
    if (box) {
        const high = ring(2);
        high.forEach((v, i) => mesh.makeFaceEdge(v, high[(i + 1) % 4]));
        low.forEach((v, i) => mesh.makeFaceEdge(v, high[i]));
    }
    expect(mesh.faces.size).toBe(box ? 6 : 1);
    return { mesh, corners: low };
}

const floorAreas = (mesh: HalfEdgeMesh): number[] => [...mesh.faces.values()]
    .filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) < 1e-9))
    .map((f) => Number(computeFaceSurfaceArea(mesh, f).toFixed(9))).sort((a, b) => a - b);

describe.each([['a sheet', false], ['the bottom of a box', true]])('a loose vertex on a side of %s', (_name, box) => {
    it('is the corner the line starts from', () => {
        const { mesh, corners } = floor(box);
        const faces = mesh.faces.size;
        const tip = at(mesh, 2, 0, 0);
        mesh.makeFaceEdge(corners[3], tip);
        const chord = mesh.makeFaceEdge(tip, corners[2]);
        expect([chord.twin!.vertex, chord.vertex]).toEqual([tip, corners[2]]);
        expect(floorAreas(mesh)).toEqual([3, 3, 6]);
        expect(mesh.faces.size).toBe(faces + 2);
        expect(validateMesh(mesh, '+1')).toEqual([]);
    });

    it('is a corner on the way of the lines the split takes in', () => {
        const { mesh, corners } = floor(box);
        const faces = mesh.faces.size;
        const on = at(mesh, 2, 0, 0), tip = at(mesh, 3, 1, 0);
        mesh.makeFaceEdge(corners[3], on);
        mesh.makeFaceEdge(on, tip);
        mesh.makeFaceEdge(tip, corners[2]);
        expect(floorAreas(mesh).reduce((a, b) => a + b, 0)).toBeCloseTo(12, 9);
        expect(floorAreas(mesh)).toHaveLength(3);
        expect(mesh.faces.size).toBe(faces + 2);
        expect(validateMesh(mesh, '+1')).toEqual([]);
    });
});

describe('a loose vertex on a side that is not made a corner', () => {
    /** The 4 by 3 sheet with the loose lines `lines`, and whether the line `last` is refused with the mesh as it was. */
    function refused(lines: number[][][], last: number[][]): boolean {
        const { mesh } = floor(false);
        const on = ([x, y]: number[]): Vertex => mesh.findVertexAt(new Vector3(x, y, 0), 1e-6) ?? at(mesh, x, y, 0);
        for (const [a, b] of lines) mesh.makeFaceEdge(on(a), on(b));
        const ends = last.map(on);
        const before = JSON.stringify(mesh.toJSON());
        try { mesh.makeFaceEdge(ends[0], ends[1]); } catch (error) {
            expect(error).toBeInstanceOf(NonManifoldRejection);
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
            return true;
        }
        expect(validateMesh(mesh, '+1')).toEqual([]);
        return false;
    }

    it('when a loose line runs along that side', () => {
        expect(refused([[[4, 3], [3, 3]], [[3, 3], [1, 0]]], [[1, 0], [0, 3]])).toBe(true);
    });

    it('when two loose lines cross with no vertex there', () => {
        expect(refused([[[0, 0], [2, 3]], [[0, 2], [3, 2]], [[3, 2], [4, 0]]], [[2, 3], [4, 0]])).toBe(true);
    });
});

it('a face across the side gets its corner too, where loose lines lie in it', () => {
    // Two sheets side by side; loose lines in each end on the side between them.
    const { mesh, corners } = floor(false);
    const far = [at(mesh, 8, 0, 0), at(mesh, 8, 3, 0)];
    mesh.makeFaceEdge(corners[1], far[0]);
    mesh.makeFaceEdge(far[0], far[1]);
    mesh.makeFaceEdge(far[1], corners[2]);
    expect(mesh.faces.size).toBe(2);
    const mid = at(mesh, 4, 1, 0);
    mesh.makeFaceEdge(far[0], mid);
    mesh.makeFaceEdge(corners[0], mid);
    mesh.makeFaceEdge(mid, corners[3]);
    expect(floorAreas(mesh)).toEqual([2, 2, 4, 6, 10]);
    expect(validateMesh(mesh, '+1')).toEqual([]);
});
