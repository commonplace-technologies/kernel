// Rule 8a and 8b, a hole's loop as a loop: each way the `next` pointers
// of a hole can fail to make a closed cycle of three or more edges owned
// by the face, with the rule's whole report. The plate and its square
// hole are drawn sound and then one pointer is rewritten, as a damaged
// file or a stray write would leave it.
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

type Writable<T> = { -readonly [K in keyof T]: T[K] };

/** A 10 × 10 plate with a 4 × 4 square hole, and the hole's four half-edges in order. */
function plateWithSquareHole(): { mesh: HalfEdgeMesh; plate: Face; hole: Array<Writable<HalfEdge>> } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
    mesh.makeFaceEdge(v4, v1);
    const plate = [...mesh.faces.values()][0];
    const a = mesh.addVertex(new Vector3(3, 3, 0));
    const { vertex: b } = mesh.makeEdgeVertex(a, new Vector3(7, 3, 0));
    const { vertex: c } = mesh.makeEdgeVertex(b, new Vector3(7, 7, 0));
    const { vertex: d } = mesh.makeEdgeVertex(c, new Vector3(3, 7, 0));
    mesh.makeFaceEdge(d, a);
    if (plate.innerLoops.length !== 1) throw new Error('the square did not become a hole of the plate');
    const hole: Array<Writable<HalfEdge>> = [];
    let h = plate.innerLoops[0];
    do { hole.push(h); h = h.next!; } while (h !== plate.innerLoops[0]);
    if (hole.length !== 4) throw new Error('the hole is not four edges');
    return { mesh, plate, hole };
}

/** What rule 8 says of the plate's holes: every report that names an inner loop. */
const holeReports = (mesh: HalfEdgeMesh) => validateMesh(mesh).filter((e) => e.includes(': innerLoops['));

describe('MeshValidator rule 8a: a hole as drawn', () => {
    it('reports nothing', () => {
        const { mesh } = plateWithSquareHole();
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('MeshValidator rule 8a: a hole whose loop does not come back to its start', () => {
    it.each([1, 2, 3])('names the half-edge met twice when the last edge leads back to edge %i', (back) => {
        const { mesh, plate, hole } = plateWithSquareHole();
        hole[3].next = hole[back];
        expect(holeReports(mesh)).toEqual([`Face ${plate.id}: innerLoops[0] revisits half-edge ${hole[back].id} before closing`]);
    });

    it('names the half-edge whose `next` is gone, wherever it is in the loop', () => {
        for (const at of [0, 1, 3]) {
            const { mesh, plate, hole } = plateWithSquareHole();
            hole[at].next = null;
            // The edges walked before the break are counted too: fewer than three is its own report.
            const short = at + 1 < 3 ? [`Face ${plate.id}: innerLoops[0] has only ${at + 1} edges (< 3, and not all curved)`] : [];
            expect(holeReports(mesh)).toEqual([`Face ${plate.id}: innerLoops[0] broken at ${hole[at].id} (next is null)`, ...short]);
        }
    });

    it('reports a loop that runs through every half-edge of the mesh and still has not closed', () => {
        const { mesh, plate, hole } = plateWithSquareHole();
        // One chain from the hole's start through every half-edge, whose last leads to the second: no step closes it.
        const all = [hole[0], ...[...mesh.halfEdges.values()].filter((h) => h !== hole[0])] as Array<Writable<HalfEdge>>;
        for (let i = 0; i < all.length; i++) all[i].next = all[i + 1] ?? all[1];
        const reports = holeReports(mesh).filter((e) => !e.includes(' has face='));
        expect(reports).toEqual([`Face ${plate.id}: innerLoops[0] did not close within ${all.length} steps`]);
    });
});

describe('MeshValidator rule 8a: a hole of fewer than three straight edges', () => {
    it('reports a hole of one edge that leads to itself', () => {
        const { mesh, plate, hole } = plateWithSquareHole();
        hole[0].next = hole[0];
        expect(holeReports(mesh)).toEqual([`Face ${plate.id}: innerLoops[0] has only 1 edges (< 3, and not all curved)`]);
    });

    it('reports a hole of two edges', () => {
        const { mesh, plate, hole } = plateWithSquareHole();
        hole[1].next = hole[0];
        expect(holeReports(mesh)).toEqual([`Face ${plate.id}: innerLoops[0] has only 2 edges (< 3, and not all curved)`]);
    });

    it('does not report a hole of three', () => {
        const { mesh, hole } = plateWithSquareHole();
        hole[2].next = hole[0];
        expect(holeReports(mesh).filter((e) => e.includes('has only'))).toEqual([]);
    });
});

describe('MeshValidator rule 8b: a half-edge of a hole that names another face', () => {
    it.each([0, 1, 2, 3])('names edge %i, the face it carries and the face it should', (at) => {
        const { mesh, plate, hole } = plateWithSquareHole();
        const other = [...mesh.faces.values()].find((f) => f !== plate)!;
        hole[at].face = other;
        expect(holeReports(mesh)).toEqual([`Face ${plate.id}: innerLoops[0] half-edge ${hole[at].id} has face=${other.id} instead of ${plate.id}`]);
    });

    it('says "null" of one that names none', () => {
        const { mesh, plate, hole } = plateWithSquareHole();
        hole[2].face = null;
        expect(holeReports(mesh)).toEqual([`Face ${plate.id}: innerLoops[0] half-edge ${hole[2].id} has face=null instead of ${plate.id}`]);
    });
});

describe('MeshValidator rule 8a: the second hole of a face is read as the first is', () => {
    it('numbers the hole in its report, and a broken first hole does not hide a broken second', () => {
        const { mesh, plate, hole } = plateWithSquareHole();
        const a = mesh.addVertex(new Vector3(1, 1, 0));
        const { vertex: b } = mesh.makeEdgeVertex(a, new Vector3(2, 1, 0));
        const { vertex: c } = mesh.makeEdgeVertex(b, new Vector3(2, 2, 0));
        mesh.makeFaceEdge(c, a);
        expect(plate.innerLoops).toHaveLength(2);
        expect(validateMesh(mesh)).toEqual([]);
        const second = plate.innerLoops[1] as Writable<HalfEdge>;
        second.next!.next = null as unknown as HalfEdge;
        hole[0].next = null;
        expect(holeReports(mesh)).toEqual([
            `Face ${plate.id}: innerLoops[0] broken at ${hole[0].id} (next is null)`,
            `Face ${plate.id}: innerLoops[0] has only 1 edges (< 3, and not all curved)`,
            `Face ${plate.id}: innerLoops[1] broken at ${second.next!.id} (next is null)`,
            `Face ${plate.id}: innerLoops[1] has only 2 edges (< 3, and not all curved)`,
        ]);
    });
});
