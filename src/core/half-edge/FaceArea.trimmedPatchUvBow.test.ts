/**
 * A trimmed-patch face is integrated over its edges' `(u, v)` pre-images,
 * so an edge is chorded for the area by its bow in `(u, v)`, not only by
 * its sag in space.
 *
 * ABC 00068511: a trim edge running across a fillet band was all but
 * straight in space and strongly bowed in `(u, v)`; the area tiling cut it
 * with one chord at every deviation, the chord left 15 % of the sliver's
 * `(u, v)` region out (2.7e-6 m² of a 2.2e-5 m² face), and the Richardson
 * step, seeing the same chord in both passes, could not tell. The shell's
 * vector area missed closing by 4e-6 m².
 *
 * Fixture: a flat patch whose `y` runs nonlinearly in `v`, trimmed to a
 * triangle of straight edges. Each slanted edge is one chord in space and a
 * curve in `(u, v)`; the face's area is the triangle's.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal } from './BrepShellBuilder';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { computeFaceMoments, computeFaceSurfaceArea } from './FaceArea';
import { M_VEC } from './SurfaceMoments';

/** `x = 2u − 1`; `y` from rows bunched toward `v = 0`, so a line slanted in space bows in `(u, v)`. */
function bowedPatch(): NurbsSurfaceBicubic {
    const ys = [-1, -0.97, -0.9, 1];
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(-1 + (2 * i) / 3, ys[j], 0)); weights.push(1); }
    return { degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

describe('trimmed-patch area over an edge bowed in (u, v)', () => {
    it('a triangle of straight edges on a patch nonlinear in v measures the triangle', () => {
        const vertices = [new Vector3(-0.8, -0.9, 0), new Vector3(0.8, -0.5, 0), new Vector3(-0.6, 0.7, 0)];
        const mesh = new HalfEdgeMesh();
        const built = buildBrepShell(mesh, {
            vertices,
            edges: [{ from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 0 }],
            faces: [{
                surface: { kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic', surface: bowedPatch() }, reversed: false },
                loops: [[0, 1, 2].map((edge) => ({ edge, reversed: false }))],
            }],
        });
        if (isBrepShellRefusal(built)) throw new Error(built.detail);
        const face = [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-patch')!;
        const [a, b, c] = vertices;
        const exact = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).multiplyScalar(0.5);
        expect(Math.abs(computeFaceSurfaceArea(mesh, face) - exact.length()) / exact.length()).toBeLessThan(1e-8);
        const m = computeFaceMoments(mesh, face, new Vector3(0.3, 0.2, -0.4));
        const vec = new Vector3(m[M_VEC], m[M_VEC + 1], m[M_VEC + 2]);
        expect(Math.abs(Math.abs(vec.z) - exact.length()) / exact.length()).toBeLessThan(1e-8);
    });
});
