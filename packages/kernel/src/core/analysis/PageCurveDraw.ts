/**
 * Drawing an edge's page curve (`PageCurves`) in the vector formats paper
 * output writes: moved onto a sheet, as SVG path data (lines, arcs,
 * elliptic arcs and Béziers drawn exactly), and as cubic Béziers for PDF
 * (which has no arcs: a circular or elliptic arc is split until each
 * cubic is within a stated distance of it).
 * @internal
 */
import { hypot2 } from '../math/hypot';
import { PAGE_ARC_CUBIC_DEVIATION_MM } from '../math/tolerances/other';
import { pageArc, pageEllipse, pageRadians, type PageBezier, type PageCurve, type PagePoint } from './PageCurves';
import * as libm from '../math/fdlibm';

/**
 * A similarity of the page: scale by `scale`, turn by `rotation`
 * (radians, counterclockwise), then shift by `offset`.
 * @internal
 */
export interface PageSimilarity {
    scale: number;
    rotation: number;
    offset: PagePoint;
}

/**
 * A page curve moved by a similarity.
 * @internal
 */
export function transformPageCurve(c: PageCurve, t: PageSimilarity): PageCurve {
    const cs = libm.cos(t.rotation), sn = libm.sin(t.rotation);
    const V = (v: PagePoint): PagePoint => [(v[0] * cs - v[1] * sn) * t.scale, (v[0] * sn + v[1] * cs) * t.scale];
    const P = (p: PagePoint): PagePoint => { const v = V(p); return [v[0] + t.offset[0], v[1] + t.offset[1]]; };
    switch (c.kind) {
        case 'line': return { kind: 'line', from: P(c.from), to: P(c.to) };
        case 'arc': { const { start, sweep } = pageRadians(c); return pageArc(P(c.center), c.radius * t.scale, start + t.rotation, sweep); }
        case 'ellipse': { const { start, sweep } = pageRadians(c); return pageEllipse(P(c.center), V(c.axisU), V(c.axisV), start, sweep); }
        case 'bezier': return { kind: 'bezier', segments: c.segments.map((b) => ({ ...b, controls: b.controls.map(P) })) };
    }
}

/** An arc as the ellipse it is (equal, square semi-diameters). */
function asEllipse(c: Extract<PageCurve, { kind: 'arc' | 'ellipse' }>): Extract<PageCurve, { kind: 'ellipse' }> {
    if (c.kind === 'ellipse') return c;
    const { start, sweep } = pageRadians(c);
    return pageEllipse(c.center, [c.radius, 0], [0, c.radius], start, sweep);
}

const pointAt = (e: Extract<PageCurve, { kind: 'ellipse' }>, th: number): PagePoint =>
    [e.center[0] + libm.cos(th) * e.axisU[0] + libm.sin(th) * e.axisV[0], e.center[1] + libm.cos(th) * e.axisU[1] + libm.sin(th) * e.axisV[1]];

/**
 * An ellipse's principal semi-axes and the turn of the first, from its
 * conjugate semi-diameters (the singular values of `[U V]`, in closed
 * form), and whether its parameter runs counterclockwise.
 * @internal
 */
export function principalAxes(e: Extract<PageCurve, { kind: 'ellipse' }>): { rx: number; ry: number; rotation: number; ccw: boolean } {
    const [a, c] = e.axisU, [b, d] = e.axisV;
    // M = [[a, b], [c, d]].
    const E = (a + d) / 2, F = (a - d) / 2, G = (c + b) / 2, H = (c - b) / 2;
    const Q = hypot2(E, H), R = hypot2(F, G);
    const a1 = libm.atan2(G, F), a2 = libm.atan2(H, E);
    return { rx: Q + R, ry: Math.abs(Q - R), rotation: (a2 + a1) / 2, ccw: a * d - b * c > 0 };
}

/** Elevate a Bézier of degree 1 or 2 to the cubic it is; null for any other. */
function asCubic(b: PageBezier): [PagePoint, PagePoint, PagePoint, PagePoint] | null {
    if (b.weights && b.weights.some((w) => w !== b.weights![0])) return null;
    const p = b.controls;
    const lerp = (u: PagePoint, v: PagePoint, t: number): PagePoint => [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t];
    if (p.length === 4) return [p[0], p[1], p[2], p[3]];
    if (p.length === 3) return [p[0], lerp(p[0], p[1], 2 / 3), lerp(p[2], p[1], 2 / 3), p[2]];
    if (p.length === 2) return [p[0], lerp(p[0], p[1], 1 / 3), lerp(p[0], p[1], 2 / 3), p[1]];
    return null;
}

/**
 * A bound on the gap between a unit circle's arc of turn `theta` and the
 * cubic with handles `4/3 · tan(θ/4)` along its end tangents (the
 * radial-error bound `4/27 · sin⁶(θ/4) / cos²(θ/4)`, about twice the
 * true gap; the tests check it holds).
 */
