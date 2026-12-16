/**
 * The row edge (`EdgeCurve` `trim-rim`, a `RailTrimRim` by
 * value): its points, its polyline and its slices, for the edge plumbing
 * (tessellation, split, bounds, the curve solvers). The evaluator is the
 * rail value's (`TrimRimRail.ts`, the developed-arc chunk); until it has
 * loaded every reader here answers `null` and the caller reads the edge
 * as its chord, as a `surface-intersection` reads as its nodes.
 *
 * The curve's own parameter `t` runs `0 → 1` along its `(u, v)` curve;
 * the half-edge whose origin is the `t = 0` end walks it forward.
 * @internal
 */
import { vertexCheckBand } from './TouchBand';
import { Vector3 } from '../math/linear';
import type { RailTrimRim } from '../math/RailPairEval';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { TOLERANCES } from '../math/KernelTolerances';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { sliceUVCurve } from './CurveCarrier';

/** A span is halved at most this many times. */
const MAX_REFINE_DEPTH = 10;

/** Initial spans of a row's polyline before refinement. */
const ROW_POLYLINE_SPANS = 8;

/**
 * The row's points at curve parameters `ts`; `null` until the evaluator
 * has loaded, or where the host will not evaluate.
 * @internal
 */
export function rowEdgePointsAt(curve: RailTrimRim, ts: readonly number[]): Vector3[] | null {
    const ev = developedArcImplOrNull()?.trimRim;
    if (!ev) return null;
    try {
        return ts.map((t) => ev.point(curve, Math.min(1, Math.max(0, t))));
    } catch {
        return null;
    }
}

/**
 * The size of the row's host surface (`railPairScale`); `null` until the
 * evaluator has loaded.
 * @internal
 */
export function rowEdgeScale(curve: RailTrimRim): number | null {
    return developedArcImplOrNull()?.trimRim.scale(curve.host) ?? null;
}

function distanceToSegment(p: Vector3, a: Vector3, b: Vector3): number {
    const ab = new Vector3().subVectors(b, a);
    const len = ab.lengthSq();
    const t = len > 0 ? Math.min(1, Math.max(0, new Vector3().subVectors(p, a).dot(ab) / len)) : 0;
    return p.distanceTo(ab.multiplyScalar(t).add(a));
}

/**
 * The row from `t = 0` to `t = 1` as a polyline within `maxDeviation`
 * (each span halved until its midpoint is that close to its chord);
 * `null` until the evaluator has loaded.
 * @internal
 */
export function rowEdgePolyline(curve: RailTrimRim, maxDeviation: number): Vector3[] | null {
    const ts = Array.from({ length: ROW_POLYLINE_SPANS + 1 }, (_, i) => i / ROW_POLYLINE_SPANS);
    const base = rowEdgePointsAt(curve, ts);
    if (!base) return null;
    const out: Vector3[] = [base[0]];
    const refine = (t0: number, t1: number, p0: Vector3, p1: Vector3, depth: number): boolean => {
        if (depth >= MAX_REFINE_DEPTH) return true;
        const tm = 0.5 * (t0 + t1);
        const mid = rowEdgePointsAt(curve, [tm]);
        if (!mid) return false;
        if (distanceToSegment(mid[0], p0, p1) <= maxDeviation) return true;
        if (!refine(t0, tm, p0, mid[0], depth + 1)) return false;
        out.push(mid[0]);
        return refine(tm, t1, mid[0], p1, depth + 1);
    };
    for (let i = 0; i < ROW_POLYLINE_SPANS; i++) {
        if (!refine(ts[i], ts[i + 1], base[i], base[i + 1], 0)) return null;
        out.push(base[i + 1]);
    }
    return out;
}

/**
 * The stretch `[t0, t1]` of the row, as a row on the same host: the
 * `(u, v)` curve cut there (exact: a `uv-line` is cut by interpolation,
 * a `uv-arc` by its angle). `null` for a developed arc (not cut here).
 * @internal
 */
