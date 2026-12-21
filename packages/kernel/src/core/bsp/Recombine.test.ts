/**
 * ADR-036 Phase 4 — Boolean recombination tests.
 *
 * Covers the Thibault-Naylor §4 recombination step:
 *
 *   1. **Selection table** — for each of union / intersection /
 *      difference, verify `recombineVerdicts` keeps exactly the right
 *      subset of `'in'` / `'out'` / `'on'` fragments from each side.
 *   2. **Coplanar handling** — shared faces are contributed once (from
 *      A's side); the kept orientation differs by operation
 *      (`onFront` true for union/intersection, false for difference).
 *   3. **Difference flips B's interior fragments** — winding reversed
 *      and normal negated, so the carved-cavity wall faces inward.
 *   4. **`sourceFace` preservation** — every kept fragment (flipped
 *      included) retains its tag for Phase 6 re-tagging.
 *   5. **`recombine` convenience** — the classify-both-directions +
 *      select wrapper agrees with hand-built cuboid trees.
 *
 * @see ./Recombine.ts
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { buildBspTree, type BspPolygon, type BspNode } from './BspTree';
import type { PolygonVerdict } from './Classify';
import { recombineVerdicts, recombine, type BooleanOp } from './Recombine';
import { assembleBrep } from './AssembleBrep';
import {
    validateMesh,
    computeEulerPoincareCounts,
} from '../half-edge/MeshValidator';

// ─── Helpers ────────────────────────────────────────────────────────

/** Build a BspPolygon for a triangle in CCW winding, tagged with a faceId. */
function tri(
    a: Vector3,
    b: Vector3,
    c: Vector3,
    faceId?: string,
    meshId = 'A',
): BspPolygon {
    const normal = new Vector3()
        .subVectors(b, a)
        .cross(new Vector3().subVectors(c, a))
        .normalize();
    return {
        vertices: [a, b, c],
        normal,
        sourceFace: faceId
            ? { meshId, faceId, sourceKind: 'planar' }
            : undefined,
    };
}

/**
 * Build one verdict of each kind, each carrying a distinct faceId so
 * the surviving set can be asserted by id. The polygon geometry is
 * irrelevant to the pure selection logic, so a unit triangle is reused.
 */
function verdictWith(
    kind: PolygonVerdict['kind'],
    faceId: string,
    onFront = true,
    meshId = 'A',
): PolygonVerdict {
    const polygon = tri(
        new Vector3(0, 0, 0),
        new Vector3(1, 0, 0),
        new Vector3(0, 1, 0),
        faceId,
        meshId,
    );
    if (kind === 'on') return { kind: 'on', polygon, onFront };
    return { kind, polygon };
}

/** Collect the `faceId`s present in a recombined polygon list. */
function faceIds(polys: readonly BspPolygon[]): Set<string> {
    return new Set(polys.map((p) => p.sourceFace?.faceId).filter(Boolean) as string[]);
}

/** A full set of A-side verdicts: in / out / on(true) / on(false). */
function aSideVerdicts(): PolygonVerdict[] {
    return [
        verdictWith('in', 'A-in'),
        verdictWith('out', 'A-out'),
        verdictWith('on', 'A-on-true', true),
        verdictWith('on', 'A-on-false', false),
    ];
}

/** A full set of B-side verdicts: in / out / on(true) / on(false). */
function bSideVerdicts(): PolygonVerdict[] {
    return [
        verdictWith('in', 'B-in', true, 'B'),
        verdictWith('out', 'B-out', true, 'B'),
        verdictWith('on', 'B-on-true', true, 'B'),
        verdictWith('on', 'B-on-false', false, 'B'),
    ];
}

