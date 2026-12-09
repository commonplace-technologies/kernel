/**
 * ADR-027 L4 — the derivation of a Loft along guide rails, shared by the
 * build (`LoftRails.ts`) and the ADR-091 band-4 re-fit (registered in the
 * lazy developed-arc chunk as `DevelopedArcImpl.loftRailRefit`, the
 * `RevolutionPatchRefit` pattern; the record itself is eager, in
 * `LoftResample.ts`).
 *
 * ## The derivation
 *
 * A loft without rails pairs corner `i` of each profile with corner `i` of
 * the next, and its stations are the profiles: `B_i(s) = (1 − s)·P_j[i] +
 * s·P_{j+1}[i]`. A rail on corner `c` is a curve from `P_j[c]` to
 * `P_{j+1}[c]` (through every profile between). Its stations are its own
 * cut points: the ends of its edges, and of quarter-turn pieces of an arc
 * or ellipse; with several rails, the union of theirs, read by arc-length
 * fraction `s` along each rail, so a station is at the same `s` on every
 * rail. At a station the rail corner is the rail's point, and every other
 * corner moves as the rails do:
 *
 *     pos_i(s) = B_i(s) + Σ_c w_ic · (r_c(s) − B_c(s))
 *
 * with the weights `w_i` constant: corner `i` takes the rail before it and
 * the rail after it round the source profile, `1 − f` and `f` with `f` the
 * source perimeter's fraction from one to the other (one rail: all of it).
 * Between two stations, in each piece's own parameter `τ`, `s` runs
 * linearly, so `B` is linear in `τ` and corner `i`'s wall edge is
 *
 *     track_i(τ) = L_i(τ) + Σ_c w_ic · ρ_c(τ),   L_i linear,
 *
 * an affine combination of the rail pieces `ρ_c`. Its rulings to the next
 * corner are straight at every `τ`, so every wall is `ruled` between two
 * tracks, exactly, whatever they are. A track is carried exactly where an
 * existing curve kind holds it ({@link trackCurve}):
 *
 * - every `ρ_c` a line: a line;
 * - every `ρ_c` a line or a cubic Bézier: a cubic Bézier (the sum of
 *   control points, plus `L` at `0, 1/3, 2/3, 1`);
 * - every `ρ_c` the same arc or ellipse up to a translation, and `L`
 *   constant: that curve translated. One rail with profiles that are
 *   translates of each other along it is this case (a Sweep's path
 *   motion, read as a Loft).
 *
 * - every curved `ρ_c` an arc or ellipse turning by the same angle, the
 *   rest lines: a rational cubic (2026-11-28). Here `s` runs linearly in
 *   the conics' rational parameter, not their angle: each conic piece is
 *   `N(t)/W(t)` with one denominator `W` (its weights `1, cos(Δ/2), 1`
 *   depend only on the turn `Δ`), so `track = (L·W + Σ w·N)/W`, a cubic
 *   numerator over `W` raised to a cubic. The walls beside such a track
 *   are ruled at equal `t`, which a `ruled` face does not read (it walks
 *   an arc by its angle): each is the rational bicubic patch of the two
 *   edges' homogeneous nets blended linearly across, its rulings straight
 *   ({@link applyLoftRailTracks}). An arc rail to a smaller profile is
 *   this case.
 *
 * - otherwise (two arcs turning by different angles, an arc beside a
 *   cubic Bézier rail, a rational or general-degree Bézier rail): a
 *   rational Bézier of general degree over the product of the pieces'
 *   distinct denominators (2026-12-06, `LoftRailGeneralTrack.ts`). A wall
 *   with a conic long edge is then carried by value, a `trimmed-rail` on
 *   its two long edges in the shared parameter; a wall of two Bézier
 *   edges is `ruled` on them.
 *
 * Only where none of these holds (a guard: no rail kind the loft takes
 * reaches it) are the stations between made 15° apart on the arc and the
 * other corners' edges their chords; the build reports how many intervals
 * that was, and the tool says so.
 *
 * Every operation is affine, so a whole-solid Move, Rotate or Scale
 * commutes with the derivation and a carried loft re-fits to where it is.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { LINE_CURVE, normalizeArcBasis, type ArcCurve, type BezierCurve, type EdgeCurve, type EllipseCurve, type RationalBezierCubic } from './EdgeCurve';
import { pointOnRationalBezier } from '../math/RationalBezierMath';
import type { FaceSurface, RationalBezierBicubicPatchFaceSurface } from './FaceSurface';
import { patchMidNormal, reversePatchU } from './PatchNetOps';
import { ellipseLength, normalizeConic, pointOnEllipse } from '../math/EllipseMath';
import { pointOnArc } from '../math/ArcMath';
import { pointOnBezier } from '../math/BezierMath';
import { makeQuadRuledSurface } from './FaceSurface';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { LoftRailBaselineEntry, LoftRailDemotion, LoftRailRecord } from './LoftResample';
import { collectVertexRing } from './VertexRing';
import { bezierNet, generalTrack, generalWall, reversedBezier, subBezier, translatedBezier, type GeneralTrackCurve } from './LoftRailGeneralTrack';
import { railPoint } from '../math/RailPairScale';
import { isBezierKind, type BezierKindCurve } from './EdgeCurve';

/**
 * A rail edge's curve kinds a Loft follows.
 * @internal
 */
