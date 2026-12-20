/**
 * ADR-036 Phase 3 — Polygon-classification tests.
 *
 * Covers the Thibault-Naylor §4 classification primitive:
 *
 *   1. **Single-leaf trees** — verify the leaf semantics
 *      (`'in'` / `'out'` / `'on'` with orientation flag) on a
 *      one-polygon BSP that is just a half-space boundary.
 *   2. **Spanning polygons** — verify the split via
 *      {@link splitPolygonAtPlane} produces the right number of
 *      sub-fragments and routes them into the right children. Covers
 *      the boundary case where a vertex is on-plane within the chord
 *      band.
 *   3. **Multi-node trees** — verify a full closed-shell BSP (cuboid)
 *      classifies inside / outside / spanning triangles correctly,
 *      plus the disjoint two-cuboid scenario.
 *   4. **Chord-band tolerance** — explicitly verify the `orient3d +
 *      chord-band` convention is the Phase 3 vertex classifier (no
 *      separate magic number).
 *   5. **`sourceFace` preservation** — fragments from a span split
 *      inherit the parent polygon's tag. Phase 6 face re-tagging
 *      depends on this.
 *
 * @see ./Classify.ts
 * @see ./PlaneEdgeIntersect.ts
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    buildBspTree,
    type BspPolygon,
    type BspNode,
} from './BspTree';
import {
    classifyPolygonAgainstBspTree,
    classifyPolygonsAgainstBspTree,
    type PolygonVerdict,
} from './Classify';
import { splitPolygonAtPlane } from './PlaneEdgeIntersect';
import { TOLERANCES } from '../math/KernelTolerances';

// ─── Helpers ────────────────────────────────────────────────────────

/** Build a BspPolygon for a triangle in CCW winding. */
function tri(
    a: Vector3,
    b: Vector3,
    c: Vector3,
    sourceFace?: BspPolygon['sourceFace'],
): BspPolygon {
    const normal = new Vector3()
        .subVectors(b, a)
        .cross(new Vector3().subVectors(c, a))
        .normalize();
    return { vertices: [a, b, c], normal, sourceFace };
}

/**
 * Build a tree consisting of a single splitter polygon (one internal
 * node, no children). Used to verify the leaf semantics — a polygon
 * entirely on one side hits a null leaf and gets the corresponding
 * verdict.
 */
function singleSplitterTree(splitter: BspPolygon): BspNode {
    const tree = buildBspTree([splitter]);
    if (!tree) throw new Error('expected non-null tree from single polygon');
    return tree;
}

/**
 * Build the 12-triangle BSP of an axis-aligned cuboid (per
 * `BspTree.test.ts`'s `cuboidTriangles` helper) and return its tree.
 */
function cuboidTree(min: Vector3, max: Vector3): BspNode {
    const v = [
        new Vector3(min.x, min.y, min.z), // 0
        new Vector3(max.x, min.y, min.z), // 1
        new Vector3(max.x, max.y, min.z), // 2
        new Vector3(min.x, max.y, min.z), // 3
        new Vector3(min.x, min.y, max.z), // 4
        new Vector3(max.x, min.y, max.z), // 5
        new Vector3(max.x, max.y, max.z), // 6
        new Vector3(min.x, max.y, max.z), // 7
    ];
    const polys: BspPolygon[] = [];
    polys.push(tri(v[0], v[3], v[2])); // bottom 1
    polys.push(tri(v[0], v[2], v[1])); // bottom 2
    polys.push(tri(v[4], v[5], v[6])); // top 1
    polys.push(tri(v[4], v[6], v[7])); // top 2
    polys.push(tri(v[0], v[1], v[5])); // front 1
    polys.push(tri(v[0], v[5], v[4])); // front 2
    polys.push(tri(v[3], v[7], v[6])); // back 1
    polys.push(tri(v[3], v[6], v[2])); // back 2
    polys.push(tri(v[0], v[4], v[7])); // left 1
    polys.push(tri(v[0], v[7], v[3])); // left 2
    polys.push(tri(v[1], v[2], v[6])); // right 1
    polys.push(tri(v[1], v[6], v[5])); // right 2
    const tree = buildBspTree(polys);
    if (!tree) throw new Error('expected non-null tree from cuboid polygons');
    return tree;
}

