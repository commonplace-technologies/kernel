/**
 * Unit coverage for the pure `(u, v)` trimmed-strip
 * triangulator (`RuledStripTrim.ts`).
 *
 * Every contract the gateway relies on is checkable here without a
 * kernel fixture, because the module is pure parameter-space geometry:
 *
 *  - **Exact cover** — the emitted triangles' total area equals the unit
 *    square minus the hole areas (no gaps, no double cover).
 *  - **Hole exclusion** — no triangle centroid lands inside a hole.
 *  - **Chord density** — no triangle spans more than one `u`-grid
 *    column, which is what preserves the untrimmed strip's chord-error
 *    budget (the surface is exactly linear in `v`).
 *  - **Crack-freeness** — no T-junctions: no vertex of the
 *    triangulation lies in the interior of another triangle's edge.
 */
import { describe, it, expect } from 'vitest';
import { TOLERANCES } from './KernelTolerances';
import {
    columnTaperOf,
    triangulateTrimmedUnitSquare,
    signedArea,
    type UvPoint,
    type UvTriangle,
} from './RuledStripTrim';
import {
    triangulateTrimmedByColumn,
    triangulateTrimmedByColumnFacing,
    triangulateTrimmedByColumnOrNull,
    triangulateTrimmedByCellOrNull,
    triangulateTrimmedStrip,
} from './RuledStripColumnTrim';

function grid(cells: number): number[] {
    const g: number[] = [];
    for (let i = 0; i <= cells; i++) g.push(i / cells);
    return g;
}

function totalArea(tris: readonly UvTriangle[]): number {
    let sum = 0;
    for (const t of tris) sum += Math.abs(signedArea([t.a, t.b, t.c]));
    return sum;
}

function centroid(t: UvTriangle): UvPoint {
    return [
        (t.a[0] + t.b[0] + t.c[0]) / 3,
        (t.a[1] + t.b[1] + t.c[1]) / 3,
    ];
}

function maxUExtent(tris: readonly UvTriangle[]): number {
    let max = 0;
    for (const t of tris) {
        const span =
            Math.max(t.a[0], t.b[0], t.c[0]) - Math.min(t.a[0], t.b[0], t.c[0]);
        if (span > max) max = span;
    }
    return max;
}