/** Build the 12-triangle BSP of an axis-aligned cuboid. */
function cuboidPolys(min: Vector3, max: Vector3, meshId: string): BspPolygon[] {
    const v = [
        new Vector3(min.x, min.y, min.z),
        new Vector3(max.x, min.y, min.z),
        new Vector3(max.x, max.y, min.z),
        new Vector3(min.x, max.y, min.z),
        new Vector3(min.x, min.y, max.z),
        new Vector3(max.x, min.y, max.z),
        new Vector3(max.x, max.y, max.z),
        new Vector3(min.x, max.y, max.z),
    ];
    return [
        tri(v[0], v[3], v[2], 'bot1', meshId),
        tri(v[0], v[2], v[1], 'bot2', meshId),
        tri(v[4], v[5], v[6], 'top1', meshId),
        tri(v[4], v[6], v[7], 'top2', meshId),
        tri(v[0], v[1], v[5], 'fr1', meshId),
        tri(v[0], v[5], v[4], 'fr2', meshId),
        tri(v[3], v[7], v[6], 'bk1', meshId),
        tri(v[3], v[6], v[2], 'bk2', meshId),
        tri(v[0], v[4], v[7], 'lf1', meshId),
        tri(v[0], v[7], v[3], 'lf2', meshId),
        tri(v[1], v[2], v[6], 'rt1', meshId),
        tri(v[1], v[6], v[5], 'rt2', meshId),
    ];
}

function cuboidTreeFrom(polys: BspPolygon[]): BspNode {
    const tree = buildBspTree(polys);
    if (!tree) throw new Error('expected non-null cuboid tree');
    return tree;
}

// ─── 1. Selection table ─────────────────────────────────────────────

describe('recombineVerdicts — selection table', () => {
    it('union keeps A_out + A_on(front) and B_out', () => {
        const result = recombineVerdicts(aSideVerdicts(), bSideVerdicts(), 'union');
        expect(faceIds(result)).toEqual(
            new Set(['A-out', 'A-on-true', 'B-out']),
        );
    });

    it('intersection keeps A_in + A_on(front) and B_in', () => {
        const result = recombineVerdicts(
            aSideVerdicts(),
            bSideVerdicts(),
            'intersection',
        );
        expect(faceIds(result)).toEqual(new Set(['A-in', 'A-on-true', 'B-in']));
    });

    it('difference keeps A_out + A_on(back) and B_in', () => {
        const result = recombineVerdicts(
            aSideVerdicts(),
            bSideVerdicts(),
            'difference',
        );
        expect(faceIds(result)).toEqual(new Set(['A-out', 'A-on-false', 'B-in']));
    });

    it('contributes coplanar faces once (from A only) — no B `on` ever survives', () => {
        for (const op of ['union', 'intersection', 'difference'] as BooleanOp[]) {
            const result = recombineVerdicts(
                aSideVerdicts(),
                bSideVerdicts(),
                op,
            );
            const survivingBon = result.filter(
                (p) =>
                    p.sourceFace?.faceId === 'B-on-true' ||
                    p.sourceFace?.faceId === 'B-on-false',
            );
            expect(survivingBon).toHaveLength(0);
        }
    });

    it('empty inputs recombine to empty output', () => {
        expect(recombineVerdicts([], [], 'union')).toHaveLength(0);
        expect(recombineVerdicts([], [], 'intersection')).toHaveLength(0);
        expect(recombineVerdicts([], [], 'difference')).toHaveLength(0);
    });
});

// ─── 2. Difference flips B's interior fragments ─────────────────────

describe('recombineVerdicts — difference flips B_in', () => {
    it('reverses winding and negates the normal of B_in fragments', () => {
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const bIn = tri(a, b, c, 'B-in', 'B'); // normal = +z
        expect(bIn.normal.z).toBeCloseTo(1);

        const result = recombineVerdicts(
            [],
            [{ kind: 'in', polygon: bIn }],
            'difference',
        );
        expect(result).toHaveLength(1);
        const flipped = result[0];

        // Normal negated.
        expect(flipped.normal.z).toBeCloseTo(-1);
        // Winding reversed: vertices are the reverse of [a, b, c].
        expect(flipped.vertices[0].equals(c)).toBe(true);
        expect(flipped.vertices[1].equals(b)).toBe(true);
        expect(flipped.vertices[2].equals(a)).toBe(true);
    });

    it('does NOT flip B_in for union or intersection (B_in dropped/kept as-is)', () => {
        const bIn = tri(
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(0, 1, 0),
            'B-in',
            'B',
        );
        // union drops B_in entirely.
        expect(
            recombineVerdicts([], [{ kind: 'in', polygon: bIn }], 'union'),
        ).toHaveLength(0);
        // intersection keeps B_in un-flipped (normal still +z).
        const inter = recombineVerdicts(
            [],
            [{ kind: 'in', polygon: bIn }],
            'intersection',
        );
        expect(inter).toHaveLength(1);
        expect(inter[0].normal.z).toBeCloseTo(1);
    });
});