function cubicArcGap(theta: number): number {
    const s = libm.sin(Math.abs(theta) / 4), c = libm.cos(theta / 4);
    return ((4 / 27) * s ** 6) / (c * c);
}

/**
 * The curve as cubic Béziers in order, each within `tolerance` (page
 * units) of it: exact for lines and Béziers up to degree 3; arcs and
 * ellipses split so each piece's gap is under `tolerance`. Null for a
 * rational or higher-degree Bézier.
 * @internal
 */
export function pageCurveCubics(c: PageCurve, tolerance: number = PAGE_ARC_CUBIC_DEVIATION_MM): [PagePoint, PagePoint, PagePoint, PagePoint][] | null {
    if (c.kind === 'line') return [asCubic({ controls: [c.from, c.to] })!];
    if (c.kind === 'bezier') {
        const out: [PagePoint, PagePoint, PagePoint, PagePoint][] = [];
        for (const s of c.segments) {
            const k = asCubic(s);
            if (!k) return null;
            out.push(k);
        }
        return out;
    }
    const e = asEllipse(c);
    const { rx } = principalAxes(e);
    const { start, sweep } = pageRadians(e);
    // At least one piece per quarter turn; double until each piece's gap (on the larger axis) is within tolerance.
    let n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
    while (rx * cubicArcGap(sweep / n) > tolerance) n *= 2;
    const step = sweep / n;
    const k = (4 / 3) * libm.tan(step / 4);
    const out: [PagePoint, PagePoint, PagePoint, PagePoint][] = [];
    for (let i = 0; i < n; i++) {
        const t0 = start + i * step, t1 = t0 + step;
        const p0 = pointAt(e, t0), p3 = pointAt(e, t1);
        // Tangent of the parameter: −sin θ · U + cos θ · V.
        const d0: PagePoint = [-libm.sin(t0) * e.axisU[0] + libm.cos(t0) * e.axisV[0], -libm.sin(t0) * e.axisU[1] + libm.cos(t0) * e.axisV[1]];
        const d1: PagePoint = [-libm.sin(t1) * e.axisU[0] + libm.cos(t1) * e.axisV[0], -libm.sin(t1) * e.axisU[1] + libm.cos(t1) * e.axisV[1]];
        out.push([p0, [p0[0] + k * d0[0], p0[1] + k * d0[1]], [p3[0] - k * d1[0], p3[1] - k * d1[1]], p3]);
    }
    return out;
}

/**
 * The curve as SVG path data, in a frame whose `y` runs down (`X`, `Y`
 * format and flip a page point's coordinates): arcs and elliptic arcs
 * with `A`, Béziers up to degree 3 with `L`, `Q` and `C`. Null for a
 * rational or higher-degree Bézier.
 * @internal
 */
export function svgPathData(c: PageCurve, X: (x: number) => string, Y: (y: number) => string, n: (v: number) => string): string | null {
    const pt = (p: PagePoint) => `${X(p[0])} ${Y(p[1])}`;
    switch (c.kind) {
        case 'line': return `M${pt(c.from)}L${pt(c.to)}`;
        case 'bezier': {
            let d = '';
            for (const s of c.segments) {
                if (s.weights && s.weights.some((w) => w !== s.weights![0])) return null;
                const p = s.controls;
                if (!d) d = `M${pt(p[0])}`;
                if (p.length === 2) d += `L${pt(p[1])}`;
                else if (p.length === 3) d += `Q${pt(p[1])} ${pt(p[2])}`;
                else if (p.length === 4) d += `C${pt(p[1])} ${pt(p[2])} ${pt(p[3])}`;
                else return null;
            }
            return d;
        }
        case 'arc':
        case 'ellipse': {
            const e = asEllipse(c);
            const ax = principalAxes(e);
            // SVG's frame is the page's turned upside down: its angles and turning run the other way.
            const rot = n((-ax.rotation * 180) / Math.PI);
            const { start: a0, sweep } = pageRadians(e);
            const ccwOnPage = ax.ccw === sweep > 0;
            const sweepFlag = ccwOnPage ? 0 : 1;
            const arc = (to: PagePoint, large: boolean) => `A${n(ax.rx)} ${n(ax.ry)} ${rot} ${large ? 1 : 0} ${sweepFlag} ${pt(to)}`;
            const start = pointAt(e, a0);
            // A whole turn: two half arcs (one arc's ends would coincide).
            if (Math.abs(e.sweepDegrees) >= 360) {
                const half = pointAt(e, a0 + sweep / 2);
                return `M${pt(start)}${arc(half, false)}${arc(start, false)}`;
            }
            return `M${pt(start)}${arc(pointAt(e, a0 + sweep), Math.abs(e.sweepDegrees) > 180)}`;
        }
    }
}