/** Rectangular hole ring, CCW in `(u, v)`. */
function rect(u0: number, v0: number, u1: number, v1: number): UvPoint[] {
    return [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
}

function inRect(
    p: UvPoint,
    u0: number, v0: number, u1: number, v1: number,
    margin = 1e-9,
): boolean {
    return (
        p[0] > u0 + margin && p[0] < u1 - margin &&
        p[1] > v0 + margin && p[1] < v1 - margin
    );
}

/**
 * Assert there are no T-junctions: for every triangle edge, no OTHER
 * vertex of the triangulation lies strictly in that edge's interior.
 * A T-junction is precisely how a per-cell clipping scheme cracks, so
 * this is the structural watertightness check for the trim.
 */
function expectNoTJunctions(tris: readonly UvTriangle[]): void {
    const EPS = 1e-10;
    const verts: UvPoint[] = [];
    const seen = new Set<string>();
    const key = (p: UvPoint) => `${p[0].toFixed(12)},${p[1].toFixed(12)}`;
    for (const t of tris) {
        for (const p of [t.a, t.b, t.c]) {
            const k = key(p);
            if (seen.has(k)) continue;
            seen.add(k);
            verts.push(p);
        }
    }
    const offenders: string[] = [];
    for (const t of tris) {
        const edges: [UvPoint, UvPoint][] = [[t.a, t.b], [t.b, t.c], [t.c, t.a]];
        for (const [p, q] of edges) {
            const dx = q[0] - p[0];
            const dy = q[1] - p[1];
            const len2 = dx * dx + dy * dy;
            if (len2 < EPS * EPS) continue;
            for (const w of verts) {
                if (key(w) === key(p) || key(w) === key(q)) continue;
                const s = ((w[0] - p[0]) * dx + (w[1] - p[1]) * dy) / len2;
                if (s <= EPS || s >= 1 - EPS) continue;
                const px = p[0] + s * dx;
                const py = p[1] + s * dy;
                const dist = Math.hypot(w[0] - px, w[1] - py);
                if (dist < 1e-11) {
                    offenders.push(
                        `vertex (${w[0]}, ${w[1]}) splits edge ` +
                        `(${p[0]}, ${p[1]})–(${q[0]}, ${q[1]})`,
                    );
                }
            }
        }
    }
    expect(offenders).toEqual([]);
}

describe('RuledStripTrim — triangulateTrimmedUnitSquare', () => {
    it('no holes: covers the unit square exactly, one column per triangle', () => {
        const g = grid(8);
        const tris = triangulateTrimmedUnitSquare([], g);
        expect(tris.length).toBeGreaterThan(0);
        expect(totalArea(tris)).toBeCloseTo(1, 12);
        expect(maxUExtent(tris)).toBeLessThanOrEqual(1 / 8 + 1e-12);
        expectNoTJunctions(tris);
    });

    it('central hole: area is square minus hole, hole interior excluded', () => {
        const g = grid(16);
        const hole = rect(0.4, 0.4, 0.6, 0.6);
        const tris = triangulateTrimmedUnitSquare([hole], g);
        expect(totalArea(tris)).toBeCloseTo(1 - 0.04, 10);
        for (const t of tris) {
            expect(inRect(centroid(t), 0.4, 0.4, 0.6, 0.6)).toBe(false);
        }
        expect(maxUExtent(tris)).toBeLessThanOrEqual(1 / 16 + 1e-12);
        expectNoTJunctions(tris);
    });

    it('hole off the grid lines still respects the column density', () => {
        const g = grid(16);
        // Deliberately irrational-ish bounds so no hole vertex lands on
        // a grid line — the clipper has to split every straddling
        // triangle.
        const hole = rect(0.3123, 0.2717, 0.7391, 0.6183);
        const tris = triangulateTrimmedUnitSquare([hole], g);
        expect(totalArea(tris)).toBeCloseTo(
            1 - (0.7391 - 0.3123) * (0.6183 - 0.2717), 10,
        );
        expect(maxUExtent(tris)).toBeLessThanOrEqual(1 / 16 + 1e-12);
        expectNoTJunctions(tris);
    });

    it('hole touching a rail (v = 1 exactly): slivers dropped, area exact', () => {
        const g = grid(12);
        const hole = rect(0.3, 0.5, 0.7, 1.0);
        const tris = triangulateTrimmedUnitSquare([hole], g);
        expect(totalArea(tris)).toBeCloseTo(1 - 0.4 * 0.5, 10);
        for (const t of tris) {
            expect(inRect(centroid(t), 0.3, 0.5, 0.7, 1.0)).toBe(false);
        }
        expect(maxUExtent(tris)).toBeLessThanOrEqual(1 / 12 + 1e-12);
        expectNoTJunctions(tris);
    });

    it('hole touching BOTH rails (v = 0 to v = 1): domain splits in two', () => {
        const g = grid(12);
        const hole = rect(0.4, 0.0, 0.6, 1.0);
        const tris = triangulateTrimmedUnitSquare([hole], g);
        expect(totalArea(tris)).toBeCloseTo(1 - 0.2, 10);
        for (const t of tris) {
            const c = centroid(t);
            expect(c[0] > 0.4 + 1e-9 && c[0] < 0.6 - 1e-9).toBe(false);
        }
        expectNoTJunctions(tris);
    });

    it('two disjoint holes: both excluded, area additive', () => {
        const g = grid(16);
        const h1 = rect(0.1, 0.2, 0.3, 0.5);
        const h2 = rect(0.6, 0.55, 0.85, 0.8);
        const tris = triangulateTrimmedUnitSquare([h1, h2], g);
        const expected = 1 - 0.2 * 0.3 - 0.25 * 0.25;
        expect(totalArea(tris)).toBeCloseTo(expected, 10);
        for (const t of tris) {
            const c = centroid(t);
            expect(inRect(c, 0.1, 0.2, 0.3, 0.5)).toBe(false);
            expect(inRect(c, 0.6, 0.55, 0.85, 0.8)).toBe(false);
        }
        expectNoTJunctions(tris);
    });

    it('two holes SHARING a v span (same sill and head) leave no '
        + 'T-junction on the rim', () => {
        // The stage-1.5 repair. `earcut` is free to run a triangle edge
        // along a line other input vertices sit on, and two windows
        // punched at the same sill/head heights put four ring corners on
        // each of two horizontal lines — so it routinely emits a
        // triangle spanning from one window's corner clean past the
        // next's. Stage 2 cannot rescue that: it cuts at grid abscissae,
        // and a ring corner does not sit on one. Before the repair this
        // configuration left exactly that T-junction ON the hole rim,
        // and the assembled operand opened there (7 null twins on a
        // two-window cylinder). Area was always exact — this is a
        // connectivity defect, not a coverage one.
        const g = grid(64);
        const h1 = rect(1 / 6, 0.375, 1 / 3, 0.625);
        const h2 = rect(0.5, 0.375, 2 / 3, 0.625);
        const tris = triangulateTrimmedUnitSquare([h1, h2], g);
        expect(totalArea(tris)).toBeCloseTo(1 - 2 * (1 / 6) * 0.25, 10);
        expectNoTJunctions(tris);
        expect(maxUExtent(tris)).toBeLessThanOrEqual(1 / 64 + 1e-12);
    });

    it('a configuration that never hits the collinearity hazard is passed '
        + 'through unchanged', () => {
        // The repair only fires for a ring vertex lying ON a coarse
        // triangle edge, so a single hole — and two holes at disjoint
        // `v` spans — produce byte-for-byte what they did before it.
        const g = grid(64);
        expect(triangulateTrimmedUnitSquare(
            [rect(1 / 3, 0.375, 2 / 3, 0.625)], g,
        ).length).toBe(596);
        expect(triangulateTrimmedUnitSquare(
            [rect(1 / 6, 0.375, 1 / 3, 0.625), rect(0.5, 0.20, 2 / 3, 0.30)], g,
        ).length).toBe(910);
    });

    it('a triangular (non-rectangular) hole is excluded exactly', () => {
        const g = grid(16);
        const hole: UvPoint[] = [[0.2, 0.2], [0.8, 0.3], [0.5, 0.8]];
        const tris = triangulateTrimmedUnitSquare([hole], g);
        expect(totalArea(tris)).toBeCloseTo(1 - Math.abs(signedArea(hole)), 10);
        expect(maxUExtent(tris)).toBeLessThanOrEqual(1 / 16 + 1e-12);
        expectNoTJunctions(tris);
    });

    it('degenerate rings (fewer than 3 distinct vertices, zero area) are ignored', () => {
        const g = grid(8);
        const twoPoint: UvPoint[] = [[0.2, 0.2], [0.5, 0.5]];
        const collapsed: UvPoint[] = [
            [0.3, 0.3], [0.3, 0.3], [0.3, 0.3 + 1e-15],
        ];
        const tris = triangulateTrimmedUnitSquare([twoPoint, collapsed], g);
        expect(totalArea(tris)).toBeCloseTo(1, 12);
        expectNoTJunctions(tris);
    });

    it('out-of-domain ring coordinates are clamped into the square', () => {
        const g = grid(8);
        // Inversion noise / a hole authored a hair past the rail.
        const hole = rect(0.4, -0.05, 0.6, 0.5);
        const tris = triangulateTrimmedUnitSquare([hole], g);
        // Clamped to v ∈ [0, 0.5] → area 0.2 · 0.5 = 0.1.
        expect(totalArea(tris)).toBeCloseTo(1 - 0.1, 10);
        expectNoTJunctions(tris);
    });

    it('triangle count stays linear in the column count (no 4-way blowup)', () => {
        const hole = rect(0.4, 0.4, 0.6, 0.6);
        const coarse = triangulateTrimmedUnitSquare([hole], grid(8));
        const fine = triangulateTrimmedUnitSquare([hole], grid(64));
        // 8× the columns must cost well under 8× + slack, never the
        // O(Δu⁻²) a recursive 4-way refinement would produce.
        expect(fine.length).toBeLessThan(coarse.length * 12);
        expect(fine.length).toBeLessThan(1500);
        expect(totalArea(fine)).toBeCloseTo(1 - 0.04, 10);
    });
});

// ─── Per-column triangulation ──────────────────────────

/** A circle ring of `n` samples — the shape of a developed-circle decal. */
function circle(cu: number, cv: number, r: number, n: number): UvPoint[] {
    const ring: UvPoint[] = [];
    for (let i = 0; i < n; i++) {
        const t = (2 * Math.PI * i) / n;
        ring.push([cu + r * Math.cos(t), cv + r * Math.sin(t)]);
    }
    return ring;
}

/** Triangles lying in column `k` of `g` (by centroid). */
function inColumn(tris: readonly UvTriangle[], g: readonly number[], k: number): UvTriangle[] {
    return tris.filter((t) => {
        const c = centroid(t)[0];
        return c > g[k] && c < g[k + 1];
    });
}

/** Directed-edge key set — for the two-sides-of-one-rim checks. */
function boundaryPoints(tris: readonly UvTriangle[]): Set<string> {
    const dirs = new Set<string>();
    const k = (p: UvPoint) => `${p[0]},${p[1]}`;
    for (const t of tris) {
        for (const [p, q] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]] as const) {
            // Normalize to CCW so a triangle's winding does not matter.
            const ccw = signedArea([t.a, t.b, t.c]) > 0;
            dirs.add(ccw ? `${k(p)}>${k(q)}` : `${k(q)}>${k(p)}`);
        }
    }
    const out = new Set<string>();
    for (const e of dirs) {
        const [a, b] = e.split('>');
        if (!dirs.has(`${b}>${a}`)) { out.add(a); out.add(b); }
    }
    return out;
}

