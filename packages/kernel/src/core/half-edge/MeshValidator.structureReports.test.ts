// Reports that a sample of planted faults showed no test reading: a
// corner whose y or z alone is not a number, a vertex that names a
// half-edge of another mesh, how many half-edges name a face that is
// gone, the second corner of a flat face lifted, and the digits of an
// inverted shell's volume.
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

const FIVE_SIDES = [[0, 0], [4, 0], [5, 3], [2, 5], [-1, 3]] as const;

function plate(): { mesh: HalfEdgeMesh; face: Face; corners: Vertex[] } {
    const mesh = new HalfEdgeMesh();
    const first = mesh.addVertex(new Vector3(0, 0, 0));
    const corners = [first];
    for (const [x, y] of FIVE_SIDES.slice(1)) corners.push(mesh.makeEdgeVertex(corners.at(-1)!, new Vector3(x, y, 0)).vertex);
    mesh.makeFaceEdge(corners.at(-1)!, first);
    return { mesh, face: [...mesh.faces.values()][0], corners };
}

function prism(): HalfEdgeMesh {
    const { mesh, face } = plate();
    mesh.extrudeFace(face, 2);
    return mesh;
}

const ids = (problems: string[]): string[] => problems.map((p) => p.replace(/\bz[0-9a-z]+_[0-9a-z]+\b/g, '<id>'));

describe('MeshValidator: reports no test read', () => {
    for (const axis of ['x', 'y', 'z'] as const) {
        for (const bad of [NaN, Infinity, -Infinity]) {
            it(`rule 5: a corner whose ${axis} alone is ${bad}`, () => {
                const { mesh, corners } = plate();
                corners[2].position[axis] = bad;
                const want = { x: 5, y: 3, z: 0, [axis]: bad };
                expect(ids(validateMesh(mesh))).toContain(`Vertex <id>: position has non-finite values (${want.x}, ${want.y}, ${want.z})`);
            });
        }
    }

    it("rule 6: a vertex that names another mesh's half-edge", () => {
        const mesh = prism();
        const other = prism();
        const v = [...mesh.vertices.values()][3] as { halfEdge: HalfEdge | null };
        v.halfEdge = [...other.halfEdges.values()][0];
        expect(ids(validateMesh(mesh))).toContain('Vertex <id>: halfEdge <id> not found in mesh.halfEdges');
    });

    for (const naming of [1, 2, 3]) {
        it(`a face that is gone, named by ${naming} half-edge(s): the count is ${naming}`, () => {
            const mesh = prism();
            const gone = [...prism().faces.values()][0];
            const walls = [...mesh.halfEdges.values()].filter((h) => h.face !== null).slice(0, naming);
            for (const h of walls) (h as { face: Face | null }).face = gone;
            const said = ids(validateMesh(mesh)).filter((p) => p.includes('is not in the mesh'));
            expect(said).toEqual([`HalfEdge <id>: face <id> is not in the mesh (${naming} half-edge(s) name it)`]);
        });
    }

    for (let corner = 0; corner < FIVE_SIDES.length; corner++) {
        it(`a flat face with corner ${corner} lifted is not flat`, () => {
            const { mesh, corners } = plate();
            corners[corner].position.z = 0.5;
            const said = ids(validateMesh(mesh));
            expect(said).toHaveLength(1);
            expect(said[0]).toMatch(/^Face <id>: kind 'planar' but its outer loop is not flat \(a point 0\.\d{3} off its plane; band 0\.\d{4}\)$/);
        });
    }

    it('a shell wound the wrong way for its sign: the whole message, the volume to six places', () => {
        const box = { min: new Vector3(0, 0, 0), max: new Vector3(2, 3, 1.5) };
        const inside = new HalfEdgeMesh();
        addCuboidShell(inside, box, { reverseWinding: true });
        expect(validateMesh(inside, '+1')).toEqual(["Mesh: signed volume is -9.000000 (expected positive for sign='+1') — likely full-shell inversion"]);
        const outside = new HalfEdgeMesh();
        addCuboidShell(outside, box);
        expect(validateMesh(outside, '-1')).toEqual(["Mesh: signed volume is 9.000000 (expected negative for sign='-1') — likely full-shell inversion"]);
    });
});
