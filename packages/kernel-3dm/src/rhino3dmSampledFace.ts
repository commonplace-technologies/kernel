/**
 * A curved Rhino face sampled over its trim: its loops placed on the surface, and the facets of the grid cells inside them.
 * @internal
 */
import { evenGrid, gridCrossings, snapToGridLines, triangulateGridRegion } from '@commonplace-technologies/kernel/step-support';
import type { UvPoint } from '@commonplace-technologies/kernel/step-support';
import type { Vec3 } from '@commonplace-technologies/kernel/step-support';
import { PARAM_RESOLUTION, RESOLUTION_REL } from '@commonplace-technologies/kernel/step-support';
import { RHINO_NEWTON_CONVERGED_REL, RHINO_NEWTON_DIFF_STEP_REL, RHINO_NEWTON_SINGULAR_DET_REL, RHINO_SAMPLE_CHORD_REL } from '@commonplace-technologies/kernel/step-support';
import { cross, dist, dot, norm, segmentDistance, sub, v3 } from './rhino3dmTypes';
import type { FaceLoop, RSurface } from './rhino3dmTypes';

// ── sampling a curved face over its trim ────────────────────────────────

/**
 * @internal
 */
export interface UV { u: number; v: number; res: number; degU: boolean; degV: boolean }

/**
 * A curved face's loops placed on its surface, and the grid to cut it by.
 * @internal
 */
export interface Placed {
    /** Each loop's points in (u, v), aligned with the loop's points. */
    uvLoops: UvPoint[][];
    /** (u, v) → the unit square of the region's box. */
    norm(p: UvPoint): UvPoint;
    /** The unit square → a point on the surface. */
    at(p: UvPoint): Vec3;
    nu: number;
    nv: number;
    /** The side of the unit square that is one point of space (a pole), if one is. */
    collapsedV?: 0 | 1;
}

/**
 * A curved face with no render mesh, placed on its surface: its loops
 * pulled back into the surface's parameters (rhino3dm does not hand out
 * the trim curves), across a closed surface's seam and at its poles, and
 * a grid over the region fine enough for the surface's bend, with cells
 * about square in space. Null when a loop does not lie on the surface.
  * @internal
 */
