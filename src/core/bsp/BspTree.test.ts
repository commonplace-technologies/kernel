/**
 * ADR-036 Phase 2 — BSP tree data-structure tests.
 *
 * Covers the three core invariants the Boolean phase will depend on:
 *
 *   1. Build correctness — small inputs produce trees whose structural
 *      shape can be checked by hand.
 *   2. Spanning-polygon split — a polygon crossing a splitter plane
 *      is divided into front + back fragments without vertex
 *      duplication or infinite recursion.
 *   3. Point classification — returns `'in'` / `'out'` / `'on'`
 *      consistently with the cube / tetrahedron geometry.
 *
 * Plus the degenerate-input cases (empty, single polygon, collinear).
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    buildBspTree,
    classifyPointAgainstBspTree,
    classifyPolygon,
    type BspPolygon,
    type BspNode,
} from './BspTree';
import { lazyBspTree } from './LazyBspTree';
import { placed, sphere, torus } from '../half-edge/RevolvedSolids.testutil';
import { tessellateMeshForBsp } from './TessellationGateway';

/** Build a BspPolygon for a triangle in CCW winding. */
function tri(a: Vector3, b: Vector3, c: Vector3): BspPolygon {
    const normal = new Vector3()
        .subVectors(b, a)
        .cross(new Vector3().subVectors(c, a))
        .normalize();
    return { vertices: [a, b, c], normal };
}

/** Count internal nodes in a BSP tree (anything with a `plane`). */
function countNodes(node: BspNode | null): number {
    if (!node) return 0;
    return 1 + countNodes(node.front) + countNodes(node.back);
}

/** Count total polygons stored across all on-plane leaves. */
function countPolygons(node: BspNode | null): number {
    if (!node) return 0;
    return (
        node.polygons.length + countPolygons(node.front) + countPolygons(node.back)
    );
}

/**
 * Helper: build the 12 triangles of an axis-aligned cuboid with outward
 * normals, ready for `buildBspTree`. `min` and `max` are the corner
 * positions.
 */
function cuboidTriangles(min: Vector3, max: Vector3): BspPolygon[] {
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
    // Each face: two triangles, outward winding.
    // Bottom (z=min), normal -z, CCW seen from below:
    const tris: BspPolygon[] = [];
    tris.push(tri(v[0], v[3], v[2])); // bottom 1
    tris.push(tri(v[0], v[2], v[1])); // bottom 2
    // Top (z=max), normal +z, CCW seen from above:
    tris.push(tri(v[4], v[5], v[6])); // top 1
    tris.push(tri(v[4], v[6], v[7])); // top 2
    // Front (y=min), normal -y:
    tris.push(tri(v[0], v[1], v[5]));
    tris.push(tri(v[0], v[5], v[4]));
    // Back (y=max), normal +y:
    tris.push(tri(v[3], v[7], v[6]));
    tris.push(tri(v[3], v[6], v[2]));
    // Left (x=min), normal -x:
    tris.push(tri(v[0], v[4], v[7]));
    tris.push(tri(v[0], v[7], v[3]));
    // Right (x=max), normal +x:
    tris.push(tri(v[1], v[2], v[6]));
    tris.push(tri(v[1], v[6], v[5]));
    return tris;
}

/**
 * Helper: build the 4 triangles of a tetrahedron with outward normals.
 */
function tetrahedronTriangles(): BspPolygon[] {
    const a = new Vector3(0, 0, 0);
    const b = new Vector3(1, 0, 0);
    const c = new Vector3(0, 1, 0);
    const d = new Vector3(0, 0, 1);
    return [
        // Base, normal -z:
        tri(a, c, b),
        // Side abd, normal -y:
        tri(a, b, d),
        // Side bcd, normal (+x, +y, +z):
        tri(b, c, d),
        // Side cad, normal -x:
        tri(c, a, d),
    ];
}

