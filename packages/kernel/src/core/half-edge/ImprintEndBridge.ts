/**
 * A cut that ends on one face's edge a little short of where that edge
 * reaches the other face's outline, the two surfaces grazing along the
 * edge (`SolidImprint.ts`, step 2): the stretch of the edge from the cut's
 * end to that outline, laid on the other face.
 *
 * Where the curve two faces share meets the edge of one of them at a
 * grazing angle, every point of that edge near the meeting lies on both
 * surfaces to within `tol`, and the solve ends the curve anywhere in that
 * run: up to about √(tol · size) from the true end. When the true end is
 * where the edge crosses the other face's outline (a pushed cutter's two
 * walls, their shared edge meeting the host's rim), the cut on the other
 * face stops short of its outline, a loose line, and the host's edge is
 * cut at the curve's end and at the crossing, a stretch no edge of the
 * cutter partners (ABC 00066670: a 6.7e-7 arc of a 5e-3 rim either side
 * of the crossing, the push refused `imprint:unpartnered`). That stretch
 * is the rest of the cut: imprinted on the other face it joins the cut to
 * the outline, and partners the host's stretch.
 *
 * Exact (R1): the bridge is a slice of the edge's own curve, kept only
 * where the edge there lies inside the other face (`clipToFacesOf`) and
 * every interior sample lies on its surface within `tol` (the ends are the
 * cut's end and a point of the outline, each already on it).
 *
 * Only where the outline crosses the edge in its interior: where the edge
 * ends on the outline, at its own face's corner, that corner is the cut's
 * true end and no bridge is laid (ABC 00061028).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face } from './HalfEdgeMesh';
import { clipToFacesOf, loopCurve, onImprintEdgeInterior, sliceImprintCurve, type ImprintCurve } from './Imprint';
import { imprintCurvePoint } from './ImprintCurvePoint';
import { loopEdges, type SolidImprintFace } from './TangentContact';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { projectToSurface } from '../math/SurfaceProjection';
import { boxDiag } from '../math/CurveSurfaceSolve';

/** Welds within which a cut's end is its face's corner solved a hair short. */
const CORNER_HAIR_WELDS = 4;
/** Samples of a bridge read against the other face's surface. */
const BRIDGE_SAMPLES = 8;
/** Samples of an edge's curve searched for a point's parameter. */
const PARAM_SAMPLES = 64;
/** Rounds of golden-section refinement of that parameter. */
const REFINE_ROUNDS = 48;

/**
 * The parameter of `at`'s point nearest `p`, and how far that point is from `p`.
 * @internal
 */
export function nearestParam(at: (t: number) => Vector3, p: Vector3): { t: number; d: number } {
    let k = 0, best = Infinity;
    for (let i = 0; i <= PARAM_SAMPLES; i++) {
        const d = at(i / PARAM_SAMPLES).distanceToSquared(p);
        if (d < best) { best = d; k = i; }
    }
    const g = (Math.sqrt(5) - 1) / 2;
    let a = Math.max(0, (k - 1) / PARAM_SAMPLES), b = Math.min(1, (k + 1) / PARAM_SAMPLES);
    for (let i = 0; i < REFINE_ROUNDS; i++) {
        const c = b - g * (b - a), d = a + g * (b - a);
        if (at(c).distanceToSquared(p) < at(d).distanceToSquared(p)) b = d; else a = c;
    }
    const t = (a + b) / 2;
    return { t, d: at(t).distanceTo(p) };
}

/** Does every interior sample of `ic` lie on `side`'s surface within `tol`? */
function onSurface(ic: ImprintCurve, side: SolidImprintFace, faces: ReadonlyMap<string, Face>, tol: number): boolean {
    const m = cachedFaceModel(side.face, { faces }, faceModel);
    const at = imprintCurvePoint(ic, side.mesh);
    if (typeof m === 'string' || !at) return false;
    for (let i = 1; i < BRIDGE_SAMPLES; i++) {
        const p = at(i / BRIDGE_SAMPLES);
        const d = m.plane ? Math.abs(m.plane.n.dot(p) - m.plane.d) : m.surf ? projectToSurface(m.surf, p).dist : Infinity;
        if (!(d <= tol)) return false;
    }
    return true;
}

/**
 * The bridges onto `onto` (one of `pair`) for the ends of `pieces` (the
 * clipped cuts of the pair's curve). For an end on an edge of the other
 * face, short of `onto`'s outline: the stretch of that edge from the end
 * to where it reaches `onto`'s outline, at most √(tol · size) away (`size`
 * the other face's extent), when every point of it lies on `onto`'s
 * surface. `inOnto`, when given, is `onto`'s containment read already
 * (the imprint's pass reads each face's once). `earlier`: the pair's cuts
 * laid before `pieces`; an end of one within the band along the same edge
 * is bridged to as the outline is.
 * @internal
 */