export function placeOnSurface(srf: RSurface, loops: FaceLoop[], outerIdx: number, tol: number, onTol: number): Placed | null {
    const [u0, u1] = srf.domain(0), [v0, v1] = srf.domain(1);
    const U = u1 - u0, V = v1 - v0;
    if (!(U > 0 && V > 0)) return null;
    const closedU = srf.isClosed(0), closedV = srf.isClosed(1);
    const S = (u: number, v: number) => srf.pointAt(u, v);

    // A coarse grid of the surface, for starting guesses.
    const G = 16;
    const grid: { u: number; v: number; p: number[] }[] = [];
    for (let i = 0; i <= G; i++) for (let j = 0; j <= G; j++) {
        const u = u0 + (U * i) / G, v = v0 + (V * j) / G;
        grid.push({ u, v, p: S(u, v) });
    }
    let size = 0;
    for (const g of grid) size = Math.max(size, dist(g.p, grid[0].p));

    const wrap = (x: number, lo: number, span: number, closed: boolean) =>
        closed ? lo + ((((x - lo) % span) + span) % span) : Math.max(lo, Math.min(lo + span, x));
    const hu = U * RHINO_NEWTON_DIFF_STEP_REL, hv = V * RHINO_NEWTON_DIFF_STEP_REL;
    const newton = (P: Vec3, u: number, v: number): UV => {
        let res = Infinity, degU = false, degV = false;
        for (let it = 0; it < 40; it++) {
            const p = S(u, v);
            const r = sub(P, p);
            res = norm(r);
            const ua = Math.min(u + hu, u0 + U), ub = Math.max(u - hu, u0);
            const va = Math.min(v + hv, v0 + V), vb = Math.max(v - hv, v0);
            const su = sub(S(ua, v), S(ub, v)).map((x) => x / (ua - ub));
            const sv = sub(S(u, va), S(u, vb)).map((x) => x / (va - vb));
            const a = dot(su, su), b = dot(su, sv), d = dot(sv, sv);
            const ru = dot(su, r), rv = dot(sv, r);
            degU = Math.sqrt(a) * U < RESOLUTION_REL * (Math.sqrt(d) * V + size);
            degV = Math.sqrt(d) * V < RESOLUTION_REL * (Math.sqrt(a) * U + size);
            let du = 0, dv = 0;
            const det = a * d - b * b;
            if (!degU && !degV && det > RHINO_NEWTON_SINGULAR_DET_REL * a * d) { du = (d * ru - b * rv) / det; dv = (a * rv - b * ru) / det; }
            else if (!degU && a > 0) du = ru / a;
            else if (!degV && d > 0) dv = rv / d;
            // Damped: never let a step make it worse.
            let step = 1, nu = u, nv = v;
            for (let h = 0; h < 8; h++) {
                nu = wrap(u + du * step, u0, U, closedU); nv = wrap(v + dv * step, v0, V, closedV);
                if (dist(S(nu, nv), P) <= res) break;
                step /= 2;
            }
            if (Math.abs(nu - u) < RHINO_NEWTON_CONVERGED_REL * U && Math.abs(nv - v) < RHINO_NEWTON_CONVERGED_REL * V) { u = nu; v = nv; break; }
            u = nu; v = nv;
            if (res === 0) break;
        }
        res = dist(S(u, v), P);
        return { u, v, res, degU, degV };
    };
    const invert = (P: Vec3, prev: UV | null): UV => {
        let best: UV | null = prev ? newton(P, prev.u, prev.v) : null;
        if (best && best.res <= onTol) return best;
        let g0 = grid[0], gd = Infinity;
        for (const g of grid) { const d = dist(g.p, P); if (d < gd) { gd = d; g0 = g; } }
        const fromGrid = newton(P, g0.u, g0.v);
        if (!best || fromGrid.res < best.res) best = fromGrid;
        return best;
    };

    const fitTol = Math.max(10 * onTol, 10 * tol);
    const uvLoops: UvPoint[][] = [];
    for (const loop of loops) {
        const uv: UV[] = [];
        let prev: UV | null = null;
        for (const q of loop.points) {
            const r = invert(q.p, prev);
            uv.push(r);
            if (!r.degU && !r.degV) prev = r;
        }
        for (let i = 0; i < uv.length; i++) if (uv[i].res > fitTol) return null;
        // Unwrap across a closed direction's seam, following the loop.
        const unwrap = (key: 'u' | 'v', span: number, deg: 'degU' | 'degV') => {
            let last: number | null = null;
            for (const r of uv) {
                if (r[deg]) continue;
                if (last !== null) r[key] += Math.round((last - r[key]) / span) * span;
                last = r[key];
            }
        };
        if (closedU) unwrap('u', U, 'degU');
        if (closedV) unwrap('v', V, 'degV');
        // A seam edge is used twice, once on each side of the seam. When
        // nothing between the uses crossed the seam (a pole, where the
        // loop jumps a whole period at one point), put the second use on
        // the other side.
        const seamFix = (key: 'u' | 'v', lo: number, span: number, deg: 'degU' | 'degV') => {
            const byTrim = new Map<number, number[]>();
            loop.points.forEach((q, i) => { if (q.edge >= 0 && !uv[i][deg]) { const l = byTrim.get(q.trim) ?? []; l.push(i); byTrim.set(q.trim, l); } });
            const firstUse = new Map<number, number>();
            for (const [trim, idx] of byTrim) {
                const edge = loop.points[idx[0]].edge;
                const other = firstUse.get(edge);
                if (other === undefined) { firstUse.set(edge, trim); continue; }
                const mean = (ids: number[]) => ids.reduce((s, i) => s + uv[i][key], 0) / ids.length;
                const a = mean(byTrim.get(other)!), b = mean(idx);
                if (Math.abs(a - b) > span / 2) continue;
                const shift = a - lo < span / 2 ? span : -span;
                for (const i of idx) uv[i][key] += shift;
            }
        };
        if (closedU) seamFix('u', u0, U, 'degU');
        if (closedV) seamFix('v', v0, V, 'degV');
        // At a pole one parameter is free: take it from the neighbor along the trim.
        const fill = (key: 'u' | 'v', deg: 'degU' | 'degV') => {
            const n = uv.length;
            for (let i = 0; i < n; i++) {
                if (!uv[i][deg]) continue;
                const forward = !loop.points[i].singular;
                for (let s = 1; s < n; s++) {
                    const j = forward ? (i + s) % n : (i - s + n) % n;
                    if (!uv[j][deg]) { uv[i][key] = uv[j][key]; break; }
                }
            }
        };
        fill('u', 'degU');
        fill('v', 'degV');
        // Bring the loop back over the domain.
        if (closedU) { const m = uv.reduce((s, r) => s + r.u, 0) / uv.length; const sh = Math.floor((m - u0) / U) * U; for (const r of uv) r.u -= sh; }
        if (closedV) { const m = uv.reduce((s, r) => s + r.v, 0) / uv.length; const sh = Math.floor((m - v0) / V) * V; for (const r of uv) r.v -= sh; }
        uvLoops.push(uv.map((r) => [r.u, r.v] as UvPoint));
    }

    // The region's parameter box, and a grid fine enough for the surface's bend.
    let ua = Infinity, ub = -Infinity, va = Infinity, vb = -Infinity;
    for (const p of uvLoops[outerIdx]) { ua = Math.min(ua, p[0]); ub = Math.max(ub, p[0]); va = Math.min(va, p[1]); vb = Math.max(vb, p[1]); }
    if (!(ub > ua && vb > va)) return null;
    const chordTol = Math.max(tol, size * RHINO_SAMPLE_CHORD_REL);
    const segmentsFor = (alongU: boolean): number => {
        for (const n of [1, 2, 4, 8, 16, 32]) {
            let worst = 0;
            for (let j = 0; j <= 8 && worst <= chordTol; j++) for (let i = 0; i < n; i++) {
                const c = alongU ? va + ((vb - va) * j) / 8 : ua + ((ub - ua) * j) / 8;
                const at = (s: number) => (alongU ? S(ua + (ub - ua) * s, c) : S(c, va + (vb - va) * s));
                const a = at(i / n), b = at((i + 1) / n), m = at((i + 0.5) / n);
                worst = Math.max(worst, segmentDistance(m, a, b)[0]);
            }
            if (worst <= chordTol) return n;
        }
        return 64;
    };
    // Cells about square in space: earcut fans across a long, thin region
    // unless grid points inside it stop the fan.
    const lengthAlong = (alongU: boolean) => {
        let total = 0;
        for (let j = 0; j <= 4; j++) {
            const c = alongU ? va + ((vb - va) * j) / 4 : ua + ((ub - ua) * j) / 4;
            let prev: number[] | null = null;
            for (let i = 0; i <= 16; i++) {
                const p = alongU ? S(ua + ((ub - ua) * i) / 16, c) : S(c, va + ((vb - va) * i) / 16);
                if (prev) total += dist(p, prev);
                prev = p;
            }
        }
        return total / 5;
    };
    const lu = lengthAlong(true), lv = lengthAlong(false);
    let nu = Math.max(2, segmentsFor(true)), nv = Math.max(2, segmentsFor(false));
    if (lu > 0 && lv > 0) {
        nv = Math.max(nv, Math.round((nu * lv) / lu));
        nu = Math.max(nu, Math.round((nv * lu) / lv));
    }
    nu = Math.min(nu, 64); nv = Math.min(nv, 64);

    let collapsedV: 0 | 1 | undefined;
    try {
        if (va === v0 && srf.isSingular(0)) collapsedV = 0;
        else if (vb === v1 && srf.isSingular(2)) collapsedV = 1;
    } catch { collapsedV = undefined; }
    return {
        uvLoops, nu, nv, collapsedV,
        norm: (p) => [(p[0] - ua) / (ub - ua), (p[1] - va) / (vb - va)],
        at: (p) => v3(S(wrap(ua + (ub - ua) * p[0], u0, U, closedU), wrap(va + (vb - va) * p[1], v0, V, closedV))),
    };
}

