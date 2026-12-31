/**
 * Boxes that hold every point of a rail, a rail-pair surface or its
 * offset over a stretch of parameters: never a sample, so a crossing the
 * intersection solver prunes by them cannot lie outside
 * (https://github.com/commonplace-technologies/kernel/issues/729).
 *
 * | What | Bound |
 * |---|---|
 * | segment | its two ends |
 * | arc, ellipse | the chord box widened by the sagitta (at most a half turn), else the whole curve's box |
 * | Bézier kinds | the control hull (weights positive) |
 * | `trim-rim` rail `S(uv(t)) + d·N(uv(t))` | the host's box over the rail's `(u, v)` reach, plus `d` times a box of the host's unit normal there |
 * | `patch-intersection` rail | the curve's dense polyline over the stretch, widened by how far the curve leaves it (the bound `clearOf` already reads) |
 * | offset `S + d·N` of a rail pair | the base's box plus `d` times its normal box |
 *
 * **Derivatives** are boxed exactly by kind: a segment's is constant, an
 * arc's or an ellipse's is an arc again (its axes turned a quarter and
 * scaled by the sweep), a rational Bézier's is `(X′ − C·w′) / w` read by
 * interval arithmetic over the hodograph's control hull and the weights.
 * **The unit normal** `(S_u × S_v) / |S_u × S_v|` over a piece is then
 * the interval cross product divided by the interval of its length; it
 * shrinks with the piece, which a box grown by the whole offset never
 * does (subdivision could not finish there). Where the cross product's
 * box holds the origin, the normal is any unit vector.
 *
 * Pure math: no mesh.
 * @internal
 */
import { Vector3 } from './linear';
import type { RailCurveValue, RailPairValue, RailTrimRim } from './RailPairSurface';
import type { PatchIntersectionCurve } from '../half-edge/EdgeCurve';
import { ellipseMajorRadius } from './EllipseMath';
import { railPoint, trimRimEvaluator, patchIntersectionRail } from './RailPairScale';
import { FLOAT64_EPSILON, RESOLUTION_REL, TINY } from './tolerances/basis';
import * as libm from './fdlibm';

/**
 * Axis-aligned box.
 * @internal
 */
export interface Box3 {
    lo: [number, number, number];
    hi: [number, number, number];
}

/**
 * A homogeneous point `(w·x, w·y, w·z, w)`.
 * @internal
 */
export type Hom = [number, number, number, number];