// ─── 3. sourceFace preservation ─────────────────────────────────────

describe('recombineVerdicts — sourceFace preservation', () => {
    it('retains sourceFace on every kept fragment, flipped included', () => {
        const result = recombineVerdicts(
            aSideVerdicts(),
            bSideVerdicts(),
            'difference',
        );
        for (const poly of result) {
            expect(poly.sourceFace).toBeDefined();
        }
        // The flipped B_in fragment kept its B tag.
        const bFrag = result.find((p) => p.sourceFace?.meshId === 'B');
        expect(bFrag).toBeDefined();
        expect(bFrag?.sourceFace?.faceId).toBe('B-in');
    });
});

// ─── 4. recombine convenience over real cuboid trees ────────────────

describe('recombine — classify-both-directions convenience', () => {
    it('disjoint cuboids: union = all input faces, intersection = empty, difference = all of A', () => {
        const polysA = cuboidPolys(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'A');
        const polysB = cuboidPolys(new Vector3(5, 5, 5), new Vector3(6, 6, 6), 'B');
        const treeA = cuboidTreeFrom(polysA);
        const treeB = cuboidTreeFrom(polysB);

        const union = recombine(polysA, polysB, treeA, treeB, 'union');
        const inter = recombine(polysA, polysB, treeA, treeB, 'intersection');
        const diff = recombine(polysA, polysB, treeA, treeB, 'difference');

        // Union: nothing overlaps, every face survives → 12 + 12.
        expect(union).toHaveLength(24);
        // Intersection: empty interior → no fragments.
        expect(inter).toHaveLength(0);
        // Difference A − B with disjoint B → A unchanged (12 faces).
        expect(diff).toHaveLength(12);
        expect(diff.every((p) => p.sourceFace?.meshId === 'A')).toBe(true);
    });

    it('fully-coincident cuboids (A = B): union = A, intersection = A, difference = empty', () => {
        // Identical boxes → every face is coplanar AND fully coincident
        // (same plane, same extent, same orientation). This is the
        // coplanar case Phase 4 handles correctly: A contributes its
        // faces once, B's coincident copies are dropped.
        const polysA = cuboidPolys(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'A');
        const polysB = cuboidPolys(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'B');
        const treeA = cuboidTreeFrom(polysA);
        const treeB = cuboidTreeFrom(polysB);

        // A ∪ A = A (12 faces, A's copy kept, B's coincident copy dropped).
        const union = recombine(polysA, polysB, treeA, treeB, 'union');
        expect(union).toHaveLength(12);
        expect(union.every((p) => p.sourceFace?.meshId === 'A')).toBe(true);

        // A ∩ A = A.
        const inter = recombine(polysA, polysB, treeA, treeB, 'intersection');
        expect(inter).toHaveLength(12);

        // A − A = ∅ (every A face is coplanar same-orientation → dropped
        // for difference; B has no interior fragments to flip).
        const diff = recombine(polysA, polysB, treeA, treeB, 'difference');
        expect(diff).toHaveLength(0);
    });

    it('FIXED (ADR-036): partial/adjacent-coplanar union is hole-free', () => {
        // A = [0,1]^3; B = [1,2] x [0,1]^2. The boxes are aligned in y
        // and z, so B's ±y / ±z faces are coplanar with A's ±y / ±z
        // face *planes* but cover a different x-extent. Phase 3 emits
        // 'on' for any polygon coplanar with a tree splitter, so it
        // cannot distinguish "on the actual shared face" from "on the
        // extended face-plane but outside the face". The OLD simple
        // recombination rule dropped B's coplanar side-faces, and the
        // merged box [0,2] x [0,1]^2 came out with holes over x ∈ [1,2].
        //
        // The coplanar-overlap resolver (`CoplanarResolve.ts`, routed in
        // via `recombine`) now distinguishes the genuinely-shared face
        // (A∩B = the fully-coincident x=1 square, dropped as interior)
        // from the coplanar-but-non-overlapping residuals (A∖B / B∖A =
        // every side-face, re-classified `out` ⇒ kept). The merged shell
        // is watertight. This test previously pinned the limitation
        // (asserted 12, with holes); it is now flipped to assert
        // correctness per the limitations list live-bug-list discipline.
        const polysA = cuboidPolys(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'A');
        const polysB = cuboidPolys(new Vector3(1, 0, 0), new Vector3(2, 1, 1), 'B');
        const treeA = cuboidTreeFrom(polysA);
        const treeB = cuboidTreeFrom(polysB);

        const union = recombine(polysA, polysB, treeA, treeB, 'union');

        // Pre-Phase-6 (no coplanar merge), the result is the hole-free
        // tiling of the merged [0,2]x[0,1]^2 box: the four ±y/±z faces
        // each split at x=1 into an A half + a B half (4·2·2 = 16 tris),
        // plus A's −x face (2) and B's +x face (2) = 20. The shared x=1
        // square is coincident-opposed ⇒ interior ⇒ dropped. Phase 6
        // would merge the coplanar halves back to the 12-triangle box.
        expect(union).toHaveLength(20);

        // Every B side-face survives — the bug was these vanishing.
        const bFaces = union.filter((p) => p.sourceFace?.meshId === 'B');
        expect(bFaces.length).toBeGreaterThan(1); // not just B's lone +x face

        // The decisive correctness check: the union assembles into a
        // single closed, valid manifold with no holes.
        const mesh = assembleBrep(union);
        expect(validateMesh(mesh)).toEqual([]);
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(mesh);
        expect(C).toBe(1); // single welded solid
        expect(G).toBe(0); // genus 0, no spurious handle
        expect(V - E + F - H).toBe(2); // Euler–Poincaré closed-shell invariant
    });

    it('overlapping cuboids: intersection boundary lies within the overlap box', () => {
        // A = [0,2]^3; B = [1,3]^3; overlap = [1,2]^3.
        const polysA = cuboidPolys(new Vector3(0, 0, 0), new Vector3(2, 2, 2), 'A');
        const polysB = cuboidPolys(new Vector3(1, 1, 1), new Vector3(3, 3, 3), 'B');
        const treeA = cuboidTreeFrom(polysA);
        const treeB = cuboidTreeFrom(polysB);

        const inter = recombine(polysA, polysB, treeA, treeB, 'intersection');
        expect(inter.length).toBeGreaterThan(0);

        // Every intersection vertex must lie within [1,2]^3 (± tolerance):
        // the intersection of the two cubes is exactly that box.
        const eps = 1e-9;
        for (const poly of inter) {
            for (const v of poly.vertices) {
                expect(v.x).toBeGreaterThanOrEqual(1 - eps);
                expect(v.x).toBeLessThanOrEqual(2 + eps);
                expect(v.y).toBeGreaterThanOrEqual(1 - eps);
                expect(v.y).toBeLessThanOrEqual(2 + eps);
                expect(v.z).toBeGreaterThanOrEqual(1 - eps);
                expect(v.z).toBeLessThanOrEqual(2 + eps);
            }
        }
    });

    it('overlapping cuboids: difference keeps A`s shell and adds flipped B walls inside A', () => {
        const polysA = cuboidPolys(new Vector3(0, 0, 0), new Vector3(2, 2, 2), 'A');
        const polysB = cuboidPolys(new Vector3(1, 1, 1), new Vector3(3, 3, 3), 'B');
        const treeA = cuboidTreeFrom(polysA);
        const treeB = cuboidTreeFrom(polysB);

        const diff = recombine(polysA, polysB, treeA, treeB, 'difference');
        expect(diff.length).toBeGreaterThan(0);

        // The result must include at least one B-sourced wall (the bite).
        const bWalls = diff.filter((p) => p.sourceFace?.meshId === 'B');
        expect(bWalls.length).toBeGreaterThan(0);

        // Every difference vertex lies within A's bbox [0,2]^3 — the
        // carved cavity is interior to A, B's protruding part is gone.
        const eps = 1e-9;
        for (const poly of diff) {
            for (const v of poly.vertices) {
                expect(v.x).toBeGreaterThanOrEqual(0 - eps);
                expect(v.x).toBeLessThanOrEqual(2 + eps);
                expect(v.y).toBeGreaterThanOrEqual(0 - eps);
                expect(v.y).toBeLessThanOrEqual(2 + eps);
                expect(v.z).toBeGreaterThanOrEqual(0 - eps);
                expect(v.z).toBeLessThanOrEqual(2 + eps);
            }
        }
    });
});
