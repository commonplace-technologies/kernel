/**
 * Rule 27 (d) on a trimmed-patch face a band or two wide. The rule reads
 * each loop's outline in `(u, v)` from its edges sampled at the render sag;
 * an edge straight in space but bowed in `(u, v)` is one chord there, and
 * across a sliver narrower than the bow the outline's winding came out
 * reversed ("outer loop is not counter-clockwise in (u, v)"). ABC
 * 00067133's subtract: a cutter wall 2.2e-7 inside a patch's edge cut a
 * sliver that wide off the patch. The rule now reads such a face again
 * with each edge chorded within the on-surface band, its bow followed.
 *
 * Fixture (as `TrimmedPatch.containsNearEdge.test.ts`): a flat patch whose
 * `y` runs nonlinearly in `v`, trimmed to a triangle whose third corner
 * lies `w` from the middle of its long edge.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal } from './BrepShellBuilder';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { validateMesh } from './MeshValidator';
import './TrimmedPatch';

function bowedPatch(): NurbsSurfaceBicubic {
    const ys = [-1, -0.97, -0.9, 1];
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(-1 + (2 * i) / 3, ys[j], 0)); weights.push(1); }
    return { degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

function sliver(w: number, flip: boolean): HalfEdgeMesh {
    const p = new Vector3(-0.8, -0.9, 0), q = new Vector3(0.8, -0.5, 0);
    const [a, b] = flip ? [q, p] : [p, q];
    const dir = b.clone().sub(a);
    const c = a.clone().lerp(b, 0.5).add(new Vector3(-dir.y, dir.x, 0).normalize().multiplyScalar(w));
    const mesh = new HalfEdgeMesh();
    const built = buildBrepShell(mesh, {
        vertices: [a, b, c],
        edges: [{ from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 0 }],
        faces: [{
            surface: { kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic', surface: bowedPatch() }, reversed: false },
            loops: [[0, 1, 2].map((edge) => ({ edge, reversed: false }))],
        }],
    });
    if (isBrepShellRefusal(built)) throw new Error(built.detail);
    return mesh;
}

describe('rule 27 on a trimmed-patch sliver whose edges bow in (u, v)', () => {
    for (const flip of [false, true]) {
        // This patch's bow is extreme (y runs 0.1 of its span in the first
        // two thirds of v): at the most chords one edge is asked for (256),
        // a sliver 1e-6 wide still reads reversed.
        for (const w of [1e-2, 1e-4, 1e-5]) {
            it(`reads a sliver ${w} wide on the ${flip ? 'bowed' : 'flat'} side as wound counter-clockwise and simple`, () => {
                expect(validateMesh(sliver(w, flip)).filter((e) => e.includes('in (u, v)'))).toEqual([]);
            });
        }
    }
});
