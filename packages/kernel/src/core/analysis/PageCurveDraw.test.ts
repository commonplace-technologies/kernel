/**
 * Page curves drawn in SVG and PDF (PageCurveDraw): moved onto the sheet,
 * as SVG arcs and Béziers checked against the SVG arc rules (the
 * endpoint-to-center conversion of the SVG implementation notes, §B.2.4),
 * and as PDF cubics within the stated gap.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadKernel } from '../kernelLoad';
import { draw, meshVerbContext, offset } from '../kernelApi';
import { paperModel } from './PaperCraft';
import { pagesPDF, pageSVG } from './PaperOutput';
import { ellipsePoint, pageArc, pageEllipse, type PageCurve, type PagePoint } from './PageCurves';
import { pageCurveCubics, principalAxes, svgPathData, transformPageCurve } from './PageCurveDraw';
import { PAGE_ARC_CUBIC_DEVIATION_MM } from '../math/tolerances/other';

beforeAll(async () => { await loadKernel(); });

type Ellipse = Extract<PageCurve, { kind: 'ellipse' }>;
const d = (a: PagePoint, b: PagePoint) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const cubicAt = (c: readonly PagePoint[], t: number): PagePoint => {
    const u = 1 - t, w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return [w.reduce((s, wi, i) => s + wi * c[i][0], 0), w.reduce((s, wi, i) => s + wi * c[i][1], 0)];
};
/** How far `p` is off the ellipse, through its conjugate frame: `| |[U V]⁻¹(p − c)| − 1 |` times the minor semi-axis bounds the distance from below, the major from above. */
function offEllipse(e: Ellipse, p: PagePoint): number {
    const [a, c] = e.axisU, [b, dd] = e.axisV, det = a * dd - b * c;
    const x = p[0] - e.center[0], y = p[1] - e.center[1];
    const s = (dd * x - b * y) / det, t = (-c * x + a * y) / det;
    return Math.abs(Math.hypot(s, t) - 1) * principalAxes(e).rx;
}

/**
 * An SVG elliptic arc's points, by the endpoint-to-center conversion of
 * the SVG implementation notes, in SVG's own (y-down) frame.
 */
function svgArcPoints(from: PagePoint, rx: number, ry: number, phiDeg: number, large: boolean, sweep: boolean, to: PagePoint, n: number): PagePoint[] {
    const phi = (phiDeg * Math.PI) / 180, cs = Math.cos(phi), sn = Math.sin(phi);
    const dx = (from[0] - to[0]) / 2, dy = (from[1] - to[1]) / 2;
    const x1 = cs * dx + sn * dy, y1 = -sn * dx + cs * dy;
    const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
    if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda); }
    const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1, den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
    const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
    const cx1 = (k * rx * y1) / ry, cy1 = (-k * ry * x1) / rx;
    const cx = cs * cx1 - sn * cy1 + (from[0] + to[0]) / 2, cy = sn * cx1 + cs * cy1 + (from[1] + to[1]) / 2;
    const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const th1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
    let dth = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
    if (!sweep && dth > 0) dth -= 2 * Math.PI;
    if (sweep && dth < 0) dth += 2 * Math.PI;
    return Array.from({ length: n + 1 }, (_, i) => {
        const th = th1 + (dth * i) / n, ex = rx * Math.cos(th), ey = ry * Math.sin(th);
        return [cs * ex - sn * ey + cx, sn * ex + cs * ey + cy] as PagePoint;
    });
}

/** The points an SVG path of `M` and `A` commands draws, mapped back to the page (y up). */
function drawnArcPoints(dAttr: string): PagePoint[] {
    const tokens = dAttr.match(/[MA]|-?[\d.]+(?:e-?\d+)?/g)!;
    let i = 0, cur: PagePoint = [0, 0];
    const out: PagePoint[] = [];
    const num = () => Number(tokens[i++]);
    while (i < tokens.length) {
        const cmd = tokens[i++];
        if (cmd === 'M') cur = [num(), num()];
        else {
            const rx = num(), ry = num(), phi = num(), large = num() === 1, sweep = num() === 1, to: PagePoint = [num(), num()];
            out.push(...svgArcPoints(cur, rx, ry, phi, large, sweep, to, 64));
            cur = to;
        }
    }
    return out.map(([x, y]) => [x, -y]);
}

