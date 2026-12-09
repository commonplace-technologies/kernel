/**
 * A trim edge is cut for the `(u, v)` chords both its faces' grids read,
 * in the render/Boolean soup as in the standalone fill: the soup publishes
 * one set of samples per edge and both faces join them by straight chords
 * in their own `(u, v)`.
 *
 * ABC 00068511 (body 5, face 4e3): at deviation 2.5e-7 a rim that bows in
 * `(u, v)` took its 3D-sag chords, the cells along it folded, and the soup
 * kept 7 open edges after the T-junction heal (121 before it).
 *
 * The bend is read across the chord and on the surface, so two things
 * that are not a bend do not cut an edge finer: an edge lying off the
 * surface by its tolerance (NIST CTC 02's tolerant edges went to 256
 * chords and folded the flat face beside them), and an edge whose
 * parameter runs unevenly against the surface's along an iso-line (the
 * render-scale fixtures' rims went to 256 chords).
 *
 * Fixture (as `FaceFill.trimmedPatchUvBow.test.ts`): a flat patch whose
 * `y` runs nonlinearly in `v`, so a straight line slanted in space bows in
 * `(u, v)`; one along `x = const` is an iso-line run unevenly in `v`.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal } from './BrepShellBuilder';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { gridSurfaceOfFace } from './TrimmedPatch';
import { uvBentPolyline } from './TrimmedPatchUvChords';
import { tessellateHalfEdge } from './EdgeTessellation';

/** `x = 2u − 1`; `y` from rows bunched toward `v = 0`; `z = lift`. */
function bowedPatch(lift = 0): NurbsSurfaceBicubic {
    const ys = [-1, -0.97, -0.9, 1];
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(-1 + (2 * i) / 3, ys[j], lift)); weights.push(1); }
    return { degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

/** One trimmed-patch face on {@link bowedPatch} bounded by straight edges through `vertices`. */
function patchFace(vertices: Vector3[], lift = 0): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const n = vertices.length;
    const built = buildBrepShell(mesh, {
        vertices,
        edges: vertices.map((_, i) => ({ from: i, to: (i + 1) % n })),
        faces: [{
            surface: { kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic', surface: bowedPatch(lift) }, reversed: false },
            loops: [vertices.map((_, edge) => ({ edge, reversed: false }))],
        }],
    });
    if (isBrepShellRefusal(built)) throw new Error(built.detail);
    return { mesh, face: [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-patch')! };
}

const triangle = [new Vector3(-0.8, -0.9, 0), new Vector3(0.8, -0.5, 0), new Vector3(-0.6, 0.7, 0)];
const exactArea = new Vector3().subVectors(triangle[1], triangle[0]).cross(new Vector3().subVectors(triangle[2], triangle[0])).length() / 2;

/** How far `p` lies outside {@link triangle} (0 inside), in its plane `z = 0`. */
function outside(p: Vector3): number {
    let d = 0;
    for (let i = 0; i < 3; i++) {
        const a = triangle[i], b = triangle[(i + 1) % 3];
        const e = new Vector3().subVectors(b, a);
        const n = new Vector3(-e.y, e.x, 0).normalize();
        d = Math.max(d, -n.dot(new Vector3().subVectors(p, a)));
    }
    return d;
}

/** The edge of `mesh` from `a` to `b`. */
function edgeFrom(mesh: HalfEdgeMesh, a: Vector3, b: Vector3) {
    return [...mesh.halfEdges.values()].find((h) => h.twin && h.twin.vertex.position.distanceTo(a) < 1e-12 && h.vertex.position.distanceTo(b) < 1e-12)!;
}

describe('trimmed-patch soup over an edge bowed in (u, v)', () => {
    it.each([1e-2, 1e-3, 1e-4])('the soup covers the triangle and stays in it at deviation %s', (deviation) => {
        const { mesh, face } = patchFace(triangle);
        const s = halfEdgeToMeshGL(mesh, 1, undefined, new Map([[face.id, 1]]), undefined, deviation);
        const p = s.vertProperties, t = s.triVerts;
        let area = 0, off = 0;
        for (let i = 0; i < t.length; i += 3) {
            const [a, b, c] = [0, 1, 2].map((k) => new Vector3().fromArray(p, 3 * t[i + k]));
            area += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
            for (const q of [a, b, c]) off = Math.max(off, outside(q));
        }
        // Float32 positions: a few ulps of the unit fixture on top of the deviation.
        expect(off).toBeLessThanOrEqual(deviation + 1e-6);
        expect(Math.abs(area - exactArea)).toBeLessThanOrEqual(3 * deviation);
    });
});

describe('what is not a bend does not cut an edge finer', () => {
    const square = [new Vector3(-0.5, -0.95, 0), new Vector3(0.5, -0.95, 0), new Vector3(0.5, 0.8, 0), new Vector3(-0.5, 0.8, 0)];

    it('an iso-line run unevenly against the surface keeps its own chords', () => {
        // x = 0.5 is u = 0.75 throughout; the line's parameter runs evenly in
        // y, which the bunched rows run unevenly in v.
        const { mesh, face } = patchFace(square);
        const he = edgeFrom(mesh, square[1], square[2]);
        for (const deviation of [1e-3, 1e-5]) {
            const own = tessellateHalfEdge(he, deviation, mesh);
            expect(uvBentPolyline(mesh, [gridSurfaceOfFace(face)], he, deviation).length).toBe(own.length);
        }
    });

    it('an edge off the surface by more than the deviation keeps its own chords', () => {
        // The same iso-line edge read on the patch lifted 1e-3 off it, as a
        // tolerant imported edge lies off its face.
        const { mesh } = patchFace(square);
        const lifted = patchFace(square, 1e-3).face;
        const he = edgeFrom(mesh, square[1], square[2]);
        const deviation = 1e-5;
        expect(uvBentPolyline(mesh, [gridSurfaceOfFace(lifted)], he, deviation).length).toBe(tessellateHalfEdge(he, deviation, mesh).length);
    });

    it('a slanted line, bowed in (u, v), is still cut for its bend', () => {
        const { mesh, face } = patchFace(triangle);
        const he = edgeFrom(mesh, triangle[0], triangle[1]);
        const deviation = 1e-4;
        expect(tessellateHalfEdge(he, deviation, mesh).length).toBe(2);
        expect(uvBentPolyline(mesh, [gridSurfaceOfFace(face)], he, deviation).length).toBeGreaterThan(8);
    });
});
