/**
 * ADR-108 K4 — a wall between two rational cubic, general-degree or
 * rational general-degree Bézier rails comes back on its surface through a
 * Boolean (it used to bail `source-rails-not-carried` and stay faceted).
 *
 * The fixture is a prism whose fourth wall is the ruled surface between a
 * Bézier on the floor and its copy at the top (`BezierWallSolids.testutil`).
 * A tower notches the wall (difference), joins it (union) or is cut by it
 * (intersection). Ground truth is computed in the testutil and here, never
 * by the code under test: the wall by a homogeneous de Casteljau, the
 * volumes by Gauss–Legendre on the profile curve.
 *
 * Three frames: axis-aligned; skew-rotated off-origin; building scale
 * (× 25), tilted, off-origin.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { railPairPoint, railPoint } from '../math/RailPairSurface';
import { meshDifference, meshIntersection, meshUnion } from './MeshBoolean';
import type { TrimmedRailRefitReport } from './TrimmedRailRefit';
import { emptyRefitReport } from './RefitReportStart';
import { frameBox } from './GridSolids.testutil';
import {
    FRAMES,
    bezierWallPrism,
    bezierWallPoint,
    gauss1,
    offBezierWall,
    type BezierWallKind,
    type BezierWallSolid,
    type Frame,
} from './BezierWallSolids.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const KINDS: BezierWallKind[] = ['rational-bezier-cubic', 'bezier-general', 'rational-bezier-general'];

/** The tower, local: it notches the curved wall and the top. */
const TOWER = { x0: 1.2, x1: 2.2, y0: 2, y1: 7, z0: 1, z1: 4 };

/**
 * `∫_{x0}^{x1} (Y(x) − y0) dx` under the profile curve (local), by the
 * curve's own parameter: `x(t)` is checked monotone, the ends found by
 * bisection, the integral by Gauss–Legendre.
 */
function areaUnderCurve(s: BezierWallSolid, x0: number, x1: number, y0: number): number {
    const xs = Array.from({ length: 257 }, (_, i) => s.curve(i / 256).x);
    for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeLessThan(xs[i - 1]);
    const tAt = (x: number) => {
        let lo = 0, hi = 1;
        for (let k = 0; k < 200; k++) {
            const m = 0.5 * (lo + hi);
            if (s.curve(m).x > x) lo = m; else hi = m;
        }
        return 0.5 * (lo + hi);
    };
    const ta = tAt(x1), tb = tAt(x0);
    const e = 1e-7;
    return gauss1((w) => {
        const t = ta + w * (tb - ta);
        const dx = (s.curve(t + e).x - s.curve(t - e).x) / (2 * e);
        return (s.curve(t).y - y0) * -dx * (tb - ta);
    });
}

function tower(f: Frame): HalfEdgeMesh {
    return frameBox(f, new Vector3(TOWER.x0, TOWER.y0, TOWER.z0), new Vector3(TOWER.x1, TOWER.y1, TOWER.z1));
}

/** The faces of `mesh` that lie on the Bézier wall (every vertex on it). */
function wallFaces(s: BezierWallSolid, mesh: HalfEdgeMesh): Face[] {
    const tol = 1e-9 * s.scale;
    return [...mesh.faces.values()].filter((fc) => fc.surface.kind !== 'planar'
        && mesh.getFaceVertices(fc, 'all').every((v) => offBezierWall(s, v.position) < tol));
}

const OPS = [
    { name: 'difference', run: meshDifference, volume: (s: BezierWallSolid, cut: number) => s.volume - cut },
    { name: 'union', run: meshUnion, volume: (s: BezierWallSolid, cut: number) => s.volume + 15 * s.frame.k ** 3 - cut },
    { name: 'intersection', run: meshIntersection, volume: (_s: BezierWallSolid, cut: number) => cut },
] as const;

/** Measured face counts of the re-fitted result, per operation (every frame and kind). */
const FACES = { difference: 10, union: 12, intersection: 6 } as const;

describe.each(FRAMES)('ADR-108 K4 — a Bézier wall comes back on its surface through a Boolean — $name', (f) => {
    describe.each(KINDS)('%s rails', (kind) => {
        it.each(OPS)('$name: one wall face on the surface, nothing faceted, closed-form volume', ({ name, run, volume }) => {
            const s = bezierWallPrism(f, kind);
            expect(validateMesh(s.mesh, '+1', { expectClosed: true })).toEqual([]);
            const report: TrimmedRailRefitReport = emptyRefitReport();
            const r = run(s.mesh, tower(f), { refitCurvedFaces: true, refitReport: report });
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(report.bailed).toEqual([]);
            expect(report.stillFacetedCount).toBe(0);
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(r.mesh.faces.size).toBe(FACES[name]);

            const walls = wallFaces(s, r.mesh);
            expect(walls.length).toBe(1);
            const wall = walls[0];
            expect(wall.surface.kind).toBe('trimmed-rail');
            if (wall.surface.kind !== 'trimmed-rail') return;
            // The rails it carries are the source's kind, and the surface
            // they span is the wall, by the independent evaluator.
            const rails = wall.surface.rails;
            expect(rails.railA.type).toBe(kind);
            expect(rails.railB.type).toBe(kind);
            const tol = 1e-9 * s.scale;
            for (let i = 0; i <= 8; i++) {
                for (let j = 0; j <= 4; j++) {
                    expect(offBezierWall(s, railPairPoint(rails, i / 8, j / 4))).toBeLessThan(tol);
                }
            }
            // The rail is the profile curve itself, read at its own parameter
            // (in one direction or the other).
            const a = railPoint(rails.railA, 0.37);
            const fwd = Math.min(...[0, 1].map((v) => a.distanceTo(bezierWallPoint(s, 0.37, v))));
            const back = Math.min(...[0, 1].map((v) => a.distanceTo(bezierWallPoint(s, 0.63, v))));
            expect(Math.min(fwd, back)).toBeLessThan(tol);

            const cut = areaUnderCurve(s, TOWER.x0, TOWER.x1, TOWER.y0) * (s.H - TOWER.z0) * f.k ** 3;
            const want = volume(s, cut);
            expect(Math.abs(computeSignedVolume(r.mesh) - want) / want).toBeLessThan(1e-3);
        }, 120_000);
    });
});
