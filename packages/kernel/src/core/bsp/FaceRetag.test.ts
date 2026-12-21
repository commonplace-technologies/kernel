/**
 * ADR-036 Phase 6 — face re-tagging tests.
 *
 * Two layers of coverage:
 *
 *   1. **End-to-end through the real Boolean pipeline** (Phase 1→6).
 *      Author cuboids, recombine, assemble with `retagSurfaces: true`,
 *      and assert the result faces carry the recovered `FaceSurface`
 *      descriptors — `ruled` (with valid rails) for the clean merged
 *      quads a cuboid Boolean produces, `planar` for the L-shaped
 *      carved regions — while staying `validateMesh`-clean and
 *      Euler-consistent.
 *   2. **Unit policy on the re-tag pass itself.** Drive
 *      {@link retagBooleanResultFaces} with synthetic
 *      `composedFaceToInputFaceIds` + registry maps to pin the
 *      planar / ruled / mixed / untagged decisions independent of the
 *      pipeline.
 *
 * The partial/adjacent-coplanar union case (two face-adjacent boxes
 * sharing a plane) is **deliberately not asserted** here: that result
 * is non-watertight before re-tagging ever runs (the Phase
 * 4 coplanar over-drop) — out of scope here.
 *
 * @see ./FaceRetag.ts
 * @see ./AssembleBrep.ts
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { tessellateMeshForBsp } from './TessellationGateway';
import { buildBspTree } from './BspTree';
import { recombine, type BooleanOp } from './Recombine';
import { assembleBrep } from './AssembleBrep';
import { retagBooleanResultFaces, type SourceFaceRegistry } from './FaceRetag';
import { isRuledSurface } from '../half-edge/FaceSurface';
import {
    validateMesh,
    computeEulerPoincareCounts,
} from '../half-edge/MeshValidator';
import type { SourceFaceTag } from './BspTree';

/** Tessellate + build a BSP tree for a cuboid in one step. */
function prep(min: Vector3, max: Vector3, meshId: string) {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    const polys = tessellateMeshForBsp(mesh, meshId);
    const tree = buildBspTree(polys);
    if (!tree) throw new Error('expected non-null tree');
    return { polys, tree };
}

/** Run the full Phase 1→6 pipeline for one operation. */
function booleanRetagged(
    a: ReturnType<typeof prep>,
    b: ReturnType<typeof prep>,
    op: BooleanOp,
): HalfEdgeMesh {
    const tris = recombine(a.polys, b.polys, a.tree, b.tree, op);
    return assembleBrep(tris, { retagSurfaces: true });
}

/** Every `ruled` face's rails must reference half-edges on its own
 * outer loop — the `RuledFaceSurface` invariant. */
function everyRuledFaceHasValidRails(mesh: HalfEdgeMesh): boolean {
    for (const face of mesh.faces.values()) {
        if (!isRuledSurface(face.surface)) continue;
        if (face.surface.railA.face !== face) return false;
        if (face.surface.railB.face !== face) return false;
        // Rails must actually be on the outer loop, not an inner loop.
        const loop = new Set(mesh.getFaceHalfEdges(face, 'outer'));
        if (!loop.has(face.surface.railA)) return false;
        if (!loop.has(face.surface.railB)) return false;
    }
    return true;
}