export type RailCurve = ArcCurve | EllipseCurve | BezierKindCurve;

/**
 * A piece of a rail, `a` to `b`; `curve` (`null`: straight) has `t = 0` at `a`.
 * @internal
 */
export interface RailPiece {
    readonly a: Vector3;
    readonly b: Vector3;
    readonly curve: RailCurve | null;
}

/**
 * A wall edge's curve kinds: a rail's, or the rational cubic of a track
 * beside conic rails.
 * @internal
 */
export type TrackCurve = RailCurve | RationalBezierCubic | GeneralTrackCurve;

/** @internal */
export function trackCurvePoint(c: TrackCurve, t: number): Vector3 {
    if (c.type === 'rational-bezier-cubic') return pointOnRationalBezier(c, t);
    if (c.type === 'bezier-general' || c.type === 'rational-bezier-general') return railPoint(c, t);
    return railCurvePoint(c, t);
}

/** @internal */
export function isRailCurve(c: EdgeCurve): c is RailCurve {
    return c.type === 'arc' || c.type === 'ellipse' || isBezierKind(c);
}

/** Is a rail piece's curve an arc or an ellipse? */
function isConic(c: RailCurve | null): c is ArcCurve | EllipseCurve {
    return c !== null && (c.type === 'arc' || c.type === 'ellipse');
}

/** @internal */
export function railCurvePoint(c: RailCurve, t: number): Vector3 {
    if (c.type === 'arc') return pointOnArc(c, t);
    if (c.type === 'ellipse') return pointOnEllipse(c, t);
    return c.type === 'bezier-cubic' ? pointOnBezier(c, t) : railPoint(c, t);
}

function reversed(c: RailCurve): RailCurve {
    if (!isConic(c)) return reversedBezier(c);
    const start = c.startAngle + c.sweepAngle;
    return c.type === 'arc'
        ? { ...c, center: c.center.clone(), normal: c.normal.clone(), refAxis: c.refAxis.clone(), startAngle: start, sweepAngle: -c.sweepAngle }
        : { ...c, center: c.center.clone(), axisU: c.axisU.clone(), axisV: c.axisV.clone(), startAngle: start, sweepAngle: -c.sweepAngle };
}

/**
 * An edge's curve as the piece from `a` to `b`, or `null` for a curve kind
 * a rail cannot be (a trim, a rational or general Bézier).
 * @internal
 */
export function railPieceOf(curve: EdgeCurve, a: Vector3, b: Vector3): RailPiece | null {
    if (curve.type === 'line') return { a, b, curve: null };
    if (!isRailCurve(curve)) return null;
    const fwd = railCurvePoint(curve, 0).distanceToSquared(a) <= railCurvePoint(curve, 1).distanceToSquared(a);
    return { a, b, curve: fwd ? curve : reversed(curve) };
}

/** The point of a cubic's blossom at `(u0, u1, u2)`. */
function blossom(p: readonly Vector3[], u: readonly number[]): Vector3 {
    let pts = p.map((q) => q.clone());
    for (const t of u) pts = pts.slice(0, -1).map((q, i) => q.clone().lerp(pts[i + 1], t));
    return pts[0];
}

/**
 * The piece of `p` over its own `[t0, t1]`: the same curve, cut.
 * @internal
 */
export function subPiece(p: RailPiece, t0: number, t1: number): RailPiece {
    const at = (t: number) => (t === 0 ? p.a.clone() : t === 1 ? p.b.clone()
        : p.curve ? railCurvePoint(p.curve, t) : p.a.clone().lerp(p.b, t));
    const a = at(t0), b = at(t1);
    const c = p.curve;
    if (!c) return { a, b, curve: null };
    if (!isConic(c) && c.type !== 'bezier-cubic') return { a, b, curve: subBezier(c, t0, t1) };
    if (c.type === 'bezier-cubic') {
        const ctl = c.controls;
        return {
            a, b, curve: {
                type: 'bezier-cubic',
                controls: [a.clone(), blossom(ctl, [t0, t0, t1]), blossom(ctl, [t0, t1, t1]), b.clone()],
            },
        };
    }
    const startAngle = c.startAngle + t0 * c.sweepAngle;
    const sweepAngle = (t1 - t0) * c.sweepAngle;
    return {
        a, b, curve: c.type === 'arc'
            ? normalizeArcBasis({ ...c, startAngle, sweepAngle })
            : normalizeConic({ ...c, startAngle, sweepAngle }),
    };
}

/** The turn of an arc or ellipse piece, radians; 0 for the others. */
function turnOf(p: RailPiece): number {
    return isConic(p.curve) ? Math.abs(p.curve.sweepAngle) : 0;
}

/** Chords a cubic's length is summed over. */
const BEZIER_LENGTH_CHORDS = 32;

function lengthOf(p: RailPiece): number {
    const c = p.curve;
    if (!c) return p.a.distanceTo(p.b);
    if (c.type === 'arc') return c.radius * Math.abs(c.sweepAngle);
    if (c.type === 'ellipse') return ellipseLength(c);
    let len = 0;
    let prev = p.a;
    for (let k = 1; k <= BEZIER_LENGTH_CHORDS; k++) {
        const q = railCurvePoint(c, k / BEZIER_LENGTH_CHORDS);
        len += q.distanceTo(prev);
        prev = q;
    }
    return len;
}