export function sliceRowEdge(curve: RailTrimRim, t0: number, t1: number): RailTrimRim | null {
    const uv = curve.uvCurve;
    if (uv.type === 'developed-arc') return null;
    return { type: 'trim-rim', host: curve.host, uvCurve: sliceUVCurve(uv, t0, t1), offset: curve.offset };
}

/**
 * Whether the half-edge from `origin` to `dest` walks the row forward
 * (from its `t = 0` end); `null` until the evaluator has loaded.
 * @internal
 */
export function rowEdgeWalksForward(curve: RailTrimRim, origin: Vector3, dest: Vector3): boolean | null {
    const p = rowEdgePointsAt(curve, [0]);
    return p ? p[0].distanceToSquared(origin) <= p[0].distanceToSquared(dest) : null;
}

/**
 * Points of the half-edge from `origin` to `dest` along the row at
 * parameters measured from ITS origin (`0`) to its destination (`1`);
 * the chord between them until the evaluator has loaded.
 * @internal
 */
export function rowEdgeHalfPointsAt(curve: RailTrimRim, origin: Vector3, dest: Vector3, params: readonly number[]): Vector3[] {
    const forward = rowEdgeWalksForward(curve, origin, dest);
    const pts = forward === null ? null : rowEdgePointsAt(curve, forward ? params : params.map((u) => 1 - u));
    return pts ?? params.map((u) => origin.clone().lerp(dest, u));
}

/**
 * Validator rule 38 — row edges: the `(u, v)` curve is a
 * `uv-line`, a `uv-arc` or a `developed-arc` (a piece of a circle lifted
 * off its wall, copied without it) with finite fields, the offset is finite, the
 * edge is not a self-loop, and (once the evaluator has loaded) the row's
 * two ends are the edge's two vertices, either way round, within the
 * on-surface band of its host. Twins share one curve: each is checked once.
 * @internal
 */
export function checkRowEdges(mesh: HalfEdgeMesh): string[] {
    const errors: string[] = [];
    const seen = new Set<RailTrimRim>();
    for (const [id, h] of mesh.halfEdges) {
        const c = h.curve;
        if (c.type !== 'trim-rim' || seen.has(c)) continue;
        seen.add(c);
        const uv = c.uvCurve;
        const nums = uv.type === 'uv-line' ? [...uv.start, ...uv.end]
            : uv.type === 'uv-arc' || uv.type === 'developed-arc' ? [...uv.center, uv.radius, uv.startAngle, uv.sweepAngle] : null;
        if (!nums) {
            errors.push(`HalfEdge ${id}: a row edge's (u, v) curve is a '${(uv as { type: string }).type}' (a uv-line, a uv-arc or a developed arc only)`);
            continue;
        }
        if (!nums.every(Number.isFinite) || !Number.isFinite(c.offset)) {
            errors.push(`HalfEdge ${id}: a row edge has a non-finite field`);
            continue;
        }
        const origin = h.twin?.vertex;
        if (!origin) continue;
        if (origin === h.vertex) {
            errors.push(`HalfEdge ${id}: a row edge is a self-loop (a closed row is two edges)`);
            continue;
        }
        const ends = rowEdgePointsAt(c, [0, 1]);
        const scale = rowEdgeScale(c);
        if (!ends || scale === null) continue;
        // Each end widens by its vertex's band (`TouchBand`): a row on a face at a glued corner (ADR-308) ends on that
        // face within the corner's gap of it; at a tolerant corner, within its tolerance.
        const band = TOLERANCES.railSurfaceIncidenceRel * scale + Math.max(vertexCheckBand(origin), vertexCheckBand(h.vertex));
        const a = origin.position, b = h.vertex.position;
        const off = Math.min(
            Math.max(ends[0].distanceTo(a), ends[1].distanceTo(b)),
            Math.max(ends[0].distanceTo(b), ends[1].distanceTo(a)),
        );
        if (!(off <= band)) {
            errors.push(`HalfEdge ${id}: a row edge does not end at its vertices (off by ${off.toExponential(2)} > ${band.toExponential(2)})`);
        }
    }
    return errors;
}
