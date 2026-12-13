import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { sharedGridJSON, twinGridSurfaces } from './GridSurfaceTwins';
import { gridControlPoints } from './TrimmedPatchCore';

// A NURBS surface as a load reads it: a fresh descriptor per carrier.
const nurbs = (lift = 0) => {
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 2; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(i, j, lift + (j * j) / 4)); weights.push(1); }
    return { kind: 'nurbs-surface', surface: { degreeU: 1, degreeV: 3, countU: 2, countV: 4, controls, weights, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] } };
};
type Grid = ReturnType<typeof nurbs>;

/** A face on `nurbs()` and `n` patch-intersection edges, each carrying its own copy of it. */
function meshOf(n: number): { mesh: HalfEdgeMesh; grids: Grid[] } {
    const grids: Grid[] = [];
    const halfEdges = new Map<number, unknown>();
    for (let i = 0; i < n; i++) {
        const g = nurbs();
        grids.push(g);
        halfEdges.set(i, { curve: { type: 'patch-intersection', surfaces: [{ grid: g }, { grid: nurbs(5) }] } });
    }
    const faces = new Map<number, unknown>([[0, { surface: nurbs() }]]);
    return { mesh: { halfEdges, faces } as unknown as HalfEdgeMesh, grids };
}

/** The edges' grids as they stand: a borrower is given a new curve record. */
const gridsOf = (mesh: HalfEdgeMesh): Grid[] =>
    [...mesh.halfEdges.values()].map((h) => (h.curve as unknown as { surfaces: [{ grid: Grid }] }).surfaces[0].grid);

describe('twinGridSurfaces: edge copies of one surface hold one set of arrays', () => {
    it('shares the copies, and moving one moves only that one', () => {
        const m = meshOf(3);
        const { mesh } = m;
        let { grids } = m;
        twinGridSurfaces(mesh);
        grids = gridsOf(mesh);
        expect(grids[1].surface).toBe(grids[0].surface);
        expect(grids[2].surface).toBe(grids[0].surface);
        const face = [...mesh.faces.values()][0] as unknown as { surface: Grid };
        expect(face.surface.surface).not.toBe(grids[0].surface);

        for (const p of gridControlPoints(grids[1], true)) p.z += 1;
        expect(grids[1].surface).not.toBe(grids[0].surface);
        expect(grids[0].surface.controls[0].z).toBe(0);
        expect(grids[2].surface.controls[0].z).toBe(0);
        expect(grids[1].surface.controls[0].z).toBe(1);

        // The lender moves alone too.
        for (const p of gridControlPoints(grids[0], true)) p.z += 2;
        expect(grids[2].surface.controls[0].z).toBe(0);
        expect(grids[0].surface.controls[0].z).toBe(2);
    });

    it('does not share again with a copy that has moved since it was twinned', () => {
        const m = meshOf(2);
        const { mesh } = m;
        let { grids } = m;
        twinGridSurfaces(mesh);
        grids = gridsOf(mesh);
        for (const p of gridControlPoints(grids[0], true)) p.z += 1;
        for (const p of gridControlPoints(grids[1], true)) p.z += 3;
        twinGridSurfaces(mesh);
        grids = gridsOf(mesh);
        expect(grids[1].surface).not.toBe(grids[0].surface);
        expect(grids[1].surface.controls[0].z).toBe(3);
    });

    it('reading the controls without moving them keeps the share', () => {
        const m = meshOf(2);
        const { mesh } = m;
        let { grids } = m;
        twinGridSurfaces(mesh);
        grids = gridsOf(mesh);
        gridControlPoints(grids[1], false);
        expect(grids[1].surface).toBe(grids[0].surface);
    });
});

describe('sharedGridJSON: edge copies that share arrays share their JSON', () => {
    it('makes the JSON once for shared copies, and afresh for a copy that has moved', () => {
        const m = meshOf(3);
        const { mesh } = m;
        let { grids } = m;
        twinGridSurfaces(mesh);
        grids = gridsOf(mesh);
        let made = 0;
        const json = (g: Grid) => sharedGridJSON(g, () => ({ n: ++made, z: g.surface.controls[0].z }));
        const a = json(grids[0]);
        expect(json(grids[1])).toBe(a);
        expect(json(grids[2])).toBe(a);
        expect(made).toBe(1);

        for (const p of gridControlPoints(grids[1], true)) p.z += 1;
        const b = json(grids[1]);
        expect(b).not.toBe(a);
        expect(b.z).toBe(1);
        expect(json(grids[2])).toBe(a);
    });

    it('does not keep the JSON of a surface no edge shares', () => {
        const g = nurbs();
        let made = 0;
        sharedGridJSON(g, () => ++made);
        sharedGridJSON(g, () => ++made);
        expect(made).toBe(2);
    });
});