/**
 * Cut each arc or ellipse piece into pieces of at most a quarter-turn.
 * @internal
 */
export function quarterTurnPieces(pieces: readonly RailPiece[]): RailPiece[] {
    const out: RailPiece[] = [];
    for (const p of pieces) {
        const n = Math.max(1, Math.ceil(turnOf(p) / (Math.PI / 2) - TOLERANCES.derivedFollowRel));
        for (let k = 0; k < n; k++) out.push(n === 1 ? p : subPiece(p, k / n, (k + 1) / n));
    }
    return out;
}

/** The faceted fallback's station spacing on an arc or ellipse: 15°. */
const FACETED_STEP = Math.PI / 12;

function translated(c: RailCurve, d: Vector3): RailCurve {
    if (!isConic(c)) return translatedBezier(c, d);
    return c.type === 'arc'
        ? normalizeArcBasis({ ...c, center: c.center.clone().add(d) })
        : normalizeConic({ ...c, center: c.center.clone().add(d) });
}

/** Are two conics the same curve up to a translation? */
function sameShape(x: RailCurve, y: RailCurve, tol: number, angTol: number): boolean {
    if (x.type === 'arc' && y.type === 'arc') {
        return Math.abs(x.radius - y.radius) <= tol && x.normal.distanceTo(y.normal) <= angTol
            && x.refAxis.distanceTo(y.refAxis) <= angTol && Math.abs(x.startAngle - y.startAngle) <= angTol
            && Math.abs(x.sweepAngle - y.sweepAngle) <= angTol;
    }
    if (x.type === 'ellipse' && y.type === 'ellipse') {
        return x.axisU.distanceTo(y.axisU) <= tol && x.axisV.distanceTo(y.axisV) <= tol
            && Math.abs(x.startAngle - y.startAngle) <= angTol && Math.abs(x.sweepAngle - y.sweepAngle) <= angTol;
    }
    return false;
}

/** The cubic Bézier controls of a piece (a line's are its thirds). */
function cubicControls(p: RailPiece): Vector3[] | null {
    if (!p.curve) return [0, 1, 2, 3].map((m) => p.a.clone().lerp(p.b, m / 3));
    return p.curve.type === 'bezier-cubic' ? p.curve.controls.map((q) => q.clone()) : null;
}

/**
 * Corner `i`'s wall edge over one interval (the module doc's
 * `track_i`): `contrib` its rails' pieces with their weights, `lin0` and
 * `lin1` the linear part at the interval's ends, `a` and `b` the edge's
 * ends. A curve where an existing kind carries it, `null` for a line,
 * `undefined` when none does.
 * @internal
 */
export function trackCurve(
    contrib: readonly { w: number; piece: RailPiece }[],
    lin0: Vector3,
    lin1: Vector3,
    a: Vector3,
    b: Vector3,
    tol: number,
): TrackCurve | null | undefined {
    if (contrib.every(({ piece }) => !piece.curve)) return null;
    const polys = contrib.map(({ piece }) => cubicControls(piece));
    if (polys.every(Boolean)) {
        const controls = [0, 1, 2, 3].map((m) => {
            const q = lin0.clone().lerp(lin1, m / 3);
            contrib.forEach(({ w }, k) => q.addScaledVector(polys[k]![m], w));
            return q;
        });
        controls[0] = a.clone();
        controls[3] = b.clone();
        return { type: 'bezier-cubic', controls: controls as BezierCurve['controls'] };
    }
    const first = contrib[0].piece.curve;
    const angTol = TOLERANCES.derivedFollowRel;
    if (!isConic(first) || lin0.distanceTo(lin1) > tol
        || !contrib.every(({ piece }) => piece.curve && sameShape(first, piece.curve, tol, angTol))) {
        return rationalTrack(contrib, lin0, lin1, a, b, tol) ?? anyDenominatorTrack(contrib, lin0, lin1, a, b, tol);
    }
    // Σ w·(C + (c_k − C)) = C + Σ w·(c_k − C): `first` translated.
    const d = lin0.clone();
    for (const { w, piece } of contrib) d.addScaledVector(new Vector3().subVectors((piece.curve as ArcCurve | EllipseCurve).center, first.center), w);
    const out = translated(first, d);
    return railCurvePoint(out, 0).distanceTo(a) <= tol && railCurvePoint(out, 1).distanceTo(b) <= tol ? out : undefined;
}

/**
 * A rail piece as a homogeneous Bézier in the parameter the tracks are
 * ruled by: a line's ends, a conic's rational quadratic, a cubic's
 * controls. `null` for a conic of a half-turn or more.
 */
function pieceNet(piece: RailPiece): H4[] | null {
    const c = piece.curve;
    if (!c) return [[piece.a.x, piece.a.y, piece.a.z, 1], [piece.b.x, piece.b.y, piece.b.z, 1]];
    if (!isConic(c)) return bezierNet(c, piece.a);
    return conicNet(piece);
}

/**
 * The track over pieces that do not share a denominator, as a rational
 * Bézier of general degree (`LoftRailGeneralTrack.ts`).
 */
function anyDenominatorTrack(
    contrib: readonly { w: number; piece: RailPiece }[],
    lin0: Vector3,
    lin1: Vector3,
    a: Vector3,
    b: Vector3,
    tol: number,
): TrackCurve | undefined {
    const nets = contrib.map(({ w, piece }) => ({ w, net: pieceNet(piece) }));
    if (nets.some(({ net }) => !net)) return undefined;
    return generalTrack(nets as { w: number; net: H4[] }[], lin0, lin1, a, b, tol);
}

