/**
 * ADR-036 — Coplanar-overlap resolver tests.
 *
 * Two layers:
 *
 *   1. **Unit** — drive {@link ./CoplanarResolve.ts#resolveCoplanarOnFragments}
 *      with synthetic sided `'on'` verdicts + small hand-built BSP trees,
 *      asserting each correctness gate in isolation:
 *        - measure-zero (edge-adjacent) ⇒ no coincident region, both kept;
 *        - fully-coincident ⇒ contributed once from A (coincident rule);
 *        - residual re-classification ⇒ ordinary in/out against the
 *          opposing tree (NOT assumed `out`).
 *   2. **End-to-end** — run the full `recombine` over the abutting /
 *      disjoint-extent box family (the literal motivating bug) for union /
 *      difference / intersection, plus an offset variant, asserting the
 *      assembled mesh is `validateMesh`-clean, watertight, and hole-free.
 *
 * The watertight acceptance corpus over the broader abutting/stacked family
 * lives in a separate QA file; this file is the resolver's own unit
 * coverage.
 *
 * @see ./CoplanarResolve.ts
 * @see ./Recombine.ts
 */

import '../kernel';
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    buildBspTree,
    type BspNode,
    type BspPolygon,
} from './BspTree';
import type { PolygonVerdict } from './Classify';
import {
    resolveCoplanarOnFragments,
    type SidedOnVerdict,
} from './CoplanarResolve';
import { recombine, type BooleanOp } from './Recombine';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { tessellateMeshForBsp } from './TessellationGateway';
import { assembleBrep } from './AssembleBrep';
import {
    validateMesh,
    computeEulerPoincareCounts,
} from '../half-edge/MeshValidator';
// Fixtures built at module scope extrude: register the builders first.
import '../half-edge/CurvedSurfaceBuilders';

// ─── Helpers ────────────────────────────────────────────────────────────

/** A CCW triangle BspPolygon with a normal derived from its winding. */
function tri(
    a: Vector3,
    b: Vector3,
    c: Vector3,
    faceId: string,
    meshId: string,
): BspPolygon {
    const normal = new Vector3()
        .subVectors(b, a)
        .cross(new Vector3().subVectors(c, a))
        .normalize();
    return {
        vertices: [a, b, c],
        normal,
        sourceFace: { meshId, faceId, sourceKind: 'planar' },
    };
}

/**
 * A square in the z = `zPlane` plane spanning [x0,x1]×[y0,y1], as two
 * triangles. `up` chooses the normal direction (+z if true, −z if false) by
 * winding so the resolver can be fed both same- and opposed-orientation
 * coplanar faces.
 */
function squareZ(
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    zPlane: number,
    up: boolean,
    faceId: string,
    meshId: string,
): BspPolygon[] {
    const p = (x: number, y: number) => new Vector3(x, y, zPlane);
    const a = p(x0, y0);
    const b = p(x1, y0);
    const c = p(x1, y1);
    const d = p(x0, y1);
    // CCW from +z is [a,b,c],[a,c,d]; reverse for −z.
    return up
        ? [tri(a, b, c, faceId, meshId), tri(a, c, d, faceId, meshId)]
        : [tri(a, c, b, faceId, meshId), tri(a, d, c, faceId, meshId)];
}

function sidedOn(
    polygon: BspPolygon,
    side: 'A' | 'B',
    splitterNormal: Vector3,
): SidedOnVerdict {
    const onFront = polygon.normal.dot(splitterNormal) > 0;
    const verdict: Extract<PolygonVerdict, { kind: 'on' }> = {
        kind: 'on',
        polygon,
        onFront,
    };
    return { side, verdict };
}

function cuboidTree(min: Vector3, max: Vector3, meshId: string): {
    polys: BspPolygon[];
    tree: BspNode;
} {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    const polys = tessellateMeshForBsp(mesh, meshId);
    const tree = buildBspTree(polys);
    if (!tree) throw new Error('expected non-null tree');
    return { polys, tree };
}

function faceIds(polys: readonly BspPolygon[]): Set<string> {
    return new Set(
        polys.map((p) => p.sourceFace?.faceId).filter(Boolean) as string[],
    );
}

// ─── 1. measure-zero (edge-adjacent) ⇒ no coincidence ──