describe('Phase 6 face re-tagging — end-to-end Boolean pipeline', () => {
    it('intersection of overlapping cuboids: all 6 faces re-fit to ruled quads', () => {
        // A = [0,2]^3 ∩ B = [1,3]^3 → overlap box [1,2]^3, a clean cube
        // whose six faces each trace to a single (degenerate-planar)
        // ruled source face and merge back to a quad.
        const a = prep(new Vector3(0, 0, 0), new Vector3(2, 2, 2), 'A');
        const b = prep(new Vector3(1, 1, 1), new Vector3(3, 3, 3), 'B');
        const mesh = booleanRetagged(a, b, 'intersection');

        expect(validateMesh(mesh)).toEqual([]);
        // Six merged quads, every one a recovered ruled surface.
        expect(mesh.faces.size).toBe(6);
        let ruledCount = 0;
        for (const face of mesh.faces.values()) {
            if (isRuledSurface(face.surface)) ruledCount++;
        }
        expect(ruledCount).toBe(6);
        expect(everyRuledFaceHasValidRails(mesh)).toBe(true);

        // Euler invariant respected — re-tag only touches descriptors.
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(mesh);
        expect(C).toBe(1);
        expect(G).toBe(0);
        expect(V - E + F - H).toBe(2);
    });

    it('difference notched solid: clean quads re-fit ruled, L-shaped faces stay planar', () => {
        // A = [0,2]^3 − B = [1,3]^3 → cube with a [1,2]^3 corner bite.
        // The six untouched faces split into clean quads (ruled) and
        // L-shaped carved regions (degenerate-planar → planar); the
        // cavity walls are clean quads too.
        const a = prep(new Vector3(0, 0, 0), new Vector3(2, 2, 2), 'A');
        const b = prep(new Vector3(1, 1, 1), new Vector3(3, 3, 3), 'B');
        const mesh = booleanRetagged(a, b, 'difference');

        expect(validateMesh(mesh)).toEqual([]);

        let ruled = 0;
        let planar = 0;
        for (const face of mesh.faces.values()) {
            if (face.surface.kind === 'ruled') ruled++;
            else if (face.surface.kind === 'planar') planar++;
        }
        // Both kinds are represented: the carved L-faces are planar,
        // the surviving full faces + cavity walls are ruled quads.
        expect(ruled).toBeGreaterThan(0);
        expect(planar).toBeGreaterThan(0);
        expect(ruled + planar).toBe(mesh.faces.size);
        expect(everyRuledFaceHasValidRails(mesh)).toBe(true);

        // No spurious holes introduced by re-tagging (H from the carve
        // geometry only; this axis-aligned notch adds none).
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(mesh);
        expect(V - E + F - H).toBe(2 * (C - G));
    });

    it('re-tag is opt-in: without retagSurfaces every face stays a planar triangle', () => {
        // Control — the bare Phase-5 contract is preserved.
        const a = prep(new Vector3(0, 0, 0), new Vector3(2, 2, 2), 'A');
        const b = prep(new Vector3(1, 1, 1), new Vector3(3, 3, 3), 'B');
        const tris = recombine(a.polys, b.polys, a.tree, b.tree, 'intersection');
        const mesh = assembleBrep(tris); // no options

        // 12 triangles, every face planar (no merge, no re-tag).
        expect(mesh.faces.size).toBe(12);
        for (const face of mesh.faces.values()) {
            expect(face.surface.kind).toBe('planar');
        }
    });

    it('retagSurfaces implies coplanar merge (quads, not raw triangles)', () => {
        const a = prep(new Vector3(0, 0, 0), new Vector3(2, 2, 2), 'A');
        const b = prep(new Vector3(1, 1, 1), new Vector3(3, 3, 3), 'B');
        const tris = recombine(a.polys, b.polys, a.tree, b.tree, 'intersection');

        // Even though mergeCoplanar is left default-false, retagSurfaces
        // forces it on — so the overlap box is 6 faces, not 12.
        const mesh = assembleBrep(tris, { retagSurfaces: true });
        expect(mesh.faces.size).toBe(6);
    });

    it('lineage round-trips: planar-sourced triangles re-tag planar (synthetic source)', () => {
        // Drive the lineage path directly with hand-tagged planar
        // triangles. A single square face split into two triangles that
        // share a `sourceFace` should re-tag to one planar face.
        const tag: SourceFaceTag = {
            meshId: 'A',
            faceId: 'square-1',
            sourceKind: 'planar',
        };
        const mkTri = (
            p0: [number, number, number],
            p1: [number, number, number],
            p2: [number, number, number],
        ) => {
            const a = new Vector3(...p0);
            const b = new Vector3(...p1);
            const c = new Vector3(...p2);
            const normal = new Vector3()
                .subVectors(b, a)
                .cross(new Vector3().subVectors(c, a))
                .normalize();
            return { vertices: [a, b, c], normal, sourceFace: tag };
        };
        // A unit square in the z=0 plane as two CCW triangles, plus the
        // five other faces of a unit cube so the mesh is closed enough
        // to merge cleanly. Simpler: just assert the two coplanar
        // triangles merge + carry planar (open shell is fine for the
        // surface-descriptor assertion; validateMesh is exercised by
        // the closed cuboid tests above).
        const square = [
            mkTri([0, 0, 0], [1, 0, 0], [1, 1, 0]),
            mkTri([0, 0, 0], [1, 1, 0], [0, 1, 0]),
        ];
        const mesh = assembleBrep(square, { retagSurfaces: true });
        // Two coplanar triangles from one source → one merged planar face.
        expect(mesh.faces.size).toBe(1);
        const [face] = [...mesh.faces.values()];
        expect(face.surface.kind).toBe('planar');
    });
});