function allPoints(tris: readonly UvTriangle[]): Set<string> {
    const s = new Set<string>();
    for (const t of tris) for (const p of [t.a, t.b, t.c]) s.add(`${p[0]},${p[1]}`);
    return s;
}

describe('RuledStripTrim — triangulateTrimmedByColumn', () => {
    it('no holes: exactly the untrimmed strip, two triangles per column', () => {
        const g = grid(8);
        const tris = triangulateTrimmedByColumnOrNull([], g)!;
        expect(tris).toHaveLength(16);
        expect(totalArea(tris)).toBeCloseTo(1, 12);
        expect(tris[0]).toEqual({ a: [0, 0], b: [1 / 8, 0], c: [1 / 8, 1] });
        expect(tris[1]).toEqual({ a: [0, 0], b: [1 / 8, 1], c: [0, 1] });
    });

    it('central hole: exact cover, hole excluded, one column per triangle, crack-free', () => {
        const g = grid(16);
        const tris = triangulateTrimmedByColumnOrNull([rect(0.4, 0.4, 0.6, 0.6)], g)!;
        expect(tris).not.toBeNull();
        expect(totalArea(tris)).toBeCloseTo(1 - 0.04, 12);
        for (const t of tris) expect(inRect(centroid(t), 0.4, 0.4, 0.6, 0.6)).toBe(false);
        expect(maxUExtent(tris)).toBeLessThanOrEqual(1 / 16 + 1e-12);
        expectNoTJunctions(tris);
    });

    it('columns clear of every ring stay the untrimmed quad', () => {
        const g = grid(64);
        const hole = circle(0.3, 0.5, 0.05, 96);
        const tris = triangulateTrimmedByColumnOrNull([hole], g)!;
        let clear = 0;
        for (let k = 0; k < 64; k++) {
            if (g[k + 1] < 0.25 || g[k] > 0.35) {
                expect(inColumn(tris, g, k)).toHaveLength(2);
                clear++;
            }
        }
        expect(clear).toBeGreaterThan(55);
        expect(totalArea(tris)).toBeCloseTo(1 - Math.abs(signedArea(hole)), 12);
        expectNoTJunctions(tris);
        // The clip-based path fans the ring out to the square's corners
        // and clips every fan triangle into every column it crosses.
        const clipped = triangulateTrimmedUnitSquare([hole], g);
        expect(tris.length * 5).toBeLessThan(clipped.length);
    });

    it('a wall and the disc in its hole split the rim at bitwise-identical points', () => {
        // The ADR-026 4c-4 rim contract: host and host-patch are handed
        // the SAME ring numbers (one as a hole, one as the outer ring);
        // every rim point either side emits is a point the other emits.
        const g = grid(64);
        const ring = circle(0.3, 0.5, 0.07, 80);
        const wall = triangulateTrimmedByColumnOrNull([ring], g)!;
        const disc = triangulateTrimmedByColumnOrNull([], g, ring.slice().reverse())!;
        expect(totalArea(wall) + totalArea(disc)).toBeCloseTo(1, 12);
        const wallPts = allPoints(wall);
        const discRim = boundaryPoints(disc);
        expect(discRim.size).toBeGreaterThan(80);
        for (const p of discRim) expect(wallPts.has(p)).toBe(true);
        // …and together they are one crack-free tiling of the square.
        expectNoTJunctions([...wall, ...disc]);
        expect(maxUExtent(disc)).toBeLessThanOrEqual(1 / 64 + 1e-12);
    });

    it('a nested ring (a decal on a decal) trims the disc and is shared again', () => {
        const g = grid(32);
        const outer = circle(0.5, 0.5, 0.2, 64);
        const inner = circle(0.52, 0.48, 0.08, 48);
        const annulus = triangulateTrimmedByColumnOrNull([inner], g, outer)!;
        const core = triangulateTrimmedByColumnOrNull([], g, inner)!;
        const expected = Math.abs(signedArea(outer)) - Math.abs(signedArea(inner));
        expect(totalArea(annulus)).toBeCloseTo(expected, 12);
        const annulusPts = allPoints(annulus);
        for (const p of boundaryPoints(core)) expect(annulusPts.has(p)).toBe(true);
        expectNoTJunctions([...annulus, ...core]);
    });

    it('two windows at the same sill and head height stay crack-free', () => {
        const g = grid(64);
        const tris = triangulateTrimmedByColumnOrNull(
            [rect(1 / 6, 0.375, 1 / 3, 0.625), rect(0.5, 0.375, 2 / 3, 0.625)], g,
        )!;
        expect(totalArea(tris)).toBeCloseTo(1 - 2 * (1 / 6) * 0.25, 12);
        expect(maxUExtent(tris)).toBeLessThanOrEqual(1 / 64 + 1e-12);
        expectNoTJunctions(tris);
    });

    it('a ring vertex and a ring edge lying exactly on grid lines', () => {
        // 0.25 and 0.5 are grid abscissae of grid(8): the window's jambs
        // run straight along two column boundaries.
        const g = grid(8);
        const tris = triangulateTrimmedByColumnOrNull([rect(0.25, 0.3, 0.5, 0.6)], g)!;
        expect(totalArea(tris)).toBeCloseTo(1 - 0.25 * 0.3, 12);
        for (const t of tris) expect(inRect(centroid(t), 0.25, 0.3, 0.5, 0.6)).toBe(false);
        expectNoTJunctions(tris);
        // A diamond whose left and right corners sit on grid lines.
        const diamond: UvPoint[] = [[0.25, 0.5], [0.3125, 0.3], [0.375, 0.5], [0.3125, 0.7]];
        const d = triangulateTrimmedByColumnOrNull([diamond], g)!;
        expect(totalArea(d)).toBeCloseTo(1 - Math.abs(signedArea(diamond)), 12);
        expectNoTJunctions(d);
    });

    it('a hole clamped onto a rail opens the column to that rail', () => {
        const g = grid(8);
        const tris = triangulateTrimmedByColumnOrNull([rect(0.4, -0.05, 0.6, 0.5)], g)!;
        expect(totalArea(tris)).toBeCloseTo(1 - 0.1, 12);
        for (const t of tris) expect(inRect(centroid(t), 0.4, 0, 0.6, 0.5)).toBe(false);
        expectNoTJunctions(tris);
    });

    it('a triangular hole is excluded exactly', () => {
        const g = grid(16);
        const hole: UvPoint[] = [[0.2, 0.2], [0.8, 0.3], [0.5, 0.8]];
        const tris = triangulateTrimmedByColumnOrNull([hole], g)!;
        expect(totalArea(tris)).toBeCloseTo(1 - Math.abs(signedArea(hole)), 12);
        expect(maxUExtent(tris)).toBeLessThanOrEqual(1 / 16 + 1e-12);
        expectNoTJunctions(tris);
    });

    it('cost grows with the columns plus the ring, never their product', () => {
        const hole = circle(0.5, 0.5, 0.3, 128);
        const coarse = triangulateTrimmedByColumnOrNull([hole], grid(8))!;
        const fine = triangulateTrimmedByColumnOrNull([hole], grid(64))!;
        // A clear column is 2 triangles; a ring column pays for its share
        // of the ring's samples and crossings, each a handful of triangles.
        expect(fine.length).toBeLessThan(2 * 64 + 6 * (128 + 2 * 64));
        expect(coarse.length).toBeLessThan(2 * 8 + 6 * (128 + 2 * 8));
        expect(totalArea(fine)).toBeCloseTo(1 - Math.abs(signedArea(hole)), 12);
    });

    it('falls back to the clip-based path rather than failing', () => {
        // Two holes overlapping is invalid input (validator rule 8e keeps
        // it out of the kernel); the column tracer cannot tile it, and the
        // wrapper answers with the clip-based triangulation instead.
        const g = grid(8);
        const holes = [rect(0.2, 0.2, 0.5, 0.5), rect(0.4, 0.4, 0.7, 0.7)];
        expect(triangulateTrimmedByColumnOrNull(holes, g)).toBeNull();
        expect(triangulateTrimmedByColumn(holes, g))
            .toEqual(triangulateTrimmedUnitSquare(holes, g));
    });

    it('an outer ring that runs back up part of the seam line still traces by column', () => {
        // Fuzz hunt bucket 1802f0a2c3: a cone wall's rail rim began with samples
        // projected onto `u = 0`, so the ring came down the seam ruling
        // to (0, 0) and went back up it before leaving along the rail.
        // The up-going pieces faced out of the domain; the tracer gave up
        // and the clip fallback cut a fan of ~4,000 apex triangles at
        // every one of 4,096 columns (6.2 million triangles).
        const g = grid(64);
        const outer: UvPoint[] = [
            [0, 0], [0, 0.03], [0, 0.05], [0.5, 0.02], [1, 0], [1, 1], [0, 1],
        ];
        const tris = triangulateTrimmedByColumnOrNull([], g, outer)!;
        expect(tris).not.toBeNull();
        expect(totalArea(tris)).toBeCloseTo(Math.abs(signedArea(outer)), 12);
        expect(maxUExtent(tris)).toBeLessThanOrEqual(1 / 64 + 1e-12);
        expect(tris.length).toBeLessThan(4 * 64);
    });
});

