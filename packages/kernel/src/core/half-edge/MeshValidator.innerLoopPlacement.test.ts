// Rule 8c to 8f, where a hole sits: wound against its outline, inside it,
// in its plane, and clear of the other holes. Each case is a plate drawn
// sound, with one thing then moved, and the rule's whole report is read
// (ids replaced by `#`, since they differ from run to run).
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

/** A 10 × 10 plate in the plane z = 0, and its four corners in order. */
function plate(): { mesh: HalfEdgeMesh; face: Face; corners: Vertex[] } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
    mesh.makeFaceEdge(v4, v1);
    return { mesh, face: [...mesh.faces.values()][0], corners: [v1, v2, v3, v4] };
}

/** A square hole with its low corner at `(x, y)`: drawn inside the plate, it becomes a hole. */
function squareHole(mesh: HalfEdgeMesh, face: Face, x: number, y: number, side: number): Vertex[] {
    const before = face.innerLoops.length;
    const a = mesh.addVertex(new Vector3(x, y, 0));
    const { vertex: b } = mesh.makeEdgeVertex(a, new Vector3(x + side, y, 0));
    const { vertex: c } = mesh.makeEdgeVertex(b, new Vector3(x + side, y + side, 0));
    const { vertex: d } = mesh.makeEdgeVertex(c, new Vector3(x, y + side, 0));
    mesh.makeFaceEdge(d, a);
    if (face.innerLoops.length !== before + 1) throw new Error('the square did not become a hole');
    return [a, b, c, d];
}

/** A round hole: one circle edge, punched out of the plate. */
function roundHole(mesh: HalfEdgeMesh, face: Face, x: number, y: number, radius: number): void {
    const before = face.innerLoops.length;
    const { edge } = mesh.makeCircleEdge(new Vector3(x, y, 0), radius, new Vector3(0, 0, 1));
    if (face.innerLoops.length === before) mesh.punchHole(face, edge.face === face ? edge : edge.twin!);
    if (face.innerLoops.length !== before + 1) throw new Error('the circle did not become a hole');
}

/** Hand the plate the other side of hole `i`, so the hole runs the way the outline does. */
function windTheWrongWay(mesh: HalfEdgeMesh, face: Face, i: number): void {
    const wrong = face.innerLoops[i].twin!;
    mesh.fillHole(face, i);
    let h: HalfEdge = wrong;
    do {
        (h as { face: Face | null }).face = face;
        h = h.next!;
    } while (h !== wrong);
    face.innerLoops.push(wrong);
}

/** Every report that names a hole of a face, its ids written `#`. */
const holeReports = (mesh: HalfEdgeMesh, opts?: { checkHolePlanes?: boolean }) => validateMesh(mesh, undefined, opts)
    .filter((e) => e.includes('innerLoops['))
    .map((e) => e.replace(/\b[a-z0-9]{6,}_[a-z0-9]+\b/g, '#'));

const OUTSIDE = 'Face #: innerLoops[0] vertex # falls outside outer loop (inner loop must be contained in the face)';
const OFF_PLANE = (i: number) => `Face #: innerLoops[${i}] lies off the face's plane (inner loop must be contained in the face)`;
const LEAVES = (i: number, at: string) => `Face #: innerLoops[${i}] (short curved loop) leaves the outer loop near ${at} (inner loop must be contained in the face)`;
const OVERLAPS = (i: number, j: number) => `Face #: innerLoops[${i}] (short curved loop) overlaps innerLoops[${j}]`;