/** A homogeneous control: `w·P` and `w`. */
type H4 = [number, number, number, number];

/**
 * The rational quadratic of a conic piece in its rational parameter,
 * walked from `piece.a`: homogeneous controls. `null` for a turn of a
 * half or more.
 */
function conicNet(piece: RailPiece): H4[] | null {
    const c = piece.curve;
    if (!isConic(c)) return null;
    const d = Math.abs(c.sweepAngle);
    if (!(d > 0) || d >= Math.PI) return null;
    const p0 = railCurvePoint(c, 0), m = railCurvePoint(c, 0.5), p2 = railCurvePoint(c, 1);
    const w = Math.cos(d / 2);
    // The tangents at the ends meet on the ray from the center through the middle.
    const p1 = c.center.clone().add(m.sub(c.center).divideScalar(w));
    return [[p0.x, p0.y, p0.z, 1], [p1.x * w, p1.y * w, p1.z * w, w], [p2.x, p2.y, p2.z, 1]];
}

/** A homogeneous Bézier of degree 2 raised to a cubic. */
function raiseQuadratic([a, b, c]: readonly H4[]): H4[] {
    const mix = (x: H4, y: H4, f: number): H4 => x.map((v, n) => (1 - f) * v + f * y[n]) as H4;
    return [[...a] as H4, mix(a, b, 2 / 3), mix(b, c, 1 / 3), [...c] as H4];
}

/**
 * The common-denominator track (the module doc's rational case): every
 * curved piece a conic of one turn, so one `W`. `undefined` when the
 * pieces do not share it.
 */
function rationalTrack(
    contrib: readonly { w: number; piece: RailPiece }[],
    lin0: Vector3,
    lin1: Vector3,
    a: Vector3,
    b: Vector3,
    tol: number,
): RationalBezierCubic | undefined {
    const nets = contrib.map(({ piece }) => (piece.curve ? conicNet(piece) : null));
    const conics = nets.filter((x): x is H4[] => x !== null);
    if (conics.length === 0 || conics.length !== contrib.filter(({ piece }) => piece.curve).length) return undefined;
    const W = conics[0][1][3];
    if (!conics.every((n) => Math.abs(n[1][3] - W) <= TOLERANCES.derivedFollowRel)) return undefined;
    // A linear `ℓ(t)` (ends `l0`, `l1`) times `W(t)` (1, W, 1), as a cubic.
    const timesW = (l0: Vector3, l1: Vector3): H4[] => {
        const k = (x: Vector3, f: number): H4 => [x.x * f, x.y * f, x.z * f, f];
        const add = (x: H4, y: H4): H4 => x.map((v, n) => v + y[n]) as H4;
        return [k(l0, 1), add(k(l0, (2 * W) / 3), k(l1, 1 / 3)), add(k(l0, 1 / 3), k(l1, (2 * W) / 3)), k(l1, 1)];
    };
    const num: H4[] = timesW(lin0, lin1);
    contrib.forEach(({ w, piece }, k) => {
        const n = nets[k];
        const part = n ? raiseQuadratic(n) : timesW(piece.a, piece.b);
        // A rail's homogeneous part scaled by its weight; only the point part adds.
        for (let m = 0; m < 4; m++) for (let x = 0; x < 3; x++) num[m][x] += w * part[m][x];
    });
    const weights = [1, (1 + 2 * W) / 3, (2 * W + 1) / 3, 1] as const;
    const controls = num.map((h, m) => new Vector3(h[0], h[1], h[2]).divideScalar(weights[m]));
    if (controls[0].distanceTo(a) > tol || controls[3].distanceTo(b) > tol) return undefined;
    controls[0] = a.clone();
    controls[3] = b.clone();
    return {
        type: 'rational-bezier-cubic',
        controls: controls as unknown as RationalBezierCubic['controls'],
        weights: [...weights] as unknown as RationalBezierCubic['weights'],
    };
}

/**
 * A wall edge's curve as a homogeneous cubic in the parameter the rational
 * track is ruled by, walked from `from`: a line's thirds, a conic in its
 * rational parameter (raised), a cubic as it is. `null` for another kind.
 */
function wallNet(c: EdgeCurve, from: Vector3, to: Vector3): H4[] | null {
    const flipIf = (net: H4[], start: Vector3): H4[] => {
        const p0 = new Vector3(net[0][0], net[0][1], net[0][2]).divideScalar(net[0][3]);
        const p3 = new Vector3(net[3][0], net[3][1], net[3][2]).divideScalar(net[3][3]);
        return p0.distanceToSquared(start) <= p3.distanceToSquared(start) ? net : [...net].reverse();
    };
    if (c.type === 'line') {
        return [0, 1, 2, 3].map((m) => { const q = from.clone().lerp(to, m / 3); return [q.x, q.y, q.z, 1] as H4; });
    }
    if (c.type === 'arc' || c.type === 'ellipse') {
        const piece = railPieceOf(c, from, to);
        const n = piece && conicNet(piece);
        return n ? raiseQuadratic(n) : null;
    }
    if (c.type === 'bezier-cubic' || c.type === 'rational-bezier-cubic') {
        const w = c.type === 'rational-bezier-cubic' ? c.weights : [1, 1, 1, 1];
        return flipIf(c.controls.map((q, m) => [q.x * w[m], q.y * w[m], q.z * w[m], w[m]] as H4), from);
    }
    return isBezierKind(c) ? bezierNet(c, from) : null;
}