export function bridgesOnto(
    pieces: readonly ImprintCurve[], pair: readonly SolidImprintFace[], onto: SolidImprintFace,
    faces: ReadonlyMap<string, Face>, tol: number, inOnto?: (p: Vector3) => 'inside' | 'outside' | 'indeterminate', earlier: readonly ImprintCurve[] = [],
): ImprintCurve[] {
    const from = pair.find((s) => s.face !== onto.face);
    if (!from || pieces.length === 0) return [];
    const model = cachedFaceModel(from.face, { faces }, faceModel);
    if (typeof model === 'string') return [];
    const band = Math.sqrt(tol * boxDiag(model.bounds));
    const edges = loopEdges(from);
    const outline = loopEdges(onto);
    if (edges.some((h) => h.curve.type === 'surface-trim')) return []; // lies on its host alone
    const curves = new Map<number, ImprintCurve>(); // the edges the ends lie on, each read once
    const out: ImprintCurve[] = [];
    for (const c of pieces) {
        if (c.start.distanceTo(c.end) <= tol) continue; // closed: no end
        for (const e of [c.start, c.end]) {
            // Already on `onto`'s outline: the cut reaches it.
            if (outline.some((h) => h.vertex.position.distanceTo(e) <= tol || onImprintEdgeInterior(onto.mesh, h, e, tol))) continue;
            const k = edges.findIndex((h) => onImprintEdgeInterior(from.mesh, h, e, tol));
            if (k < 0) continue;
            const lc = curves.get(k) ?? loopCurve(from.mesh, edges[k]);
            curves.set(k, lc);
            const at = imprintCurvePoint(lc, from.mesh);
            if (!at) continue;
            const pe = nearestParam(at, e);
            if (pe.d > tol) continue;
            // The edge within `band` of the end either way, clipped to `onto`.
            const w = band / Math.max(curveLength(at), band);
            const t0 = Math.max(0, pe.t - w), t1 = Math.min(1, pe.t + w);
            const window = sliceImprintCurve(lc, t0, t1, at(t0), at(t1), from.mesh);
            if (!window) continue;
            // The stretch of the edge on `onto` that holds the end, and its
            // nearer end on `onto`'s outline: where the cut should have ended.
            let v: Vector3 | null = null, toCut = false;
            for (const q of clipToFacesOf(from.mesh, window, [onto], { sharpEnds: true, ...(inOnto ? { inFace: [inOnto] } : {}) })) {
                const [s0, s1] = [nearestParam(at, q.start).t, nearestParam(at, q.end).t].sort((x, y) => x - y);
                if (!(s0 < pe.t && pe.t < s1)) continue;
                for (const x of [q.start, q.end]) {
                    const gap = x.distanceTo(e);
                    const onOutline = outline.some((h) => h.vertex.position.distanceTo(x) <= tol || onImprintEdgeInterior(onto.mesh, h, x, tol));
                    if (gap > tol && gap <= band && onOutline && (!v || gap < v.distanceTo(e))) v = x;
                }
                // No outline between: the pair's curve crosses the edge and
                // comes back within the band, an earlier cut of the pair ending
                // there, both solved short along the graze (fuzz hunt
                // fb9ff3ce53: a frustum's wall 9e-8 past a box's edge over
                // 8e-4). The stretch between the two ends joins them, laid
                // once, by the later cut.
                for (const c2 of v ? [] : earlier) for (const x of pieces.includes(c2) ? [] : [c2.start, c2.end]) {
                    const tx = nearestParam(at, x).t, gap = x.distanceTo(e);
                    if (gap > tol && gap <= band && tx > s0 && tx < s1 && at(tx).distanceTo(x) <= tol && (!v || gap < v.distanceTo(e))) { v = x; toCut = true; }
                }
            }
            // Where the edge ends at the outline (a corner of its own face)
            // within a few welds of the cut's end, the cut's end is that
            // corner solved a hair short, and the corner already ends the
            // edge: a bridge there is a sliver seam the other operand has no
            // edge for (ABC 00061028: 1.8e-7, `unpartnered`). Farther, the
            // solve ended short along a grazing stretch, and the bridge is
            // the rest of the cut (fuzz hunt fb9ff3ce53: 14 welds).
            if (!v || (!toCut && v.distanceTo(e) <= CORNER_HAIR_WELDS * tol && edges.some((h) => h.vertex.position.distanceTo(v!) <= tol))) continue;
            const pv = nearestParam(at, v);
            const [a, b, p0, p1] = pe.t <= pv.t ? [pe.t, pv.t, e, v] : [pv.t, pe.t, v, e];
            const bridge = sliceImprintCurve(lc, a, b, p0, p1, from.mesh);
            if (bridge && onSurface(bridge, onto, faces, tol)) out.push(bridge);
        }
    }
    return out;
}

/** The length of the curve `at` traces over `[0, 1]`, from samples. */
function curveLength(at: (t: number) => Vector3): number {
    let len = 0;
    for (let i = 1; i <= PARAM_SAMPLES; i++) len += at(i / PARAM_SAMPLES).distanceTo(at((i - 1) / PARAM_SAMPLES));
    return len;
}