const exact = (v: number) => String(v);
const flipY = (y: number) => String(-y);

const arcs: Ellipse[] = [
    // A circular quarter, counterclockwise.
    pageEllipse([3, -2], [2, 0], [0, 2], 0.3, Math.PI / 2),
    // A tilted ellipse, clockwise, more than half a turn.
    pageEllipse([1, 1], [3 * Math.cos(0.7), 3 * Math.sin(0.7)], [-1.2 * Math.sin(0.7), 1.2 * Math.cos(0.7)], 2, -4),
    // Conjugate, not principal, semi-diameters, and a left-handed frame.
    pageEllipse([0, 0], [2, 0.5], [0.8, -1.5], -1, 2.5),
    // A whole turn.
    pageEllipse([5, 5], [1, 1], [-0.5, 0.5], 0, 2 * Math.PI),
];

describe('page curves drawn', () => {
    it('principal axes of conjugate semi-diameters', () => {
        for (const e of arcs) {
            const { rx, ry } = principalAxes(e);
            // Probe the ellipse densely: its farthest and nearest points from the center are the semi-axes.
            let far = 0, near = Infinity;
            for (let k = 0; k < 4096; k++) {
                const p = ellipsePoint(pageEllipse(e.center, e.axisU, e.axisV, 0, 2 * Math.PI), k / 4096);
                const r = d(p, e.center);
                far = Math.max(far, r); near = Math.min(near, r);
            }
            expect(rx).toBeCloseTo(far, 5);
            expect(ry).toBeCloseTo(near, 5);
        }
    });

    it('SVG arcs draw the arc: endpoints, side and turn by the SVG rules', () => {
        for (const e of arcs) {
            const data = svgPathData(e, exact, flipY, exact)!;
            const pts = drawnArcPoints(data);
            // A whole turn's half arcs have diametral ends: the conversion's square root of a near-zero amplifies rounding to ~1e-8.
            for (const p of pts) expect(offEllipse(e, p)).toBeLessThan(1e-7);
            // It runs from the start to the end along the arc's own side: every drawn point is near a point of the arc.
            const arcPts = Array.from({ length: 2049 }, (_, k) => ellipsePoint(e, k / 2048));
            for (const p of pts) expect(Math.min(...arcPts.map((q) => d(p, q)))).toBeLessThan(0.01);
            expect(d(pts[0], arcPts[0])).toBeLessThan(1e-9);
            expect(d(pts[pts.length - 1], arcPts[2048])).toBeLessThan(1e-9);
        }
    });

    it('PDF cubics stay within the stated gap of an arc', () => {
        for (const e of arcs) for (const tol of [PAGE_ARC_CUBIC_DEVIATION_MM, 1e-2]) {
            const cubics = pageCurveCubics(e, tol)!;
            expect(d(cubics[0][0], ellipsePoint(e, 0))).toBeLessThan(1e-12);
            expect(d(cubics[cubics.length - 1][3], ellipsePoint(e, 1))).toBeLessThan(1e-12);
            let worst = 0;
            for (const c of cubics) for (let k = 0; k <= 64; k++) worst = Math.max(worst, offEllipse(e, cubicAt(c, k / 64)));
            expect(worst).toBeLessThan(tol);
            for (let i = 1; i < cubics.length; i++) expect(d(cubics[i][0], cubics[i - 1][3])).toBe(0);
        }
        // A coarse tolerance takes fewer pieces.
        expect(pageCurveCubics(arcs[1], 1e-2)!.length).toBeLessThan(pageCurveCubics(arcs[1])!.length);
    });

    it('Béziers: SVG Q and C, PDF exact cubics; rational ones fall back', () => {
        const quad: PageCurve = { kind: 'bezier', segments: [{ controls: [[0, 0], [1, 2], [2, 0]] }] };
        expect(svgPathData(quad, exact, flipY, exact)).toBe('M0 0Q1 -2 2 0');
        const [c] = pageCurveCubics(quad)!;
        for (let k = 0; k <= 8; k++) {
            const t = k / 8, u = 1 - t;
            const q: PagePoint = [2 * u * t * 1 + t * t * 2, 2 * u * t * 2];
            expect(d(cubicAt(c, t), q)).toBeLessThan(1e-12);
        }
        const rational: PageCurve = { kind: 'bezier', segments: [{ controls: [[0, 0], [1, 1], [2, 0]], weights: [1, 0.5, 1] }] };
        expect(svgPathData(rational, exact, flipY, exact)).toBeNull();
        expect(pageCurveCubics(rational)).toBeNull();
    });

    it('a similarity moves every kind of curve with its points', () => {
        const t = { scale: 25, rotation: 0.4, offset: [10, 20] as PagePoint };
        const P = (p: PagePoint): PagePoint => [
            (p[0] * Math.cos(0.4) - p[1] * Math.sin(0.4)) * 25 + 10, (p[0] * Math.sin(0.4) + p[1] * Math.cos(0.4)) * 25 + 20];
        const arc = pageArc([1, 2], 0.5, 1, -2);
        const moved = transformPageCurve(arc, t) as Extract<PageCurve, { kind: 'arc' }>;
        for (const s of [0, 0.5, 1]) {
            const a0 = (arc.startDegrees + s * arc.sweepDegrees) * Math.PI / 180, a1 = (moved.startDegrees + s * moved.sweepDegrees) * Math.PI / 180;
            const p = P([1 + 0.5 * Math.cos(a0), 2 + 0.5 * Math.sin(a0)]);
            expect(d(p, [moved.center[0] + moved.radius * Math.cos(a1), moved.center[1] + moved.radius * Math.sin(a1)])).toBeLessThan(1e-12);
        }
        const e = transformPageCurve(arcs[2], t) as Ellipse;
        for (const s of [0, 0.3, 1]) expect(d(P(ellipsePoint(arcs[2], s)), ellipsePoint(e, s))).toBeLessThan(1e-12);
    });

    it('a can: the lids are cut as circles in SVG and PDF, not as polylines', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        await draw.circle(ctx, { center: [0, 0, 0], radius: 0.04, normal: [0, 0, 1] });
        await offset(ctx, { mode: 'push', faceIds: [[...mesh.faces.keys()][0]], distance: 0.1 });
        const model = paperModel(mesh, undefined, { scale: 1, flaps: false });
        const curved = model.pages.flatMap((p) => p.lines).filter((l) => l.curve);
        // Both lids (a tile page repeats a part: count the edges).
        expect(new Set(curved.map((l) => l.edge?.key)).size).toBe(2);
        for (const l of curved) {
            expect(l.curve!.kind).toBe('arc');
            const c = l.curve as Extract<PageCurve, { kind: 'arc' }>;
            // 80 mm across on the paper, at full scale; the polyline's points lie on it.
            expect(c.radius).toBeCloseTo(40, 6);
            for (const p of l.points) expect(Math.abs(d(p, c.center) - c.radius)).toBeLessThan(1e-6);
        }
        const svg = model.pages.map((p) => pageSVG(p)).join('');
        expect(svg.match(/<path d="M[^"]*A40 40 /g)?.length).toBe(curved.length);
        const pdf = pagesPDF(model.pages);
        // Each whole circle: four quarter cubics or more, one `c` each.
        expect((pdf.match(/ c\b/g) ?? []).length).toBeGreaterThanOrEqual(4 * curved.length);
    });
});

describe('page arc angles in degrees', () => {
    it('gives start and sweep in degrees, and the earlier radians under their earlier names', () => {
        const arc = pageArc([0, 0], 1, Math.PI / 2, -Math.PI);
        expect(arc.startDegrees).toBeCloseTo(90, 12);
        expect(arc.sweepDegrees).toBeCloseTo(-180, 12);
        expect(arc.startAngle).toBe(Math.PI / 2);
        expect(arc.sweepAngle).toBe(-Math.PI);
        expect(Object.keys(arc)).toEqual(['kind', 'center', 'radius', 'startDegrees', 'sweepDegrees']);
        const e = pageEllipse([0, 0], [2, 0], [0, 1], 0, 2 * Math.PI);
        expect(e.sweepDegrees).toBe(360);
        expect(e.sweepAngle).toBe(2 * Math.PI);
        expect(JSON.stringify(e)).not.toContain('Angle');
    });
});
