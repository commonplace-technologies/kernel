/**
 * ADR-108 K4 — the §G re-fit keeps curved walls curved where ADR-106
 * Phase 3 left them faceted:
 *
 * - two walls whose rulings are parallel (two cylinders extruded the same
 *   way) share a straight ruling, which the re-fit now follows
 *   (`curved-neighbor-with-parallel-rulings` is gone);
 * - three curved walls meeting at one point (three cylinders on crossing
 *   axes) put that point where all three meet (`curved-neighbor-at-cut`
 *   now means only a curved neighbor whose surface is not carried).
 *
 * Ground truth is the fixtures' own implicit equations (`offWall`: the
 * distance from the analytic cylinder) and closed-form volumes, never the
 * solver that placed the points. Three frames each.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from '../half-edge/MeshValidator';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { meshIntersection, meshUnion, type BooleanResult } from './MeshBoolean';
import type { TrimmedRailRefitReport } from './TrimmedRailRefit';
import { emptyRefitReport } from './RefitReportStart';
import { monogonHost, type RefitHost } from './TrimmedRailRefit.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const T = 300_000;

interface Frame { name: string; k: number; origin: Vector3; tilt: number }
const FRAMES: Frame[] = [
    { name: 'axis-aligned', k: 1, origin: new Vector3(), tilt: 0 },
    { name: 'rotated, off-origin', k: 1, origin: new Vector3(40, -25, 12), tilt: 0.7 },
    { name: 'building scale, rotated, off-origin', k: 25, origin: new Vector3(300, -200, 40), tilt: 1.9 },
];
const SPIN = new Vector3(1, 2, 3).normalize();
const D = (f: Frame, x: number, y: number, z: number) => new Vector3(x, y, z).applyAxisAngle(SPIN, f.tilt);
const P = (f: Frame, x: number, y: number, z: number) => D(f, x, y, z).multiplyScalar(f.k).add(f.origin);

function run(
    op: (a: HalfEdgeMesh, b: HalfEdgeMesh, o: object) => BooleanResult, a: HalfEdgeMesh, b: HalfEdgeMesh,
): { mesh: HalfEdgeMesh; report: TrimmedRailRefitReport } {
    const report = emptyRefitReport();
    const r = op(a, b, { refitCurvedFaces: true, refitReport: report });
    if (!r.ok) throw new Error(`Boolean failed: ${r.reason}`);
    return { mesh: r.mesh, report };
}

const kinds = (mesh: HalfEdgeMesh): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const f of mesh.faces.values()) out[f.surface.kind] = (out[f.surface.kind] ?? 0) + 1;
    return out;
};

/** Edges (one half each) between two different curved faces (a wall's own seam ruling is not one). */
function curvedCurvedEdges(mesh: HalfEdgeMesh) {
    const out = [];
    for (const h of mesh.halfEdges.values()) {
        if (!h.twin || h.id > h.twin.id || h.face === h.twin.face) continue;
        const a = h.face?.surface.kind, b = h.twin.face?.surface.kind;
        if (a === 'trimmed-rail' && b === 'trimmed-rail') out.push(h);
    }
    return out;
}

/** The area of the lens two circles (radii `a`, `b`, centers `d` apart) share. */
function lensArea(a: number, b: number, d: number): number {
    const x = (d * d + a * a - b * b) / (2 * d * a);
    const y = (d * d + b * b - a * a) / (2 * d * b);
    return a * a * Math.acos(x) + b * b * Math.acos(y)
        - 0.5 * Math.sqrt((-d + a + b) * (d + a - b) * (d - a + b) * (d + a + b));
}

