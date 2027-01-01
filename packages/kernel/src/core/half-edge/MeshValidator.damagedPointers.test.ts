// One pointer damaged at a time, at every half-edge of a small solid: the
// validator must say so, and say the right thing. The tests beside this
// one damage a model's geometry; few damage its structure, so a
// structural check could be dropped without a test noticing. Each row
// below is a pointer and a way of getting it wrong: missing, pointing at
// another element of the mesh, pointing at an element of another mesh,
// pointing at itself.
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

/** A five-sided plate raised 2: a flat top, five walls, and the open rim underneath. */
function prism(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const corners = [[0, 0], [4, 0], [5, 3], [2, 5], [-1, 3]];
    const first = mesh.addVertex(new Vector3(0, 0, 0));
    let v = first;
    for (const [x, y] of corners.slice(1)) v = mesh.makeEdgeVertex(v, new Vector3(x, y, 0)).vertex;
    mesh.makeFaceEdge(v, first);
    mesh.extrudeFace([...mesh.faces.values()][0], 2);
    return mesh;
}

type How = 'missing' | 'another' | 'foreign' | 'itself';
type Writable<T> = { -readonly [K in keyof T]: T[K] | null };

interface Row {
    readonly pointer: string;
    readonly how: readonly How[];
    /** Damage element `i` of `mesh`; `other` is a second copy of the solid. False when the damage changes nothing there. */
    readonly damage: (mesh: HalfEdgeMesh, other: HalfEdgeMesh, i: number, how: How) => boolean;
    /** What the first problem reported must say. */
    readonly says: RegExp;
}

const halfEdgeAt = (mesh: HalfEdgeMesh, i: number): Writable<HalfEdge> => [...mesh.halfEdges.values()][i % mesh.halfEdges.size] as Writable<HalfEdge>;

/** A row for a pointer from a half-edge to a half-edge. */
function halfEdgePointer(pointer: 'twin' | 'next' | 'rotationNext', says: RegExp): Row {
    return {
        pointer: `halfEdge.${pointer}`, how: ['missing', 'another', 'foreign', 'itself'], says,
        damage: (mesh, other, i, how) => {
            const h = halfEdgeAt(mesh, i);
            const to = how === 'missing' ? null : how === 'itself' ? h : halfEdgeAt(how === 'another' ? mesh : other, how === 'another' ? i + 7 : i);
            if (h[pointer] === to) return false;
            h[pointer] = to as HalfEdge | null;
            return true;
        },
    };
}

const ROWS: readonly Row[] = [
    halfEdgePointer('twin', /^HalfEdge \S+: (twin is null|twin\.twin !== self)/),
    halfEdgePointer('next', /loop broken at half-edge|rotation broken at half-edge|loop did not close within|next \S+ starts at vertex|validation stopped: getFaceHalfEdges: the loop of face \S+ is broken/),
    halfEdgePointer('rotationNext', /^Vertex ring: \d+ half-edge\(s\) store a rotationNext that differs from twin\.next/),
    {
        pointer: 'halfEdge.vertex', how: ['another', 'foreign'], says: /^HalfEdge \S+: next \S+ starts at vertex/,
        damage: (mesh, other, i, how) => {
            const h = halfEdgeAt(mesh, i);
            const to = halfEdgeAt(how === 'another' ? mesh : other, how === 'another' ? i + 7 : i).vertex as Vertex;
            if (h.vertex === to) return false;
            h.vertex = to;
            return true;
        },
    },
    {
        pointer: 'halfEdge.face', how: ['missing', 'another', 'foreign'], says: /^Face \S+: (half-edge \S+ in loop has face=|\d+ half-edge\(s\) labeled with it lie on none of its loops)/,
        damage: (mesh, other, i, how) => {
            const h = halfEdgeAt(mesh, i);
            // The open rim underneath has no face to get wrong.
            if (!h.face) return false;
            const to = how === 'missing' ? null : halfEdgeAt(how === 'another' ? mesh : other, how === 'another' ? i + 7 : i).face as Face | null;
            if (h.face === to) return false;
            h.face = to;
            return true;
        },
    },
];

describe('MeshValidator: one pointer damaged', () => {
    it('the solid is sound before any damage', () => {
        expect(validateMesh(prism())).toEqual([]);
    });

    for (const row of ROWS) {
        for (const how of row.how) {
            it(`${row.pointer} ${how}: reported at every element`, () => {
                let damaged = 0;
                const count = prism().halfEdges.size;
                for (let i = 0; i < count; i++) {
                    const mesh = prism();
                    if (!row.damage(mesh, prism(), i, how)) continue;
                    damaged++;
                    const problems = validateMesh(mesh);
                    expect(problems.length, `${row.pointer} of element ${i}`).toBeGreaterThan(0);
                    expect(problems[0], `${row.pointer} of element ${i}`).toMatch(row.says);
                }
                // The row damages something: most elements, not a stray one.
                expect(damaged).toBeGreaterThanOrEqual(count / 2);
            });
        }
    }
});