describe('resolveCoplanarOnFragments — edge-adjacent (measure-zero) gate', () => {
    it('keeps two edge-adjacent coplanar faces (no coincident region)', () => {
        // Two unit squares in z=0 sharing the line x=1 (edge-adjacent):
        // A over x∈[0,1], B over x∈[1,2]. Their 2D overlap is measure-zero,
        // so neither is the coincident region — both must survive their own
        // in/out verdict. With trivial empty opposing trees the residual is
        // `out`, kept for union.
        const aFace = squareZ(0, 1, 0, 1, 0, true, 'A-top', 'A');
        const bFace = squareZ(1, 2, 0, 1, 0, true, 'B-top', 'B');
        const splitter = new Vector3(0, 0, 1);
        const on: SidedOnVerdict[] = [
            ...aFace.map((p) => sidedOn(p, 'A', splitter)),
            ...bFace.map((p) => sidedOn(p, 'B', splitter)),
        ];

        // Opposing trees that classify every off-face point as `out`
        // (a far-away unit cube). The residual centroids are outside it.
        const farA = cuboidTree(new Vector3(10, 10, 10), new Vector3(11, 11, 11), 'A').tree;
        const farB = cuboidTree(new Vector3(20, 20, 20), new Vector3(21, 21, 21), 'B').tree;

        const kept = resolveCoplanarOnFragments(on, farA, farB, 'union');
        // Both faces kept (4 triangles total) — nothing over-dropped.
        expect(kept).toHaveLength(4);
        expect(faceIds(kept)).toEqual(new Set(['A-top', 'B-top']));
    });
});

// ─── 2. Fully-coincident ⇒ coincident rule (contributed once, from A) ───

describe('resolveCoplanarOnFragments — fully-coincident coplanar faces', () => {
    // Same square in z=0, A facing +z (onFront true vs +z splitter), B the
    // opposed copy facing −z. This is the genuinely-shared face.
    const splitter = new Vector3(0, 0, 1);
    const aUp = squareZ(0, 1, 0, 1, 0, true, 'A-coin', 'A');
    const bDown = squareZ(0, 1, 0, 1, 0, false, 'B-coin', 'B');
    const on = (): SidedOnVerdict[] => [
        ...aUp.map((p) => sidedOn(p, 'A', splitter)),
        ...bDown.map((p) => sidedOn(p, 'B', splitter)),
    ];
    const tree = cuboidTree(new Vector3(10, 10, 10), new Vector3(11, 11, 11), 'X').tree;

    it('union keeps A`s same-oriented copy only', () => {
        const kept = resolveCoplanarOnFragments(on(), tree, tree, 'union');
        expect(faceIds(kept)).toEqual(new Set(['A-coin']));
        expect(kept.every((p) => p.normal.z > 0)).toBe(true); // A's +z copy
    });

    it('intersection keeps A`s same-oriented copy only', () => {
        const kept = resolveCoplanarOnFragments(on(), tree, tree, 'intersection');
        expect(faceIds(kept)).toEqual(new Set(['A-coin']));
    });

    it('difference drops the same-oriented shared face entirely', () => {
        // A facing +z is onFront=true; difference keeps only onFront=false
        // from A, so this fully-coincident same-sense pair contributes
        // nothing (A − B erases the shared wall).
        const kept = resolveCoplanarOnFragments(on(), tree, tree, 'difference');
        expect(kept).toHaveLength(0);
    });

    it('never contributes the B copy of a coincident face', () => {
        for (const op of ['union', 'intersection', 'difference'] as BooleanOp[]) {
            const kept = resolveCoplanarOnFragments(on(), tree, tree, op);
            expect(kept.some((p) => p.sourceFace?.meshId === 'B')).toBe(false);
        }
    });
});

// ─── 3. Residual ⇒ ordinary in/out, NOT assumed `out` ───────────────────