describe.each(FRAMES)('ADR-108 K4 — two walls with parallel rulings keep both walls curved — $name', (f) => {
    // R 5 × H 8, and R 3 × H 8 beside it, 5.5 off its axis and 2 up.
    const a = (): RefitHost => monogonHost('a', { radius: 5 * f.k, height: 8 * f.k, center: P(f, 0, 0, 0), axis: D(f, 0, 0, 1) });
    const b = (): RefitHost => monogonHost('b', { radius: 3 * f.k, height: 8 * f.k, center: P(f, 5.5, 0, 2), axis: D(f, 0, 0, 1) });
    const scale = 16 * f.k + f.origin.length();
    const exact = 1e-9 * scale;

    it('union: two caps each, both walls one face, two shared rulings; nothing faceted', () => {
        const A = a(), B = b();
        const { mesh, report } = run(meshUnion, A.mesh, B.mesh);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(report.bailed).toEqual([]);
        expect(report.stillFacetedCount).toBe(0);
        expect(report.curvedFacetCount).toBeGreaterThan(20);
        expect(mesh.faces.size).toBe(6);
        expect(kinds(mesh)).toEqual({ planar: 4, 'trimmed-rail': 2 });
        // The walls meet along two straight rulings, on both cylinders.
        const shared = curvedCurvedEdges(mesh);
        expect(shared).toHaveLength(2);
        for (const h of shared) {
            expect(h.curve.type).toBe('line');
            for (const p of tessellateHalfEdge(h, 1e-4 * scale, mesh)) {
                expect(Math.abs(A.offWall(p))).toBeLessThan(exact);
                expect(Math.abs(B.offWall(p))).toBeLessThan(exact);
            }
            // Parallel to the axes, and as long as the overlap (z 2..8).
            const origin = h.twin!.vertex.position, end = h.vertex.position;
            const run = end.clone().sub(origin);
            expect(Math.abs(Math.abs(run.dot(D(f, 0, 0, 1))) - 6 * f.k)).toBeLessThan(exact);
        }
        // Every vertex of each wall is on that wall.
        for (const face of mesh.faces.values()) {
            if (face.surface.kind !== 'trimmed-rail') continue;
            const worst = (h: RefitHost) => mesh.getFaceVertices(face).reduce((w, v) => Math.max(w, Math.abs(h.offWall(v.position))), 0);
            expect(Math.min(worst(A), worst(B))).toBeLessThan(exact);
        }
        // The volume: two cylinders less the lens prism they share.
        const k3 = f.k ** 3;
        const truth = (Math.PI * 25 * 8 + Math.PI * 9 * 8 - lensArea(5, 3, 5.5) * 6) * k3;
        expect(Math.abs(computeSignedVolume(mesh) - truth) / truth).toBeLessThan(2e-3);
    }, T);

    it('intersect: the lens prism; its two walls meet along the same rulings', () => {
        const A = a(), B = b();
        const { mesh, report } = run(meshIntersection, A.mesh, B.mesh);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(report.bailed).toEqual([]);
        expect(report.stillFacetedCount).toBe(0);
        expect(kinds(mesh)).toEqual({ planar: 2, 'trimmed-rail': 2 });
        expect(curvedCurvedEdges(mesh)).toHaveLength(2);
        const truth = lensArea(5, 3, 5.5) * 6 * f.k ** 3;
        expect(Math.abs(computeSignedVolume(mesh) - truth) / truth).toBeLessThan(5e-3);
    }, T);
});

/** Radii 5, 4.5 and 4 on the z, x and y axes, each 20 long, through the origin. */
function threeCylinders(f: Frame) {
    return {
        Z: monogonHost('z', { radius: 5 * f.k, height: 20 * f.k, center: P(f, 0, 0, -10), axis: D(f, 0, 0, 1) }),
        X: monogonHost('x', { radius: 4.5 * f.k, height: 20 * f.k, center: P(f, -10, 0, 0), axis: D(f, 1, 0, 0) }),
        Y: monogonHost('y', { radius: 4 * f.k, height: 20 * f.k, center: P(f, 0, -10, 0), axis: D(f, 0, 1, 0) }),
    };
}

/** Simpson's rule over `[0, π/2]` in `θ`, `n` even. */
function simpsonQuarter(g: (theta: number) => number, n = 4000): number {
    const h = Math.PI / 2 / n;
    let sum = g(0) + g(Math.PI / 2);
    for (let i = 1; i < n; i++) sum += (i % 2 ? 4 : 2) * g(i * h);
    return (sum * h) / 3;
}

