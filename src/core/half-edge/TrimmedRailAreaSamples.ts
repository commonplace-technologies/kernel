/**
 * The area of a `trimmed-rail` face (`TrimmedRail.regionMeasure`): the
 * triangle rule it integrates each `(u, v)` triangle with, and the
 * boundary samples of its two passes.
 */
import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import type { UvPoint } from '../math/RuledStripTrim';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { conicWalksForward, tessellateHalfEdge } from './EdgeTessellation';
import type { ArcCurve, EllipseCurve } from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { pointOnEllipse } from '../math/EllipseMath';
import { edgeDeviation, type ChordDeviation } from './RenderDeviation';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { projectToRailPair, railPairPoint, type RailPairValue } from '../math/RailPairSurface';
import { segDistance as distanceToSegment } from '../math/CurveExtent';
import { rulingMeetsSharedRim, sharedRimPoints } from './SharedRimPoint';

/**
 * Degree-4 symmetric quadrature on a triangle (6 points).
 * @internal
 */
export const TRI_QUAD: ReadonlyArray<readonly [number, number, number]> = (() => {
    const a1 = 0.445948490915965, w1 = 0.223381589678011;
    const a2 = 0.091576213509771, w2 = 0.109951743655322;
    return [
        [a1, a1, w1], [a1, 1 - 2 * a1, w1], [1 - 2 * a1, a1, w1],
        [a2, a2, w2], [a2, 1 - 2 * a2, w2], [1 - 2 * a2, a2, w2],
    ] as const;
})();

/**
 * An edge's samples for one pass of the area, which extrapolates from two
 * (Richardson): that holds only when the second pass halves each of the
 * first pass's chords. A curve two surfaces share (`surface-intersection`)
 * is chorded from its chart nodes, refined only where a span's midpoint
 * sags past the deviation, so the nodes alone may hold both passes'
 * deviations: the second pass then repeats the first and the error stays
 * (OCCT `bopcut_simple/ZH3`, a cone band cut by a box's walls: 1.8e-5 of
 * the area over). Its first pass is that chording at `first`; the second
 * cuts each curved chord at the point of the curve as far from both its
 * ends, so each chord's sliver quarters. Its own parameter will not do:
 * it is not arc length, least of all near where two equal cylinders touch
 * (`bopcut_simple/ZD9`). Any other edge is chorded at `deviation`.
 * @internal
 */
export function cutCurveAreaSamples(
    mesh: HalfEdgeMesh, he: HalfEdge, deviation: ChordDeviation, first: ChordDeviation, pass: 1 | 2,
): Vector3[] {
    const c = he.curve;
    if (c.type === 'arc' || c.type === 'ellipse') return conicAreaSamples(mesh, he, c, first, pass);
    if (c.type === 'line' && he.face?.surface.kind === 'trimmed-rail') {
        // Read as the curve the face across reads it as, when the line lies on neither surface (`SharedRimPoint.ts`).
        return sharedRimPoints(he, lineAreaSamples(he, he.face.surface.rails, edgeDeviation(first, he), pass));
    }
    const impl = c.type === 'surface-intersection' ? surfaceIntersectionImplOrNull() : null;
    const origin = he.twin?.vertex.position;
    if (c.type !== 'surface-intersection' || !impl || !origin || c.nodes.length < 2) return tessellateHalfEdge(he, deviation, mesh);
    const spans = c.nodes.length - 1;
    const at = (k: number, l: number): Vector3 => impl.pointsAt(c, [(k + l) / spans])[0];
    const dev = edgeDeviation(first, he);
    // As `SurfaceIntersectionImpl.polyline`, keeping each chord's span and
    // parameters: a seam span joins two copies of one point, a ruling is
    // straight.
    // The second pass is the first's chording with each chord cut: the
    // first pass of this edge, just taken, is kept for it.
    const kept = pass === 2 ? FIRST_PASS.get(he) : undefined;
    FIRST_PASS.delete(he);
    const reuse = kept && kept.curve === c && kept.dev === dev ? kept : null;
    const pts: Vector3[] = reuse ? reuse.pts : [at(0, 0)];
    const chords: Chord[] = reuse ? reuse.chords : [];
    const refine = (k: number, l0: number, l1: number, p0: Vector3, p1: Vector3, depth: number): void => {
        const lm = 0.5 * (l0 + l1);
        const mid = depth < MAX_REFINE_DEPTH ? at(k, lm) : null;
        if (!mid || distanceToSegment(mid, p0, p1) <= dev) { pts.push(p1); chords.push({ k, l0, l1 }); return; }
        refine(k, l0, lm, p0, mid, depth + 1);
        refine(k, lm, l1, mid, p1, depth + 1);
    };
    for (let k = 0; !reuse && k < spans; k++) {
        if (c.hold[k] === 'seam') continue;
        const p1 = at(k, 1);
        if (c.hold[k] === 'ruling') { pts.push(p1); chords.push(null); continue; }
        refine(k, 0, 1, pts[pts.length - 1], p1, 0);
    }
    if (pass === 1) FIRST_PASS.set(he, { curve: c, dev, pts: pts.slice(), chords });
    let out = pts;
    if (pass === 2) {
        out = [pts[0]];
        chords.forEach((ch, i) => {
            if (ch) out.push(equidistant(at, ch.k, ch.l0, ch.l1, pts[i], pts[i + 1]));
            out.push(pts[i + 1]);
        });
    }
    if (out[0].distanceToSquared(origin) > out[0].distanceToSquared(he.vertex.position)) out.reverse();
    out[0] = origin.clone();
    out[out.length - 1] = he.vertex.position.clone();
    return out;
}