describe('resolveCoplanarOnFragments — residual in/out reclassification', () => {
    it('keeps an A residual that classifies `in` of B for intersection', () => {
        // A face square in z=0 over x∈[0,1]. The opposing solid B is a box
        // that straddles z=0 over that footprint ([0,1]×[0,1]×[−1,1]) — so
        // the residual face-plane point is INSIDE B, not `out`. For
        // intersection, an A residual that is `in` of B is kept.
        const aFace = squareZ(0, 1, 0, 1, 0, true, 'A-res', 'A');
        const splitter = new Vector3(0, 0, 1);
        const on = aFace.map((p) => sidedOn(p, 'A', splitter));

        const bStraddle = cuboidTree(
            new Vector3(0, 0, -1),
            new Vector3(1, 1, 1),
            'B',
        ).tree;
        const farA = cuboidTree(new Vector3(10, 10, 10), new Vector3(11, 11, 11), 'A').tree;

        const keptInter = resolveCoplanarOnFragments(on, farA, bStraddle, 'intersection');
        expect(faceIds(keptInter)).toEqual(new Set(['A-res'])); // in ⇒ kept
        // For union, the same `in` residual is dropped (interior to B).
        const keptUnion = resolveCoplanarOnFragments(on, farA, bStraddle, 'union');
        expect(keptUnion).toHaveLength(0);
    });

    it('flips a B residual that classifies `in` of A for difference', () => {
        // B face square in z=0 over x∈[0,1], opposing solid A straddles z=0
        // over that footprint. For difference, a B residual `in` of A is
        // kept FLIPPED (carved-cavity wall faces inward).
        const bFace = squareZ(0, 1, 0, 1, 0, true, 'B-res', 'B'); // normal +z
        const splitter = new Vector3(0, 0, 1);
        const on = bFace.map((p) => sidedOn(p, 'B', splitter));

        const aStraddle = cuboidTree(
            new Vector3(0, 0, -1),
            new Vector3(1, 1, 1),
            'A',
        ).tree;
        const farB = cuboidTree(new Vector3(10, 10, 10), new Vector3(11, 11, 11), 'B').tree;

        const kept = resolveCoplanarOnFragments(on, aStraddle, farB, 'difference');
        expect(faceIds(kept)).toEqual(new Set(['B-res']));
        // Flipped: original normal +z, kept normal −z; winding reversed.
        expect(kept.every((p) => p.normal.z < 0)).toBe(true);
    });
});

// ─── 4. sourceFace preservation (face re-tagging consumes it) ────────────────

describe('resolveCoplanarOnFragments — sourceFace preservation', () => {
    it('retains sourceFace on every kept fragment, flipped included', () => {
        const bFace = squareZ(0, 1, 0, 1, 0, true, 'B-res', 'B');
        const on = bFace.map((p) => sidedOn(p, 'B', new Vector3(0, 0, 1)));
        const aStraddle = cuboidTree(new Vector3(0, 0, -1), new Vector3(1, 1, 1), 'A').tree;
        const farB = cuboidTree(new Vector3(10, 10, 10), new Vector3(11, 11, 11), 'B').tree;
        const kept = resolveCoplanarOnFragments(on, aStraddle, farB, 'difference');
        expect(kept.length).toBeGreaterThan(0);
        for (const p of kept) {
            expect(p.sourceFace).toBeDefined();
            expect(p.sourceFace?.faceId).toBe('B-res');
            expect(p.sourceFace?.meshId).toBe('B');
        }
    });

    it('empty input ⇒ empty output', () => {
        const tree = cuboidTree(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'X').tree;
        expect(resolveCoplanarOnFragments([], tree, tree, 'union')).toHaveLength(0);
    });
});

// ─── 5. End-to-end: abutting/disjoint-extent box family (the bug) ───────