describe('RuledStripTrim — triangulateTrimmedByColumnFacing (ADR-026 §G slice 4)', () => {
    // A column's flat facet on a cone is a trapezoid: the facet point at
    // `(u, v)` sits at `x = (u − u0)·(1 + (λ − 1)·v)` across it.
    const facet = (lambda: number, u0 = 0) => (p: UvPoint): [number, number] =>
        [(p[0] - u0) * (1 + (lambda - 1) * p[1]), p[1]];
    const area = (a: readonly [number, number], b: readonly [number, number], c: readonly [number, number]) =>
        (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);

    it('a corner that is convex in (u, v) and reflex on the facet is triangulated as the facet sees it', () => {
        // One column. `c` sits just left of the line `a → b` in (u, v) and
        // just RIGHT of it on the facet (a notch corner beside the next
        // chord vertex up its jamb, on a frustum whose top is 0.6 of its
        // base): the (u, v) ear `a, b, c` is clockwise in space.
        const a: UvPoint = [0, 0], p: UvPoint = [1, 0], b: UvPoint = [1, 0.54], c: UvPoint = [0.915, 0.5];
        const f = facet(0.6);
        expect(area(a, b, c)).toBeGreaterThan(0);
        expect(area(f(a), f(b), f(c))).toBeLessThan(0);
        const ring = [a, p, b, c];
        const facing = triangulateTrimmedByColumnFacing([], [0, 1], ring, () => 0.6);
        expect(facing.length).toBe(2);
        let signed = 0;
        for (const t of facing) {
            expect(area(f(t.a), f(t.b), f(t.c))).toBeGreaterThan(0);
            signed += area(t.a, t.b, t.c);
        }
        // Neither triangle is the inverted ear, and the two still tile the region.
        const isEar = (t: { a: UvPoint; b: UvPoint; c: UvPoint }) =>
            [t.a, t.b, t.c].every((q) => q === a || q === b || q === c);
        expect(facing.some(isEar)).toBe(false);
        expect(signed).toBeCloseTo(area(a, p, b) + area(a, b, c), 12);
    });

    it('every triangle of a trimmed tapered strip faces front, and the tiling still covers the region', () => {
        const uGrid = Array.from({ length: 9 }, (_, i) => i / 8);
        const hole: UvPoint[] = [[0.31, 0.2], [0.31, 0.8], [0.52, 0.86], [0.69, 0.3]];
        const lambda = 0.55;
        const tris = triangulateTrimmedByColumnFacing([hole], uGrid, undefined, () => lambda);
        expect(tris.length).toBeGreaterThan(16);
        let signed = 0;
        for (const t of tris) {
            const k = Math.min(7, Math.floor(Math.min(t.a[0], t.b[0], t.c[0]) * 8 + 1e-9));
            const f = facet(lambda, uGrid[k]);
            expect(area(f(t.a), f(t.b), f(t.c))).toBeGreaterThan(0);
            signed += area(t.a, t.b, t.c) / 2;
        }
        const holeArea = Math.abs(hole.reduce((s, p, i) => {
            const q = hole[(i + 1) % hole.length];
            return s + p[0] * q[1] - q[0] * p[1];
        }, 0)) / 2;
        expect(signed).toBeCloseTo(1 - holeArea, 9);
    });

    it('taper 1 (a cylinder) is the (u, v) triangulation, counter-clockwise', () => {
        const uGrid = Array.from({ length: 5 }, (_, i) => i / 4);
        const hole: UvPoint[] = [[0.3, 0.3], [0.3, 0.7], [0.6, 0.7], [0.6, 0.3]];
        const plain = triangulateTrimmedByColumn([hole], uGrid);
        const facing = triangulateTrimmedByColumnFacing([hole], uGrid, undefined, () => 1);
        expect(facing.length).toBe(plain.length);
        for (const t of facing) expect(area(t.a, t.b, t.c)).toBeGreaterThan(0);
    });
});

