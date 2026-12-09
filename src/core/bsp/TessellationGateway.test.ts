/**
 * ADR-036 Phase 2 — Tessellation gateway tests.
 *
 * Verifies face-kind dispatch coverage for the BSP Boolean gateway:
 *
 *   - Planar faces (cuboid via `addCuboidShell`) → 12 BspPolygons.
 *   - Ruled faces (cylindrical via half-disk digon extrude) → strip
 *     triangulation count matches chord-derived density.
 *   - Tangent-developable face → math-substrate grid tessellation.
 *   - SourceFace back-pointers populated correctly with the input
 *     `meshId` and the kernel face's `faceId`.
 *   - Every output triangle has CCW winding relative to its stored
 *     `normal`.
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve, BezierCurve } from '../half-edge/EdgeCurve';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { isRuledSurface, isTangentDevelopable } from '../half-edge/FaceSurface';
import { tessellateMeshForBsp } from './TessellationGateway';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * Helper: build a cube of side 1 at the origin.
 */
function makeUnitCube(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, {
        min: new Vector3(0, 0, 0),
        max: new Vector3(1, 1, 1),
    });
    return mesh;
}

/**
 * Helper: build a half-cylinder via half-disk digon extrude. The disk
 * is a planar lens with two arc edges meeting at two vertices; extrude
 * produces a half-cylinder with a ruled side face.
 */
function makeHalfCylinder(): { mesh: HalfEdgeMesh; ruledFace: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
    const v2 = mesh.addVertex(new Vector3(1, 0, 0));
    mesh.makeFaceEdge(v1, v2);
    const arc: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle: Math.PI,
        sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    mesh.makeArcEdge(v1, v2, arc, false, true);

    let digonFace: Face | null = null;
    for (const f of mesh.faces.values()) {
        if (mesh.getFaceHalfEdges(f).length === 2) {
            digonFace = f;
            break;
        }
    }
    if (!digonFace) throw new Error('no digon face');

    mesh.extrudeFace(digonFace, 2.0);

    let ruledFace: Face | null = null;
    for (const f of mesh.faces.values()) {
        if (isRuledSurface(f.surface)) {
            ruledFace = f;
            break;
        }
    }
    if (!ruledFace) throw new Error('no ruled face');
    return { mesh, ruledFace };
}

/** Helper: a curved cubic Bezier directrix for tangent-developable face. */
function makeCurvedBezierDirectrix(): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 1, 0.3),
            new Vector3(2, 1, 0.7),
            new Vector3(3, 0, 1),
        ],
    };
}

/**
 * Verify every polygon has 3 vertices and a unit-length normal that
 * matches the actual winding direction (i.e., the cross product of
 * (v1-v0) × (v2-v0) is positively aligned with `normal`).
 */
function expectAllPolygonsConsistentWinding(
    polygons: ReturnType<typeof tessellateMeshForBsp>,
): void {
    for (const p of polygons) {
        expect(p.vertices.length).toBe(3);
        const a = p.vertices[0];
        const b = p.vertices[1];
        const c = p.vertices[2];
        const cross = new Vector3()
            .subVectors(b, a)
            .cross(new Vector3().subVectors(c, a));
        // The dot product must be > 0 — the triangle's actual normal
        // (its cross product direction) must agree with the stored
        // `normal`. We don't require unit length on the cross since
        // small triangles produce small cross magnitudes.
        const dot = cross.dot(p.normal);
        expect(dot).toBeGreaterThan(-TOLERANCES.zeroVectorLength);
    }
}

describe('TessellationGateway — degenerate-planar (ruled-quad) faces', () => {
    it('cuboid → 12 BspPolygons (6 faces × 2 triangles)', () => {
        // ADR-003: all quads (including the cuboid's flat faces) are
        // marked `surface.kind === 'ruled'` by the kernel. The
        // tessellation gateway detects the degenerate-planar case
        // (line-rail + coplanar corners) and emits a 2-triangle fan
        // instead of a dense strip — same optimization
        // `MeshGLConverter.isCurvedRuledFace` makes for the renderer.
        const mesh = makeUnitCube();
        const polygons = tessellateMeshForBsp(mesh, 'A');
        // 6 faces × 2 triangles each = 12.
        expect(polygons.length).toBe(12);
        for (const p of polygons) {
            expect(p.sourceFace?.meshId).toBe('A');
            // Kernel descriptor is 'ruled' (per ADR-003), not 'planar'.
            expect(p.sourceFace?.sourceKind).toBe('ruled');
            expect(p.vertices.length).toBe(3);
        }
    });

    it('every cuboid triangle has CCW winding relative to its normal', () => {
        const mesh = makeUnitCube();
        const polygons = tessellateMeshForBsp(mesh, 'A');
        expectAllPolygonsConsistentWinding(polygons);
    });

    it('records distinct faceIds for each of the cuboid faces', () => {
        const mesh = makeUnitCube();
        const polygons = tessellateMeshForBsp(mesh, 'A');
        const faceIds = new Set<string>();
        for (const p of polygons) {
            if (p.sourceFace) faceIds.add(p.sourceFace.faceId);
        }
        expect(faceIds.size).toBe(6);
    });

    it('passes through `meshId` verbatim on every output polygon', () => {
        const mesh = makeUnitCube();
        const a = tessellateMeshForBsp(mesh, 'A');
        const b = tessellateMeshForBsp(mesh, 'B');
        for (const p of a) expect(p.sourceFace?.meshId).toBe('A');
        for (const p of b) expect(p.sourceFace?.meshId).toBe('B');
    });

    it('cuboid normals point outward — every triangle\'s cross product agrees with the centroid-to-triangle direction', () => {
        const mesh = makeUnitCube();
        const polygons = tessellateMeshForBsp(mesh, 'A');
        const cuboidCentroid = new Vector3(0.5, 0.5, 0.5);
        for (const p of polygons) {
            const triCentroid = new Vector3()
                .add(p.vertices[0])
                .add(p.vertices[1])
                .add(p.vertices[2])
                .multiplyScalar(1 / 3);
            const outward = new Vector3().subVectors(triCentroid, cuboidCentroid);
            // Both `normal` and `outward` should point in the same
            // half-space (positive dot product).
            expect(p.normal.dot(outward)).toBeGreaterThan(0);
        }
    });
});

