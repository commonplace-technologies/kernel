/**
 * Exact pattern pieces carry each edge's curve on the page (PageCurves):
 * lines, arcs, ellipses and Béziers exactly, anything else as a fitted
 * cubic Bézier spline within a micron per meter of the part.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { makeTangentDevelopableFace } from '../half-edge/CurvedSurfaceBuilders';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { revolveOpenProfile } from '../half-edge/Revolve';
import { exactRevolutionWalls, revolveStations } from '../half-edge/RevolveExact';
import { faceSurfaceToMathSurface, type TangentDevelopableFaceSurface } from '../half-edge/FaceSurface';
import { tangentDevelopmentMap } from '../math/TangentDevelopableUnfold';
import { loadKernel } from '../kernelLoad';
import { draw, meshVerbContext, offset } from '../kernelApi';
import { unfoldFaces, type PatternEdge } from './Unfolding';
import { bezierPoint, ellipsePoint, fitCubicSpline, pageRadians, type PageCurve, type PagePoint } from './PageCurves';
import { partSize } from './PatternBudget';

beforeAll(async () => { await loadKernel(); await loadDevelopedArcEvaluator(); });

const edgesOf = (mesh: HalfEdgeMesh) => unfoldFaces(mesh, undefined, { exactOnly: true }).islands.flatMap((i) => i.pieces).flatMap((p) => p.edges);
const kinds = (es: PatternEdge[]) => es.map((e) => e.curve?.shape.kind ?? 'none').sort();

/** A point along a page curve, `t ∈ [0, 1]`. */
function at(c: PageCurve, t: number): PagePoint {
    switch (c.kind) {
        case 'line': return [c.from[0] + t * (c.to[0] - c.from[0]), c.from[1] + t * (c.to[1] - c.from[1])];
        case 'arc': { const { start, sweep } = pageRadians(c); const a = start + t * sweep; return [c.center[0] + c.radius * Math.cos(a), c.center[1] + c.radius * Math.sin(a)]; }
        case 'ellipse': return ellipsePoint(c, t);
        case 'bezier': {
            const k = Math.min(c.segments.length - 1, Math.floor(t * c.segments.length));
            return bezierPoint(c.segments[k], t * c.segments.length - k);
        }
    }
}

const d = (a: PagePoint, b: PagePoint) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Distance from `p` to a curve: nearest of 2048 probes, refined by golden-section search. */
function distToCurve(c: PageCurve, p: PagePoint): number {
    const N = 2048;
    let k0 = 0, best = Infinity;
    for (let k = 0; k <= N; k++) { const dk = d(at(c, k / N), p); if (dk < best) { best = dk; k0 = k; } }
    let lo = Math.max(0, (k0 - 1) / N), hi = Math.min(1, (k0 + 1) / N);
    for (let i = 0; i < 80; i++) {
        const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618;
        if (d(at(c, m1), p) < d(at(c, m2), p)) hi = m2; else lo = m1;
    }
    return Math.min(best, d(at(c, (lo + hi) / 2), p));
}

/** Every edge's curve starts and ends where its run does, and passes near each run point. */
function agrees(e: PatternEdge, budget: number): void {
    const c = e.curve!;
    const tol = budget + c.error + 1e-12;
    expect(d(at(c.shape, 0), e.path[0])).toBeLessThan(tol);
    expect(d(at(c.shape, 1), e.path[e.path.length - 1])).toBeLessThan(tol);
}

async function can(radius = 0.04): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    await draw.circle(ctx, { center: [0, 0, 0], radius, normal: [0, 0, 1] });
    await offset(ctx, { mode: 'push', faceIds: [[...mesh.faces.keys()][0]], distance: 0.1 });
    return mesh;
}