/**
 * A conic edge's samples for one pass: the first pass's chord count (its
 * render tessellation at `first`, uniform in the conic's parameter), the
 * second pass twice that, so each chord is halved. Chorded at each pass's
 * own deviation, the two counts are each rounded up on their own: a short
 * edge is one chord in both and the extrapolation keeps its whole sliver
 * (OCCT `boptuc_simple/ZC5`, a box's corners cut off by a cylinder: each
 * small cylinder face 7e-5 of its area over, the volume 2.9e-6 under).
 */
function conicAreaSamples(
    mesh: HalfEdgeMesh, he: HalfEdge, c: ArcCurve | EllipseCurve, first: ChordDeviation, pass: 1 | 2,
): Vector3[] {
    const origin = he.twin?.vertex.position;
    if (!origin) return tessellateHalfEdge(he, first, mesh);
    const chords = Math.max(1, tessellateHalfEdge(he, first, mesh).length - 1) * pass;
    const forward = conicWalksForward(he, c, origin, he.vertex.position);
    const out: Vector3[] = [];
    for (let i = 0; i <= chords; i++) {
        const t = forward ? i / chords : 1 - i / chords;
        out.push(c.type === 'arc' ? pointOnArc(c, t) : pointOnEllipse(c, t));
    }
    out[0] = origin.clone();
    out[chords] = he.vertex.position.clone();
    return out;
}

/**
 * A straight edge's samples for one pass. A line on a rail pair's surface
 * is straight in `(u, v)` only along a ruling or a straight rail; across
 * the rulings (a cut a Boolean sewed along another solid's straight edge)
 * its pre-image bows, and a tiling that chorded it once in `(u, v)` lost
 * or gained the sliver between: the union of a twisted loft with a box
 * read 8e-5 of its volume short in one operand order and not the other,
 * where the same seam kept the other solid's surface-intersection curve
 * (fuzz hunt 4293349a53). The first pass halves the line until each
 * chord's `(u, v)` midpoint lands within `dev` of the surface point under
 * the line's midpoint; the second halves each chord again.
 */
function lineAreaSamples(he: HalfEdge, rails: RailPairValue, dev: number, pass: 1 | 2): Vector3[] {
    const p0 = he.twin?.vertex.position;
    if (!p0) return [he.vertex.position.clone()];
    const p1 = he.vertex.position;
    const out: Vector3[] = [p0.clone()];
    const refine = (a: Vector3, b: Vector3, ua: { u: number; v: number }, ub: { u: number; v: number }, depth: number): void => {
        const mid = a.clone().add(b).multiplyScalar(0.5);
        // Across a closed band's seam the two `(u, v)` are a turn apart: no midpoint to read.
        if (depth < MAX_LINE_DEPTH && Math.abs(ua.u - ub.u) < 0.5) {
            const um = projectToRailPair(rails, mid, { u: 0.5 * (ua.u + ub.u), v: 0.5 * (ua.v + ub.v) });
            const chordMid = railPairPoint(rails, 0.5 * (ua.u + ub.u), 0.5 * (ua.v + ub.v));
            if (chordMid.distanceTo(railPairPoint(rails, um.u, um.v)) > dev) {
                refine(a, mid, ua, um, depth + 1);
                refine(mid, b, um, ub, depth + 1);
                return;
            }
        }
        if (pass === 2) out.push(mid);
        out.push(b.clone());
    };
    refine(p0, p1, projectToRailPair(rails, p0), projectToRailPair(rails, p1), 0);
    return out;
}