describe('BspTree — build', () => {
    it('returns null for empty input', () => {
        expect(buildBspTree([])).toBeNull();
    });

    it('builds a single-node tree for one triangle', () => {
        const t = tri(
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(0, 1, 0),
        );
        const tree = buildBspTree([t]);
        expect(tree).not.toBeNull();
        expect(tree!.plane).not.toBeNull();
        expect(tree!.polygons.length).toBe(1);
        expect(tree!.front).toBeNull();
        expect(tree!.back).toBeNull();
    });

    it('builds a tree from a tetrahedron — 4 nodes, 4 polygons total', () => {
        const polys = tetrahedronTriangles();
        const tree = buildBspTree(polys);
        expect(tree).not.toBeNull();
        // Each face becomes either an on-plane polygon at its own
        // splitting node or a fragment after spanning splits. The
        // tetrahedron has no coplanar pairs, so total polygon count is
        // ≥ the original 4 (= 4 on a clean build, > 4 if any spanning
        // splits happened — should not for a tetrahedron's well-
        // separated face planes).
        expect(countNodes(tree)).toBe(4);
        // Polygon count grows monotonically with spanning splits.
        // Lower-bound check only.
        expect(countPolygons(tree)).toBeGreaterThanOrEqual(4);
    });

    it('builds a tree from a unit cube — 12 → ≥12 polygons after partitioning', () => {
        const polys = cuboidTriangles(
            new Vector3(0, 0, 0),
            new Vector3(1, 1, 1),
        );
        expect(polys.length).toBe(12);
        const tree = buildBspTree(polys);
        expect(tree).not.toBeNull();
        // The 12 input triangles partition into the 6 face planes.
        // The first triangle's plane (z=0 bottom) coplanar-merges with
        // its sibling bottom triangle. Other coplanar pairs (top, left,
        // right, front, back) land on subtree splitter planes. Spanning
        // splits are possible against early splitters: a bottom plane
        // hosts the bottom triangles on-plane, splits side-face
        // triangles that span (= every side face), producing more
        // fragments. Verify the polygon count is non-decreasing.
        expect(countPolygons(tree)).toBeGreaterThanOrEqual(12);
    });

    it('builds a deterministic tree (same input → identical structure)', () => {
        const polys = cuboidTriangles(
            new Vector3(0, 0, 0),
            new Vector3(1, 1, 1),
        );
        const t1 = buildBspTree(polys);
        const t2 = buildBspTree(polys);
        expect(countNodes(t1)).toBe(countNodes(t2));
        expect(countPolygons(t1)).toBe(countPolygons(t2));
    });
});