/**
 * The volume of the union of the three cylinders, by inclusion and
 * exclusion with each term integrated here (no mesh, no solver): two
 * perpendicular cylinders of radii `a ≥ b` share `8 ∫₀ᵇ √(a²−z²)√(b²−z²) dz`,
 * and the three share `∫ A(z) dz`, `A` the area of the rectangle
 * `|x| ≤ √(16−z²)`, `|y| ≤ √(20.25−z²)` inside the disc of radius 5. Each
 * cylinder is 20 long, past every overlap. Unit frame.
 */
function threeCylinderUnionVolume(): number {
    const pair = (a: number, b: number) => 8 * simpsonQuarter((th) => {
        const z = b * Math.sin(th);
        return Math.sqrt(a * a - z * z) * Math.sqrt(b * b - z * z) * b * Math.cos(th);
    });
    const R = 5;
    const F = (x: number) => 0.5 * (x * Math.sqrt(R * R - x * x) + R * R * Math.asin(x / R));
    const triple = 2 * simpsonQuarter((th) => {
        const z = 4 * Math.sin(th);
        const X = Math.sqrt(Math.max(0, 16 - z * z)), Y = Math.sqrt(20.25 - z * z);
        const xs = Math.sqrt(R * R - Y * Y);
        const area = 4 * (Y * Math.min(X, xs) + (X > xs ? F(X) - F(xs) : 0));
        return area * 4 * Math.cos(th);
    });
    const single = (r: number) => Math.PI * r * r * 20;
    return single(5) + single(4.5) + single(4) - pair(5, 4.5) - pair(5, 4) - pair(4.5, 4) + triple;
}

// The building-scale frame came back faceted until 2026-10-14 (a sample of
// the first union's shared curve lay past the triple point the second cut
// put beside it): the limitations list, "Three crossing cylinders
// at building scale".
describe.each(FRAMES)('ADR-108 K4 — three crossing cylinders meet at points on all three walls — $name', (f) => {
    // Unequal radii: no two walls touch. A point on all three has
    // x² = 10.375, y² = 14.625, z² = 5.625 (eight of them).
    const scale = 40 * f.k + f.origin.length();
    const exact = 1e-9 * scale;

    it('union: every wall comes back curved; the eight triple points are on all three walls', () => {
        const { Z, X, Y } = threeCylinders(f);
        const first = run(meshUnion, Z.mesh, X.mesh);
        expect(first.report.bailed).toEqual([]);
        const { mesh, report } = run(meshUnion, first.mesh, Y.mesh);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(report.bailed).toEqual([]);
        expect(report.stillFacetedCount).toBe(0);
        // Six caps, and each wall in two pieces (its two ends).
        expect(kinds(mesh)).toEqual({ planar: 6, 'trimmed-rail': 6 });
        let triple = 0;
        for (const v of mesh.vertices.values()) {
            const on = [Z, X, Y].filter((h) => Math.abs(h.offWall(v.position)) < exact).length;
            if (on === 3) triple++;
        }
        expect(triple).toBe(8);
        // Every edge between two walls is the curve they share, on both.
        const shared = curvedCurvedEdges(mesh);
        expect(shared.length).toBeGreaterThanOrEqual(12);
        for (const h of shared) {
            expect(h.curve.type).toBe('surface-intersection');
            for (const p of tessellateHalfEdge(h, 1e-4 * scale, mesh)) {
                const on = [Z, X, Y].filter((w) => Math.abs(w.offWall(p)) < exact).length;
                expect(on).toBeGreaterThanOrEqual(2);
            }
        }
        // The volume, against the quadrature above: the walls' chords are
        // all the re-fitted solid loses.
        const truth = threeCylinderUnionVolume() * f.k ** 3;
        expect(Math.abs(computeSignedVolume(mesh) - truth) / truth).toBeLessThan(3e-3);
    }, T);
});