/**
 * The facets of a placed face: the region cut cell by cell
 * (`triangulateGridRegion`, as a trimmed patch is in the kernel), each
 * triangle inside one cell. The boundary keeps the points it was given;
 * the grid's crossings of it were added to the edges beforehand, for the
 * faces on both sides.
  * @internal
 */
export function gridFacets(placed: Placed, rings: { pts: Vec3[]; uv: UvPoint[] }[], outerIdx: number, reversed: boolean): Vec3[][] | null {
    const uGrid = evenGrid(placed.nu), vGrid = evenGrid(placed.nv);
    const at = new Map<string, Vec3>();
    const key = (p: UvPoint) => `${p[0]},${p[1]}`;
    const unit: UvPoint[][] = rings.map(({ pts, uv }) => {
        const n = uv.length;
        const q = uv.map((p) => snapToGridLines(placed.norm(p), uGrid, vGrid, PARAM_RESOLUTION));
        const ring: UvPoint[] = [];
        for (let i = 0; i < n; i++) {
            ring.push(q[i]);
            if (!at.has(key(q[i]))) at.set(key(q[i]), pts[i]);
            // A crossing the edges did not get (rounding): on the segment in space.
            const a = q[i], b = q[(i + 1) % n], A = pts[i], B = pts[(i + 1) % n];
            for (const c of gridCrossings(a, b, uGrid, vGrid, PARAM_RESOLUTION)) {
                const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
                const f = span > 0 ? Math.hypot(c[0] - a[0], c[1] - a[1]) / span : 0;
                ring.push(c);
                if (!at.has(key(c))) at.set(key(c), [A[0] + (B[0] - A[0]) * f, A[1] + (B[1] - A[1]) * f, A[2] + (B[2] - A[2]) * f]);
            }
        }
        return ring;
    });
    const outer = unit[outerIdx];
    const holes = unit.filter((_, i) => i !== outerIdx);
    let tris;
    try { tris = triangulateGridRegion(holes, uGrid, vGrid, outer, placed.collapsedV); } catch { return null; }
    const point = (p: UvPoint): Vec3 => {
        const k = key(p);
        let v = at.get(k);
        if (!v) { v = placed.at(p); at.set(k, v); }
        return v;
    };
    const out: Vec3[][] = [];
    for (const t of tris) {
        // Counter-clockwise in (u, v) faces along the surface's normal.
        const a = point(t.a), b = point(t.b), c = point(t.c);
        if (norm(cross(sub(b, a), sub(c, a))) === 0) continue;
        out.push(reversed ? [a, c, b] : [a, b, c]);
    }
    return out.length ? out : null;
}

