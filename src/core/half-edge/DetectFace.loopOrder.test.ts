/**
 * Which SIDE of a new edge mints its face first.
 *
 * `detectFace` follows the `.next` chain it is handed rather than
 * searching for a minimal cycle, and `makeFaceEdge` hands it both halves
 * of the new edge in turn. The first call to mint wins outright: it
 * assigns a face to every half-edge of its loop, so the second call finds
 * all its own twins face-bound and rejects its loop as an outer boundary.
 *
 * Before the fix the order was `h1` then `h2` — the direction the user
 * happened to DRAW in. Closing a wall downwards (eaves → floor corner)
 * minted the six-edge cycle that runs the long way round the outside of
 * the box; closing the same wall upwards minted the planar quad. Both
 * pass `validateMesh`, so nothing downstream caught the difference.
 *
 * Found live, drawing the golden-path house with the Line tool: the
 * third wall of the starting cuboid came out as one non-planar face
 * spanning all six silhouette vertices.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { kernelLine } from './KernelLine.testutil';

/** Floor A-B-C-D at z=0, eaves A'/B'/C'/D' at z=2. */
const P: Record<string, [number, number, number]> = {
    A: [0, 0, 0], B: [2, 0, 0], C: [2, 2, 0], D: [0, 2, 0],
    Ap: [0, 0, 2], Bp: [2, 0, 2], Cp: [2, 2, 2], Dp: [0, 2, 2],
};

/** The floor, then one wall — the state the failing gesture starts from. */
const FLOOR: [string, string][] = [['A', 'B'], ['B', 'C'], ['C', 'D'], ['D', 'A']];
const WALL_AB: [string, string][] = [['A', 'Ap'], ['Ap', 'Bp'], ['Bp', 'B']];

function draw(order: readonly (readonly [string, string])[]) {
    const mesh = new HalfEdgeMesh();
    const v: Record<string, ReturnType<HalfEdgeMesh['addVertex']>> = {};
    for (const k of Object.keys(P)) v[k] = mesh.addVertex(new Vector3(...P[k]));
    for (const [a, b] of order) kernelLine(mesh, v[a], v[b]);
    const loops = [...mesh.faces.values()].map((f) =>
        mesh.getFaceVertices(f, 'outer')
            .map((vert) => Object.keys(v).find((k) => v[k].id === vert.id)!));
    return { mesh, loops };
}

const euler = (m: HalfEdgeMesh) => m.vertices.size - m.halfEdges.size / 2 + m.faces.size;
const sorted = (loops: string[][]) => loops.map((l) => [...l].sort().join('')).sort();

describe('detectFace — the shorter cycle of a new edge mints first', () => {
    // The flagship. `Dp→D` is the closing edge drawn DOWNWARD, which is
    // what the live gesture did and what used to produce
    // `D→C→B→Bp→Ap→Dp` — six vertices, non-planar, the box's whole
    // silhouette in one face.
    it('closes a wall drawn downward as the planar quad, not the silhouette', () => {
        const { mesh, loops } = draw([...FLOOR, ...WALL_AB, ['Ap', 'Dp'], ['Dp', 'D']]);

        expect(mesh.faces.size).toBe(3);
        for (const loop of loops) expect(loop).toHaveLength(4);
        expect(sorted(loops)).toContainEqual(['A', 'D', 'Ap', 'Dp'].sort().join(''));
        expect(validateMesh(mesh)).toEqual([]);
    });

    // The defect was a direction asymmetry and nothing else: the fan
    // rotation at the shared corner is identical either way. So the two
    // strokes must now agree on the face set, not merely both be legal.
    it('gives the same faces whichever way the closing edge is drawn', () => {
        const down = draw([...FLOOR, ...WALL_AB, ['Ap', 'Dp'], ['Dp', 'D']]);
        const up = draw([...FLOOR, ...WALL_AB, ['D', 'Dp'], ['Dp', 'Ap']]);
        expect(sorted(down.loops)).toEqual(sorted(up.loops));
    });

    // The damage used to persist: the bogus face survived further
    // drawing and the box ended a wall short (F=5, chi=1).
    it('closes to a six-faced solid when the walls are drawn one after another', () => {
        const { mesh, loops } = draw([
            ...FLOOR, ...WALL_AB,
            ['Ap', 'Dp'], ['Dp', 'D'],
            ['Bp', 'Cp'], ['Cp', 'C'],
            ['Cp', 'Dp'],
        ]);

        expect(mesh.faces.size).toBe(6);
        expect(euler(mesh)).toBe(2); // Closed genus-0 solid.
        for (const loop of loops) expect(loop).toHaveLength(4);
        expect(validateMesh(mesh)).toEqual([]);
    });

    // The rule is length FIRST, planarity only as a tie-break — so it
    // has to hold when BOTH candidates are skew. Same gesture, but the
    // eave corner is pulled off the wall's plane, which makes the wall
    // quad non-planar too. A rule that only reordered when exactly one
    // side was planar would abstain here and mint the silhouette again.
    it('prefers the shorter cycle even when neither candidate is planar', () => {
        const mesh = new HalfEdgeMesh();
        const skew: Record<string, [number, number, number]> = { ...P, Dp: [0.4, 2.2, 2] };
        const v: Record<string, ReturnType<HalfEdgeMesh['addVertex']>> = {};
        for (const k of Object.keys(skew)) v[k] = mesh.addVertex(new Vector3(...skew[k]));
        for (const [a, b] of [...FLOOR, ...WALL_AB, ['Ap', 'Dp'], ['Dp', 'D']] as [string, string][]) {
            kernelLine(mesh, v[a], v[b]);
        }

        const loops = [...mesh.faces.values()].map((f) =>
            mesh.getFaceVertices(f, 'outer')
                .map((vert) => Object.keys(v).find((k) => v[k].id === vert.id)!));
        expect(mesh.faces.size).toBe(3);
        for (const loop of loops) expect(loop).toHaveLength(4);
        expect(sorted(loops)).toContainEqual(['A', 'D', 'Ap', 'Dp'].sort().join(''));
        expect(validateMesh(mesh)).toEqual([]);
    });

    // Control — an ordinary chord across a planar face. Both candidate
    // loops are planar, so the reorder must not engage and both sides
    // still mint. This is the path every 2D sketch gesture takes.
    it('leaves an ordinary planar face split alone (both sides still mint)', () => {
        const { mesh, loops } = draw([...FLOOR, ['A', 'C']]);
        expect(mesh.faces.size).toBe(2);
        expect(sorted(loops)).toEqual(sorted([['A', 'B', 'C'], ['A', 'C', 'D']]));
        expect(validateMesh(mesh)).toEqual([]);
    });

    // Control — a non-planar loop with NO planar alternative is still a
    // face. The rule is "prefer the planar one when there is one", never
    // "refuse the skew one": ADR-003 auto-folds a non-coplanar n-gon > 4,
    // which presupposes the kernel can mint it in the first place.
    it('still mints a skew loop when there is no planar alternative', () => {
        const mesh = new HalfEdgeMesh();
        // A four-corner loop with one corner lifted — planar nowhere.
        const q = [
            new Vector3(0, 0, 0), new Vector3(2, 0, 0),
            new Vector3(2, 2, 1), new Vector3(0, 2, 0),
        ].map((p) => mesh.addVertex(p));
        for (let i = 0; i < 4; i++) kernelLine(mesh, q[i], q[(i + 1) % 4]);

        expect(mesh.faces.size).toBe(1);
        expect(mesh.getFaceVertices([...mesh.faces.values()][0], 'outer')).toHaveLength(4);
    });
});
