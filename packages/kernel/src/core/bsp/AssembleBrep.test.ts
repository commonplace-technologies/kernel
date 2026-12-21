/**
 * ADR-036 Phase 5 — triangle → half-edge assembly tests.
 *
 * Covers the vertex-weld + delegate-to-`meshGLToHalfEdge` assembler:
 *
 *   1. **Vertex welding** — a cube authored as 12 independent triangles
 *      (36 distinct `Vector3` instances at 8 corner positions) welds to
 *      8 vertices and a closed, `validateMesh`-passing shell.
 *   2. **Euler–Poincaré** — the assembled shell satisfies V−E+F = 2(C−G).
 *   3. **Coplanar-merge toggle** — `mergeCoplanar: true` coalesces the
 *      two triangles per cube face into a single quad face.
 *   4. **Phase 6 re-tag toggle** — `retagSurfaces: true` threads the
 *      `sourceFace` lineage and re-fits a ruled-sourced merged quad to
 *      a `ruled` descriptor. (Full Phase 6 coverage lives in
 *      `FaceRetag.test.ts`.)
 *   5. **Degenerate / empty handling** — zero-area triangles (corners
 *      welded together) are dropped; empty input → empty mesh.
 *
 * @see ./AssembleBrep.ts
 * @see ./FaceRetag.ts
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { assembleBrep } from './AssembleBrep';
import type { BspPolygon } from './BspTree';
import { validateMesh, computeEulerPoincareCounts } from '../half-edge/MeshValidator';

type P3 = [number, number, number];

/** Build a triangle from three corner coords, with FRESH Vector3
 * instances each call so shared corners are distinct objects (exercises
 * the coordinate weld) and a normal consistent with CCW winding. */
function tri(a: P3, b: P3, c: P3): BspPolygon {
    const va = new Vector3(...a);
    const vb = new Vector3(...b);
    const vc = new Vector3(...c);
    const normal = new Vector3()
        .subVectors(vb, va)
        .cross(new Vector3().subVectors(vc, va))
        .normalize();
    return { vertices: [va, vb, vc], normal };
}

/** The 12 CCW-from-outward triangles of an axis-aligned cube. */
function cubeTriangles(min: P3, max: P3): BspPolygon[] {
    const c: P3[] = [
        [min[0], min[1], min[2]], // 0
        [max[0], min[1], min[2]], // 1
        [max[0], max[1], min[2]], // 2
        [min[0], max[1], min[2]], // 3
        [min[0], min[1], max[2]], // 4
        [max[0], min[1], max[2]], // 5
        [max[0], max[1], max[2]], // 6
        [min[0], max[1], max[2]], // 7
    ];
    return [
        tri(c[0], c[3], c[2]), tri(c[0], c[2], c[1]), // bottom (−z)
        tri(c[4], c[5], c[6]), tri(c[4], c[6], c[7]), // top (+z)
        tri(c[0], c[1], c[5]), tri(c[0], c[5], c[4]), // front (−y)
        tri(c[3], c[7], c[6]), tri(c[3], c[6], c[2]), // back (+y)
        tri(c[0], c[4], c[7]), tri(c[0], c[7], c[3]), // left (−x)
        tri(c[1], c[2], c[6]), tri(c[1], c[6], c[5]), // right (+x)
    ];
}

describe('assembleBrep — vertex weld + DCEL assembly', () => {
    it('welds a 12-triangle cube into a closed 8-vertex shell', () => {
        const mesh = assembleBrep(cubeTriangles([0, 0, 0], [1, 1, 1]));

        // 36 input vertex instances → 8 welded vertices.
        expect(mesh.vertices.size).toBe(8);
        // 12 triangular faces (no coplanar merge by default).
        expect(mesh.faces.size).toBe(12);
        // Closed manifold: every half-edge twinned → 18 undirected edges.
        expect(mesh.halfEdges.size).toBe(36);

        // Topologically valid.
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('produces an Euler-Poincaré-consistent closed shell (χ = 2, genus 0)', () => {
        const mesh = assembleBrep(cubeTriangles([0, 0, 0], [2, 2, 2]));
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(mesh);
        expect(V - E + F - H).toBe(2 * (C - G));
        expect(C).toBe(1);
        expect(G).toBe(0);
    });

    it('mergeCoplanar coalesces each cube face into a single quad', () => {
        const mesh = assembleBrep(cubeTriangles([0, 0, 0], [1, 1, 1]), {
            mergeCoplanar: true,
        });
        expect(mesh.faces.size).toBe(6); // 6 quads instead of 12 triangles
        expect(mesh.vertices.size).toBe(8);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('retagSurfaces re-fits a ruled-sourced merged quad to a ruled face', () => {
        // ADR-036 Phase 6 — tag every triangle of a cube with a single
        // per-face `ruled` source, then assemble with `retagSurfaces`.
        // Each pair of coplanar triangles merges to a quad and re-fits
        // to a ruled descriptor (cuboid faces are ruled per ADR-003).
        const tris = cubeTriangles([0, 0, 0], [1, 1, 1]);
        // Give each of the 6 faces (2 triangles each) its own source id.
        const tagged: BspPolygon[] = tris.map((t, i) => ({
            ...t,
            sourceFace: {
                meshId: 'A',
                faceId: `face-${Math.floor(i / 2)}`,
                sourceKind: 'ruled',
            },
        }));

        const mesh = assembleBrep(tagged, { retagSurfaces: true });

        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(6); // merged quads
        for (const face of mesh.faces.values()) {
            expect(face.surface.kind).toBe('ruled');
            if (face.surface.kind === 'ruled') {
                // Rails reference this face's own boundary loop.
                expect(face.surface.railA.face).toBe(face);
                expect(face.surface.railB.face).toBe(face);
            }
        }
    });

    it('drops degenerate triangles whose corners weld together', () => {
        // A sliver triangle whose two corners are within the weld
        // tolerance collapses to a single index → no face emitted.
        const eps = 1e-9;
        const sliver: BspPolygon = {
            vertices: [
                new Vector3(0, 0, 0),
                new Vector3(eps, 0, 0),
                new Vector3(0, eps, 0),
            ],
            normal: new Vector3(0, 0, 1),
        };
        const mesh = assembleBrep([sliver]);
        expect(mesh.faces.size).toBe(0);
    });

    it('empty input yields an empty mesh', () => {
        const mesh = assembleBrep([]);
        expect(mesh.vertices.size).toBe(0);
        expect(mesh.faces.size).toBe(0);
    });
});