/**
 * The wall between two long edges `left` (from `l0` to `l1`) and `right`
 * (`r0` to `r1`) ruled at equal rational parameter: the bicubic patch of
 * their homogeneous nets blended linearly across (raised to a cubic),
 * facing the way `corners` (the wall's loop) runs. `null` when an edge is
 * not one {@link wallNet} reads.
 */
function rationalWall(
    left: EdgeCurve, l0: Vector3, l1: Vector3,
    right: EdgeCurve, r0: Vector3, r1: Vector3,
    corners: readonly Vector3[],
): FaceSurface | null {
    const A = wallNet(left, l0, l1), B = wallNet(right, r0, r1);
    if (!A || !B) return null;
    // A track of degree past 3: a wall with a conic long edge by value, a
    // wall of two Bézier edges ruled on them (each read at its own `t`,
    // the one they share).
    if (A.length !== 4 || B.length !== 4) {
        const conic = (c: EdgeCurve) => c.type === 'arc' || c.type === 'ellipse';
        return conic(left) || conic(right) ? generalWall(A, B, corners) : null;
    }
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        const f = i / 3;
        for (let j = 0; j < 4; j++) {
            const h = A[j].map((x, n) => (1 - f) * x + f * B[j][n]);
            controls.push(new Vector3(h[0], h[1], h[2]).divideScalar(h[3]));
            weights.push(h[3]);
        }
    }
    const surface: RationalBezierBicubicPatchFaceSurface = { kind: 'rational-bezier-bicubic-patch', controls, weights };
    const n = new Vector3();
    for (let i = 0; i < corners.length; i++) {
        const p = corners[i], q = corners[(i + 1) % corners.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    return patchMidNormal(surface).dot(n) < 0 ? reversePatchU(surface) : surface;
}

/**
 * Each corner's rails and weights: `[a, b, f]`, `1 − f` of rail corner
 * `a`'s move and `f` of `b`'s, `f` the fraction of the source perimeter
 * from `a` to the corner over that from `a` to `b` (forward round the
 * loop). A rail corner is `[c, c, 0]`.
 * @internal
 */
export function railWeights(source: readonly Vector3[], rails: readonly number[]): [number, number, number][] {
    const n = source.length;
    const isRail = new Set(rails);
    const out: [number, number, number][] = [];
    for (let i = 0; i < n; i++) {
        if (isRail.has(i)) { out.push([i, i, 0]); continue; }
        let a = i;
        while (!isRail.has(a)) a = (a + n - 1) % n;
        let b = i;
        while (!isRail.has(b)) b = (b + 1) % n;
        // The perimeter forward from `a` to `b` (all of it for one rail), and to `i`.
        let along = 0, total = 0, k = a;
        do {
            total += source[k].distanceTo(source[(k + 1) % n]);
            k = (k + 1) % n;
            if (k === i) along = total;
        } while (k !== b);
        out.push([a, b, a === b || total <= 0 ? 0 : along / total]);
    }
    return out;
}

/** Corner `i`'s linear part `B_i(s) − Σ w·B_c(s)` between profiles `p0`, `p1`. */
function linearPart(i: number, w: readonly [number, number, number], p0: readonly Vector3[], p1: readonly Vector3[], s: number): Vector3 {
    const B = (k: number) => p0[k].clone().lerp(p1[k], s);
    const [a, b, f] = w;
    return B(i).addScaledVector(B(a), -(1 - f)).addScaledVector(B(b), -f);
}

/** Corner `i` at blend `s`, the rails at `railAt` (by corner). */
function stationPoint(i: number, w: readonly [number, number, number], p0: readonly Vector3[], p1: readonly Vector3[], s: number, railAt: (c: number) => Vector3): Vector3 {
    const [a, b, f] = w;
    if (a === i) return railAt(i).clone();
    return linearPart(i, w, p0, p1, s).addScaledVector(railAt(a), 1 - f).addScaledVector(railAt(b), f);
}

/** Corner `i`'s track over one interval (rail corners: the rail's piece). */
function cornerTrack(
    i: number, w: readonly [number, number, number], piece: (c: number) => RailPiece,
    p0: readonly Vector3[], p1: readonly Vector3[], s0: number, s1: number, a: Vector3, b: Vector3, tol: number,
): TrackCurve | null | undefined {
    const [ra, rb, f] = w;
    if (ra === i) return piece(i).curve;
    const contrib = (ra === rb ? [{ w: 1, piece: piece(ra) }] : [{ w: 1 - f, piece: piece(ra) }, { w: f, piece: piece(rb) }])
        .filter(({ w: x }) => x > 0);
    return trackCurve(contrib, linearPart(i, w, p0, p1, s0), linearPart(i, w, p0, p1, s1), a, b, tol);
}

/**
 * What {@link planLoftRails} lays out.
 * @internal
 */
export interface LoftRailPlan {
    /** Every station's ring, source order; `rings[0]` the source profile. */
    readonly rings: Vector3[][];
    /** Per station, the blend within its profile segment (0 at a profile). */
    readonly s: number[];
    /** The stations that are profiles. */
    readonly profiles: number[];
    /** `tracks[k][i]`: corner `i`'s edge from station `k` to `k + 1` (`null`: straight). */
    readonly tracks: (TrackCurve | null)[][];
    /** Corner weights ({@link railWeights}). */
    readonly weights: [number, number, number][];
    /** How many intervals were faceted (no kind carries a track exactly). */
    readonly faceted: number;
}

/**
 * A tolerance in the scale of these points.
 * @internal
 */
export function scaleTolerance(points: Iterable<Vector3>): number {
    let first: Vector3 | null = null;
    let extent = 0;
    for (const p of points) {
        if (!first) first = p;
        else extent = Math.max(extent, p.distanceTo(first));
    }
    return Math.max(TOLERANCES.derivedLookupFloor, TOLERANCES.derivedFollowRel * extent);
}

/**
 * Lay out the stations and wall edges of a loft through `profiles` (the
 * source first, every ring in its corner order) along `rails`:
 * `rails[r].segments[j]` is rail `r`'s pieces from profile `j` to `j + 1`.
 * @internal
 */
export function planLoftRails(
    profiles: readonly (readonly Vector3[])[],
    rails: readonly { corner: number; segments: readonly (readonly RailPiece[])[] }[],
): LoftRailPlan {
    const n = profiles[0].length;
    const corners = rails.map((r) => r.corner);
    const weights = railWeights(profiles[0], corners);
    const tol = scaleTolerance(profiles.flat());
    const rings: Vector3[][] = [profiles[0].map((p) => p.clone())];
    const s: number[] = [0];
    const stationProfiles = [0];
    const tracks: (TrackCurve | null)[][] = [];
    let faceted = 0;
    for (let j = 0; j + 1 < profiles.length; j++) {
        const p0 = profiles[j], p1 = profiles[j + 1];
        const segs = rails.map((r) => quarterTurnPieces(r.segments[j]));
        // Each rail's cut points by arc-length fraction; their union.
        const fracs = segs.map((pieces) => {
            const lens = pieces.map(lengthOf);
            const total = lens.reduce((x, y) => x + y, 0);
            let acc = 0;
            return [0, ...lens.map((l) => (acc += l) / total)];
        });
        const union = [...new Set(fracs.flat())].sort((x, y) => x - y)
            .filter((u, k, all) => k === 0 || u - all[k - 1] > TOLERANCES.derivedFollowRel);
        union[union.length - 1] = 1;
        for (let q = 0; q + 1 < union.length; q++) {
            const u0 = union[q], u1 = union[q + 1];
            // Each rail's piece over [u0, u1].
            const sub = new Map<number, RailPiece>();
            segs.forEach((pieces, r) => {
                const f = fracs[r];
                let m = 0;
                while (m + 1 < pieces.length && f[m + 1] <= u0 + TOLERANCES.derivedFollowRel) m++;
                const span = f[m + 1] - f[m];
                const t0 = Math.max(0, Math.min(1, (u0 - f[m]) / span));
                const t1 = Math.max(0, Math.min(1, (u1 - f[m]) / span));
                sub.set(corners[r], t0 === 0 && t1 === 1 ? pieces[m] : subPiece(pieces[m], t0 <= TOLERANCES.derivedFollowRel ? 0 : t0, t1 >= 1 - TOLERANCES.derivedFollowRel ? 1 : t1));
            });
            const ringAt = (s1: number, at: (c: number) => Vector3) =>
                Array.from({ length: n }, (_, i) => stationPoint(i, weights[i], p0, p1, s1, at));
            const head = rings[rings.length - 1];
            const tail = q + 2 === union.length ? p1.map((p) => p.clone()) : ringAt(u1, (c) => sub.get(c)!.b);
            const exact = Array.from({ length: n }, (_, i) =>
                cornerTrack(i, weights[i], (c) => sub.get(c)!, p0, p1, u0, u1, head[i], tail[i], tol));
            if (exact.every((t) => t !== undefined)) {
                tracks.push(exact as (TrackCurve | null)[]);
                rings.push(tail);
                s.push(q + 2 === union.length ? 0 : u1);
                continue;
            }
            // Faceted: stations FACETED_STEP apart on the rails' arcs.
            faceted++;
            const turn = Math.max(...[...sub.values()].map(turnOf));
            const F = Math.max(2, Math.ceil(turn / FACETED_STEP - TOLERANCES.derivedFollowRel));
            for (let m = 0; m < F; m++) {
                const piece = new Map<number, RailPiece>();
                for (const [c, p] of sub) piece.set(c, subPiece(p, m / F, (m + 1) / F));
                const sa = u0 + (u1 - u0) * (m / F), sb = u0 + (u1 - u0) * ((m + 1) / F);
                const a = rings[rings.length - 1];
                const last = m + 1 === F;
                const b = last ? tail : ringAt(sb, (c) => piece.get(c)!.b);
                tracks.push(Array.from({ length: n }, (_, i) =>
                    cornerTrack(i, weights[i], (c) => piece.get(c)!, p0, p1, sa, sb, a[i], b[i], tol) ?? null));
                rings.push(b);
                s.push(last && q + 2 === union.length ? 0 : sb);
            }
        }
        stationProfiles.push(rings.length - 1);
    }
    return { rings, s, profiles: stationProfiles, tracks, weights, faceted };
}

/**
 * Make `tracks` the wall edges between `ring` vertices (corners in `keep`
 * left as they are), and re-tag every wall they bound. Returns the walls.
 * @internal
 */
export function applyLoftRailTracks(
    mesh: HalfEdgeMesh,
    rings: readonly (readonly Vertex[])[],
    tracks: readonly (readonly (TrackCurve | null)[])[],
    keep: ReadonlySet<number> = new Set(),
): Face[] {
    const walls = new Set<Face>();
    // The walls beside a rational track, with the interval they span.
    const rational = new Map<Face, number>();
    for (let k = 0; k < tracks.length; k++) {
        for (let i = 0; i < tracks[k].length; i++) {
            const h = mesh.findHalfEdge(rings[k][i], rings[k + 1][i]);
            if (!h?.twin) throw new Error(`Loft: station ${k} corner ${i} has no wall edge.`);
            const c = tracks[k][i];
            if (!keep.has(i) && (c || h.curve.type !== 'line')) {
                h.curve = c ?? LINE_CURVE;
                h.twin.curve = h.curve;
            }
            for (const f of [h.face, h.twin.face]) {
                if (!f) continue;
                walls.add(f);
                if (h.curve.type === 'rational-bezier-cubic' || h.curve.type === 'rational-bezier-general' || h.curve.type === 'bezier-general') rational.set(f, k);
            }
        }
    }
    for (const f of walls) {
        const hes = mesh.getFaceHalfEdges(f, 'outer');
        if (hes.length !== 4 || f.innerLoops.length > 0) { mesh.reindexFace(f); continue; }
        const k = rational.get(f);
        const patch = k === undefined ? null : rationalWallOf(mesh, f, rings[k], rings[k + 1]);
        f.surface = patch ?? makeQuadRuledSurface(hes);
        mesh.reindexFace(f);
    }
    return [...walls];
}

/** {@link rationalWall} of a quad wall between rings `a` and `b`; `null` if it is not one. */
function rationalWallOf(mesh: HalfEdgeMesh, f: Face, a: readonly Vertex[], b: readonly Vertex[]): FaceSurface | null {
    const longs: { from: Vertex; to: Vertex; curve: EdgeCurve }[] = [];
    for (const h of mesh.getFaceHalfEdges(f, 'outer')) {
        const o = h.twin?.vertex;
        if (!o) return null;
        const i = a.indexOf(o), j = b.indexOf(h.vertex);
        if (i >= 0 && i === j) longs.push({ from: o, to: h.vertex, curve: h.curve });
        const i2 = a.indexOf(h.vertex), j2 = b.indexOf(o);
        if (i2 >= 0 && i2 === j2) longs.push({ from: h.vertex, to: o, curve: h.curve });
    }
    if (longs.length !== 2) return null;
    const [L, R] = longs;
    const corners = mesh.getFaceVertices(f, 'outer').map((v) => v.position);
    return rationalWall(L.curve, L.from.position, L.to.position, R.curve, R.from.position, R.to.position, corners);
}

/** Reindex the moved vertices and the edges and faces round them. */
function reindexMoved(mesh: HalfEdgeMesh, moved: ReadonlySet<Vertex>): void {
    const faces = new Set<Face>();
    for (const v of moved) {
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
        for (const h of collectVertexRing(v, mesh.halfEdges.size + 1, 'LoftRailMath')) {
            for (const e of [h, h.twin]) {
                if (!e?.twin) continue;
                mesh.spatialIndex.update({ id: e.id, position: e.twin.vertex.position, type: 'edge', start: e.twin.vertex.position, end: e.vertex.position });
                if (e.face) faces.add(e.face);
            }
        }
    }
    for (const f of faces) mesh.reindexFace(f);
}

/**
 * ADR-091 band 4 — re-run a rail loft's derivation after an edit of a
 * rail or a profile (see `LoftRailRecord`). The rail curves are re-fitted
 * by the curve rule first (`refitCurves`, the seam's
 * `CurveReconciler.reconcileCurvesOf`). Returns `null` when it re-fitted,
 * `'kept'` when nothing derived had to change, else why it demotes (with
 * nothing moved).
 * @internal
 */
export function refitLoftRail(
    mesh: HalfEdgeMesh,
    rec: LoftRailRecord,
    before: LoftRailBaselineEntry,
    refitCurves?: (mesh: HalfEdgeMesh, halfEdgeIds: ReadonlySet<string>) => unknown,
): LoftRailDemotion | 'kept' | null {
    // A record read from a file is checked here, not on load (first paint).
    const n = rec.rings[0]?.length ?? 0;
    const K = rec.rings.length - 1;
    const shapeOk = K >= 1 && n >= 3 && rec.rings.every((r) => r.length === n)
        && Array.isArray(rec.s) && rec.s.length === K + 1 && Array.isArray(rec.profiles) && rec.profiles.length >= 2
        && rec.profiles[0] === 0 && rec.profiles[rec.profiles.length - 1] === K
        && rec.profiles.every((p, j) => Number.isInteger(p) && (j === 0 || p > rec.profiles[j - 1]))
        && Array.isArray(rec.rails) && rec.rails.length > 0 && rec.rails.every((c) => Number.isInteger(c) && c >= 0 && c < n)
        && Array.isArray(rec.weights) && rec.weights.length === n
        && rec.weights.every((w) => Array.isArray(w) && w.length === 3 && rec.rails.includes(w[0]) && rec.rails.includes(w[1]))
        && Array.isArray(rec.edges) && rec.edges.length === K * rec.rails.length;
    if (!shapeOk) return 'stale';
    const V = rec.rings.map((ring) => ring.map((id) => mesh.vertices.get(id)!));
    const tol = scaleTolerance(before.pos.values());
    const moved = (v: Vertex) => v.position.distanceTo(before.pos.get(v.id)!) > tol;
    const isRail = new Set(rec.rails);
    const edge = (k: number, i: number): HalfEdge | null => mesh.findHalfEdge(V[k][i], V[k + 1][i]);
    // 1. The rails' curves, re-fitted by the curve rule where their ends moved.
    const railEdges: HalfEdge[] = [];
    for (let k = 0; k < K; k++) {
        for (const c of rec.rails) {
            const h = edge(k, c);
            const named = mesh.halfEdges.get(rec.edges[railEdges.length]);
            if (!h || (named !== h && named !== h.twin)) return 'stale';
            railEdges.push(h);
        }
    }
    const endsMoved = new Set(railEdges.filter((h) => moved(h.vertex) || moved(h.twin!.vertex)).map((h) => h.id));
    if (endsMoved.size > 0) refitCurves?.(mesh, endsMoved);
    const pieces = new Map<string, RailPiece>();
    for (let k = 0; k < K; k++) {
        for (const c of rec.rails) {
            const h = edge(k, c)!;
            const a = V[k][c].position, b = V[k + 1][c].position;
            const p = railPieceOf(h.curve, a, b);
            if (!p || (p.curve && (railCurvePoint(p.curve, 0).distanceTo(a) > tol || railCurvePoint(p.curve, 1).distanceTo(b) > tol))) return 'curve-not-refit';
            pieces.set(`${k}:${c}`, p);
        }
    }
    // 2. Where every derived vertex goes, and every derived edge's curve.
    const segOf = (k: number) => {
        let j = 0;
        while (j + 2 < rec.profiles.length && rec.profiles[j + 1] <= k) j++;
        return j;
    };
    const blend = (k: number, j: number) => (k === rec.profiles[j] ? 0 : k === rec.profiles[j + 1] ? 1 : rec.s[k]);
    const profileRing = (j: number) => V[rec.profiles[j]].map((v) => v.position);
    const isProfile = new Set(rec.profiles);
    const target = new Map<Vertex, Vector3>();
    for (let k = 0; k <= K; k++) {
        if (isProfile.has(k)) continue;
        const j = segOf(k);
        const p0 = profileRing(j), p1 = profileRing(j + 1);
        for (let i = 0; i < V[k].length; i++) {
            if (isRail.has(i)) continue;
            target.set(V[k][i], stationPoint(i, rec.weights[i], p0, p1, blend(k, j), (c) => V[k][c].position));
        }
    }
    // A derived vertex moved on its own: its edit wins.
    for (const [v, p] of target) if (moved(v) && v.position.distanceTo(p) > tol) return 'derived-edited';
    const curves: { k: number; i: number; curve: TrackCurve | null }[] = [];
    for (let k = 0; k < K; k++) {
        const j = segOf(k);
        const p0 = profileRing(j), p1 = profileRing(j + 1);
        for (let i = 0; i < V[k].length; i++) {
            if (isRail.has(i)) continue;
            const h = edge(k, i);
            if (!h) return 'stale';
            const a = target.get(V[k][i]) ?? V[k][i].position;
            const b = target.get(V[k + 1][i]) ?? V[k + 1][i].position;
            const c = cornerTrack(i, rec.weights[i], (r) => pieces.get(`${k}:${r}`)!, p0, p1, blend(k, j), blend(k + 1, j), a, b, tol);
            if (c === undefined && h.curve.type !== 'line') return 'not-exact';
            curves.push({ k, i, curve: c ?? null });
        }
    }
    // 3. Apply.
    const shifted = new Set<Vertex>();
    for (const [v, p] of target) {
        if (v.position.distanceTo(p) > tol) {
            v.position.copy(p);
            shifted.add(v);
        }
    }
    const tracks: (TrackCurve | null)[][] = Array.from({ length: K }, () => V[0].map(() => null));
    for (const { k, i, curve } of curves) tracks[k][i] = curve;
    const changedCurves = curves.some(({ k, i, curve }) => {
        const h = edge(k, i)!;
        return curve ? !sameCurve(h.curve, curve, tol) : h.curve.type !== 'line';
    });
    const railChanged = railEdges.some((h, m) => h.curve !== before.curves[m]);
    if (shifted.size === 0 && !changedCurves && !railChanged) return 'kept';
    applyLoftRailTracks(mesh, V, tracks, isRail);
    reindexMoved(mesh, shifted);
    return null;
}

/** Are two curves the same within `tol` (by their points)? */
function sameCurve(x: EdgeCurve, y: TrackCurve, tol: number): boolean {
    if (!(isRailCurve(x) || isBezierKind(x)) || x.type !== y.type) return false;
    for (const t of [0, 1 / 3, 2 / 3, 1]) if (trackCurvePoint(x, t).distanceTo(trackCurvePoint(y, t)) > tol) return false;
    return true;
}
