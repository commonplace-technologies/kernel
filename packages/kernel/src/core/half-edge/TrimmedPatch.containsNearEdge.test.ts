/**
 * Whether a point lies in a trimmed-patch face, read close to the face's
 * edges. The face's outline in `(u, v)` was each edge's 3D tessellation
 * at the render sag placed on the surface: an edge straight in space but
 * bowed in `(u, v)` became one chord there, and a point well inside the
 * face beside it read outside. ABC 00067133's subtract: a cutter wall
 * crossing a patch 2.2e-7 inside its edge (an imprint band of 1.06e-7);
 * the clip kept only the cut's ends and the cutter was left open.
 *
 * Fixture (as `FaceArea.trimmedPatchUvBow.test.ts`): a flat patch whose
 * `y` runs nonlinearly in `v`, trimmed to a triangle of straight edges.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal } from './BrepShellBuilder';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { preparedContainment } from './FaceContainment';
import { imprint } from './Imprint';
import { toleranceContext } from '../ToleranceContext';
import './TrimmedPatch';

function bowedPatch(): NurbsSurfaceBicubic {
    const ys = [-1, -0.97, -0.9, 1];
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(-1 + (2 * i) / 3, ys[j], 0)); weights.push(1); }
    return { degreeU: 3, degreeV: 3, uCount: 4, vCount: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

const VERTS = [new Vector3(-0.8, -0.9, 0), new Vector3(0.8, -0.5, 0), new Vector3(-0.6, 0.7, 0)];

function triangle(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const built = buildBrepShell(mesh, {
        vertices: VERTS,
        edges: [{ from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 0 }],
        faces: [{
            surface: { kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic', surface: bowedPatch() }, reversed: false },
            loops: [[0, 1, 2].map((edge) => ({ edge, reversed: false }))],
        }],
    });
    if (isBrepShellRefusal(built)) throw new Error(built.detail);
    return { mesh, face: [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-patch')! };
}

/** A point of edge `i` (from vertex `i` to the next) at `t`, moved `d` into the face (out of it for `d < 0`). */
function beside(i: number, t: number, d: number): Vector3 {
    const a = VERTS[i], b = VERTS[(i + 1) % 3];
    const dir = b.clone().sub(a);
    const inward = new Vector3(-dir.y, dir.x, 0).normalize(); // the triangle runs counter-clockwise
    return a.clone().lerp(b, t).addScaledVector(inward, d);
}

describe('trimmed-patch containment beside an edge bowed in (u, v)', () => {
    for (const d of [1e-2, 1e-4, 1e-6, 2e-7]) {
        it(`reads a point ${d} inside each edge as inside, and ${d} outside as outside`, () => {
            const { mesh, face } = triangle();
            const contains = preparedContainment(mesh, face);
            const wrong: string[] = [];
            for (let i = 0; i < 3; i++) {
                for (const t of [0.25, 0.5, 0.75]) {
                    if (contains(beside(i, t, d)) !== 'inside') wrong.push(`edge ${i} t ${t} in: ${contains(beside(i, t, d))}`);
                    if (contains(beside(i, t, -d)) !== 'outside') wrong.push(`edge ${i} t ${t} out: ${contains(beside(i, t, -d))}`);
                }
            }
            expect(wrong).toEqual([]);
        });
    }
});

describe('a cut lying on a patch to within the weld band', () => {
    // ABC 0007 00072680: a chord 2.3e-8 off the patch it lies on, at a band of 6.8e-8, was read as outside the face and left out.
    for (const off of [0, 4e-6]) {
        it(`${off} off the surface: divides the face`, () => {
            const { mesh, face } = triangle(), lift = new Vector3(0, 0, off);
            const line = { curve: { type: 'line' as const }, start: VERTS[2].clone().add(lift), end: beside(0, 0.5, 0).add(lift) };
            const cut = toleranceContext.withLinear(1e-5, () => imprint(mesh, [line], [face]));
            expect(cut.faces.map((f) => [f.edges.length, f.pieces.length])).toEqual([[1, 2]]);
        });
    }
});
