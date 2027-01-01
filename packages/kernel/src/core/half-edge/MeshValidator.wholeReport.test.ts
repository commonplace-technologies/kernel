// The validator's WHOLE report on plainly damaged models: every problem,
// once, with the numbers it prints. Most validator tests ask whether some
// problem mentions a word; they pass when a problem is reported twice,
// when a second, wrong problem comes with it, or when the number in the
// message is off. Here the list is compared entire (ids aside).
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { EdgeCurve } from './EdgeCurve';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

/** A closed outline drawn corner to corner at height 0: the face it makes. */
function outline(mesh: HalfEdgeMesh, corners: ReadonlyArray<readonly [number, number]>): Face {
    const before = new Set(mesh.faces.keys());
    const first = mesh.addVertex(new Vector3(corners[0][0], corners[0][1], 0));
    let v = first;
    for (const [x, y] of corners.slice(1)) v = mesh.makeEdgeVertex(v, new Vector3(x, y, 0)).vertex;
    mesh.makeFaceEdge(v, first);
    return [...mesh.faces.values()].find((f) => !before.has(f.id))!;
}

const FIVE_SIDES = [[0, 0], [4, 0], [5, 3], [2, 5], [-1, 3]] as const;

/** A five-sided plate: one face of kind `planar`. */
function plate(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    outline(mesh, FIVE_SIDES);
    return mesh;
}

/** The plate raised 2: a flat top and five walls. */
function prism(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    mesh.extrudeFace(outline(mesh, FIVE_SIDES), 2);
    return mesh;
}

/** A 10 by 10 plate with round holes, each `[x, y, radius]`. */
function plateWithHoles(holes: ReadonlyArray<readonly [number, number, number]>): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const face = outline(mesh, [[0, 0], [10, 0], [10, 10], [0, 10]]);
    for (const [x, y, r] of holes) {
        const { edge } = mesh.makeCircleEdge(new Vector3(x, y, 0), r, new Vector3(0, 0, 1));
        if (!face.innerLoops.some((l) => l === edge || l === edge.twin)) mesh.punchHole(face, edge.face === face ? edge : edge.twin!);
    }
    if (face.innerLoops.length !== holes.length) throw new Error('a circle did not become a hole');
    return mesh;
}

/** A round rod of radius 3 and height 4. */
function rod(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 3, new Vector3(0, 0, 1));
    mesh.extrudeFace(face, 4);
    return mesh;
}

function cornerAt(mesh: HalfEdgeMesh, x: number, y: number, z: number): Vertex {
    const at = new Vector3(x, y, z);
    const found = [...mesh.vertices.values()].find((v) => v.position.distanceTo(at) < 1e-9);
    if (!found) throw new Error(`no corner at (${x}, ${y}, ${z})`);
    return found;
}

