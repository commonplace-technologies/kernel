/**
 * The coplanar resolve groups
 * fragments by the plane band and tests overlap by exact signs.
 *
 * - Grouping. Fragments lie on one plane when each one's corners lie
 *   within ADR-133's band of the other's plane, the test the BSP made
 *   them `'on'` by. A quantized plane string put two copies of one face,
 *   1e-13 apart, in two groups when the offset fell either side of a
 *   rounding boundary: neither copy saw the other, and a union kept both.
 * - Overlap. Two triangles sharing an edge touch, they do not overlap.
 *   The separating-axis test read the shared edge through a normalized
 *   axis and a dot product rounded at the coordinates, with an absolute
 *   1e-12 slack: far from the origin the rounding passed the slack, and
 *   edge-adjacent fragments overlapped.
 *
 * Checked against a BigInt oracle of the same decisions.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { buildBspTree, type BspNode, type BspPolygon } from './BspTree';
import { PlaneProjection } from './CoplanarFragmentIndex';
import { resolveCoplanarOnFragments, type SidedOnVerdict } from './CoplanarResolve';
import { booleanChord } from './BooleanScale';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { tessellateMeshForBsp } from './TessellationGateway';
import { big, rng, sgn } from '../math/ExactOracle.testutil';
import '../half-edge/CurvedSurfaceBuilders';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

function poly(pts: Vector3[], normal: Vector3, faceId: string, meshId: string): BspPolygon {
    return { vertices: pts, normal, sourceFace: { meshId, faceId, sourceKind: 'planar' } };
}

function farTree(): BspNode {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: v(10, 10, 10), max: v(11, 11, 11) });
    return buildBspTree(tessellateMeshForBsp(mesh, 'X'))!;
}

/** Orient2d by BigInt in the kernel's convention (positive: `c` left of `a → b`). */
function oracleOrient2d(a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }): -1 | 0 | 1 {
    return sgn((big(b.x) - big(a.x)) * (big(c.y) - big(a.y)) - (big(b.y) - big(a.y)) * (big(c.x) - big(a.x)));
}

/**
 * Do two triangles' interiors meet, exactly? No edge of either has the
 * other wholly on its outer closed side (the separating-axis theorem in
 * the plane, every axis an edge normal).
 */
function oracleOverlap(t1: { x: number; y: number }[], t2: { x: number; y: number }[]): boolean {
    const separates = (t: typeof t1, o: typeof t1): boolean => {
        for (let i = 0; i < 3; i++) {
            const a = t[i], b = t[(i + 1) % 3], c = t[(i + 2) % 3];
            const s = oracleOrient2d(a, b, c);
            if (s === 0) return true;
            if (o.every((p) => s * oracleOrient2d(a, b, p) <= 0)) return true;
        }
        return false;
    };
    return !separates(t1, t2) && !separates(t2, t1);
}