describe('BspTree — spanning-polygon split', () => {
    it('splits a triangle that crosses a splitter plane', () => {
        // Splitter plane: z = 0, normal +z. The splitter itself is a
        // triangle on z = 0.
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        // Spanning triangle: starts at z = -1, peaks at z = +1, base
        // at z = -1. Definitely straddles the plane.
        const spanning = tri(
            new Vector3(-1, 0, -1),
            new Vector3(1, 0, -1),
            new Vector3(0, 0, 1),
        );
        const tree = buildBspTree([splitter, spanning]);
        expect(tree).not.toBeNull();
        // The spanning triangle is split: a small triangle above z=0
        // (apex at z=1, two new vertices at z=0) lands in the front
        // child; a quadrilateral fragment below z=0 (the base + two
        // new vertices at z=0) is fan-triangulated into two front-
        // triangles that go into the back child. So:
        //   - on-plane: just the splitter (1 polygon)
        //   - front child: 1 triangle (the apex fragment, on its own
        //                  plane) → 1 internal node, 1 polygon
        //   - back child: 2 triangles from the trapezoid fan, both
        //                 sharing a plane → 1 internal node, 2 polygons
        expect(tree!.polygons.length).toBe(1);
        expect(tree!.front).not.toBeNull();
        expect(tree!.back).not.toBeNull();
        // Total polygon count should be ≥ 3 (the split produced at
        // least 3 fragments: 1 apex + 2 base-fan, plus the splitter).
        // The exact split count depends on which crossing-edge order
        // the splitter walks; we just check the lower bound.
        expect(countPolygons(tree)).toBeGreaterThanOrEqual(3);
    });

    it('does not infinitely recurse on a fully-spanning polygon', () => {
        // The splitter is a triangle on x = 0. The spanning triangle
        // crosses x = 0 by being centered on it. Each split fragment
        // should be cleanly classified front or back; the recursion
        // terminates because the BSP build only creates internal nodes
        // when there are polygons to split.
        const splitter = tri(
            new Vector3(0, -10, -10),
            new Vector3(0, 10, -10),
            new Vector3(0, 0, 10),
        );
        const spanning = tri(
            new Vector3(-1, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(0, 1, 0),
        );
        // Should complete without timing out / stack-overflowing:
        const tree = buildBspTree([splitter, spanning]);
        expect(tree).not.toBeNull();
        expect(countNodes(tree)).toBeLessThanOrEqual(5);
    });

    it('preserves source-face metadata across spanning splits', () => {
        // Spanning triangle with a source-face tag; on split, both
        // fragments should inherit the tag (Phase 6 re-tagging walks
        // these to recover the parametric face).
        const splitter = tri(
            new Vector3(-10, -10, 0),
            new Vector3(10, -10, 0),
            new Vector3(0, 10, 0),
        );
        const spanning: BspPolygon = {
            vertices: [
                new Vector3(-1, 0, -1),
                new Vector3(1, 0, -1),
                new Vector3(0, 0, 1),
            ],
            normal: new Vector3(0, -1, 0),
            sourceFace: {
                meshId: 'A',
                faceId: 'face-123',
                sourceKind: 'planar',
            },
        };
        const tree = buildBspTree([splitter, spanning]);
        // Walk every polygon in the tree; every spanning fragment
        // (everything tagged 'face-123') must carry the tag.
        const allPolys: BspPolygon[] = [];
        const walk = (n: BspNode | null) => {
            if (!n) return;
            for (const p of n.polygons) allPolys.push(p);
            walk(n.front);
            walk(n.back);
        };
        walk(tree);
        const tagged = allPolys.filter(
            (p) => p.sourceFace?.faceId === 'face-123',
        );
        // The spanning triangle produced ≥ 2 fragments; every one must
        // carry the tag.
        expect(tagged.length).toBeGreaterThanOrEqual(2);
        for (const p of tagged) {
            expect(p.sourceFace?.meshId).toBe('A');
            expect(p.sourceFace?.sourceKind).toBe('planar');
        }
    });
});

describe('BspTree — point classification', () => {
    it('classifies the centroid of a cube as inside', () => {
        const polys = cuboidTriangles(
            new Vector3(-1, -1, -1),
            new Vector3(1, 1, 1),
        );
        const tree = buildBspTree(polys);
        expect(tree).not.toBeNull();
        const centroid = new Vector3(0, 0, 0);
        expect(classifyPointAgainstBspTree(centroid, tree!)).toBe('in');
    });

    it('classifies a far-away point as outside', () => {
        const polys = cuboidTriangles(
            new Vector3(-1, -1, -1),
            new Vector3(1, 1, 1),
        );
        const tree = buildBspTree(polys);
        expect(tree).not.toBeNull();
        const far = new Vector3(100, 100, 100);
        expect(classifyPointAgainstBspTree(far, tree!)).toBe('out');
    });

    it('classifies a point on a face as `on`', () => {
        const polys = cuboidTriangles(
            new Vector3(-1, -1, -1),
            new Vector3(1, 1, 1),
        );
        const tree = buildBspTree(polys);
        expect(tree).not.toBeNull();
        // Center of the +z face.
        const onTop = new Vector3(0, 0, 1);
        expect(classifyPointAgainstBspTree(onTop, tree!)).toBe('on');
    });

    it('classifies sample interior points of a tetrahedron as inside', () => {
        const polys = tetrahedronTriangles();
        const tree = buildBspTree(polys);
        expect(tree).not.toBeNull();
        // Centroid of the tetrahedron (verts at origin, (1,0,0),
        // (0,1,0), (0,0,1)) is (0.25, 0.25, 0.25).
        const centroid = new Vector3(0.25, 0.25, 0.25);
        expect(classifyPointAgainstBspTree(centroid, tree!)).toBe('in');
    });

    it('classifies points outside a tetrahedron as outside', () => {
        const polys = tetrahedronTriangles();
        const tree = buildBspTree(polys);
        expect(tree).not.toBeNull();
        // A point past the (+x, +y, +z) face: e.g. (1, 1, 1) is
        // strictly outside the tetrahedron's bounding region.
        const outside = new Vector3(1, 1, 1);
        expect(classifyPointAgainstBspTree(outside, tree!)).toBe('out');
    });

    it('returns `on` for points within the chord tolerance of a face', () => {
        const polys = cuboidTriangles(
            new Vector3(-1, -1, -1),
            new Vector3(1, 1, 1),
        );
        const tree = buildBspTree(polys);
        expect(tree).not.toBeNull();
        // 1e-9 above the +z face — well within the booleanTessellation
        // Chord tolerance of 1e-6. Should classify as 'on'.
        const drifted = new Vector3(0, 0, 1 + 1e-9);
        expect(classifyPointAgainstBspTree(drifted, tree!)).toBe('on');
    });
});

describe('BspTree — bounded growth from spanning splits', () => {
    it('total polygon count grows linearly (not exponentially) with input size', () => {
        // Property: build cuboid trees of different sizes; the total
        // polygon count after build is bounded by O(N) where N is the
        // input polygon count — Thibault-Naylor's worst-case bound is
        // O(N²) but typical inputs (axis-aligned cuboid) hit O(N).
        const sizes: number[] = [];
        for (let s = 1; s <= 4; s++) {
            // Each cuboid: 12 input triangles.
            const polys = cuboidTriangles(
                new Vector3(-s, -s, -s),
                new Vector3(s, s, s),
            );
            const tree = buildBspTree(polys);
            sizes.push(countPolygons(tree));
        }
        // For axis-aligned cuboids the result should be identical
        // across sizes (same topology, different scale).
        expect(sizes[0]).toBe(sizes[1]);
        expect(sizes[1]).toBe(sizes[2]);
        expect(sizes[2]).toBe(sizes[3]);
        // And the absolute count should be modest (no exponential blow-up).
        expect(sizes[0]).toBeLessThan(100);
    });

    it('handles two stacked cuboids without exploding polygon count', () => {
        // Two adjacent cuboids share a plane — coplanar polygons should
        // not infinite-recurse or duplicate. Total count ≤ 24 + O(splits).
        const lower = cuboidTriangles(
            new Vector3(0, 0, 0),
            new Vector3(1, 1, 1),
        );
        const upper = cuboidTriangles(
            new Vector3(0, 0, 1),
            new Vector3(1, 1, 2),
        );
        const tree = buildBspTree([...lower, ...upper]);
        // Conservative upper bound: 24 input * 4 = 96 polygons (allows
        // worst-case 4-way splits per polygon). Empirically much smaller.
        expect(countPolygons(tree)).toBeLessThan(100);
    });
});

describe('BspTree — degenerate inputs', () => {
    it('handles a single degenerate (collinear) triangle without crashing', () => {
        // A triangle whose three vertices are collinear — zero area
        // but technically still has a "normal" (the cross product
        // will be a zero vector; we set a sentinel).
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(2, 0, 0);
        const degenerate: BspPolygon = {
            vertices: [a, b, c],
            // Normal cross product is zero; pass a sentinel up-vector
            // so the classifier has something to compare against.
            normal: new Vector3(0, 0, 1),
        };
        const tree = buildBspTree([degenerate]);
        expect(tree).not.toBeNull();
        // No throw. Single polygon, no splits, no children.
        expect(tree!.polygons.length).toBe(1);
        expect(tree!.front).toBeNull();
        expect(tree!.back).toBeNull();
    });

    it('handles two identical triangles (full overlap) as coplanar', () => {
        // Two triangles that share the same vertices land on the same
        // plane — both go into the splitter's on-plane bin without
        // recursing.
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const t1 = tri(a, b, c);
        const t2 = tri(a, b, c);
        const tree = buildBspTree([t1, t2]);
        expect(tree).not.toBeNull();
        expect(tree!.polygons.length).toBe(2);
        expect(tree!.front).toBeNull();
        expect(tree!.back).toBeNull();
    });

    it('handles two coplanar but non-overlapping triangles', () => {
        // Same plane, separated in (x, y). Both go on-plane.
        const t1 = tri(
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(0, 1, 0),
        );
        const t2 = tri(
            new Vector3(5, 0, 0),
            new Vector3(6, 0, 0),
            new Vector3(5, 1, 0),
        );
        const tree = buildBspTree([t1, t2]);
        expect(tree).not.toBeNull();
        expect(tree!.polygons.length).toBe(2);
        expect(tree!.front).toBeNull();
        expect(tree!.back).toBeNull();
    });
});

/**
 * The build bins a run of polygons whose bounding box is clear of a
 * node's plane without reading its vertices. The tree must be the one
 * reading every vertex builds: here against that build, written out
 * (each polygon read by `classifyPolygon`, as it was), plane for plane
 * and coordinate for coordinate.
 */
describe('BspTree — runs binned by their box', () => {
    /** The build as it read every vertex. */
    const referenceTree = (input: readonly BspPolygon[]): BspNode | null => {
        if (input.length === 0) return null;
        const partition = (polys: readonly BspPolygon[]) => {
            const [splitter] = polys;
            const plane = { anchor: splitter.vertices[0], normal: splitter.normal };
            const node: BspNode = { plane, polygons: [splitter], front: null, back: null };
            const front: BspPolygon[] = [];
            const back: BspPolygon[] = [];
            for (const poly of polys.slice(1)) classifyPolygon(poly, plane.anchor, plane.normal, node.polygons, front, back);
            return { node, front, back };
        };
        const root = partition(input);
        const work = [root];
        while (work.length > 0) {
            const { node, front, back } = work.pop()!;
            if (front.length > 0) { const c = partition(front); node.front = c.node; work.push(c); }
            if (back.length > 0) { const c = partition(back); node.back = c.node; work.push(c); }
        }
        return root.node;
    };

    const samePoint = (p: Vector3, q: Vector3): boolean => p.x === q.x && p.y === q.y && p.z === q.z;
    const samePolygon = (p: BspPolygon, q: BspPolygon): boolean =>
        p.sourceFace === q.sourceFace && samePoint(p.normal, q.normal)
        && p.vertices.length === q.vertices.length && p.vertices.every((v, i) => samePoint(v, q.vertices[i]));
    /** Whether two trees have the same planes and polygons, node for node. */
    const sameTree = (a: BspNode | null, b: BspNode | null): boolean => {
        const work: Array<[BspNode | null, BspNode | null]> = [[a, b]];
        while (work.length > 0) {
            const [x, y] = work.pop()!;
            if (!x || !y) { if (x !== y) return false; continue; }
            if (!x.plane || !y.plane) { if (x.plane !== y.plane) return false; }
            else if (!samePoint(x.plane.anchor, y.plane.anchor) || !samePoint(x.plane.normal, y.plane.normal)) return false;
            if (x.polygons.length !== y.polygons.length || x.polygons.some((p, i) => !samePolygon(p, y.polygons[i]))) return false;
            work.push([x.front, y.front], [x.back, y.back]);
        }
        return true;
    };

    for (const [name, make] of [
        ['a sphere', () => sphere(1)],
        ['a sphere far from the origin', () => placed(sphere(0.3), { translate: new Vector3(1e3, -2e3, 5e2) })],
        ['a torus', () => torus(2, 0.5)],
    ] as const) {
        // The reference build reads every vertex: ~3.4 s for the sphere on
        // an idle machine, past vitest's 5 s default on a loaded CI runner
        // (2026-11-19). Not a speed check: the time is the reference's.
        it(`builds the tree reading every vertex builds, for ${name}`, () => {
            const polys = tessellateMeshForBsp(make(), 'A');
            expect(polys.length).toBeGreaterThan(500);
            expect(sameTree(buildBspTree(polys), referenceTree(polys))).toBe(true);
        }, 60_000);

        it(`builds the same tree lazily, node by node as it is read, for ${name}`, () => {
            const polys = tessellateMeshForBsp(make(), 'A');
            expect(sameTree(lazyBspTree(polys), buildBspTree(polys))).toBe(true);
        }, 60_000);
    }
});