/** Group verdicts by `kind` for easier assertion. */
function groupByKind(verdicts: readonly PolygonVerdict[]): {
    in: PolygonVerdict[];
    out: PolygonVerdict[];
    on: PolygonVerdict[];
} {
    const result = {
        in: [] as PolygonVerdict[],
        out: [] as PolygonVerdict[],
        on: [] as PolygonVerdict[],
    };
    for (const v of verdicts) {
        if (v.kind === 'in') result.in.push(v);
        else if (v.kind === 'out') result.out.push(v);
        else result.on.push(v);
    }
    return result;
}

// ─── 1. Single-leaf trees ───────────────────────────────────────────

describe('classifyPolygonAgainstBspTree — single-leaf trees', () => {
    it('classifies a polygon entirely in front of the splitter as `out`', () => {
        // Splitter is the XY plane (z = 0), outward normal +z. A
        // single-splitter tree has no front child (no front polygons),
        // so a front-side polygon hits the null front leaf → 'out'.
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);

        // Test polygon: small triangle at z = +1.
        const probe = tri(
            new Vector3(0, 0, 1),
            new Vector3(1, 0, 1),
            new Vector3(0, 1, 1),
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        expect(verdicts.length).toBe(1);
        expect(verdicts[0].kind).toBe('out');
    });

    it('classifies a polygon entirely behind the splitter as `in`', () => {
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);

        // Test polygon: small triangle at z = -1.
        const probe = tri(
            new Vector3(0, 0, -1),
            new Vector3(1, 0, -1),
            new Vector3(0, 1, -1),
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        expect(verdicts.length).toBe(1);
        expect(verdicts[0].kind).toBe('in');
    });

    it('classifies a coplanar polygon with aligned normals as `on` (onFront=true)', () => {
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);

        // Coplanar with the splitter (z = 0), same +z normal:
        const probe = tri(
            new Vector3(0, 0, 0),
            new Vector3(0.5, 0, 0),
            new Vector3(0, 0.5, 0),
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        expect(verdicts.length).toBe(1);
        expect(verdicts[0].kind).toBe('on');
        expect((verdicts[0] as { onFront: boolean }).onFront).toBe(true);
    });

    it('classifies a coplanar polygon with opposed normals as `on` (onFront=false)', () => {
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);

        // Coplanar with the splitter (z = 0), but CW-wound so its
        // normal points -z (opposite of the splitter's +z):
        const probe = tri(
            new Vector3(0, 0, 0),
            new Vector3(0, 0.5, 0),
            new Vector3(0.5, 0, 0),
        );
        // Sanity: the probe's normal should be -z.
        expect(probe.normal.z).toBeLessThan(0);

        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        expect(verdicts.length).toBe(1);
        expect(verdicts[0].kind).toBe('on');
        expect((verdicts[0] as { onFront: boolean }).onFront).toBe(false);
    });
});

// ─── 2. Spanning polygons ──────────────────────────────────────────

describe('classifyPolygonAgainstBspTree — spanning polygons', () => {
    it('splits a triangle straddling the splitter into front + back fragments', () => {
        // Splitter at z = 0. Triangle with one vertex at z = +1
        // (front) and two vertices at z = -1 (back). The split should
        // produce a single triangular front fragment (the apex
        // intersects the plane at two points, forming a tiny triangle
        // with the apex vertex) and a quadrilateral back fragment
        // (the two base vertices plus the two crossing points).
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);
        const probe = tri(
            new Vector3(0, 0, 1),    // front
            new Vector3(-1, 0, -1),  // back
            new Vector3(1, 0, -1),   // back
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        const grouped = groupByKind(verdicts);
        expect(grouped.in.length).toBe(1);   // back fragment → in
        expect(grouped.out.length).toBe(1);  // front fragment → out
        expect(grouped.on.length).toBe(0);
        // The back fragment is a quadrilateral (4 vertices); the
        // front fragment is a triangle (3 vertices).
        const inFrag = grouped.in[0].polygon;
        const outFrag = grouped.out[0].polygon;
        expect(inFrag.vertices.length).toBe(4);
        expect(outFrag.vertices.length).toBe(3);
    });

    it('classifies a spanning triangle with NO output fragment count exceeding 2 per node', () => {
        // The Phase 3 classifier should produce at most 2 fragments
        // per BSP node (a triangle cut by a plane produces a triangle
        // + a quadrilateral; never 3+ sub-fragments at a single
        // node). The total verdict count for a single-splitter tree
        // and a spanning triangle should be exactly 2.
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);
        const probe = tri(
            new Vector3(-1, 0, -1),
            new Vector3(1, 0, -1),
            new Vector3(0, 0, 1),
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        expect(verdicts.length).toBe(2);
    });

    it('handles a vertex exactly on the plane (within chord band) without splitting', () => {
        // One vertex sits at z = 0, the other two at z = -1 → polygon
        // does NOT span (no `front` vertices, all `back` or `on`).
        // Verdict: single `in` for the whole polygon (back-leaf).
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);
        const probe = tri(
            new Vector3(0, 0, 0),   // exactly on plane
            new Vector3(-1, 0, -1), // back
            new Vector3(1, 0, -1),  // back
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        expect(verdicts.length).toBe(1);
        expect(verdicts[0].kind).toBe('in');
    });
});