type Arc = Extract<EdgeCurve, { type: 'arc' }>;
const arcsOf = (mesh: HalfEdgeMesh): HalfEdge[] => [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc');

/** Give a circle's edge (both halves) another record, and move its one vertex by `shift`. */
function rewriteCircle(h: HalfEdge, change: (arc: Arc) => Arc, shift = new Vector3()): void {
    const next = change(h.curve as Arc);
    (h as { curve: EdgeCurve }).curve = next;
    (h.twin as { curve: EdgeCurve }).curve = next;
    h.vertex.position.add(shift);
}
const moveCircle = (h: HalfEdge, by: Vector3): void => rewriteCircle(h, (arc) => ({ ...arc, center: arc.center.clone().add(by) }), by);

/** The report with each id written `<id>` and each tolerance `<tol>` (a tolerance follows the model's size, not the damage). */
function report(mesh: HalfEdgeMesh): string[] {
    return validateMesh(mesh).map((p) => p.replace(/\bz[0-9a-z]+_[0-9a-z]+\b/g, '<id>').replace(/tol [-+0-9.e]+/g, 'tol <tol>'));
}

describe('MeshValidator: the whole report', () => {
    it('is empty for each sound model', () => {
        expect(report(plate())).toEqual([]);
        expect(report(prism())).toEqual([]);
        expect(report(plateWithHoles([[3, 3, 1], [7, 7, 1]]))).toEqual([]);
        expect(report(rod())).toEqual([]);
    });

    it('a flat plate with one corner lifted: one problem, with the distance off the plane', () => {
        const mesh = plate();
        cornerAt(mesh, 2, 5, 0).position.z = 0.5;
        expect(report(mesh)).toEqual(["Face <id>: kind 'planar' but its outer loop is not flat (a point 0.199 off its plane; band 0.0600)"]);
    });

    it("a prism with a top corner lifted: the top alone is reported, the walls beside it are not", () => {
        const mesh = prism();
        cornerAt(mesh, 2, 5, 2).position.z = 2.5;
        expect(report(mesh)).toEqual(["Face <id>: kind 'planar' but its outer loop is not flat (a point 0.199 off its plane; band 0.0600)"]);
    });

    it('a prism with two top corners exchanged: the crossing, once, and where', () => {
        const mesh = prism();
        const a = cornerAt(mesh, 4, 0, 2);
        const b = cornerAt(mesh, 5, 3, 2);
        const kept = a.position.clone();
        a.position.copy(b.position);
        b.position.copy(kept);
        expect(report(mesh)).toEqual(['Face <id>: outer edge <id> crosses outer edge <id> at (3.226, 1.935, 2.000)']);
    });

    it('a prism with one wall edge squeezed to nothing: the edge, and the top it pulled out of flat', () => {
        const mesh = prism();
        cornerAt(mesh, 4, 0, 2).position.set(4, 0, 0);
        expect(report(mesh)).toEqual([
            "Face <id>: kind 'planar' but its outer loop is not flat (a point 0.762 off its plane; band 0.0616)",
            'HalfEdge <id>: straight edge from vertex <id> to vertex <id> has no length (rule 40)',
        ]);
    });

    it('two separate damages: both problems, each once', () => {
        const mesh = prism();
        cornerAt(mesh, 2, 5, 2).position.z = 2.5;
        cornerAt(mesh, 0, 0, 2).position.set(0, 0, 0);
        expect(report(mesh)).toEqual([
            "Face <id>: kind 'planar' but its outer loop is not flat (a point 0.694 off its plane; band 0.0616)",
            'HalfEdge <id>: straight edge from vertex <id> to vertex <id> has no length (rule 40)',
        ]);
    });

    it('a corner that is not a number: the vertex, and its coordinates as stored', () => {
        const mesh = prism();
        cornerAt(mesh, 5, 3, 2).position.x = NaN;
        expect(report(mesh)).toEqual(['Vertex <id>: position has non-finite values (NaN, 3, 2)']);
    });

    it('a hole moved out of its plate: one problem', () => {
        const mesh = plateWithHoles([[3, 3, 1]]);
        moveCircle(arcsOf(mesh)[0], new Vector3(20, 0, 0));
        expect(report(mesh)).toEqual([
            'Face <id>: innerLoops[0] (short curved loop) leaves the outer loop near (23.996, 2.912, 0.000) (inner loop must be contained in the face)',
        ]);
    });

    it('two holes moved to overlap: the pair once, and one crossing', () => {
        const mesh = plateWithHoles([[3, 3, 1], [7, 7, 1]]);
        const second = arcsOf(mesh).at(-1)!;
        moveCircle(second, new Vector3(3.5, 3, 0).sub((second.curve as Arc).center));
        expect(report(mesh)).toEqual([
            'Face <id>: innerLoops[0] (short curved loop) overlaps innerLoops[1]',
            'Face <id>: innerLoops[0] edge <id> crosses innerLoops[1] edge <id> at (3.250, 2.032, 0.000)',
        ]);
    });

    it("a rod whose top rim is given another radius: the rim, and the gap to its vertex", () => {
        const mesh = rod();
        const rim = arcsOf(mesh).find((h) => (h.curve as Arc).center.z === 4)!;
        rewriteCircle(rim, (arc) => ({ ...arc, radius: 3.5 }));
        expect(report(mesh)).toEqual(['HalfEdge <id>: arc does not end at its vertices (gap 1, tol <tol>)']);
    });
});