describe('MeshValidator rule 8: holes as drawn', () => {
    it('reports nothing for a square hole, a round hole, and two of each', () => {
        const { mesh, face } = plate();
        squareHole(mesh, face, 1, 1, 2);
        roundHole(mesh, face, 7, 7, 1);
        squareHole(mesh, face, 6, 1, 2);
        roundHole(mesh, face, 2, 7, 1);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('MeshValidator rule 8c: a square hole wound the way its outline is', () => {
    it('reports the winding, with the cosine', () => {
        const { mesh, face } = plate();
        squareHole(mesh, face, 3, 3, 4);
        windTheWrongWay(mesh, face, 0);
        expect(holeReports(mesh)).toEqual(['Face #: innerLoops[0] winding is same-direction as outer (dot=1.000, expected ~ -1)']);
    });

    it('reports it for the second hole of two, and not for the first', () => {
        const { mesh, face } = plate();
        squareHole(mesh, face, 1, 1, 2);
        squareHole(mesh, face, 6, 6, 2);
        windTheWrongWay(mesh, face, 1);
        expect(holeReports(mesh)).toEqual(['Face #: innerLoops[1] winding is same-direction as outer (dot=1.000, expected ~ -1)']);
    });
});

describe('MeshValidator rule 8d: a square hole outside its outline', () => {
    it.each([[20, 0], [-20, 0], [0, 20], [0, -20]])('reports a hole moved by (%i, %i)', (dx, dy) => {
        const { mesh, face } = plate();
        const hole = squareHole(mesh, face, 3, 3, 4);
        for (const v of hole) { v.position.x += dx; v.position.y += dy; }
        expect(holeReports(mesh)).toEqual([OUTSIDE]);
    });

    it('passes a hole a thousandth inside the outline on each side', () => {
        for (const [x, y] of [[0.001, 3], [5.999, 3], [3, 0.001], [3, 5.999]]) {
            const { mesh, face } = plate();
            squareHole(mesh, face, x, y, 4);
            expect(holeReports(mesh)).toEqual([]);
        }
    });

    it('reports a hole whose far side is a thousandth past the outline, where the two cross', () => {
        const { mesh, face } = plate();
        const hole = squareHole(mesh, face, 3, 3, 4);
        hole[1].position.x = 10.001;
        hole[2].position.x = 10.001;
        expect(holeReports(mesh)).toEqual([
            'Face #: outer edge # crosses innerLoops[0] edge # at (10.000, 7.000, 0.000)',
            'Face #: outer edge # crosses innerLoops[0] edge # at (10.000, 3.000, 0.000)',
        ]);
    });
});

describe('MeshValidator rule 8d: a hole off the plane of its face (read when `checkHolePlanes` is set)', () => {
    it('reports a hole lifted whole, and one with a single corner lifted', () => {
        for (const lift of [[0, 1, 2, 3], [0], [2]]) {
            const { mesh, face } = plate();
            const hole = squareHole(mesh, face, 3, 3, 4);
            for (const i of lift) hole[i].position.z = 0.5;
            expect(holeReports(mesh, { checkHolePlanes: true })).toEqual([OFF_PLANE(0)]);
            // The check is the public `validate`'s: without its option, rule 8 does not read the hole's plane.
            expect(holeReports(mesh)).toEqual([]);
        }
    });

    it('numbers the hole that is off the plane', () => {
        const { mesh, face } = plate();
        squareHole(mesh, face, 1, 1, 2);
        const second = squareHole(mesh, face, 6, 6, 2);
        for (const v of second) v.position.z = -0.5;
        expect(holeReports(mesh, { checkHolePlanes: true })).toEqual([OFF_PLANE(1)]);
    });
});

describe('MeshValidator rule 8d: a round hole and the outline', () => {
    it('passes a round hole half a unit inside the outline', () => {
        const { mesh, face, corners } = plate();
        roundHole(mesh, face, 5, 5, 2);
        corners[1].position.x = 7.5;
        corners[2].position.x = 7.5;
        expect(holeReports(mesh)).toEqual([]);
    });

    it('reports a round hole that straddles the outline: where it leaves, and where the two cross', () => {
        const { mesh, face, corners } = plate();
        roundHole(mesh, face, 5, 5, 2);
        corners[1].position.x = 6;
        corners[2].position.x = 6;
        expect(holeReports(mesh)).toEqual([
            LEAVES(0, '(6.992, 4.823, 0.000)'),
            'Face #: outer edge # crosses innerLoops[0] edge # at (6.000, 3.268, 0.000)',
        ]);
    });

    it('reports a round hole that lies wholly outside the outline, which crosses nothing', () => {
        const { mesh, face, corners } = plate();
        roundHole(mesh, face, 5, 5, 2);
        corners[1].position.x = 2;
        corners[2].position.x = 2;
        expect(holeReports(mesh)).toEqual([LEAVES(0, '(6.992, 4.823, 0.000)')]);
    });
});

describe('MeshValidator rule 8f: a round hole and another hole', () => {
    it('reports a round hole and a square hole that overlap, whichever was drawn first', () => {
        {
            const { mesh, face } = plate();
            roundHole(mesh, face, 3, 3, 1);
            const square = squareHole(mesh, face, 6, 6, 2);
            for (const v of square) { v.position.x -= 3.5; v.position.y -= 3.5; }
            expect(holeReports(mesh)).toEqual([
                OVERLAPS(0, 1),
                'Face #: innerLoops[0] edge # crosses innerLoops[1] edge # at (2.500, 3.866, 0.000)',
                'Face #: innerLoops[0] edge # crosses innerLoops[1] edge # at (3.866, 2.500, 0.000)',
            ]);
        }
        {
            const { mesh, face } = plate();
            const square = squareHole(mesh, face, 6, 6, 2);
            roundHole(mesh, face, 3, 3, 1);
            for (const v of square) { v.position.x -= 3.5; v.position.y -= 3.5; }
            expect(holeReports(mesh)).toEqual([
                OVERLAPS(1, 0),
                'Face #: innerLoops[0] edge # crosses innerLoops[1] edge # at (2.500, 3.866, 0.000)',
                'Face #: innerLoops[0] edge # crosses innerLoops[1] edge # at (3.866, 2.500, 0.000)',
            ]);
        }
    });

    it('reports one round hole inside another once, whichever is the larger', () => {
        for (const [first, second] of [[2, 1], [1, 2]]) {
            const { mesh, face } = plate();
            roundHole(mesh, face, 5, 5, first);
            roundHole(mesh, face, 5, 5, second);
            expect(holeReports(mesh)).toEqual([OVERLAPS(0, 1)]);
        }
    });

    it('reports a square hole that sits inside a round one, which crosses nothing', () => {
        const { mesh, face } = plate();
        roundHole(mesh, face, 5, 5, 2);
        const square = squareHole(mesh, face, 1, 1, 1);
        for (const v of square) { v.position.x += 3.5; v.position.y += 3.5; }
        expect(holeReports(mesh)).toEqual([OVERLAPS(0, 1)]);
    });

    it('passes two round holes that stand apart by a tenth', () => {
        const { mesh, face } = plate();
        roundHole(mesh, face, 3, 5, 1);
        roundHole(mesh, face, 5.1, 5, 1);
        expect(holeReports(mesh)).toEqual([]);
    });
});

describe('MeshValidator rule 8e: two square holes that overlap', () => {
    it('reports where their edges meet', () => {
        const { mesh, face } = plate();
        const first = squareHole(mesh, face, 2, 2, 3);
        squareHole(mesh, face, 6, 6, 2);
        for (const v of first) { v.position.x += 3; v.position.y += 3; }
        expect(holeReports(mesh)).toEqual([
            'Face #: innerLoops[0] edge # runs along innerLoops[1] edge # at (7.000, 8.000, 0.000)',
            'Face #: innerLoops[0] edge # runs along innerLoops[1] edge # at (8.000, 7.000, 0.000)',
        ]);
    });
});