// ─── 3. Multi-node trees (cuboid) ──────────────────────────────────

describe('classifyPolygonAgainstBspTree — cuboid BSP tree', () => {
    it('classifies a triangle entirely inside the cuboid as `in`', () => {
        const tree = cuboidTree(
            new Vector3(0, 0, 0),
            new Vector3(2, 2, 2),
        );
        const probe = tri(
            new Vector3(0.5, 0.5, 0.5),
            new Vector3(1.5, 0.5, 0.5),
            new Vector3(0.5, 1.5, 0.5),
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        // The probe is small and entirely inside — could survive
        // unsplit or be split by deep splitters; all fragments
        // should classify as 'in'.
        const grouped = groupByKind(verdicts);
        expect(grouped.in.length).toBeGreaterThanOrEqual(1);
        expect(grouped.out.length).toBe(0);
        // (On-plane is possible if a sub-fragment ends up coplanar
        // with an interior splitter, but for a small interior
        // triangle this should not happen.)
    });

    it('classifies a triangle entirely outside the cuboid as `out`', () => {
        const tree = cuboidTree(
            new Vector3(0, 0, 0),
            new Vector3(2, 2, 2),
        );
        const probe = tri(
            new Vector3(10, 10, 10),
            new Vector3(11, 10, 10),
            new Vector3(10, 11, 10),
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        const grouped = groupByKind(verdicts);
        expect(grouped.out.length).toBeGreaterThanOrEqual(1);
        expect(grouped.in.length).toBe(0);
        expect(grouped.on.length).toBe(0);
    });

    it('classifies a triangle spanning the cuboid interior into a mix of in + out', () => {
        // A triangle that crosses the cuboid: vertices well outside
        // on one axis, but the triangle passes through the cuboid
        // interior.
        const tree = cuboidTree(
            new Vector3(0, 0, 0),
            new Vector3(2, 2, 2),
        );
        const probe = tri(
            new Vector3(-5, 1, 1),
            new Vector3(5, 1, 1),
            new Vector3(0, 1, 10),
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        const grouped = groupByKind(verdicts);
        // Should produce at least one 'in' fragment (the part inside
        // the cuboid) and at least one 'out' fragment.
        expect(grouped.in.length).toBeGreaterThanOrEqual(1);
        expect(grouped.out.length).toBeGreaterThanOrEqual(1);
    });

    it('classifies a triangle on a cuboid face as `on`', () => {
        // The triangle is a small piece of the +z face (z = 2). Its
        // normal should agree with the cuboid's +z outward normal at
        // that face → onFront: true.
        const tree = cuboidTree(
            new Vector3(0, 0, 0),
            new Vector3(2, 2, 2),
        );
        const probe = tri(
            new Vector3(0.5, 0.5, 2),
            new Vector3(1.5, 0.5, 2),
            new Vector3(0.5, 1.5, 2),
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        const grouped = groupByKind(verdicts);
        expect(grouped.on.length).toBeGreaterThanOrEqual(1);
        // At least one on-plane verdict should be `onFront: true`.
        const hasOnFront = grouped.on.some(
            (v) => (v as { onFront: boolean }).onFront === true,
        );
        expect(hasOnFront).toBe(true);
    });

    it('classifies disjoint-cuboid B triangles as `out` against cuboid A tree', () => {
        // Two cubes separated in space: A = [0,1]^3, B = [10,11]^3.
        // Every triangle in B's tessellation should classify as 'out'
        // against A's BSP — they are entirely outside A.
        const treeA = cuboidTree(
            new Vector3(0, 0, 0),
            new Vector3(1, 1, 1),
        );
        const v = [
            new Vector3(10, 10, 10), // 0
            new Vector3(11, 10, 10), // 1
            new Vector3(11, 11, 10), // 2
            new Vector3(10, 11, 10), // 3
            new Vector3(10, 10, 11), // 4
            new Vector3(11, 10, 11), // 5
            new Vector3(11, 11, 11), // 6
            new Vector3(10, 11, 11), // 7
        ];
        const cubeBPolys: BspPolygon[] = [
            tri(v[0], v[3], v[2]),
            tri(v[0], v[2], v[1]),
            tri(v[4], v[5], v[6]),
            tri(v[4], v[6], v[7]),
            tri(v[0], v[1], v[5]),
            tri(v[0], v[5], v[4]),
            tri(v[3], v[7], v[6]),
            tri(v[3], v[6], v[2]),
            tri(v[0], v[4], v[7]),
            tri(v[0], v[7], v[3]),
            tri(v[1], v[2], v[6]),
            tri(v[1], v[6], v[5]),
        ];
        const verdicts = classifyPolygonsAgainstBspTree(cubeBPolys, treeA);
        const grouped = groupByKind(verdicts);
        expect(grouped.out.length).toBeGreaterThanOrEqual(cubeBPolys.length);
        expect(grouped.in.length).toBe(0);
        expect(grouped.on.length).toBe(0);
    });

    it('classifies cuboid A triangles spanning into B with both `in` and `out` fragments', () => {
        // Overlapping cubes: A = [0,2]^3, B = [1,3]^3. The overlap is
        // [1,2]^3. A's faces in the overlap region should produce
        // 'in' fragments when classified against B's tree; faces
        // outside the overlap should produce 'out' fragments.
        const treeB = cuboidTree(
            new Vector3(1, 1, 1),
            new Vector3(3, 3, 3),
        );
        const v = [
            new Vector3(0, 0, 0),
            new Vector3(2, 0, 0),
            new Vector3(2, 2, 0),
            new Vector3(0, 2, 0),
            new Vector3(0, 0, 2),
            new Vector3(2, 0, 2),
            new Vector3(2, 2, 2),
            new Vector3(0, 2, 2),
        ];
        const cubeAPolys: BspPolygon[] = [
            tri(v[0], v[3], v[2]),
            tri(v[0], v[2], v[1]),
            tri(v[4], v[5], v[6]),
            tri(v[4], v[6], v[7]),
            tri(v[0], v[1], v[5]),
            tri(v[0], v[5], v[4]),
            tri(v[3], v[7], v[6]),
            tri(v[3], v[6], v[2]),
            tri(v[0], v[4], v[7]),
            tri(v[0], v[7], v[3]),
            tri(v[1], v[2], v[6]),
            tri(v[1], v[6], v[5]),
        ];
        const verdicts = classifyPolygonsAgainstBspTree(cubeAPolys, treeB);
        const grouped = groupByKind(verdicts);
        // The overlap region [1,2]^3 means some of A's faces have
        // parts inside B and parts outside.
        expect(grouped.in.length).toBeGreaterThanOrEqual(1);
        expect(grouped.out.length).toBeGreaterThanOrEqual(1);
    });
});

// ─── 4. Chord-band tolerance ───────────────────────────────────────

describe('classifyPolygonAgainstBspTree — chord-band tolerance', () => {
    it('classifies a polygon at 2 × chord-band off the plane as front (out, not on)', () => {
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);

        // 2 × chord-band above the plane — strictly outside the
        // chord-band tolerance → `front`, single-splitter tree's
        // null front child → `out`.
        const offset = 2 * TOLERANCES.booleanTessellationChord;
        const probe = tri(
            new Vector3(0, 0, offset),
            new Vector3(1, 0, offset),
            new Vector3(0, 1, offset),
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        expect(verdicts.length).toBe(1);
        expect(verdicts[0].kind).toBe('out');
    });

    it('classifies a polygon at 0.5 × chord-band off the plane as `on`', () => {
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);

        // 0.5 × chord-band above the plane — WITHIN the chord-band
        // tolerance → chord-band recovery → `on`.
        const offset = 0.5 * TOLERANCES.booleanTessellationChord;
        const probe = tri(
            new Vector3(0, 0, offset),
            new Vector3(1, 0, offset),
            new Vector3(0, 1, offset),
        );
        // Probe's normal is +z (CCW in the plane); the splitter's
        // normal is also +z. So `onFront: true`.
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        expect(verdicts.length).toBe(1);
        expect(verdicts[0].kind).toBe('on');
        expect((verdicts[0] as { onFront: boolean }).onFront).toBe(true);
    });

    it('uses TOLERANCES.booleanTessellationChord (not a magic number) — round trip from Phase 2', () => {
        // The round-trip invariant: a vertex placed on a Phase-2
        // splitter plane (with `orient3d == 0`) must continue to be
        // classified `on` by Phase 3. Construct the case explicitly:
        // the splitter and the probe share vertex 0 and the splitter
        // normal — orient3d on the shared vertex is exactly zero.
        const sharedPoint = new Vector3(0, 0, 0);
        const splitter = tri(
            sharedPoint,
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);

        // Probe whose first vertex IS the shared point of the
        // splitter, with two other vertices coplanar at z = 0:
        const probe = tri(
            sharedPoint, // exactly on plane via orient3d == 0
            new Vector3(1, 0, 0),
            new Vector3(0, 1, 0),
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        expect(verdicts.length).toBe(1);
        expect(verdicts[0].kind).toBe('on');
    });
});

// ─── 5. sourceFace preservation ────────────────────────────────────

describe('classifyPolygonAgainstBspTree — sourceFace preservation', () => {
    it('preserves sourceFace across span splits — both fragments tagged', () => {
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);

        // Tagged spanning triangle.
        const probe = tri(
            new Vector3(0, 0, 1),
            new Vector3(-1, 0, -1),
            new Vector3(1, 0, -1),
            { meshId: 'A', faceId: 'face-0', sourceKind: 'planar' },
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        // We expect 2 verdicts (one for the front fragment, one for
        // the back fragment). Both must carry the same sourceFace.
        expect(verdicts.length).toBeGreaterThanOrEqual(2);
        for (const v of verdicts) {
            expect(v.polygon.sourceFace).toBeDefined();
            expect(v.polygon.sourceFace?.meshId).toBe('A');
            expect(v.polygon.sourceFace?.faceId).toBe('face-0');
            expect(v.polygon.sourceFace?.sourceKind).toBe('planar');
        }
    });

    it('preserves sourceFace for non-spanning polygons (single verdict)', () => {
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);

        const probe = tri(
            new Vector3(0, 0, 1),
            new Vector3(1, 0, 1),
            new Vector3(0, 1, 1),
            { meshId: 'B', faceId: 'face-42', sourceKind: 'ruled' },
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        expect(verdicts.length).toBe(1);
        expect(verdicts[0].polygon.sourceFace?.meshId).toBe('B');
        expect(verdicts[0].polygon.sourceFace?.faceId).toBe('face-42');
        expect(verdicts[0].polygon.sourceFace?.sourceKind).toBe('ruled');
    });

    it('preserves sourceFace through deep multi-node tree splits', () => {
        // A spanning triangle classified against the full cuboid
        // tree can be split multiple times. Every emitted fragment
        // must carry the same sourceFace.
        const tree = cuboidTree(
            new Vector3(0, 0, 0),
            new Vector3(2, 2, 2),
        );
        const probe = tri(
            new Vector3(-5, 1, 1),
            new Vector3(5, 1, 1),
            new Vector3(0, 1, 10),
            { meshId: 'A', faceId: 'face-99', sourceKind: 'planar' },
        );
        const verdicts = classifyPolygonAgainstBspTree(probe, tree);
        expect(verdicts.length).toBeGreaterThanOrEqual(2);
        for (const v of verdicts) {
            expect(v.polygon.sourceFace?.meshId).toBe('A');
            expect(v.polygon.sourceFace?.faceId).toBe('face-99');
            expect(v.polygon.sourceFace?.sourceKind).toBe('planar');
        }
    });
});

// ─── 6. classifyPolygonsAgainstBspTree batch helper ───────────────

describe('classifyPolygonsAgainstBspTree — batch helper', () => {
    it('concatenates verdicts across multiple input polygons', () => {
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);
        const polygons = [
            tri(
                new Vector3(0, 0, 1),
                new Vector3(1, 0, 1),
                new Vector3(0, 1, 1),
            ), // out
            tri(
                new Vector3(0, 0, -1),
                new Vector3(1, 0, -1),
                new Vector3(0, 1, -1),
            ), // in
        ];
        const verdicts = classifyPolygonsAgainstBspTree(polygons, tree);
        expect(verdicts.length).toBe(2);
        const grouped = groupByKind(verdicts);
        expect(grouped.out.length).toBe(1);
        expect(grouped.in.length).toBe(1);
    });

    it('returns empty list for empty input', () => {
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const tree = singleSplitterTree(splitter);
        const verdicts = classifyPolygonsAgainstBspTree([], tree);
        expect(verdicts.length).toBe(0);
    });
});

// ─── 7. splitPolygonAtPlane direct tests ──────────────────────────

describe('splitPolygonAtPlane — direct unit tests', () => {
    it('produces a triangle front fragment and quadrilateral back fragment', () => {
        // One vertex front, two vertices back → triangle front, quad
        // back. The two crossing points lie at the two edges from the
        // front vertex to the back vertices.
        const probe = tri(
            new Vector3(0, 0, 1),
            new Vector3(-1, 0, -1),
            new Vector3(1, 0, -1),
        );
        const plane = {
            anchor: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
        };
        const { front, back } = splitPolygonAtPlane(probe, plane);
        expect(front.vertices.length).toBe(3);
        expect(back.vertices.length).toBe(4);
        // Both inherit the parent's normal.
        expect(front.normal.equals(probe.normal)).toBe(true);
        expect(back.normal.equals(probe.normal)).toBe(true);
    });

    it('crossings lie exactly on the splitting plane', () => {
        const probe = tri(
            new Vector3(0, 0, 1),
            new Vector3(-1, 0, -1),
            new Vector3(1, 0, -1),
        );
        const plane = {
            anchor: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
        };
        const { front, back } = splitPolygonAtPlane(probe, plane);
        // Every crossing point in BOTH front and back fragments
        // should have z ≈ 0 within FP round-off.
        for (const v of front.vertices) {
            if (Math.abs(v.z) > 1e-12 && v.z < 0.9) {
                // Anything that's not a near-original vertex must be
                // a crossing (z = 0).
                expect(Math.abs(v.z)).toBeLessThan(1e-12);
            }
        }
        for (const v of back.vertices) {
            if (Math.abs(v.z) > 1e-12 && v.z > -0.9) {
                expect(Math.abs(v.z)).toBeLessThan(1e-12);
            }
        }
    });

    it('throws when handed a non-spanning polygon', () => {
        // All three vertices on the front side → not spanning →
        // calling splitPolygonAtPlane is a contract violation.
        const probe = tri(
            new Vector3(0, 0, 1),
            new Vector3(1, 0, 1),
            new Vector3(0, 1, 1),
        );
        const plane = {
            anchor: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
        };
        expect(() => splitPolygonAtPlane(probe, plane)).toThrow(
            /does not span the plane/,
        );
    });

    it('preserves sourceFace on both fragments', () => {
        const probe = tri(
            new Vector3(0, 0, 1),
            new Vector3(-1, 0, -1),
            new Vector3(1, 0, -1),
            { meshId: 'X', faceId: 'f-7', sourceKind: 'developable-bezier' },
        );
        const plane = {
            anchor: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
        };
        const { front, back } = splitPolygonAtPlane(probe, plane);
        expect(front.sourceFace?.meshId).toBe('X');
        expect(front.sourceFace?.faceId).toBe('f-7');
        expect(front.sourceFace?.sourceKind).toBe('developable-bezier');
        expect(back.sourceFace?.meshId).toBe('X');
        expect(back.sourceFace?.faceId).toBe('f-7');
        expect(back.sourceFace?.sourceKind).toBe('developable-bezier');
    });
});

describe('Classify — a chain-deep tree', () => {
    // The tree of a convex operand is a chain as deep as its soup is long
    // (ADR-028 R4: a revolved patch beside a wall, ~9k triangles, overflowed
    // the call stack). The descent is a work list, not recursion.
    it('a polygon goes down a 100 000-node chain, and a spanning one keeps the front-first verdict order', () => {
        const n = 100_000;
        let root: BspNode | null = null;
        for (let k = n - 1; k >= 0; k--) {
            root = { plane: { anchor: new Vector3(0, 0, k), normal: new Vector3(0, 0, 1) }, polygons: [], front: null, back: root };
        }
        const below: BspPolygon = { vertices: [new Vector3(0, 0, -1), new Vector3(1, 0, -1), new Vector3(0, 1, -1)], normal: new Vector3(0, 0, 1) };
        expect(classifyPolygonAgainstBspTree(below, root!).map((v) => v.kind)).toEqual(['in']);
        const across: BspPolygon = { vertices: [new Vector3(0, 0, -1), new Vector3(1, 0, 0.5), new Vector3(0, 1, 0.5)], normal: new Vector3(0, 0, 1) };
        expect(classifyPolygonAgainstBspTree(across, root!).map((v) => v.kind)).toEqual(['out', 'in']);
    });
});
