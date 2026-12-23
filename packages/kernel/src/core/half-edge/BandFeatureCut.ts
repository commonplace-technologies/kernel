/**
 * ADR-108 K7 item (1) — a cut that runs through a decal or a window on a
 * band cuts the feature too, so the band can be divided round it.
 *
 * The band's own cut is in 3D (an arc, an ellipse, a curve the faces
 * share). A feature on the band (a `host-patch` disc or pane, offset 0)
 * takes its edges as `surface-trim` curves in the band's `(u, v)` (rule
 * 18), so the stretch of the cut lying on the feature is restated there:
 * a `uv-line` when it is straight in `(u, v)` (a cut in step with the
 * band's rulings or rails: a plate across a cylinder, a slanted plane
 * through a cone's ruling). The feature is imprinted with it under the
 * decal rule first, its rim split where the cut crosses it; the band is
 * then cut as when the feature was among the faces cut
 * (`BandFeatures.featuresLeftOut`), its stretches ending on that rim.
 *
 * A stretch that is not straight in `(u, v)` leaves the feature whole and
 * the band refused `band-hosts-features`, as before.
 * @internal
 */
import { Box3, Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import type { ImprintCurve, ImprintOptions, ImprintResult } from './Imprint';
import { imprintCurvePoint } from './ImprintCurvePoint';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { railPairOfFace } from './RailPairOfFace';
import { hasRails } from './FaceSurface';
import { projectToRailPair, railPairPoint, type RailPairValue } from '../math/RailPairEval';
import { preparedContainment } from './FaceContainment';
import { bindSurfaceTrimHost, type SurfaceTrim } from './EdgeCurve';
import { activeWeldTolerance } from './Cutter';
import { BAND_FEATURE_UV_MARGIN } from '../math/tolerances/halfEdge';
import { hypot2 } from '../math/hypot';

/** Points read along a curve for the stretches on a feature (a decal spans a few hundredths of a turn). */
const FEATURE_CLIP_SAMPLES = 2048;
/** Points read along each rim edge of a feature for its box. */
const FEATURE_RIM_SAMPLES = 16;
/** Points read along a stretch to check it is straight in the band's `(u, v)`. */
const STRAIGHT_SAMPLES = 16;
/** Halvings that put a stretch's end on the feature's rim. */
const RIM_HALVINGS = 52;

type ImprintFn = (mesh: HalfEdgeMesh, curves: readonly ImprintCurve[], faces: readonly Face[], opts?: ImprintOptions) => ImprintResult;
type SliceFn = (ic: ImprintCurve, t0: number, t1: number, p0: Vector3, p1: Vector3, mesh: HalfEdgeMesh) => ImprintCurve | null;

/** The parameter spans of `at` lying on the face `inside` reads. A closed curve's span across `t = 0` is one span. */
function spansOn(at: (t: number) => Vector3, inside: (p: Vector3) => boolean, closed: boolean): Array<[number, number]> {
    const n = FEATURE_CLIP_SAMPLES;
    const flags = Array.from({ length: n + 1 }, (_, i) => inside(at(i / n)));
    const edge = (i: number): number => {
        let lo = (i - 1) / n, hi = i / n;
        const inLo = flags[i - 1];
        for (let k = 0; k < RIM_HALVINGS; k++) {
            const m = 0.5 * (lo + hi);
            if (inside(at(m)) === inLo) lo = m; else hi = m;
        }
        return 0.5 * (lo + hi);
    };
    const spans: Array<[number, number]> = [];
    let start: number | null = flags[0] ? 0 : null;
    for (let i = 1; i <= n; i++) {
        if (flags[i] && !flags[i - 1]) start = edge(i);
        if (!flags[i] && flags[i - 1] && start !== null) { spans.push([start, edge(i)]); start = null; }
    }
    if (start !== null) spans.push([start, 1]);
    // Round a closed curve, the last span runs on into the first.
    if (closed && spans.length > 1 && spans[0][0] === 0 && spans[spans.length - 1][1] === 1) {
        const last = spans.pop()!;
        spans[0] = [last[0], spans[0][1] + 1];
    }
    return spans;
}

/**
 * A conic stretch (an arc or an ellipse) carried on all the way round: the
 * face × face curve of a plate and a band stops at a feature's rim (the
 * band has a hole there), and the stretch across the feature is the rest
 * of the same conic.
 */
function wholeTurn(ic: ImprintCurve): ImprintCurve {
    const c = ic.curve;
    if ((c.type !== 'arc' && c.type !== 'ellipse') || Math.abs(c.sweepAngle) >= 2 * Math.PI) return ic;
    return { curve: { ...c, sweepAngle: Math.sign(c.sweepAngle) * 2 * Math.PI }, start: ic.start.clone(), end: ic.start.clone() };
}

/** The stretch `[t0, t1]` of `at` as a `uv-line` on the band, or `null` when it is not straight in `(u, v)`. */
function uvLineOf(at: (t: number) => Vector3, t0: number, t1: number, rails: RailPairValue, band: Face): ImprintCurve | null {
    const p = (t: number): Vector3 => at(t - Math.floor(t));
    const a = projectToRailPair(rails, p(t0)), b = projectToRailPair(rails, p(t1));
    const du = b.u - a.u, dv = b.v - a.v;
    const len = hypot2(du, dv);
    if (!(len > BAND_FEATURE_UV_MARGIN)) return null;
    // The line in (u, v) must lie on the curve to the weld tolerance, in 3D: the
    // band at each sample's foot on the line is that sample.
    for (let k = 1; k < STRAIGHT_SAMPLES; k++) {
        const x = p(t0 + (k / STRAIGHT_SAMPLES) * (t1 - t0));
        const q = projectToRailPair(rails, x);
        const s = Math.min(1, Math.max(0, ((q.u - a.u) * du + (q.v - a.v) * dv) / (len * len)));
        if (railPairPoint(rails, a.u + s * du, a.v + s * dv).distanceTo(x) > activeWeldTolerance()) return null;
    }
    const curve: SurfaceTrim = { type: 'surface-trim', hostFaceId: band.id, uvCurve: { type: 'uv-line', start: [a.u, a.v], end: [b.u, b.v] } };
    bindSurfaceTrimHost(curve, band);
    return { curve, start: p(t0), end: p(t1) };
}

/**
 * The stretch `[t0, t1]` of a curve as the curve itself. A stretch of a
 * whole turn ending at its start (the face × face curve began on the
 * feature's rim) ends at `t = 1`; one running on across the start is
 * `null`.
 */
function sliceOn(ic: ImprintCurve, at: (t: number) => Vector3, t0: number, t1: number, mesh: HalfEdgeMesh, slice: SliceFn): ImprintCurve | null {
    const end = t1 > 1 && at(t1 - 1).distanceTo(at(1)) <= activeWeldTolerance() ? 1 : t1;
    return end <= 1 ? slice(ic, t0, end, at(t0), at(end), mesh) : null;
}

/** Band points read across a feature's `(u, v)` box, each way, for its box in space. */
const FEATURE_BOX_GRID = 8;

/**
 * The box a feature on a band lies in: the band's surface over the
 * feature's rim's `(u, v)` box, read on a grid and grown by twice the
 * grid's own sag (a cell's middle off the mean of its corners) and the
 * weld. A rim whose `u` runs over half a turn (across the seam) is read
 * as its rim's box grown by its own size, as a feature bulges off its rim
 * on a curved band.
 */
function featureBox(mesh: HalfEdgeMesh, feature: Face, rails: RailPairValue): Box3 {
    const rims = mesh.getFaceHalfEdges(feature, 'outer').map((h) => sampleHalfEdgeUniform(h, 2 * FEATURE_RIM_SAMPLES, mesh));
    const box = new Box3().setFromPoints(rims.flat());
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity, rimSag = 0;
    for (const uv of rims.map((r) => r.map((p) => projectToRailPair(rails, p)))) {
        uv.forEach((q, k) => {
            u0 = Math.min(u0, q.u); u1 = Math.max(u1, q.u); v0 = Math.min(v0, q.v); v1 = Math.max(v1, q.v);
            if (k % 2 === 1 && k + 1 < uv.length) rimSag = Math.max(rimSag, offSegment(q, uv[k - 1]!, uv[k + 1]!));
        });
    }
    if (u0 > u1 || u1 - u0 > 0.5) return box.expandByVector(box.getSize(new Vector3())).expandByScalar(activeWeldTolerance());
    // The rim between its samples bulges past them by up to its own sag.
    u0 -= 2 * rimSag; u1 += 2 * rimSag; v0 -= 2 * rimSag; v1 += 2 * rimSag;
    const n = FEATURE_BOX_GRID;
    const at = (i: number, j: number) => railPairPoint(rails, u0 + (u1 - u0) * i / n, v0 + (v1 - v0) * j / n);
    let sag = 0;
    for (let i = 0; i <= n; i++) {
        for (let j = 0; j <= n; j++) {
            box.expandByPoint(at(i, j));
            if (i === n || j === n) continue;
            const mean = at(i, j).add(at(i + 1, j)).add(at(i, j + 1)).add(at(i + 1, j + 1)).multiplyScalar(0.25);
            sag = Math.max(sag, at(i + 0.5, j + 0.5).distanceTo(mean));
        }
    }
    return box.expandByScalar(2 * sag + activeWeldTolerance());
}

/**
 * `exact`, the feature's containment, answered first in the band's
 * `(u, v)`: the rim read as a polygon there (its samples projected onto
 * the band's rails, `projectToRailPair`), and a point further from it than
 * the polygon's own sag (each rim sample between two others off their
 * chord, doubled) plus the band's feature margin is inside or outside by
 * the even-odd rule. Nearer the rim, or a rim across the seam, `exact`
 * answers. Inverting the band at every point read along a curve was most
 * of a cut through a wall's windows.
 */
function quickContainment(
    mesh: HalfEdgeMesh, feature: Face, rails: RailPairValue, exact: (p: Vector3) => 'inside' | 'outside' | 'indeterminate',
): (p: Vector3) => 'inside' | 'outside' | 'indeterminate' {
    const loops = [feature.outerLoop, ...feature.innerLoops].filter((h): h is NonNullable<typeof h> => !!h);
    const polys: Array<Array<{ u: number; v: number }>> = [];
    let sag = 0, u0 = Infinity, u1 = -Infinity;
    for (const start of loops) {
        const dense: Array<{ u: number; v: number }> = [];
        let h = start;
        do { dense.push(...sampleHalfEdgeUniform(h, 2 * FEATURE_RIM_SAMPLES, mesh).slice(0, -1).map((p) => projectToRailPair(rails, p))); h = h.next!; } while (h && h !== start);
        for (const q of dense) { u0 = Math.min(u0, q.u); u1 = Math.max(u1, q.u); }
        const poly = dense.filter((_, i) => i % 2 === 0);
        for (let i = 1; i < dense.length; i += 2) sag = Math.max(sag, offSegment(dense[i], dense[i - 1], dense[(i + 1) % dense.length]));
        polys.push(poly);
    }
    const margin = 2 * sag + BAND_FEATURE_UV_MARGIN;
    if (polys.length === 0 || u1 - u0 > 0.5) return exact;
    return (p) => {
        const q = projectToRailPair(rails, p);
        let inside = false, near = Infinity;
        for (const poly of polys) {
            for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
                const a = poly[i], b = poly[j];
                if ((a.v > q.v) !== (b.v > q.v) && q.u < a.u + (q.v - a.v) * (b.u - a.u) / (b.v - a.v)) inside = !inside;
                near = Math.min(near, offSegment(q, a, b));
            }
        }
        return near > margin ? (inside ? 'inside' : 'outside') : exact(p);
    };
}

