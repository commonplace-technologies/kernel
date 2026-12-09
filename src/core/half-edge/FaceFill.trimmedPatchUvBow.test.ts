/**
 * A trimmed-patch face's fill joins its edges' samples by straight chords
 * in `(u, v)` and reads its cell-line crossings and cell corners off those
 * chords, so an edge is cut for the fill by its bow in `(u, v)`, not only
 * by its sag in space.
 *
 * ABC 00068511: a trim edge across a fillet band, all but straight in
 * space and bowed in `(u, v)`, took one chord; the sliver it bounds filled
 * 8 % short at the viewport's deviation and 11 % short at any finer one.
 *
 * Fixture (as `FaceArea.trimmedPatchUvBow.test.ts`): a flat patch whose
 * `y` runs nonlinearly in `v`, trimmed to a triangle of straight edges.
 * Each slanted edge is one chord in space and a curve in `(u, v)`.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal } from './BrepShellBuilder';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { faceFillTriangles } from './FaceFillTriangles';

/** `x = 2u − 1`; `y` from rows bunched toward `v = 0`, so a line slanted in space bows in `(u, v)`. */
function bowedPatch(): NurbsSurfaceBicubic {
    const ys = [-1, -0.97, -0.9, 1];
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(-1 + (2 * i) / 3, ys[j], 0)); weights.push(1); }
    return { degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

const vertices = [new Vector3(-0.8, -0.9, 0), new Vector3(0.8, -0.5, 0), new Vector3(-0.6, 0.7, 0)];

function bowedTriangle() {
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
    return { mesh, face: [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-patch')! };
}

/** How far `p` lies outside the triangle (0 inside), in its plane `z = 0`. */
function outside(p: Vector3): number {
    let d = 0;
    for (let i = 0; i < 3; i++) {
        const a = vertices[i], b = vertices[(i + 1) % 3];
        const e = new Vector3().subVectors(b, a);
        // Inward normal of a counter-clockwise triangle: (−e.y, e.x).
        const n = new Vector3(-e.y, e.x, 0).normalize();
        d = Math.max(d, -n.dot(new Vector3().subVectors(p, a)));
    }
    return d;
}

const DEVIATIONS = [1e-2, 1e-3, 1e-4];
const exactArea = new Vector3().subVectors(vertices[1], vertices[0]).cross(new Vector3().subVectors(vertices[2], vertices[0])).length() / 2;

describe('trimmed-patch fill over an edge bowed in (u, v)', () => {
    it.each(DEVIATIONS)('the fill covers the triangle and stays in it at deviation %s', (deviation) => {
        const { mesh, face } = bowedTriangle();
        const fill = faceFillTriangles(mesh, face, deviation)!;
        let area = 0, off = 0;
        for (let i = 0; i < fill.length; i += 9) {
            const [a, b, c] = [0, 3, 6].map((k) => new Vector3(fill[i + k], fill[i + k + 1], fill[i + k + 2]));
            area += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
            for (const p of [a, b, c]) off = Math.max(off, outside(p));
        }
        expect(off).toBeLessThanOrEqual(deviation);
        expect(Math.abs(area - exactArea)).toBeLessThanOrEqual(3 * deviation);
    });

});