/** Halvings of a straight edge's first pass at most (`lineAreaSamples`). */
const MAX_LINE_DEPTH = 8;

type Chord = { k: number; l0: number; l1: number } | null;
/** Each edge's last first pass, for the second (taken next, on the same curve at the same deviation). */
const FIRST_PASS = new WeakMap<HalfEdge, { curve: unknown; dev: number; pts: Vector3[]; chords: Chord[] }>();

const MAX_REFINE_DEPTH = 10;
/** Steps {@link equidistant} takes at most. */
const BISECTIONS = 30;
/** {@link equidistant} stops at this fraction of the chord's square, or of the span's parameter: where bisection's thirty halvings left it. */
const EQUIDISTANT_REL = 2 ** -BISECTIONS;

/**
 * The point of span `k` between `l0` and `l1` as far from `p0` (at `l0`)
 * as from `p1` (at `l1`): the root of `d(l) = |p − p0|² − |p − p1|²`,
 * which runs from `−|p1 − p0|²` to `+|p1 − p0|²` across the chord, by
 * regula falsi kept from stalling (Illinois): each step a curve point,
 * and a few steps where bisection took thirty.
 */
function equidistant(
    at: (k: number, l: number) => Vector3, k: number, l0: number, l1: number, p0: Vector3, p1: Vector3,
): Vector3 {
    const L2 = p0.distanceToSquared(p1);
    let lo = l0, hi = l1, dLo = -L2, dHi = L2;
    let side = 0;
    let p = p0;
    for (let i = 0; i < BISECTIONS; i++) {
        const l = dHi > dLo ? lo - dLo * (hi - lo) / (dHi - dLo) : 0.5 * (lo + hi);
        p = at(k, l);
        const d = p.distanceToSquared(p0) - p.distanceToSquared(p1);
        if (Math.abs(d) <= EQUIDISTANT_REL * L2 || hi - lo <= EQUIDISTANT_REL * (l1 - l0)) break;
        if (d < 0) {
            lo = l; dLo = d;
            if (side === -1) dHi *= 0.5;
            side = -1;
        } else {
            hi = l; dHi = d;
            if (side === 1) dLo *= 0.5;
            side = 1;
        }
    }
    return p;
}

/**
 * `v` where the ruling at `p`'s `u` (a column of `frame`) meets the
 * straight edge `he`; `p`'s own `v` when `he` is not a line, runs along
 * the ruling, or meets it outside the patch. Unless the rails are
 * parallel, a line across the rulings is a curve in `(u, v)`, so a column
 * crossing read off its `(u, v)` chord (`splitAtCells`) stands off the
 * line, and the face across, which reads the same samples, is bent: a
 * flat side of a box united with a loft enclosed 0.0097 less than the
 * kernel's volume (fuzz hunt bucket d51db0e2ea). The row-crossing
 * counterpart is left to the chord.
 * @internal
 */
export function rulingMeetsLine(frame: { at(u: number, v: number): Vector3 }, p: UvPoint, he: HalfEdge): number {
    if (he.curve.type !== 'line' || !he.twin) return p[1];
    const a = he.twin.vertex.position;
    const e = new Vector3().subVectors(he.vertex.position, a);
    const A = frame.at(p[0], 0);
    const d = new Vector3().subVectors(frame.at(p[0], 1), A);
    // The nearest points of `A + v·d` and `a + s·e`.
    const w = new Vector3().subVectors(A, a);
    const dd = d.dot(d), de = d.dot(e), ee = e.dot(e);
    const den = dd * ee - de * de;
    const sin = TOLERANCES.ruledIntersectionNearTangentSin;
    if (!(den > sin * sin * dd * ee)) return p[1];
    const v = (de * e.dot(w) - ee * d.dot(w)) / den;
    const eps = TOLERANCES.railSurfaceParam;
    // On the curve the face across reads the line as, where it lies on neither surface (`SharedRimPoint.ts`).
    return v >= -eps && v <= 1 + eps ? rulingMeetsSharedRim((u, s) => frame.at(u, s), p[0], Math.min(1, Math.max(0, v)), he) : p[1];
}