/** The distance in `(u, v)` from `q` to the segment `a b`. */
function offSegment(q: { u: number; v: number }, a: { u: number; v: number }, b: { u: number; v: number }): number {
    const du = b.u - a.u, dv = b.v - a.v, len2 = du * du + dv * dv;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((q.u - a.u) * du + (q.v - a.v) * dv) / len2));
    return hypot2(q.u - a.u - t * du, q.v - a.v - t * dv);
}

/**
 * Cut the features of every band among `faces` that `curves` run across
 * (and that are not among `faces` themselves) along the curves' stretches
 * on them. Returns the features' faces after the cut, to be read as cut
 * with the band. Nothing is changed for a band whose stretches are not
 * all straight in its `(u, v)`. With `only`, `curves` are that feature's
 * own (the other solid meets the feature in them, as in the exact
 * Boolean's imprint): each already runs across the feature, so it is not
 * carried on round the band as a band's curve stopping at the rim is.
 * @internal
 */
export function cutBandFeatures(
    mesh: HalfEdgeMesh, curves: readonly ImprintCurve[], faces: readonly Face[], imprint: ImprintFn, slice: SliceFn, done: readonly Face[] = [], only?: Face,
): Face[] {
    const out: Face[] = [];
    // The faces on a host, read in one pass over the faces for every band
    // (`bandFeatures` reads every half-edge and face for one band; on a
    // finely faceted part that was most of each imprint, ABC 00067941).
    // A host is a face on rails (`HostPatchSurface.hostFaceId`): with none
    // among `faces` there is nothing to read.
    const onHost = new Map<string, Face[]>();
    if (!faces.some((f) => f.surface.kind === 'trimmed-rail' || hasRails(f.surface))) return out;
    for (const f of mesh.faces.values()) {
        if (f.surface.kind !== 'host-patch') continue;
        const list = onHost.get(f.surface.hostFaceId);
        if (list) list.push(f); else onHost.set(f.surface.hostFaceId, [f]);
    }
    for (const band of faces) {
        const features = (onHost.get(band.id) ?? []).filter((f) => !faces.includes(f) && !done.includes(f) && (!only || f === only)
            && f.surface.kind === 'host-patch' && f.surface.offset === 0);
        if (features.length === 0) continue;
        const carried = railPairOfFace(band);
        if (!carried) continue;
        const plans: Array<{ feature: Face; cuts: ImprintCurve[] }> = [];
        let straight = true;
        for (const feature of features) {
            const test = quickContainment(mesh, feature, carried.rails, preparedContainment(mesh, feature));
            // Read containment only near the feature: its rim's box grown by its own size (the
            // feature bulges off its rim on a curved band), and by the weld tolerance.
            const box = featureBox(mesh, feature, carried.rails);
            const cuts: ImprintCurve[] = [];
            for (const ic0 of curves) {
                const ic = only ? ic0 : wholeTurn(ic0); // a band's curve stops at the feature's rim; the feature's own does not
                const at = imprintCurvePoint(ic, mesh);
                if (!at) continue;
                const closed = ic.start.distanceTo(ic.end) <= activeWeldTolerance();
                for (const [t0, t1] of spansOn(at, (p) => box.containsPoint(p) && test(p) === 'inside', closed)) {
                    // Straight in (u, v): a trim on the band. Else the curve itself, lying on it
                    // (rule 18 reads it there), unless the stretch runs across the curve's start.
                    const c = uvLineOf(at, t0, t1, carried.rails, band) ?? sliceOn(ic, at, t0, t1, mesh, slice);
                    if (!c) { straight = false; break; }
                    cuts.push(c);
                }
            }
            if (cuts.length > 0) plans.push({ feature, cuts });
        }
        if (!straight || plans.length === 0) continue;
        for (const { feature, cuts } of plans) {
            const r = imprint(mesh, cuts, [feature], { decal: true });
            out.push(...r.faces.flatMap((x) => x.pieces));
        }
    }
    return out;
}