describe('Phase 6 face re-tagging — retagBooleanResultFaces unit policy', () => {
    /** Minimal closed cuboid mesh whose faces we can re-tag by id. */
    function cuboidMesh(): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        return mesh;
    }

    it('all-planar lineage → planar descriptor', () => {
        const mesh = cuboidMesh();
        const faceIds = [...mesh.faces.keys()];
        const registry: SourceFaceRegistry = {
            byId: new Map([
                [1, { meshId: 'A', faceId: 'p', sourceKind: 'planar' }],
            ]),
        };
        const map = new Map<string, Set<number>>();
        for (const fid of faceIds) map.set(fid, new Set([1]));

        retagBooleanResultFaces(mesh, map, registry);
        for (const face of mesh.faces.values()) {
            expect(face.surface.kind).toBe('planar');
        }
    });

    it('ruled lineage on a 4-edge face → ruled descriptor with valid rails', () => {
        const mesh = cuboidMesh();
        const registry: SourceFaceRegistry = {
            byId: new Map([
                [1, { meshId: 'A', faceId: 'r', sourceKind: 'ruled' }],
            ]),
        };
        const map = new Map<string, Set<number>>();
        for (const fid of mesh.faces.keys()) map.set(fid, new Set([1]));

        retagBooleanResultFaces(mesh, map, registry);
        // Cuboid faces are quads → every one re-fits ruled.
        for (const face of mesh.faces.values()) {
            expect(face.surface.kind).toBe('ruled');
            if (isRuledSurface(face.surface)) {
                expect(face.surface.railA.face).toBe(face);
                expect(face.surface.railB.face).toBe(face);
            }
        }
    });

    it('mixed planar+ruled lineage on one face → conservative planar', () => {
        const mesh = cuboidMesh();
        const registry: SourceFaceRegistry = {
            byId: new Map([
                [1, { meshId: 'A', faceId: 'p', sourceKind: 'planar' }],
                [2, { meshId: 'B', faceId: 'r', sourceKind: 'ruled' }],
            ]),
        };
        const map = new Map<string, Set<number>>();
        const firstFaceId = [...mesh.faces.keys()][0];
        // First face gets BOTH a planar and a ruled source → ambiguous.
        map.set(firstFaceId, new Set([1, 2]));

        retagBooleanResultFaces(mesh, map, registry);
        const first = mesh.faces.get(firstFaceId)!;
        expect(first.surface.kind).toBe('planar');
    });

    it('untagged contribution (sentinel id 0) → conservative planar', () => {
        const mesh = cuboidMesh();
        // Registry has a ruled entry at id 1, but the face also lists
        // id 0 (the no-source sentinel) → fall back to planar.
        const registry: SourceFaceRegistry = {
            byId: new Map([
                [1, { meshId: 'A', faceId: 'r', sourceKind: 'ruled' }],
            ]),
        };
        const map = new Map<string, Set<number>>();
        const firstFaceId = [...mesh.faces.keys()][0];
        map.set(firstFaceId, new Set([0, 1]));

        retagBooleanResultFaces(mesh, map, registry);
        const first = mesh.faces.get(firstFaceId)!;
        expect(first.surface.kind).toBe('planar');
    });

    it('doubly-curved source kinds are not re-fit in this slice → planar', () => {
        const mesh = cuboidMesh();
        const registry: SourceFaceRegistry = {
            byId: new Map([
                [
                    1,
                    {
                        meshId: 'A',
                        faceId: 'patch',
                        sourceKind: 'rational-bezier-bicubic-patch',
                    },
                ],
            ]),
        };
        const map = new Map<string, Set<number>>();
        const firstFaceId = [...mesh.faces.keys()][0];
        map.set(firstFaceId, new Set([1]));

        retagBooleanResultFaces(mesh, map, registry);
        const first = mesh.faces.get(firstFaceId)!;
        // Deferred to the scoped ruled/curved re-fit follow-up.
        expect(first.surface.kind).toBe('planar');
    });

    it('face with no recorded lineage is left untouched', () => {
        const mesh = cuboidMesh();
        // Pre-set one face to a sentinel ruled descriptor; an empty map
        // means retag should not touch it.
        const firstFaceId = [...mesh.faces.keys()][0];
        const first = mesh.faces.get(firstFaceId)!;
        const before = first.surface.kind;

        const registry: SourceFaceRegistry = { byId: new Map() };
        retagBooleanResultFaces(mesh, new Map(), registry);
        // Unchanged — no lineage entry, no mutation.
        expect(mesh.faces.get(firstFaceId)!.surface.kind).toBe(before);
    });
});