describe('recombine — abutting boxes (headline case)', () => {
    /** A = [0,1]^3, B = [1,2]x[0,1]^2 share the x=1 plane, edge-adjacent
     *  elsewhere. */
    function abutting() {
        const a = cuboidTree(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'A');
        const b = cuboidTree(new Vector3(1, 0, 0), new Vector3(2, 1, 1), 'B');
        return { a, b };
    }

    it('union is a single watertight hole-free solid', () => {
        const { a, b } = abutting();
        const union = recombine(a.polys, b.polys, a.tree, b.tree, 'union');
        const mesh = assembleBrep(union);
        expect(validateMesh(mesh)).toEqual([]);
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(mesh);
        expect(C).toBe(1);
        expect(G).toBe(0);
        expect(V - E + F - H).toBe(2);
        // B's side-faces survived (the bug was they vanished).
        expect(union.filter((p) => p.sourceFace?.meshId === 'B').length).toBeGreaterThan(1);
    });

    it('difference A−B = A unchanged (B is wholly outside A`s interior)', () => {
        const { a, b } = abutting();
        const diff = recombine(a.polys, b.polys, a.tree, b.tree, 'difference');
        const mesh = assembleBrep(diff);
        expect(validateMesh(mesh)).toEqual([]);
        expect(diff.every((p) => p.sourceFace?.meshId === 'A')).toBe(true);
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(mesh);
        expect(C).toBe(1);
        expect(G).toBe(0);
        expect(V - E + F - H).toBe(2); // a single closed cube
    });

    it('intersection A∩B = ∅ (shared face is measure-zero, no volume)', () => {
        const { a, b } = abutting();
        const inter = recombine(a.polys, b.polys, a.tree, b.tree, 'intersection');
        expect(inter).toHaveLength(0);
    });

    it('all-axes abutting (B to +z, shares the full z=1 face) is watertight', () => {
        // A = [0,1]^3 stacked under B = [0,1]^2 x [1,2]: they share the
        // ENTIRE z=1 face (fully coincident-opposed), and B's ±x/±y faces
        // are coplanar-edge-adjacent with A's at the z=1 line. A second
        // disjoint-extent configuration (stacking axis instead of side) to
        // guard against an axis-specific bug.
        const a = cuboidTree(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'A');
        const b = cuboidTree(new Vector3(0, 0, 1), new Vector3(1, 1, 2), 'B');
        const union = recombine(a.polys, b.polys, a.tree, b.tree, 'union');
        const mesh = assembleBrep(union);
        expect(validateMesh(mesh)).toEqual([]);
        const { C, V, E, F, H, G } = computeEulerPoincareCounts(mesh);
        expect(C).toBe(1);
        expect(V - E + F - H).toBe(2 * (C - G));
    });
});

// ─── 6. Interior-overlap (stacked) — selection correct; assembly deferred ─

describe('recombine — interior overlap (stacked box, holed-face follow-up)', () => {
    it('drops the coincident center and keeps the surrounding frame (selection)', () => {
        // A = [0,4]x[0,4]x[0,1] base; B = [1,3]x[1,3]x[1,2] sits centered on
        // A's z=1 top. B's bottom is fully coincident with the CENTER of A's
        // top — interior to the union — so it is dropped; A's top frame
        // around it is kept. This asserts the *fragment selection* the
        // resolver computes; producing a watertight HOLED face additionally
        // needs the BSP fragmentation to stop introducing T-junctions on the
        // far (z=0 / side) faces, which is the ADR-006/058 inner-loop
        // follow-up tracked separately. So we check selection, not assembly.
        const a = cuboidTree(new Vector3(0, 0, 0), new Vector3(4, 4, 1), 'A');
        const b = cuboidTree(new Vector3(1, 1, 1), new Vector3(3, 3, 2), 'B');
        const union = recombine(a.polys, b.polys, a.tree, b.tree, 'union');

        // No fragment of the union may lie strictly inside the coincident
        // center [1,3]×[1,3] at z=1 (that square is interior to the union and
        // must be dropped — it would otherwise cap the hole).
        const onTopCenter = union.filter((p) => {
            const c = p.vertices
                .reduce((acc, v) => acc.add(v.clone()), new Vector3())
                .multiplyScalar(1 / p.vertices.length);
            return (
                Math.abs(c.z - 1) < 1e-6 &&
                c.x > 1 + 1e-6 &&
                c.x < 3 - 1e-6 &&
                c.y > 1 + 1e-6 &&
                c.y < 3 - 1e-6 &&
                Math.abs(p.normal.z) > 0.5
            );
        });
        expect(onTopCenter).toHaveLength(0);

        // The surrounding top frame (a point like (0.5, 0.5) at z=1) is still
        // covered by some kept fragment.
        const frameCovered = union.some((p) => {
            const c = p.vertices
                .reduce((acc, v) => acc.add(v.clone()), new Vector3())
                .multiplyScalar(1 / p.vertices.length);
            return Math.abs(c.z - 1) < 1e-6 && (c.x < 1 || c.y < 1) && Math.abs(p.normal.z) > 0.5;
        });
        expect(frameCovered).toBe(true);
    });
});