describe('RuledStripTrim — columnTaperOf / triangulateTrimmedStrip', () => {
    /** A strip whose `v = 0` rail has chords of length `bottom[k]` and
     * whose `v = 1` rail has chords `top[k]`, laid along x. */
    const strip = (bottom: number[], top: number[]) => {
        const xs = (chords: number[]) => chords.reduce<number[]>((acc, c) => [...acc, acc[acc.length - 1] + c], [0]);
        const a = xs(bottom);
        const b = xs(top);
        return (i: number, isTop: boolean) => ({ x: isTop ? b[i] : a[i], y: isTop ? 1 : 0, z: 0 });
    };

    it('no column tapers → null (the caller keeps the plain triangulation)', () => {
        expect(columnTaperOf(3, strip([1, 2, 3], [1, 2, 3]))).toBeNull();
    });

    it('a ratio within railSurfaceParam of 1 is no taper; one outside it is', () => {
        const within = 1 + TOLERANCES.railSurfaceParam / 2;
        const outside = 1 + TOLERANCES.railSurfaceParam * 4;
        expect(columnTaperOf(2, strip([1, 1], [within, 1 / within]))).toBeNull();
        const taper = columnTaperOf(2, strip([1, 1], [outside, 1]));
        expect(taper).not.toBeNull();
        expect(taper!(0)).toBeCloseTo(outside, 15);
        // The untapered column of a tapered strip reads exactly 1.
        expect(taper!(1)).toBe(1);
    });

    it('reads top chord over bottom chord per column', () => {
        const taper = columnTaperOf(3, strip([2, 2, 4], [1.2, 3, 4]))!;
        expect(taper(0)).toBeCloseTo(0.6, 15);
        expect(taper(1)).toBeCloseTo(1.5, 15);
        expect(taper(2)).toBe(1);
    });

    it('a collapsed chord (a cone apex, either rail) reads 1', () => {
        expect(columnTaperOf(2, strip([1, 1], [0, 0]))).toBeNull();
        expect(columnTaperOf(2, strip([0, 0], [1, 1]))).toBeNull();
    });

    const uGrid = Array.from({ length: 9 }, (_, i) => i / 8);
    const hole: UvPoint[] = [[0.31, 0.2], [0.31, 0.8], [0.52, 0.86], [0.69, 0.3]];

    it('without a taper it IS triangulateTrimmedByColumn', () => {
        const plain = triangulateTrimmedByColumn([hole], uGrid);
        expect(triangulateTrimmedStrip([hole], uGrid)).toEqual(plain);
        expect(triangulateTrimmedStrip([hole], uGrid, undefined, null)).toEqual(plain);
    });

    it('with a taper it is triangulateTrimmedByColumnFacing', () => {
        const taper = () => 0.55;
        expect(triangulateTrimmedStrip([hole], uGrid, undefined, taper))
            .toEqual(triangulateTrimmedByColumnFacing([hole], uGrid, undefined, taper));
    });
});