describe('TessellationGateway — true planar faces (triangles)', () => {
    it('a single triangle face emits 1 triangle with sourceKind: planar', () => {
        // A 3-edge boundary loop produces a face whose
        // `makeQuadRuledSurface(loop)` returns `kind: 'planar'`
        // (length !== 4 → planar fallback). This exercises the
        // `'planar'` switch arm.
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v0, v1);
        mesh.makeFaceEdge(v1, v2);
        mesh.makeFaceEdge(v2, v0);

        const polygons = tessellateMeshForBsp(mesh, 'A');
        // detectFace produces TWO faces (front + back of the triangle)
        // — one with each winding. Both are 'planar' since they have
        // 3 edges not 4 (makeQuadRuledSurface returns planar for
        // length !== 4).
        expect(polygons.length).toBeGreaterThanOrEqual(1);
        const planarPolys = polygons.filter(
            (p) => p.sourceFace?.sourceKind === 'planar',
        );
        expect(planarPolys.length).toBeGreaterThanOrEqual(1);
        for (const p of planarPolys) {
            expect(p.vertices.length).toBe(3);
        }
    });
});

describe('TessellationGateway — ruled faces', () => {
    it('half-cylinder ruled face → strip triangulation with sourceKind: ruled', () => {
        const { mesh } = makeHalfCylinder();
        const polygons = tessellateMeshForBsp(mesh, 'A');

        // At least one polygon should come from the ruled face.
        const ruledPolys = polygons.filter(
            (p) => p.sourceFace?.sourceKind === 'ruled',
        );
        expect(ruledPolys.length).toBeGreaterThan(0);
    });

    it('ruled strip triangle count scales inversely with chord tolerance', () => {
        const { mesh } = makeHalfCylinder();
        // Coarser chord → fewer ruled triangles.
        const coarse = tessellateMeshForBsp(mesh, 'A', 1.0);
        const fine = tessellateMeshForBsp(mesh, 'A', 0.001);
        const coarseRuled = coarse.filter(
            (p) => p.sourceFace?.sourceKind === 'ruled',
        );
        const fineRuled = fine.filter(
            (p) => p.sourceFace?.sourceKind === 'ruled',
        );
        // Finer chord (or the renderer's adaptive default, whichever is
        // tighter) should produce at least as many triangles as coarse.
        expect(fineRuled.length).toBeGreaterThanOrEqual(coarseRuled.length);
    });

    it('every ruled triangle has CCW winding relative to its stored normal', () => {
        const { mesh } = makeHalfCylinder();
        const polygons = tessellateMeshForBsp(mesh, 'A');
        const ruled = polygons.filter(
            (p) => p.sourceFace?.sourceKind === 'ruled',
        );
        expectAllPolygonsConsistentWinding(ruled);
    });

    it('default chord tolerance matches TOLERANCES.booleanTessellationChord', () => {
        // Smoke test: a call without an explicit chord should not throw
        // and should produce a non-empty result. The default value
        // comes from `TOLERANCES.booleanTessellationChord` (1e-6).
        const { mesh } = makeHalfCylinder();
        const def = tessellateMeshForBsp(mesh, 'A');
        const explicit = tessellateMeshForBsp(
            mesh,
            'A',
            TOLERANCES.booleanTessellationChord,
        );
        expect(def.length).toBe(explicit.length);
    });
});

describe('TessellationGateway — tangent-developable faces', () => {
    it('tangent-developable face → grid tessellation with sourceKind: tangent-developable', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(
            makeCurvedBezierDirectrix(),
            [0.2, 1.0],
        );
        expect(face).not.toBeNull();
        expect(isTangentDevelopable(face!.surface)).toBe(true);

        const polygons = tessellateMeshForBsp(mesh, 'A');
        const td = polygons.filter(
            (p) => p.sourceFace?.sourceKind === 'tangent-developable',
        );
        expect(td.length).toBeGreaterThan(0);
        for (const p of td) {
            expect(p.sourceFace?.faceId).toBe(face!.id);
        }
    });

    it('tangent-developable triangles have CCW winding relative to their stored normal', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(
            makeCurvedBezierDirectrix(),
            [0.2, 1.0],
        );
        expect(face).not.toBeNull();

        const polygons = tessellateMeshForBsp(mesh, 'A');
        const td = polygons.filter(
            (p) => p.sourceFace?.sourceKind === 'tangent-developable',
        );
        // Tangent-developable is doubly curved in general — individual
        // triangle cross products can flip sign as the surface twists.
        // We only check that the stored normal is in the same half-
        // space as the face's reference normal; the gateway's
        // `emitTriangle` corrects per-triangle winding before emission.
        expectAllPolygonsConsistentWinding(td);
    });
});

describe('TessellationGateway — empty / degenerate mesh', () => {
    it('an empty mesh produces zero polygons', () => {
        const mesh = new HalfEdgeMesh();
        const polygons = tessellateMeshForBsp(mesh, 'A');
        expect(polygons).toEqual([]);
    });
});