describe('coplanar grouping by the plane band', () => {
    it('two copies of one face 2e-13 apart are one group, on either side of any rounding boundary', () => {
        const tree = farTree();
        const band = booleanChord();
        // Offsets straddling a multiple-of-half-a-band boundary, where a rounded offset splits.
        for (const z0 of [1.5 * band, 2.5 * band, 7.5 * band, 0.5]) {
            const za = z0 - 1e-13, zb = z0 + 1e-13;
            const sq = (z: number) => [v(0, 0, z), v(1, 0, z), v(1, 1, z), v(0, 1, z)];
            const aUp = poly(sq(za), v(0, 0, 1), 'A-coin', 'A');
            const bDown = poly(sq(zb).reverse(), v(0, 0, -1), 'B-coin', 'B');
            const on: SidedOnVerdict[] = [
                { side: 'A', verdict: { kind: 'on', polygon: aUp, onFront: true } },
                { side: 'B', verdict: { kind: 'on', polygon: bDown, onFront: false } },
            ];
            const kept = resolveCoplanarOnFragments(on, tree, tree, 'union');
            // The coincident rule: contributed once, from A.
            expect(kept.map((p) => p.sourceFace?.faceId), `z ≈ ${z0}`).toEqual(['A-coin']);
        }
    });

    it('a slightly tilted copy within the band joins the group; one past it does not', () => {
        const tree = farTree();
        const band = booleanChord();
        const base = [v(0, 0, 0.25), v(1, 0, 0.25), v(1, 1, 0.25), v(0, 1, 0.25)];
        const aUp = poly(base, v(0, 0, 1), 'A', 'A');
        for (const [lift, together] of [[0.4 * band, true], [3 * band, false]] as const) {
            const tilted = [v(0, 0, 0.25), v(1, 0, 0.25 + lift), v(1, 1, 0.25 + lift), v(0, 1, 0.25)].reverse();
            const n = new Vector3(-lift, 0, 1).normalize().negate();
            const bDown = poly(tilted, n, 'B', 'B');
            const kept = resolveCoplanarOnFragments([
                { side: 'A', verdict: { kind: 'on', polygon: aUp, onFront: true } },
                { side: 'B', verdict: { kind: 'on', polygon: bDown, onFront: false } },
            ], tree, tree, 'union');
            const ids = kept.map((p) => p.sourceFace?.faceId).sort();
            expect(ids, `lift ${lift}`).toEqual(together ? ['A'] : ['A', 'B']);
        }
    });
});

describe('coplanar overlap by exact signs', () => {
    it('edge-adjacent triangles far from the origin touch, they do not overlap', () => {
        const r = rng(5);
        for (let k = 0; k < 500; k++) {
            const X = 1e6 * (1 + r());
            // Two triangles sharing the oblique edge p → q, on either side of it.
            const p = { x: X + r(), y: -X + r() }, q = { x: X + 3 + r(), y: -X + 2 + r() };
            const left = { x: p.x - 1 - r(), y: q.y + 1 + r() }, right = { x: q.x + 1 + r(), y: p.y - 1 - r() };
            const t1 = [p, q, left], t2 = [q, p, right];
            const plane = new PlaneProjection('z');
            const P = (t: typeof t1) => poly(t.map((a) => v(a.x, a.y, 0)), v(0, 0, 1), 'f', 'm');
            expect(oracleOverlap(t1, t2)).toBe(false);
            expect(plane.overlap(P(t1), P(t2)), `case ${k} at ${X}`).toBe(false);
        }
    });

    it('agrees with the BigInt oracle wherever the oracle and the band agree', () => {
        const r = rng(9);
        const band = booleanChord();
        const plane = new PlaneProjection('z');
        let checked = 0;
        for (let k = 0; k < 3000; k++) {
            const X = k % 2 ? 0 : 1e5;
            const t1 = [0, 1, 2].map(() => ({ x: X + r() * 4, y: X + r() * 4 }));
            const t2 = [0, 1, 2].map(() => ({ x: X + r() * 4, y: X + r() * 4 }));
            const want = oracleOverlap(t1, t2);
            // Shrink and grow t2 about its centroid by the band: when both agree
            // with `want`, no overlap is within the band, and the test must answer `want`.
            const c = { x: (t2[0].x + t2[1].x + t2[2].x) / 3, y: (t2[0].y + t2[1].y + t2[2].y) / 3 };
            const scaled = (f: number) => t2.map((a) => ({ x: c.x + (a.x - c.x) * f, y: c.y + (a.y - c.y) * f }));
            const margin = 8 * band;
            if (oracleOverlap(t1, scaled(1 - margin)) !== want || oracleOverlap(t1, scaled(1 + margin)) !== want) continue;
            const P = (t: typeof t1) => poly(t.map((a) => v(a.x, a.y, 0)), v(0, 0, 1), 'f', 'm');
            expect(plane.overlap(P(t1), P(t2)), `case ${k}`).toBe(want);
            checked++;
        }
        expect(checked).toBeGreaterThan(2500);
    });
});
