/**
 * The nearest-trim-parameter search (`ParametricTrimEval.ts`) keeps one
 * inner point a step (one surface read, not two) and lands where the
 * search that read both did, to its bracket: random curved patches,
 * random trims, points near the trims' images.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { gridSurfaceEval, type GridSurfaceValue } from '../math/GridSurface';
import { trimAt, trimUVsOf, type TrimPoint } from './ParametricTrimEval';
import type { ParametricTrimCurve, ParametricTrimPiece, TrimUV } from './ParametricTrim';

/** The search as it was: both inner points read at every step. */
function bothReads(g: GridSurfaceValue, trim: ParametricTrimCurve, pts: readonly Vector3[]): TrimPoint[] {
    const surf = gridSurfaceEval(g);
    const n = trim.pieces.length * 16;
    const ss: number[] = [], ps: Vector3[] = [];
    for (let i = 0; i <= n; i++) { const q = trimAt(trim, i / n); ss.push(i / n); ps.push(surf.point(q[0], q[1])); }
    const out: TrimPoint[] = [];
    let from = 0;
    pts.forEach((p, k) => {
        if (k === 0) { out.push(trimAt(trim, 0)); return; }
        if (k === pts.length - 1) { out.push(trimAt(trim, 1)); return; }
        let bi = from, bd = Infinity;
        for (let i = from; i <= n; i++) { const d = ps[i].distanceToSquared(p); if (d < bd) { bd = d; bi = i; } }
        let lo = ss[Math.max(from, bi - 1)], hi = ss[Math.min(n, bi + 1)];
        const at = (s: number) => { const q = trimAt(trim, s); return surf.point(q[0], q[1]).distanceToSquared(p); };
        for (let it = 0; it < 40 && hi - lo > Number.EPSILON * Math.max(1, Math.abs(hi)); it++) {
            const m1 = lo + (hi - lo) * 0.381966, m2 = hi - (hi - lo) * 0.381966;
            if (at(m1) < at(m2)) hi = m2; else lo = m1;
        }
        from = Math.max(from, bi - 1);
        out.push(trimAt(trim, (lo + hi) / 2));
    });
    return out;
}

describe('trimUVsOf: one read per golden-section step', () => {
    it('lands where the two-read search did on 200 random patches and trims', () => {
        let seed = 3;
        const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
        let worst = 0;
        for (let t = 0; t < 200; t++) {
            const controls: Vector3[] = [], weights: number[] = [];
            for (let i = 0; i < 4; i++) {
                for (let j = 0; j < 4; j++) {
                    controls.push(new Vector3(i + 0.3 * (rnd() - 0.5), j + 0.3 * (rnd() - 0.5), 1.5 * (rnd() - 0.5)));
                    weights.push(0.6 + 0.8 * rnd());
                }
            }
            const g: GridSurfaceValue = { kind: 'rational-bezier-bicubic-patch', controls, weights };
            const nPieces = 1 + Math.floor(rnd() * 3);
            const pieces: ParametricTrimPiece[] = [];
            let start: TrimUV = [0.1 + 0.2 * rnd(), 0.1 + 0.8 * rnd()];
            for (let k = 0; k < nPieces; k++) {
                const end: TrimUV = [Math.min(0.95, start[0] + 0.15 + 0.1 * rnd()), 0.1 + 0.8 * rnd()];
                const mid = (f: number): TrimUV => [start[0] + f * (end[0] - start[0]), start[1] + f * (end[1] - start[1]) + 0.1 * (rnd() - 0.5)];
                pieces.push({ controls: [start, mid(1 / 3), mid(2 / 3), end], weights: [1, 0.7 + 0.6 * rnd(), 0.7 + 0.6 * rnd(), 1] });
                start = end;
            }
            const trim: ParametricTrimCurve = { type: 'parametric-rational-bezier-cubic', pieces, tolerance: 1e-6 };
            const surf = gridSurfaceEval(g);
            const count = 3 + Math.floor(rnd() * 40);
            const pts: Vector3[] = [];
            for (let i = 0; i < count; i++) {
                const q = trimAt(trim, i / (count - 1));
                pts.push(surf.point(q[0], q[1]).add(new Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(1e-6)));
            }
            const now = trimUVsOf(g, trim, pts), was = bothReads(g, trim, pts);
            expect(now.length).toBe(was.length);
            now.forEach((q, i) => { worst = Math.max(worst, Math.abs(q[0] - was[i][0]), Math.abs(q[1] - was[i][1])); });
        }
        // Forty golden steps leave a bracket of 0.618^40 ≈ 4e-9 of two
        // sample spacings in `s`; both searches end inside it, and `(u, v)`
        // moves a few times `s` along these trims.
        expect(worst).toBeLessThan(1e-8);
    });
});