describe('RuledStripTrim — triangulateTrimmedByCellOrNull (a wall that does not unroll)', () => {
    /** Is every triangle inside one cell of `ug × vg`? */
    function oneCellEach(tris: readonly UvTriangle[], ug: readonly number[], vg: readonly number[]): boolean {
        const cellOf = (g: readonly number[], x: number) => {
            for (let k = 0; k + 1 < g.length; k++) if (x <= g[k + 1]) return k;
            return g.length - 2;
        };
        return tris.every((t) => {
            const us = [t.a[0], t.b[0], t.c[0]];
            const vs = [t.a[1], t.b[1], t.c[1]];
            const [cu, cv] = centroid(t);
            const k = cellOf(ug, cu);
            const r = cellOf(vg, cv);
            return Math.min(...us) >= ug[k] - 1e-12 && Math.max(...us) <= ug[k + 1] + 1e-12
                && Math.min(...vs) >= vg[r] - 1e-12 && Math.max(...vs) <= vg[r + 1] + 1e-12;
        });
    }
    /** The dense outer ring the compose converter hands a trimmed grid. */
    function denseOuter(n: number): UvPoint[] {
        const g = (k: number) => k / n;
        const out: UvPoint[] = [];
        for (let i = 0; i < n; i++) out.push([g(i), 0]);
        for (let j = 0; j < n; j++) out.push([1, g(j)]);
        for (let i = n; i > 0; i--) out.push([g(i), 1]);
        for (let j = n; j > 0; j--) out.push([0, g(j)]);
        return out;
    }

    it('no holes: the untrimmed grid, two triangles per cell, in the grid\'s own diagonal', () => {
        const g = grid(6);
        const tris = triangulateTrimmedByCellOrNull([], g, g)!;
        expect(tris).toHaveLength(2 * 36);
        expect(totalArea(tris)).toBeCloseTo(1, 12);
        expect(tris[0]).toEqual({ a: [0, 0], b: [1 / 6, 0], c: [1 / 6, 1 / 6] });
        expect(tris[1]).toEqual({ a: [0, 0], b: [1 / 6, 1 / 6], c: [0, 1 / 6] });
        for (const t of tris) expect(signedArea([t.a, t.b, t.c])).toBeGreaterThan(0);
    });

    it('a disc hole in the dense ring: exact cover, hole excluded, one cell per triangle, counter-clockwise, crack-free', () => {
        const g = grid(12);
        const hole = circle(0.43, 0.56, 0.21, 72);
        const tris = triangulateTrimmedByCellOrNull([hole], g, g, denseOuter(12))!;
        expect(tris).not.toBeNull();
        expect(totalArea(tris)).toBeCloseTo(1 - Math.abs(signedArea(hole)), 12);
        for (const t of tris) {
            const [cu, cv] = centroid(t);
            expect(Math.hypot(cu - 0.43, cv - 0.56)).toBeGreaterThan(0.2);
            expect(signedArea([t.a, t.b, t.c])).toBeGreaterThan(0);
        }
        expect(oneCellEach(tris, g, g)).toBe(true);
        expectNoTJunctions(tris);
    });

    it('a wall and the disc in its hole split the rim at the same points, in cells', () => {
        const g = grid(10);
        const rows = [0, 0.3, 0.6, 1];
        const ring = circle(0.5, 0.45, 0.27, 64);
        const wall = triangulateTrimmedByCellOrNull([ring], g, rows, denseOuter(10))!;
        const disc = triangulateTrimmedByCellOrNull([], g, rows, ring.slice().reverse())!;
        expect(totalArea(wall) + totalArea(disc)).toBeCloseTo(1, 12);
        const wallPts = allPoints(wall);
        const discRim = boundaryPoints(disc);
        expect(discRim.size).toBeGreaterThan(64);
        for (const p of discRim) expect(wallPts.has(p)).toBe(true);
        expectNoTJunctions([...wall, ...disc]);
        expect(oneCellEach(wall, g, rows)).toBe(true);
        expect(oneCellEach(disc, g, rows)).toBe(true);
    });

    it('a rectangular window whose sides lie on grid lines and a ring touching a node tile cleanly', () => {
        const g = grid(8);
        const win = rect(0.25, 0.375, 0.625, 0.75);
        const touch = circle(0.75, 0.25, 0.125, 40); // passes through (0.75, 0.125)… and near nodes
        const tris = triangulateTrimmedByCellOrNull([win, touch], g, g)!;
        expect(tris).not.toBeNull();
        expect(totalArea(tris)).toBeCloseTo(1 - 0.375 * 0.375 - Math.abs(signedArea(touch)), 12);
        expect(oneCellEach(tris, g, g)).toBe(true);
        expectNoTJunctions(tris);
    });

    it('two rows (0 and 1) are the column triangulation; triangulateTrimmedStrip takes cells only with more', () => {
        const g = grid(16);
        const hole = circle(0.3, 0.5, 0.15, 48);
        const columns = triangulateTrimmedByColumn([hole], g);
        expect(triangulateTrimmedStrip([hole], g, undefined, null, [0, 1])).toEqual(columns);
        expect(triangulateTrimmedStrip([hole], g, undefined, null, null)).toEqual(columns);
        const cells = triangulateTrimmedStrip([hole], g, undefined, null, g);
        expect(oneCellEach(cells, g, g)).toBe(true);
        expect(totalArea(cells)).toBeCloseTo(totalArea(columns), 12);
    });

    it('under a taper every triangle faces the front of its cell\'s facet', () => {
        const g = grid(8);
        const hole = circle(0.5, 0.5, 0.3, 60);
        const lambda = 0.35;
        const tris = triangulateTrimmedByCellOrNull([hole], g, g, undefined, () => lambda)!;
        expect(tris).not.toBeNull();
        // The column's facet: x = (u − u0)·(1 + (λ − 1)·v).
        const facet = (p: UvPoint, u0: number): UvPoint => [(p[0] - u0) * (1 + (lambda - 1) * p[1]), p[1]];
        for (const t of tris) {
            const k = Math.min(7, Math.floor(centroid(t)[0] * 8));
            const u0 = g[k];
            expect(signedArea([facet(t.a, u0), facet(t.b, u0), facet(t.c, u0)])).toBeGreaterThan(0);
        }
        expect(Math.abs(tris.reduce((a, t) => a + signedArea([t.a, t.b, t.c]), 0) - (1 - Math.abs(signedArea(hole))))).toBeLessThan(1e-9);
    });
});
