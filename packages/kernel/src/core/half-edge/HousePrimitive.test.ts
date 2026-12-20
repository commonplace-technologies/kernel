/**
 * The house primitive — the golden path's step 1, pinned.
 *
 * Drawing a house with the Line tool is the first coach-mark step: a closed solid
 * with a peaked roof, authored edge by edge, no primitive button. That
 * makes it a load-bearing capability rather than a nice demo, so it
 * gets a regression.
 *
 * Geometry: 2×2 plan, walls to z=2, ridge along Y at x=1, z=3.
 *   v0–v3 base · v4–v7 eaves · v8/v9 ridge
 * Expected closed genus-0 solid: V=10, E=15, F=7, χ=2.
 *   7 faces = floor + 2 gable pentagons + 2 side walls + 2 roof slopes.
 *
 * Every edge goes through `makeFaceEdgeWithCrossings` — the exact op
 * the line tool issues (ADR-006 H3) — so this exercises the authoring
 * path a user drives, not a builder shortcut. It is the peaked-roof
 * generalization of the manual-cuboid regression: the ridge
 * introduces out-of-plane wire at a face-bounded fan, which is the
 * configuration `tryOpenBoundaryFanSort` (ADR-053 step 3) exists to
 * close.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

const P: readonly [number, number, number][] = [
    [0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0],   // base
    [0, 0, 2], [2, 0, 2], [2, 2, 2], [0, 2, 2],   // eaves
    [1, 0, 3], [1, 2, 3],                          // ridge
];

/** Outline → posts → eaves → gable rakes → ridge (closes both slopes). */
const NATURAL: readonly [number, number][] = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [0, 4], [1, 5], [2, 6], [3, 7],
    [4, 7], [5, 6],
    [4, 8], [8, 5],
    [7, 9], [9, 6],
    [8, 9],
];

/** Ridge drawn early, as a free wire, before either rake exists. */
const RIDGE_FIRST: readonly [number, number][] = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [0, 4], [1, 5], [2, 6], [3, 7],
    [4, 7], [5, 6],
    [8, 9],
    [4, 8], [8, 5], [7, 9], [9, 6],
];

function drawHouse(order: readonly (readonly [number, number])[]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const v = P.map((p) => mesh.addVertex(new Vector3(p[0], p[1], p[2])));
    for (const [a, b] of order) sketchDrawSegment(mesh, v[a], v[b]);
    return mesh;
}

const euler = (m: HalfEdgeMesh) => m.vertices.size - m.halfEdges.size / 2 + m.faces.size;

describe('house primitive — Line tool authors a peaked-roof solid', () => {
    it.each([
        ['natural order (outline → posts → eaves → rakes → ridge)', NATURAL],
        ['ridge-first order (ridge drawn as a free wire)', RIDGE_FIRST],
    ])('closes to a validator-clean χ=2 solid — %s', (_label, order) => {
        const mesh = drawHouse(order);

        expect(mesh.vertices.size).toBe(10);
        expect(mesh.halfEdges.size / 2).toBe(15);
        expect(mesh.faces.size).toBe(7);
        // Euler–Poincaré: closed genus-0 solid ⇒ χ = 2(C − G) = 2.
        expect(euler(mesh)).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('produces the expected face census (floor, gables, walls, slopes)', () => {
        const mesh = drawHouse(NATURAL);
        const sides = [...mesh.faces.values()].map(
            (f) => mesh.getFaceVertices(f, 'outer').length,
        );
        // 4 quads (floor + 2 side walls + ... ) and pentagon gables:
        // 2 pentagons (the gable ends carry the rake in one loop) and
        // 5 quads (floor, 2 side walls, 2 roof slopes).
        expect(sides.filter((n) => n === 5)).toHaveLength(2);
        expect(sides.filter((n) => n === 4)).toHaveLength(5);
    });

    // ── Orientation ──────────────────────────────────────────────
    //
    // The topology above is correct and the shell is closed. Its
    // ORIENTATION used to depend on the direction the edges were drawn
    // in, and the checks above cannot see that: `validateMesh(mesh)` with
    // no `componentSign` SKIPS rule 10, the signed-volume check written
    // for exactly this failure (ADR-014 Phase 6.2).
    //
    // Measured before the fix: the builder-made cuboid closes at signed
    // volume +8 with all six normals outward; this hand-drawn house closed
    // at −10 with all seven inward, and the same house with every edge
    // reversed closed clean. Since 2026-10-15 the draw that closes a
    // polyhedral shell turns it right side out (`ShellClosure.ts`), so both
    // orders close as a +1 component at the kernel, before any command
    // boundary (an earlier command-boundary repair still runs after).

    it('closes right side out as a +1 component', () => {
        const mesh = drawHouse(NATURAL);
        expect(validateMesh(mesh, '+1')).toEqual([]);
    });

    it('closes right side out in either draw direction', () => {
        const asDrawn = drawHouse(NATURAL);
        expect(validateMesh(asDrawn, '+1')).toEqual([]);
        // Sign-blind validation passed even when the house was inside out,
        // which is why that went unnoticed. Keep the sign.
        expect(validateMesh(asDrawn)).toEqual([]);

        // Same geometry, every edge drawn the other way: clean too.
        const reversed = drawHouse(NATURAL.map(([a, b]) => [b, a] as const));
        expect(validateMesh(reversed, '+1')).toEqual([]);
    });

    it('a wall authored this way still takes an offset', () => {
        const mesh = drawHouse(NATURAL);
        // The x=2 side wall — a quad, so an ordinary offset target.
        const wall = [...mesh.faces.values()].find((f) => {
            const vs = mesh.getFaceVertices(f, 'outer');
            return vs.length === 4 && vs.every((v) => Math.abs(v.position.x - 2) < 1e-9);
        });
        expect(wall, 'x=2 side wall').toBeDefined();

        mesh.extrudeFace(wall!, 1);

        expect(validateMesh(mesh)).toEqual([]);
        // Still one closed solid — the extrusion grew the mass, it did
        // not open it.
        expect(euler(mesh)).toBe(2);
    });
});