/** @internal */
export function emptyBox(): Box3 {
    return { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
}

/** @internal */
export function addToBox(b: Box3, x: number, y: number, z: number): void {
    if (x < b.lo[0]) b.lo[0] = x;
    if (y < b.lo[1]) b.lo[1] = y;
    if (z < b.lo[2]) b.lo[2] = z;
    if (x > b.hi[0]) b.hi[0] = x;
    if (y > b.hi[1]) b.hi[1] = y;
    if (z > b.hi[2]) b.hi[2] = z;
}

/** @internal */
export function padBox(b: Box3, pad: number): Box3 {
    return {
        lo: [b.lo[0] - pad, b.lo[1] - pad, b.lo[2] - pad],
        hi: [b.hi[0] + pad, b.hi[1] + pad, b.hi[2] + pad],
    };
}

/** @internal */
export function boxOfVectors(pts: readonly Vector3[]): Box3 {
    const b = emptyBox();
    for (const p of pts) addToBox(b, p.x, p.y, p.z);
    return b;
}

/**
 * `α·a + β·b` for boxes, any signs (a box scaled by a negative number
 * turns over).
 * @internal
 */
export function blendBoxes(a: Box3, alpha: number, b: Box3, beta: number): Box3 {
    const out = emptyBox();
    for (let i = 0; i < 3; i++) {
        const [al, ah] = alpha >= 0 ? [alpha * a.lo[i], alpha * a.hi[i]] : [alpha * a.hi[i], alpha * a.lo[i]];
        const [bl, bh] = beta >= 0 ? [beta * b.lo[i], beta * b.hi[i]] : [beta * b.hi[i], beta * b.lo[i]];
        out.lo[i] = al + bl;
        out.hi[i] = ah + bh;
    }
    return out;
}

/** @internal */
export function hullBoxes(a: Box3, b: Box3): Box3 {
    return {
        lo: [Math.min(a.lo[0], b.lo[0]), Math.min(a.lo[1], b.lo[1]), Math.min(a.lo[2], b.lo[2])],
        hi: [Math.max(a.hi[0], b.hi[0]), Math.max(a.hi[1], b.hi[1]), Math.max(a.hi[2], b.hi[2])],
    };
}

/**
 * The common part of two boxes (empty, `lo > hi`, when they miss).
 * @internal
 */
export function meetBoxes(a: Box3, b: Box3): Box3 {
    return {
        lo: [Math.max(a.lo[0], b.lo[0]), Math.max(a.lo[1], b.lo[1]), Math.max(a.lo[2], b.lo[2])],
        hi: [Math.min(a.hi[0], b.hi[0]), Math.min(a.hi[1], b.hi[1]), Math.min(a.hi[2], b.hi[2])],
    };
}

/** The largest absolute coordinate a box reaches (for a rounding floor). */
function reachOfBox(b: Box3): number {
    return Math.max(...b.lo.map(Math.abs), ...b.hi.map(Math.abs));
}

// ─── Homogeneous Bézier curves ───────────────────────────────────────

/** @internal */
export function homOf(p: Vector3, w: number): Hom {
    return [p.x * w, p.y * w, p.z * w, w];
}

/**
 * The two halves of a homogeneous Bézier at `s`, by de Casteljau subdivision.
 * @internal
 */
export function homSplit(ctrl: readonly Hom[], s: number): [Hom[], Hom[]] {
    const n = ctrl.length;
    const b = ctrl.map((h) => h.slice() as Hom);
    const left: Hom[] = [b[0].slice() as Hom];
    const right: Hom[] = new Array<Hom>(n);
    right[n - 1] = b[n - 1].slice() as Hom;
    const r = 1 - s;
    for (let k = n - 1; k > 0; k--) {
        for (let i = 0; i < k; i++) {
            for (let d = 0; d < 4; d++) b[i][d] = r * b[i][d] + s * b[i + 1][d];
        }
        left.push(b[0].slice() as Hom);
        right[k - 1] = b[k - 1].slice() as Hom;
    }
    return [left, right];
}

/**
 * The box of a homogeneous control polygon's points (the curve's, weights positive).
 * @internal
 */
export function homBox(ctrl: readonly Hom[]): Box3 {
    const b = emptyBox();
    for (const h of ctrl) {
        // A weight run through zero past an end: no hull holds the curve there.
        if (!(h[3] > 0)) return padBox(boxOfVectors([new Vector3()]), Infinity);
        addToBox(b, h[0] / h[3], h[1] / h[3], h[2] / h[3]);
    }
    return b;
}

/**
 * The homogeneous controls of a Bézier rail over `[u0, u1]`.
 * @internal
 */
export function subBezier(
    c: Extract<RailCurveValue, { controls: readonly Vector3[] }>,
    u0: number,
    u1: number,
): Hom[] {
    const weights = 'weights' in c ? c.weights : null;
    let ctrl: Hom[] = c.controls.map((p, i) => homOf(p, weights ? weights[i] : 1));
    // de Casteljau's steps hold past the ends too (a rim on an open host can run past them, `TrimRimRail`).
    if (u0 === 0 && u1 === 1) return ctrl;
    if (u1 !== 0) {
        if (u1 !== 1) ctrl = homSplit(ctrl, u1)[0];
        if (u0 !== 0) ctrl = homSplit(ctrl, u0 / u1)[1];
    } else {
        ctrl = homSplit(ctrl, u0)[1];
        ctrl = homSplit(ctrl, (u1 - u0) / (1 - u0))[0];
    }
    return ctrl;
}

// ─── Arcs and ellipses, exactly ──────────────────────────────────────

/**
 * The box of `c + U·cos θ + V·sin θ` for `θ` between `a0` and `a1`: per
 * axis `c_k + R_k·cos(θ − φ_k)`, its ends and any crest or trough between
 * them, padded by rounding.
 * @internal
 */
export function trigBox(c: Vector3, U: Vector3, V: Vector3, a0: number, a1: number): Box3 {
    const lo = Math.min(a0, a1), hi = Math.max(a0, a1);
    const b = emptyBox();
    const cs = [c.x, c.y, c.z], us = [U.x, U.y, U.z], vs = [V.x, V.y, V.z];
    // `sinCos` answers in one scratch array: read each before the next call.
    const t0 = libm.sinCos(lo), sin0 = t0[0], cos0 = t0[1];
    const t1 = libm.sinCos(hi), sin1 = t1[0], cos1 = t1[1];
    for (let k = 0; k < 3; k++) {
        const e0 = cs[k] + us[k] * cos0 + vs[k] * sin0;
        const e1 = cs[k] + us[k] * cos1 + vs[k] * sin1;
        let mn = Math.min(e0, e1), mx = Math.max(e0, e1);
        const R = Math.sqrt(us[k] * us[k] + vs[k] * vs[k]);
        if (R > 0) {
            const phi = libm.atan2(vs[k], us[k]);
            // A crest at φ + 2πm, a trough at φ + π + 2πm inside [lo, hi]?
            const has = (at: number) => Math.ceil((lo - at) / (2 * Math.PI)) <= Math.floor((hi - at) / (2 * Math.PI));
            if (hi - lo >= 2 * Math.PI || has(phi)) mx = cs[k] + R;
            if (hi - lo >= 2 * Math.PI || has(phi + Math.PI)) mn = cs[k] - R;
        }
        b.lo[k] = mn;
        b.hi[k] = mx;
    }
    return padBox(b, 8 * FLOAT64_EPSILON * (reachOfBox(b) + Math.abs(c.length()) + TINY));
}

function arcAxes(c: Extract<RailCurveValue, { type: 'arc' | 'ellipse' }>): [Vector3, Vector3, Vector3] {
    if (c.type === 'ellipse') return [c.center, c.axisU, c.axisV];
    const U = c.refAxis.clone().multiplyScalar(c.radius);
    const V = new Vector3().crossVectors(c.normal, c.refAxis).multiplyScalar(c.radius);
    return [c.center, U, V];
}

// ─── Rail boxes ──────────────────────────────────────────────────────

/** Rail points read for a `trim-rim` rail's zero-offset twin (the point on its host). */
const onHost = new WeakMap<RailTrimRim, RailTrimRim>();

/**
 * A box holding the rail over `[u0, u1]`.
 * @internal
 */
export function railBox(c: RailCurveValue, u0: number, u1: number): Box3 {
    if (c.type === 'segment') return boxOfVectors([railPoint(c, u0), railPoint(c, u1)]);
    if (c.type === 'arc') {
        const half = Math.abs((u1 - u0) * c.sweepAngle) / 2;
        const sag = c.radius * (1 - libm.cos(Math.min(half, Math.PI / 2)));
        // Past a half turn the chord box is not enough; take the circle's box.
        if (half > Math.PI / 2) return padBox(boxOfVectors([c.center]), c.radius);
        return padBox(boxOfVectors([railPoint(c, u0), railPoint(c, u1)]), sag);
    }
    if (c.type === 'ellipse') {
        // ADR-107 — the arc's bound with the major semi-axis: the image of
        // a circular piece of sag `1 − cos(half)` lies within `a` times it
        // of the image chord.
        const a = ellipseMajorRadius(c);
        const half = Math.abs((u1 - u0) * c.sweepAngle) / 2;
        if (half > Math.PI / 2) return padBox(boxOfVectors([c.center]), a);
        return padBox(boxOfVectors([railPoint(c, u0), railPoint(c, u1)]), a * (1 - libm.cos(half)));
    }
    if (c.type === 'trim-rim') return trimRimBox(c, u0, u1);
    if (c.type === 'patch-intersection') return patchIntersectionBox(c, u0, u1);
    return homBox(subBezier(c, u0, u1));
}

/**
 * A box holding `dA/du` over `[u0, u1]`, or `null` for a rail known only
 * through its evaluator (`trim-rim`, `patch-intersection`).
 * @internal
 */
export function railDerivativeBox(c: RailCurveValue, u0: number, u1: number): Box3 | null {
    switch (c.type) {
        case 'segment': {
            const d = c.b.clone().sub(c.a);
            return boxOfVectors([d]);
        }
        case 'arc':
        case 'ellipse': {
            // d/du (C + U cos θ + V sin θ) = sweep·(V cos θ − U sin θ).
            const [, U, V] = arcAxes(c);
            const s = c.sweepAngle;
            const a0 = c.startAngle + u0 * s, a1 = c.startAngle + u1 * s;
            return trigBox(new Vector3(), V.clone().multiplyScalar(s), U.clone().multiplyScalar(-s), a0, a1);
        }
        case 'trim-rim':
        case 'patch-intersection':
            return null;
        default:
            return homDerivativeBox(subBezier(c, u0, u1), u1 - u0);
    }
}

/**
 * `C′ = (X′ − C·w′) / w` over a homogeneous Bézier piece (its own
 * parameter on `[0, 1]`, `span` long in the caller's), by interval
 * arithmetic: `X′` and `w′` from the hodograph's controls, `C` from the
 * control hull, `w` from the weights. `null` when a weight is not
 * positive.
 */
function homDerivativeBox(H: readonly Hom[], span: number): Box3 | null {
    const n = H.length - 1;
    if (n < 1 || !(span > 0)) return null;
    let wl = Infinity, wh = -Infinity;
    for (const h of H) { if (!(h[3] > 0)) return null; wl = Math.min(wl, h[3]); wh = Math.max(wh, h[3]); }
    const dX = emptyBox();
    let dwl = Infinity, dwh = -Infinity;
    for (let i = 0; i < n; i++) {
        addToBox(dX, n * (H[i + 1][0] - H[i][0]), n * (H[i + 1][1] - H[i][1]), n * (H[i + 1][2] - H[i][2]));
        const dw = n * (H[i + 1][3] - H[i][3]);
        dwl = Math.min(dwl, dw); dwh = Math.max(dwh, dw);
    }
    const C = homBox(H);
    const out = emptyBox();
    for (let k = 0; k < 3; k++) {
        const [pl, ph] = mulIntervals(C.lo[k], C.hi[k], dwl, dwh);
        const [ql, qh] = divPositive(dX.lo[k] - ph, dX.hi[k] - pl, wl, wh);
        out.lo[k] = ql / span;
        out.hi[k] = qh / span;
    }
    return padBox(out, 16 * FLOAT64_EPSILON * reachOfBox(out));
}

function mulIntervals(al: number, ah: number, bl: number, bh: number): [number, number] {
    const p = [al * bl, al * bh, ah * bl, ah * bh];
    return [Math.min(...p), Math.max(...p)];
}

/** `[al, ah] / [bl, bh]` for `0 < bl ≤ bh`. */
function divPositive(al: number, ah: number, bl: number, bh: number): [number, number] {
    return [al >= 0 ? al / bh : al / bl, ah >= 0 ? ah / bl : ah / bh];
}

// ─── Rail-pair surfaces ──────────────────────────────────────────────

/**
 * A box holding `S(u, v) = (1 − v)·A(u) + v·B(u)` over a piece: linear
 * in `v`, so the hull of the blends at the piece's two `v`.
 * @internal
 */
export function railPairBox(rails: RailPairValue, u0: number, u1: number, v0: number, v1: number): Box3 {
    const a = railBox(rails.railA, u0, u1), b = railBox(rails.railB, u0, u1);
    return hullBoxes(blendBoxes(a, 1 - v0, b, v0), blendBoxes(a, 1 - v1, b, v1));
}

/**
 * A box holding the unit front normal `(S_u × S_v)/|S_u × S_v|` of a rail
 * pair over a piece, or `null` where it cannot be told from any unit
 * vector (a rail with no derivative box, or `S_u × S_v` able to vanish).
 * On a rail that is a point (a cone's apex: `A′ = 0`) the normal is the
 * same all along each ruling, `B′ × (B − A)`, and is boxed so.
 * @internal
 */
export function railPairNormalBox(rails: RailPairValue, u0: number, u1: number, v0: number, v1: number): Box3 | null {
    const dA = railDerivativeBox(rails.railA, u0, u1), dB = railDerivativeBox(rails.railB, u0, u1);
    if (!dA || !dB) return null;
    const A = railBox(rails.railA, u0, u1), B = railBox(rails.railB, u0, u1);
    const sv = blendBoxes(B, 1, A, -1);
    let su: Box3;
    if (isZeroBox(dA)) su = dB; // n = v·(B′ × (B − A)): its direction holds for v > 0
    else if (isZeroBox(dB)) su = dA; // n = (1 − v)·(A′ × (B − A)), v < 1
    else su = hullBoxes(blendBoxes(dA, 1 - v0, dB, v0), blendBoxes(dA, 1 - v1, dB, v1));
    return unitNormalBox(su, sv);
}

/**
 * The box of `n / |n|` for `n = a × b`, `a` and `b` in the given boxes,
 * by interval arithmetic; `null` when the cross product's box holds the
 * origin.
 * @internal
 */
export function unitNormalBox(a: Box3, b: Box3): Box3 | null {
    const cross = (i: number, j: number): [number, number] => {
        const [pl, ph] = mulIntervals(a.lo[i], a.hi[i], b.lo[j], b.hi[j]);
        const [ql, qh] = mulIntervals(a.lo[j], a.hi[j], b.lo[i], b.hi[i]);
        return [pl - qh, ph - ql];
    };
    const n: Array<[number, number]> = [cross(1, 2), cross(2, 0), cross(0, 1)];
    const pad = 16 * FLOAT64_EPSILON * Math.max(...n.map(([l, h]) => Math.max(Math.abs(l), Math.abs(h))));
    for (const r of n) { r[0] -= pad; r[1] += pad; }
    // |n| over the box: from the nearest point to the origin to the farthest corner.
    let near = 0, far = 0;
    for (const [l, h] of n) {
        const d = l > 0 ? l : h < 0 ? -h : 0;
        near += d * d;
        far += Math.max(l * l, h * h);
    }
    if (!(near > 0)) return null;
    const nl = Math.sqrt(near), nh = Math.sqrt(far);
    const out = emptyBox();
    for (let k = 0; k < 3; k++) {
        const [l, h] = divPositive(n[k][0], n[k][1], nl, nh);
        out.lo[k] = Math.max(-1, l);
        out.hi[k] = Math.min(1, h);
    }
    return out;
}

/** A rail that does not move (a point rail): its derivative's box is the origin, to rounding of nothing. */
function isZeroBox(b: Box3): boolean {
    return b.lo.every((x) => Math.abs(x) <= TINY) && b.hi.every((x) => Math.abs(x) <= TINY);
}

const UNIT_BOX: Box3 = { lo: [-1, -1, -1], hi: [1, 1, 1] };

/**
 * A box holding `S + d·N` given a box of `S` and one of the unit `N`
 * (`null`: any unit vector).
 * @internal
 */
export function offsetBox(base: Box3, normal: Box3 | null, d: number): Box3 {
    if (d === 0) return base;
    return blendBoxes(base, 1, normal ?? UNIT_BOX, d);
}

// ─── Trim-rim rails ──────────────────────────────────────────────────

/**
 * How deep the quadtree a developed arc's reach is told off on may go: its
 * cells are split until each is no wider than the ball (only those that
 * meet the ball are, a few per level), so the normal's box shrinks with the
 * piece; this caps it where the ball has shrunk to rounding.
 */
const REACH_DEPTH = 48;

/**
 * A box holding a `trim-rim` rail `S(uv(t)) + d·N(uv(t))` over
 * `[t0, t1]`: the host's box over the stretch's `(u, v)` reach, plus `d`
 * times the host normal's box there. A `uv-line` or `uv-arc` gives its
 * reach exactly. A developed arc is a circle in the host's isometric
 * development, so the stretch lies within its arc length `r·Δφ / 2` of
 * its middle point, on the host: the host's cells that meet that ball
 * hold it (a quadtree on the host's domain).
 */
function trimRimBox(c: RailTrimRim, t0: number, t1: number): Box3 {
    const host = c.host;
    const uv = c.uvCurve;
    if (uv.type === 'uv-line' || uv.type === 'uv-arc') {
        let u0: number, u1: number, v0: number, v1: number;
        if (uv.type === 'uv-line') {
            const ua = uv.start[0] + t0 * (uv.end[0] - uv.start[0]), ub = uv.start[0] + t1 * (uv.end[0] - uv.start[0]);
            const va = uv.start[1] + t0 * (uv.end[1] - uv.start[1]), vb = uv.start[1] + t1 * (uv.end[1] - uv.start[1]);
            [u0, u1, v0, v1] = [Math.min(ua, ub), Math.max(ua, ub), Math.min(va, vb), Math.max(va, vb)];
        } else {
            const ctr = new Vector3(uv.center[0], uv.center[1], 0);
            const b = trigBox(ctr, new Vector3(uv.radius, 0, 0), new Vector3(0, uv.radius, 0),
                uv.startAngle + t0 * uv.sweepAngle, uv.startAngle + t1 * uv.sweepAngle);
            [u0, u1, v0, v1] = [b.lo[0], b.hi[0], b.lo[1], b.hi[1]];
        }
        // `v` is not clamped: a row can lie past the host's rails (`TrimRimRail` reads `(1 − v)·A + v·B` there).
        return hostPiecesBox(host, c.offset, uPieces(host, u0, u1), v0, v1);
    }
    // A developed arc (or a geodesic circle): a ball on the host.
    const plain = onHost.get(c) ?? (c.offset === 0 ? c : { ...c, offset: 0 });
    onHost.set(c, plain);
    const tm = (t0 + t1) / 2;
    const mid = trimRimEvaluator().point(plain, tm);
    const rho = Math.abs(uv.radius * uv.sweepAngle * (t1 - t0)) / 2;
    const r = rho * (1 + RESOLUTION_REL) + 64 * FLOAT64_EPSILON * (mid.length() + rho);
    const ball: Box3 = padBox(boxOfVectors([mid]), r);
    let out: Box3 | null = null;
    const visit = (u0: number, u1: number, v0: number, v1: number, depth: number) => {
        const s = railPairBox(host, u0, u1, v0, v1);
        if (!boxesTouch(s, ball)) return;
        if (depth < REACH_DEPTH && Math.max(...[0, 1, 2].map((k) => s.hi[k] - s.lo[k])) > r) {
            const um = (u0 + u1) / 2, vm = (v0 + v1) / 2;
            visit(u0, um, v0, vm, depth + 1); visit(um, u1, v0, vm, depth + 1);
            visit(u0, um, vm, v1, depth + 1); visit(um, u1, vm, v1, depth + 1);
            return;
        }
        const piece = offsetBox(meetBoxes(s, ball), c.offset === 0 ? null : railPairNormalBox(host, u0, u1, v0, v1), c.offset);
        out = out ? hullBoxes(out, piece) : piece;
    };
    visit(0, 1, 0, 1, 0);
    // No cell met the ball: the rim is off its host (rounding); the ball, lifted, still holds it.
    return out ?? offsetBox(ball, null, c.offset);
}

function boxesTouch(a: Box3, b: Box3): boolean {
    for (let k = 0; k < 3; k++) if (a.lo[k] > b.hi[k] || b.lo[k] > a.hi[k]) return false;
    return true;
}

/**
 * `[u0, u1]` as pieces of the host's domain `[0, 1]`: a closed band's
 * row runs on past an end by whole turns (`TrimRimRail` reads it there),
 * so a stretch past an end comes back round; on an open host it is read
 * past the end as it is.
 */
function uPieces(host: RailPairValue, u0: number, u1: number): Array<[number, number]> {
    if (u0 >= 0 && u1 <= 1) return [[u0, u1]];
    if (!closedHost(host)) return [[u0, u1]];
    if (u1 - u0 >= 1) return [[0, 1]];
    const a = u0 - Math.floor(u0), b = a + (u1 - u0);
    return b <= 1 ? [[a, b]] : [[a, 1], [0, b - 1]];
}

function closedHost(host: RailPairValue): boolean {
    const near = (c: RailCurveValue) => {
        const p = railPoint(c, 0), q = railPoint(c, 1);
        return p.distanceTo(q) <= RESOLUTION_REL * (1 + p.length());
    };
    return near(host.railA) && near(host.railB);
}

function hostPiecesBox(host: RailPairValue, d: number, us: Array<[number, number]>, v0: number, v1: number): Box3 {
    let out: Box3 | null = null;
    for (const [u0, u1] of us) {
        // On a point rail `TrimRimRail` lifts by the ruling's normal: inside the normal's box.
        const b = railPairOffsetBox(host, u0, u1, v0, v1, d, false);
        out = out ? hullBoxes(out, b) : b;
    }
    return out!;
}

/**
 * A box holding `S + d·N` of a rail pair over a piece. `pointStaysPut`:
 * the offset's reader leaves a point where `S_u × S_v` vanishes where it
 * is (`offsetSurface`), so a piece reaching a point rail (a cone's apex)
 * holds the base's own box too.
 * @internal
 */
export function railPairOffsetBox(
    rails: RailPairValue, u0: number, u1: number, v0: number, v1: number, d: number, pointStaysPut: boolean,
): Box3 {
    const base = railPairBox(rails, u0, u1, v0, v1);
    if (d === 0) return base;
    const n = railPairNormalBox(rails, u0, u1, v0, v1);
    const out = offsetBox(base, n, d);
    if (!pointStaysPut || !n) return out;
    const isPoint = (c: RailCurveValue) => {
        const b = railDerivativeBox(c, u0, u1);
        return !!b && isZeroBox(b);
    };
    const touches = (v0 <= 0 && isPoint(rails.railA)) || (v1 >= 1 && isPoint(rails.railB));
    return touches ? hullBoxes(out, base) : out;
}

// ─── Patch-intersection rails ────────────────────────────────────────

function patchIntersectionBox(c: PatchIntersectionCurve, t0: number, t1: number): Box3 {
    const b = patchIntersectionRail().boxOver(c, Math.max(0, t0), Math.min(1, t1));
    const box: Box3 = { lo: [b[0], b[1], b[2]], hi: [b[3], b[4], b[5]] };
    // A rail read past an end runs on along the end's tangent (`RailPairScale`).
    if (t0 < 0 || t1 > 1) {
        for (const [t, end] of [[t0, 0], [t1, 1]] as const) {
            if (t >= 0 && t <= 1) continue;
            const p = railPoint(c, t);
            addToBox(box, p.x, p.y, p.z);
            const q = railPoint(c, end);
            addToBox(box, q.x, q.y, q.z);
        }
    }
    return box;
}
