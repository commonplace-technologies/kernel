/**
 * Which sheet faces lie on a wall an edit made (`sheetFacesOnNewWall`):
 * such a face is taken away, as the wall is there in its place, so one that
 * reaches past the wall, however little, or spans an opening in it, stays.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addOrientedCuboidShell } from '../half-edge/CuboidBuilder';
import { meshUnionOfParts } from '../half-edge/DisjointShells';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addQuadSheet } from '../half-edge/RadialFixtures.testutil';
import { sheetFacesOnNewWall } from './SheetFaceOnResult';

const p = (x: number, y: number, z: number) => new Vector3(x, y, z);
type Span = readonly [x0: number, x1: number, z0: number, z1: number];

/** A box of depth 1 for each span, its front wall at y = 0. */
function boxes(...spans: Span[]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (const [x0, x1, z0, z1] of spans) addOrientedCuboidShell(mesh, [p(x0, 0, z0), p(x1, 0, z0), p(x1, 1, z0), p(x0, 1, z0)], z1 - z0);
    return mesh;
}

/** Whether a sheet over `span` at y = 0 is read as lying on the new walls of `result`. */
function onWall(result: HalfEdgeMesh, [x0, x1, z0, z1]: Span, before = new HalfEdgeMesh(), y = 0): boolean {
    // Made apart and laid beside it, as a push does: drawn on the wall, it would divide it.
    const sheet = new HalfEdgeMesh();
    const { face } = addQuadSheet(sheet, [p(x0, y, z0), p(x1, y, z0), p(x1, y, z1), p(x0, y, z1)]);
    const mesh = meshUnionOfParts(result, [sheet]);
    return sheetFacesOnNewWall(mesh, new Set([mesh.faces.get(face.id)!]), before, () => 1e-6).length === 1;
}

describe('sheetFacesOnNewWall', () => {
    it.each<[string, Span, boolean]>([
        ['inside the wall', [1, 2, 1, 2], true],
        ['the whole wall', [0, 4, 0, 4], true],
        ['a corner on the wall\'s edge', [0, 2, 0, 2], true],
        ['past one side by a hundredth', [1, 4.01, 1, 2], false],
        ['past one side by a third: every triangle\'s middle is on the wall', [0, 4.9, 1, 2], false],
        ['round the whole wall', [-0.1, 4.1, -0.1, 4.1], false],
        ['beside the wall', [5, 6, 1, 2], false],
        ['touching the wall along an edge', [4, 5, 1, 2], false],
    ])('%s', (_, span, on) => {
        expect(onWall(boxes([0, 4, 0, 4]), span)).toBe(on);
    });

    it('reads a strip across the wall, neither holding a corner of the other', () => {
        expect(onWall(boxes([0, 4, 0, 4]), [-1, 5, 1, 2])).toBe(false);
    });

    it('does not read a sheet that stands off the wall', () => {
        expect(onWall(boxes([0, 4, 0, 4]), [1, 2, 1, 2], undefined, -0.01)).toBe(false);
    });

    it('keeps a sheet that spans the opening between two walls in one plane', () => {
        // The sheet's two triangles have their middles on the walls, the slot between them.
        expect(onWall(boxes([0, 1.4, 0, 4], [1.6, 3, 0, 4]), [0, 3, 1, 2])).toBe(false);
    });

    it('reads a sheet on one wall divided into two faces', () => {
        const wall = boxes([0, 4, 0, 4]);
        const front = [...wall.faces.values()].find((f) => wall.getFaceVertices(f, 'outer').every((v) => v.position.y === 0))!;
        const [a, b] = [p(2, 0, 0), p(2, 0, 4)].map((at) => wall.splitEdge(
            wall.getFaceHalfEdges(front).find((h) => h.vertex.position.z === at.z && h.twin!.vertex.position.z === at.z)!, at));
        expect(wall.splitFace(front, a, b)).toBeTruthy();
        expect(onWall(wall, [1, 3, 1, 2])).toBe(true);
    });

    it('keeps a sheet that lay on a wall before the edit, whole or in part', () => {
        expect(onWall(boxes([0, 4, 0, 4]), [1, 2, 1, 2], boxes([0, 4, 0, 4]))).toBe(false);
        expect(onWall(boxes([0, 4, 0, 4]), [1, 2, 1, 2], boxes([1.9, 4, 0, 4]))).toBe(false);
        expect(onWall(boxes([0, 4, 0, 4]), [1, 2, 1, 2], boxes([2, 4, 0, 4]))).toBe(true);
    });
});