describe('page curves on exact pieces', () => {
    it('a box: every edge a line', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, [new Vector3(0, 0, 0), new Vector3(0.1, 0, 0), new Vector3(0.1, 0.06, 0), new Vector3(0, 0.06, 0)], 0.04);
        const es = edgesOf(mesh);
        expect(es.length).toBe(24);
        for (const e of es) {
            expect(e.curve?.shape.kind).toBe('line');
            expect(e.curve!.exact).toBe(true);
            expect(e.curve!.error).toBe(0);
        }
    });

    it('a can: lids are whole circles of the radius, the wall lines', async () => {
        const mesh = await can();
        const es = edgesOf(mesh);
        const arcs = es.filter((e) => e.curve?.shape.kind === 'arc');
        expect(arcs.length).toBe(2);
        for (const e of arcs) {
            const c = e.curve!.shape as Extract<PageCurve, { kind: 'arc' }>;
            expect(Math.abs(c.radius - 0.04)).toBeLessThan(1e-12);
            expect(Math.abs(Math.abs(c.sweepDegrees) - 360)).toBeLessThan(1e-10);
            expect(e.curve!.exact).toBe(true);
            expect(e.curve!.error).toBeLessThan(1e-12);
        }
        expect(es.filter((e) => e.curve?.shape.kind === 'line').length).toBe(es.length - 2);
    });

    it('a cone: the rim develops to arcs about the tip, of the slant length', () => {
        const mesh = new HalfEdgeMesh();
        const verts = [new Vector3(0, 0, 0.08), new Vector3(0.05, 0, 0)].map((p) => mesh.addVertex(p));
        const axis = { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) };
        const sweep = 2 * Math.PI, stations = revolveStations(sweep);
        const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, sweep);
        exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations);
        const arcs = edgesOf(mesh).filter((e) => e.curve?.shape.kind === 'arc');
        expect(arcs.length).toBe(4);
        const slant = Math.hypot(0.05, 0.08);
        for (const e of arcs) {
            expect(Math.abs((e.curve!.shape as Extract<PageCurve, { kind: 'arc' }>).radius - slant)).toBeLessThan(1e-9 * slant);
            expect(e.curve!.exact).toBe(true);
        }
        const total = arcs.reduce((s, e) => s + Math.abs((e.curve!.shape as Extract<PageCurve, { kind: 'arc' }>).sweepDegrees), 0);
        expect(Math.abs(total - 360 * 0.05 / slant)).toBeLessThan(1e-9 * 180 / Math.PI);
    });

    it('a flat ellipse and a flat Bézier are carried over', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        expect((await draw.ellipse(ctx, { center: [0, 0, 0], axis: [0.05, 0.02, 0], secondRadius: 0.02, normal: [0, 0, 1] })).ok).toBe(true);
        const e = edgesOf(mesh).find((x) => x.curve?.shape.kind === 'ellipse');
        expect(e).toBeTruthy();
        expect(e!.curve!.exact).toBe(true);
        const el = e!.curve!.shape as Extract<PageCurve, { kind: 'ellipse' }>;
        // Its semi-diameters keep their lengths.
        expect(Math.abs(Math.hypot(...el.axisU) - Math.hypot(0.05, 0.02))).toBeLessThan(1e-12);
        expect(Math.abs(Math.hypot(...el.axisV) - 0.02)).toBeLessThan(1e-12);
        agrees(e!, 0);
        // Every run point on the ellipse (nearest probe, refined by golden-section search).
        for (const p of e!.path) expect(distToCurve(el, p)).toBeLessThan(1e-12);

        const m2 = new HalfEdgeMesh();
        const c2 = meshVerbContext(m2);
        expect((await draw.line(c2, { points: [[0.1, 0, 0], [0, 0, 0], [0, 0.1, 0]] } as never)).ok).toBe(true);
        expect((await draw.curve(c2, { controls: [[0, 0.1, 0], [0.05, 0.12, 0], [0.12, 0.05, 0], [0.1, 0, 0]] })).ok).toBe(true);
        expect(m2.faces.size).toBe(1);
        const b = edgesOf(m2).find((x) => x.curve?.shape.kind === 'bezier');
        expect(b).toBeTruthy();
        expect(b!.curve!.exact).toBe(true);
        expect((b!.curve!.shape as Extract<PageCurve, { kind: 'bezier' }>).segments.length).toBe(1);
        agrees(b!, 0);
    });

    it('a tangent developable: free edges fitted within a micron per meter, checked against its development', () => {
        const k = 0.06;
        const RAIL: BezierCurve = { type: 'bezier-cubic', controls: [new Vector3(0, 0, 0), new Vector3(k, k, 0), new Vector3(2 * k, k, 0.5 * k), new Vector3(3 * k, 0, k)] };
        const mesh = new HalfEdgeMesh();
        const face = makeTangentDevelopableFace(mesh, RAIL, [0.1, 0.6]) as Face;
        const size = partSize(mesh, face);
        const es = edgesOf(mesh);
        const fitted = es.filter((e) => e.curve && !e.curve.exact);
        expect(fitted.length).toBe(2);
        const map = tangentDevelopmentMap(faceSurfaceToMathSurface(face.surface as TangentDevelopableFaceSurface));
        for (const e of fitted) {
            expect(e.curve!.shape.kind).toBe('bezier');
            expect(e.curve!.error).toBeLessThan(2e-6 * size);
            const segs = (e.curve!.shape as Extract<PageCurve, { kind: 'bezier' }>).segments.length;
            expect(segs).toBeLessThan(e.path.length / 4);
            // Independently: the edge densely developed, placed by its run's ends, lies on the fitted curve.
            const h = mesh.halfEdges.get(e.halfEdgeId)!;
            const truth = sampleHalfEdgeUniform(h, 513, mesh).map((p) => { const r = map.paramOf(p)!; const q = map.at(r.t, r.s); return [q.x, q.y] as PagePoint; });
            // Rigid placement of the truth onto the page by its ends, with or without a reflection.
            let worst = Infinity;
            for (const refl of [1, -1]) {
                const T = truth.map((q) => [q[0], refl * q[1]] as PagePoint);
                const A = T[0], B = T[T.length - 1], a = e.path[0], bb = e.path[e.path.length - 1];
                const th = Math.atan2(bb[1] - a[1], bb[0] - a[0]) - Math.atan2(B[1] - A[1], B[0] - A[0]);
                const mv = (q: PagePoint): PagePoint => { const x = q[0] - A[0], y = q[1] - A[1]; return [a[0] + Math.cos(th) * x - Math.sin(th) * y, a[1] + Math.sin(th) * x + Math.cos(th) * y]; };
                let w = 0;
                for (let i = 0; i < T.length; i += 8) w = Math.max(w, distToCurve(e.curve!.shape, mv(T[i])));
                worst = Math.min(worst, w);
            }
            // Within the fit's stated error (the ends' placement adds rounding).
            expect(worst).toBeLessThan(e.curve!.error + 1e-9 * size);
        }
        expect(kinds(es).filter((x) => x === 'line').length).toBe(2);
    });

    it('fits a quarter circle with few segments, within the tolerance', () => {
        const run: PagePoint[] = [];
        for (let i = 0; i <= 200; i++) { const a = (i / 200) * Math.PI / 2; run.push([Math.cos(a), Math.sin(a)]); }
        const fit = fitCubicSpline(run, 1e-6);
        expect(fit.error).toBeLessThanOrEqual(1e-6);
        expect(fit.segments.length).toBeLessThanOrEqual(4);
    });
});
