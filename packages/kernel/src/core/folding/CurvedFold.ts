/**
 * ADR-123 D10 (slice C1): a curved crease, folded exactly by
 * reflection. Pure math on a sheet's own 2D coordinates: no mesh. The
 * Fold verb (slice C2) turns a plan into faces.
 *
 * ## The construction (Mitani and Igarashi 2011; Fuchs and Tabachnikov 2007)
 *
 * Bend the sheet into a developable surface `S`, cut `S` with a plane Π,
 * and reflect the part beyond Π across it. Reflection is an isometry, so
 * the result unfolds to `S`'s development: a curved fold by construction,
 * the crease `S ∩ Π`, the fold angle varying along it as the geometry
 * asks. Two families are planned, each a single number from flat:
 *
 * - **Arc crease → two cones** ({@link planArcCreaseFold}). A crease that
 *   is a circular arc of radius ρ folds to a circle of radius `kρ`,
 *   `k = cos(θ/2)`: the inside becomes a cone of slant ρ with its apex on
 *   the axis, the outside the reflection of that cone's continuation
 *   across the circle's plane. Every curve is an arc and every face an
 *   arc–arc rail pair (a cone, `circularRailPair`). The fold θ is the
 *   same all along the crease. Refused when the folded circle would wrap
 *   (`|sweep| / k ≥ 2π`).
 * - **Graph crease → two mirrored cylinders** ({@link planGraphCreaseFold}).
 *   Choose a ruling direction `d` in the sheet, the drawn crease a graph
 *   `y = f(x)` across it (`x = p·e`, `y = p·d`). The ground side bends
 *   into the cylinder with rulings along `d` and section height
 *   `z(x) = (f(x) − b)/a`, so the crease lies in the plane `y = a·z + b`;
 *   the far side is reflected across that plane. The folded crease is
 *   `(γₓ, a·γ_z + b, γ_z)`, affine in the section `γ`, so with `γ` a cubic
 *   Bézier the crease is EXACTLY a cubic Bézier and each side between the
 *   crease and a line across the rulings is a ruled face between two
 *   cubic rails at one parameter. The section `γ(x) = (∫√(1 − z′²), z)`
 *   has no polynomial form: it is fitted by a C¹ chain of cubic
 *   Béziers, refined until the folded crease, unfolded, lies within the
 *   caller's tolerance of the drawn one ({@link GraphCreaseFold.deviation}).
 *   The fold at the reference point is θ; elsewhere it follows the
 *   crease's slope against the rulings (steeper folds more):
 *   `cos(π − fold) = 1 − 2(a² − f′²)/(1 + a²)`, so
 *   `a² = (cos²(θ/2) + f′(x_ref)²) / sin²(θ/2)`.
 *
 * The general curved fold (a crease that twists in space, a free fold
 * angle along it) has sides whose far rail depends on the crease's third
 * derivative: no rail-pair carrier holds it, so it is not planned here
 * (plan 123, C6).
 *
 * ## Conventions
 *
 * The sheet lies in its plane z = 0, front +z; a flat point `p` maps to
 * a 3D point in the same frame. The ground side is held: at the crease's
 * reference point it keeps its position and tangent plane, so the sheet
 * does not jump. A positive fold is a mountain (ADR-123 D3): the far side
 * turns away from the front.
 *
 * @internal
 */
import { Vector3 } from '../math/linear';
import { ANGULAR_RESOLUTION, RESOLUTION_REL, UNIT_ZERO } from '../math/tolerances/basis';
import { CURVED_FOLD_STEEP_MARGIN, FOLD_FLAT_ANGLE } from '../math/tolerances/folding';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**

 * A point or direction in the sheet's plane.

 * @internal

 */
export type Vec2 = readonly [number, number];

/**

 * A planar cubic Bézier in the sheet's coordinates.

 * @internal

 */
export type Cubic2 = readonly [Vec2, Vec2, Vec2, Vec2];

/**

 * A folded cubic Bézier (the fields of an `EdgeCurve` `bezier-cubic`).

 * @internal

 */
export interface CurvedFoldCubic {
    readonly type: 'bezier-cubic';
    readonly controls: [Vector3, Vector3, Vector3, Vector3];
}

/**

 * A folded circular arc (the fields of an `EdgeCurve` `arc`; `startAngle` 0, `refAxis` towards `t = 0`).

 * @internal

 */
export interface CurvedFoldArc {
    readonly type: 'arc';
    readonly center: Vector3;
    readonly normal: Vector3;
    readonly radius: number;
    readonly startAngle: number;
    readonly sweepAngle: number;
    readonly refAxis: Vector3;
}

/**
 * Why a curved fold cannot be planned.
 * - `fold-out-of-range`: the fold is flat, or 180° or more.
 * - `degenerate`: no extent (a crease of no length, a zero ruling direction, an arc of no radius).
 * - `crease-not-graph`: some line along the rulings meets the crease twice (or runs along it).
 * - `crease-corner`: the crease's pieces meet at a corner (that is a vertex: straight creases must meet it).
 * - `too-steep`: the crease stands too steeply against the rulings for this fold.
 * - `arc-wraps`: the folded arc would go round more than once.
 * - `no-fit`: the section could not be fitted within the tolerance.
 * @internal
 */
export type CurvedFoldRefusal =
    | 'fold-out-of-range' | 'degenerate-face' | 'crease-not-graph' | 'crease-corner' | 'too-steep' | 'arc-wraps' | 'no-fit';

/**

 * @internal

 */
export interface CurvedFoldRefused { readonly ok: false; readonly reason: CurvedFoldRefusal; readonly detail?: string }

/**

 * Which side of the crease a flat point is on: 1 the ground (held), 2 the side that folds.

 * @internal

 */
export type CreaseSide = 1 | 2;

// ─── A rigid motion ─────────────────────────────────────────────────

/** `p ↦ R·p + t`, R proper orthogonal, columns `c0 c1 c2`. */
class Motion {
    private readonly c0: Vector3;
    private readonly c1: Vector3;
    private readonly c2: Vector3;
    private readonly t: Vector3;

    constructor(c0: Vector3, c1: Vector3, c2: Vector3, t: Vector3) {
        this.c0 = c0;
        this.c1 = c1;
        this.c2 = c2;
        this.t = t;
    }

    /** The motion taking frame (o, u, v, w) to frame (o2, u2, v2, w2), both right-handed orthonormal. */
    static between(o: Vector3, u: Vector3, v: Vector3, w: Vector3, o2: Vector3, u2: Vector3, v2: Vector3, w2: Vector3): Motion {
        // R = [u2 v2 w2]·[u v w]ᵀ: column j of R is Σᵢ (row-i basis component j)·target i.
        const col = (j: 0 | 1 | 2) => {
            const comp = (b: Vector3) => (j === 0 ? b.x : j === 1 ? b.y : b.z);
            return u2.clone().multiplyScalar(comp(u)).addScaledVector(v2, comp(v)).addScaledVector(w2, comp(w));
        };
        const m = new Motion(col(0), col(1), col(2), new Vector3());
        const t = o2.clone().sub(m.dir(o));
        return new Motion(m.c0, m.c1, m.c2, t);
    }

    dir(v: Vector3): Vector3 {
        return this.c0.clone().multiplyScalar(v.x).addScaledVector(this.c1, v.y).addScaledVector(this.c2, v.z);
    }

    point(p: Vector3): Vector3 {
        return this.dir(p).add(this.t);
    }
}

const at3 = (p: Vec2): Vector3 => new Vector3(p[0], p[1], 0);

// ─── Gauss–Legendre, 8 points ───────────────────────────────────────

const GL_X = [-0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498, 0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363];
const GL_W = [0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.3626837833783620, 0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];

/** `∫ₐᵇ g`, composite 8-point Gauss–Legendre over `parts` equal parts. */
function integrate(g: (x: number) => number, a: number, b: number, parts = 4): number {
    let sum = 0;
    const h = (b - a) / parts;
    for (let p = 0; p < parts; p++) {
        const mid = a + (p + 0.5) * h, half = h / 2;
        for (let i = 0; i < 8; i++) sum += GL_W[i] * g(mid + half * GL_X[i]) * half;
    }
    return sum;
}

// ─── Cubic helpers ──────────────────────────────────────────────────

function cubic1(c0: number, c1: number, c2: number, c3: number, t: number): number {
    const s = 1 - t;
    return s * s * s * c0 + 3 * s * s * t * c1 + 3 * s * t * t * c2 + t * t * t * c3;
}

function cubic1d(c0: number, c1: number, c2: number, c3: number, t: number): number {
    const s = 1 - t;
    return 3 * (s * s * (c1 - c0) + 2 * s * t * (c2 - c1) + t * t * (c3 - c2));
}

/** The least of a quadratic Bézier `(q0, q1, q2)` over [0, 1] (exact). */
function quadMin(q0: number, q1: number, q2: number): number {
    let m = Math.min(q0, q2);
    const den = q0 - 2 * q1 + q2;
    if (den !== 0) {
        const t = (q0 - q1) / den;
        if (t > 0 && t < 1) m = Math.min(m, (1 - t) * (1 - t) * q0 + 2 * (1 - t) * t * q1 + t * t * q2);
    }
    return m;
}

function cubic3(c: readonly Vector3[], t: number): Vector3 {
    const s = 1 - t;
    return c[0].clone().multiplyScalar(s * s * s).addScaledVector(c[1], 3 * s * s * t).addScaledVector(c[2], 3 * s * t * t).addScaledVector(c[3], t * t * t);
}

function cubic3d(c: readonly Vector3[], t: number): Vector3 {
    const s = 1 - t;
    return c[1].clone().sub(c[0]).multiplyScalar(3 * s * s)
        .addScaledVector(c[2].clone().sub(c[1]), 6 * s * t)
        .addScaledVector(c[3].clone().sub(c[2]), 3 * t * t);
}

// ═══ Graph crease → mirrored cylinders ═════════════════════════════

/**

 * @internal

 */
export interface GraphCreaseFoldRequest {
    /** The crease: one cubic, or a tangent-continuous chain of them, end to end, in the sheet's coordinates. */
    readonly crease: readonly Cubic2[];
    /**
     * The rulings' direction in the flat, pointing from the ground side
     * into the side that folds. Default: square to the crease's chord,
     * turned left of it (the ground is then on the chord's right).
     */
    readonly rulingDirection?: Vec2;
    /** The fold at the reference point, degrees: positive a mountain, `0 < |θ| < 180`. */
    readonly foldDegrees: number;
    /** Where across the crease the fold is measured and the ground held, 0 to 1 of its extent. Default 0.5. */
    readonly at?: number;
    /** How far (world units) the folded crease may lie from the drawn one when unfolded. */
    readonly tolerance: number;
}

/**

 * @internal

 */
export interface GraphCreaseFold {
    readonly ok: true;
    readonly family: 'cylinders';
    /** Unit cross direction `e` and ruling direction `d` in the flat (`e × d = +z`). */
    readonly e: Vec2;
    readonly d: Vec2;
    /** The crease's extent across the rulings, `x = p·e`. */
    readonly x0: number;
    readonly x1: number;
    /** The fit's knots in `x`, ascending, `knots[0] = x0`, last `= x1`: piece `k` spans `knots[k]…knots[k + 1]`. */
    readonly knots: readonly number[];
    /** Fold angle range along the crease, degrees (magnitudes). */
    readonly foldRange: readonly [number, number];
    /** The largest distance, in the flat, between the drawn crease and the folded crease unfolded. */
    readonly deviation: number;
    /** A flat point's side; `null` outside the crease's extent across the rulings. */
    side(p: Vec2): CreaseSide | null;
    /** A flat point folded; `null` outside the crease's extent across the rulings. */
    map(p: Vec2): Vector3 | null;
    /** Piece `k` of the folded crease (exact). */
    creasePiece(k: number): CurvedFoldCubic;
    /**
     * The flat line `p·d = y` over piece `k`, folded with `side` (exact):
     * the rail a sheet edge across the rulings becomes. The caller keeps
     * it on its side of the crease.
     */
    crossRail(k: number, y: number, side: CreaseSide): CurvedFoldCubic;
}

interface CreaseSegment { xs: [number, number, number, number]; ys: [number, number, number, number]; xa: number; xb: number }

/**

 * Plan the mirror-cylinder fold of a crease drawn as a graph across a ruling direction.

 * @internal

 */
export function planGraphCreaseFold(req: GraphCreaseFoldRequest): GraphCreaseFold | CurvedFoldRefused {
    const theta = Math.abs((req.foldDegrees * Math.PI) / 180);
    if (!(theta > FOLD_FLAT_ANGLE && theta < Math.PI - FOLD_FLAT_ANGLE)) return { ok: false, reason: 'fold-out-of-range' };
    if (req.crease.length === 0) return { ok: false, reason: 'degenerate-face', detail: /* internal */ 'no crease' };
    const first = req.crease[0][0], last = req.crease[req.crease.length - 1][3];
    const chord: Vec2 = [last[0] - first[0], last[1] - first[1]];
    const chordLen = hypot2(chord[0], chord[1]);
    let scale = chordLen;
    for (const c of req.crease) for (const p of c) scale = Math.max(scale, hypot2(p[0] - first[0], p[1] - first[1]));
    if (!(scale > 0)) return { ok: false, reason: 'degenerate-face', detail: /* internal */ 'the crease has no length' };

    // Corners between pieces: tangents must agree.
    for (let i = 1; i < req.crease.length; i++) {
        const a = req.crease[i - 1], b = req.crease[i];
        if (hypot2(a[3][0] - b[0][0], a[3][1] - b[0][1]) > RESOLUTION_REL * scale) {
            return { ok: false, reason: 'degenerate-face', detail: /* internal */ `crease pieces ${i - 1} and ${i} do not meet` };
        }
        const ta = [a[3][0] - a[2][0], a[3][1] - a[2][1]], tb = [b[1][0] - b[0][0], b[1][1] - b[0][1]];
        const cross = ta[0] * tb[1] - ta[1] * tb[0], dot = ta[0] * tb[0] + ta[1] * tb[1];
        if (!(dot > 0) || Math.abs(libm.atan2(cross, dot)) > ANGULAR_RESOLUTION) {
            return { ok: false, reason: 'crease-corner', detail: /* internal */ `between pieces ${i - 1} and ${i}` };
        }
    }

    let d: Vec2;
    if (req.rulingDirection) {
        const n = hypot2(req.rulingDirection[0], req.rulingDirection[1]);
        if (!(n > 0)) return { ok: false, reason: 'degenerate-face', detail: /* internal */ 'zero ruling direction' };
        d = [req.rulingDirection[0] / n, req.rulingDirection[1] / n];
    } else {
        if (!(chordLen > UNIT_ZERO * scale)) return { ok: false, reason: 'degenerate-face', detail: /* internal */ 'a closed crease has no default ruling direction' };
        d = [-chord[1] / chordLen, chord[0] / chordLen];
    }
    const e: Vec2 = [d[1], -d[0]];

    // The crease in (x, y) = (p·e, p·d), running in increasing x.
    let segs: CreaseSegment[] = req.crease.map((c) => {
        const xs = c.map((p) => p[0] * e[0] + p[1] * e[1]) as CreaseSegment['xs'];
        const ys = c.map((p) => p[0] * d[0] + p[1] * d[1]) as CreaseSegment['ys'];
        return { xs, ys, xa: xs[0], xb: xs[3] };
    });
    const increasing = segs[segs.length - 1].xs[3] > segs[0].xs[0];
    if (!increasing) {
        segs = segs.reverse().map((s) => {
            const xs = [...s.xs].reverse() as CreaseSegment['xs'], ys = [...s.ys].reverse() as CreaseSegment['ys'];
            return { xs, ys, xa: xs[0], xb: xs[3] };
        });
    }
    // A graph: x′(t) > 0 on every piece (x′ is a quadratic Bézier: its least value is exact).
    for (let i = 0; i < segs.length; i++) {
        const [x0, x1, x2, x3] = segs[i].xs;
        if (!(quadMin(3 * (x1 - x0), 3 * (x2 - x1), 3 * (x3 - x2)) > UNIT_ZERO * scale)) {
            return { ok: false, reason: 'crease-not-graph', detail: /* internal */ `piece ${i} turns back along the rulings` };
        }
    }
    const X0 = segs[0].xa, X1 = segs[segs.length - 1].xb;

    // f(x), f′(x): the piece holding x, then t by bisection (x(t) is monotone).
    const locate = (x: number): { s: CreaseSegment; t: number } => {
        let s = segs[segs.length - 1];
        for (const c of segs) if (x <= c.xb) { s = c; break; }
        let lo = 0, hi = 1;
        for (let i = 0; i < 60; i++) {
            const mid = (lo + hi) / 2;
            if (cubic1(s.xs[0], s.xs[1], s.xs[2], s.xs[3], mid) < x) lo = mid; else hi = mid;
        }
        return { s, t: (lo + hi) / 2 };
    };
    const f = (x: number) => { const { s, t } = locate(x); return cubic1(s.ys[0], s.ys[1], s.ys[2], s.ys[3], t); };
    const df = (x: number) => {
        const { s, t } = locate(x);
        return cubic1d(s.ys[0], s.ys[1], s.ys[2], s.ys[3], t) / cubic1d(s.xs[0], s.xs[1], s.xs[2], s.xs[3], t);
    };

    // The steepest slope, sampled and refined per piece.
    let steep = 0;
    for (const s of segs) {
        const slope = (t: number) => Math.abs(cubic1d(s.ys[0], s.ys[1], s.ys[2], s.ys[3], t) / cubic1d(s.xs[0], s.xs[1], s.xs[2], s.xs[3], t));
        const N = 64;
        let best = 0, bt = 0;
        for (let i = 0; i <= N; i++) { const v = slope(i / N); if (v > best) { best = v; bt = i / N; } }
        let lo = Math.max(0, bt - 1 / N), hi = Math.min(1, bt + 1 / N);
        for (let i = 0; i < 60; i++) {
            const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
            if (slope(m1) < slope(m2)) lo = m1; else hi = m2;
        }
        steep = Math.max(steep, best, slope((lo + hi) / 2));
    }

    const xRef = X0 + (req.at ?? 0.5) * (X1 - X0);
    const fr = df(xRef);
    const half = theta / 2;
    const aMag = Math.sqrt((libm.cos(half) ** 2 + fr * fr) / libm.sin(half) ** 2);
    if (!(steep < aMag * (1 - CURVED_FOLD_STEEP_MARGIN))) {
        return { ok: false, reason: 'too-steep', detail: /* internal */ `slope ${steep.toFixed(4)} against the rulings; this fold allows ${aMag.toFixed(4)}` };
    }
    const b = f(xRef);

    // Fold range along the crease (exact f′).
    const foldAt = (x: number) => {
        const s = df(x);
        const q = (aMag * aMag - s * s) / (1 + aMag * aMag);
        return Math.PI - libm.acos(Math.max(-1, Math.min(1, 1 - 2 * q)));
    };
    let fmin = Infinity, fmax = -Infinity;
    for (let i = 0; i <= 64; i++) { const v = foldAt(X0 + (i / 64) * (X1 - X0)); fmin = Math.min(fmin, v); fmax = Math.max(fmax, v); }

    for (const sigma of [1, -1]) {
        const plan = buildCylinders(segs, f, df, X0, X1, xRef, aMag * sigma, b, e, d, req.tolerance, scale);
        if (!plan.ok) return plan;
        // A positive fold is a mountain: the far side leaves the front (z < 0).
        const probe = plan.map([xRef * e[0] + (b + 0.25 * scale) * d[0], xRef * e[1] + (b + 0.25 * scale) * d[1]]);
        const mountain = probe !== null && probe.z < 0;
        if (mountain === req.foldDegrees > 0) {
            return { ...plan, foldRange: [(fmin * 180) / Math.PI, (fmax * 180) / Math.PI] };
        }
    }
    return { ok: false, reason: 'degenerate-face', detail: /* internal */ 'neither sense folds the far side the asked way' };
}

/** The most pieces a crease piece is fitted with before the fit is refused. */
const MAX_PIECES_PER_SEGMENT = 512;

function buildCylinders(
    segs: readonly CreaseSegment[],
    f: (x: number) => number, df: (x: number) => number,
    X0: number, X1: number, xRef: number, a: number, b: number,
    e: Vec2, d: Vec2, tolerance: number, scale: number,
): GraphCreaseFold | CurvedFoldRefused {
    const dz = (x: number) => df(x) / a;
    const speed = (x: number) => Math.sqrt(Math.max(0, 1 - dz(x) ** 2));
    for (let pieces = 2; pieces <= MAX_PIECES_PER_SEGMENT; pieces *= 2) {
        const knots: number[] = [X0];
        for (const s of segs) for (let i = 1; i <= pieces; i++) knots.push(s.xa + ((s.xb - s.xa) * i) / pieces);
        // The exact section at the knots: γ(x) = (∫√(1 − z′²), z).
        const gx = [0];
        for (let k = 1; k < knots.length; k++) gx.push(gx[k - 1] + integrate(speed, knots[k - 1], knots[k]));
        const sections: Vector3[][] = [];
        for (let k = 0; k + 1 < knots.length; k++) {
            const xa = knots[k], xb = knots[k + 1], h = xb - xa;
            const p0 = new Vector3(gx[k], 0, (f(xa) - b) / a), p1 = new Vector3(gx[k + 1], 0, (f(xb) - b) / a);
            const t0 = new Vector3(speed(xa), 0, dz(xa)), t1 = new Vector3(speed(xb), 0, dz(xb));
            sections.push([p0, p0.clone().addScaledVector(t0, h / 3), p1.clone().addScaledVector(t1, -h / 3), p1]);
        }
        // The fitted section's own arclength: the flat x of each of its points.
        const lengths = sections.map((c) => integrate((u) => cubic3d(c, u).length(), 0, 1, 8));
        const cum = [0];
        for (const L of lengths) cum.push(cum[cum.length - 1] + L);
        const arcTo = (k: number, u: number) => integrate((w) => cubic3d(sections[k], w).length(), 0, u, 4);
        let deviation = Math.abs(cum[cum.length - 1] - (X1 - X0));
        for (let k = 0; k < sections.length; k++) {
            for (let i = 1; i <= 16; i++) {
                const u = i / 16;
                const p = cubic3(sections[k], u);
                const x = X0 + cum[k] + arcTo(k, u);
                deviation = Math.max(deviation, Math.abs(a * p.z + b - f(Math.min(X1, x))));
            }
        }
        if (deviation > tolerance) continue;

        // u on piece k at flat x: Newton on the fitted arclength, safeguarded by bisection.
        const pieceAt = (x: number): { k: number; u: number } | null => {
            const s = x - X0;
            const slack = tolerance + UNIT_ZERO * scale;
            if (s < -slack || s > cum[cum.length - 1] + slack) return null;
            let k = 0;
            while (k + 1 < sections.length && s > cum[k + 1]) k++;
            const target = Math.min(Math.max(s - cum[k], 0), lengths[k]);
            let lo = 0, hi = 1, u = target / lengths[k];
            for (let i = 0; i < 40; i++) {
                const g = arcTo(k, u) - target;
                if (g > 0) hi = u; else lo = u;
                const step = g / cubic3d(sections[k], u).length();
                let next = u - step;
                if (!(next > lo && next < hi)) next = (lo + hi) / 2;
                if (Math.abs(next - u) < UNIT_ZERO) { u = next; break; }
                u = next;
            }
            return { k, u };
        };

        // Mirror plane y = a·z + b in local (X across, Y = ruling, Z up).
        const pn = new Vector3(0, 1, -a).normalize();
        const po = new Vector3(0, b, 0);
        const reflect = (p: Vector3) => p.clone().addScaledVector(pn, -2 * p.clone().sub(po).dot(pn));

        // Hold the ground: at the reference point its frame is the flat frame.
        const ref = pieceAt(xRef)!;
        const gRef = cubic3(sections[ref.k], ref.u);
        const tRef = cubic3d(sections[ref.k], ref.u).normalize();
        const local0 = new Vector3(gRef.x, a * gRef.z + b, gRef.z);
        const yAxis = new Vector3(0, 1, 0);
        const motion = Motion.between(
            local0, tRef, yAxis, new Vector3().crossVectors(tRef, yAxis),
            new Vector3(xRef * e[0] + local0.y * d[0], xRef * e[1] + local0.y * d[1], 0), at3(e), at3(d), new Vector3(0, 0, 1),
        );

        const local = (k: number, u: number, y: number, side: CreaseSide) => {
            const g = cubic3(sections[k], u);
            const p = new Vector3(g.x, y, g.z);
            return side === 1 ? p : reflect(p);
        };
        const sideOf = (k: number, u: number, y: number): CreaseSide => (y <= a * cubic3(sections[k], u).z + b ? 1 : 2);

        return {
            ok: true,
            family: 'cylinders',
            e, d, x0: X0, x1: X1, knots, deviation,
            foldRange: [0, 0],
            side: (p) => {
                const at = pieceAt(p[0] * e[0] + p[1] * e[1]);
                return at ? sideOf(at.k, at.u, p[0] * d[0] + p[1] * d[1]) : null;
            },
            map: (p) => {
                const at = pieceAt(p[0] * e[0] + p[1] * e[1]);
                if (!at) return null;
                const y = p[0] * d[0] + p[1] * d[1];
                return motion.point(local(at.k, at.u, y, sideOf(at.k, at.u, y)));
            },
            creasePiece: (k) => ({
                type: 'bezier-cubic',
                controls: sections[k].map((c) => motion.point(new Vector3(c.x, a * c.z + b, c.z))) as CurvedFoldCubic['controls'],
            }),
            crossRail: (k, y, side) => ({
                type: 'bezier-cubic',
                controls: sections[k].map((c) => {
                    const p = new Vector3(c.x, y, c.z);
                    return motion.point(side === 1 ? p : reflect(p));
                }) as CurvedFoldCubic['controls'],
            }),
        };
    }
    return { ok: false, reason: 'no-fit', detail: /* internal */ `more than ${MAX_PIECES_PER_SEGMENT} pieces per crease piece` };
}

// ═══ Arc crease → two cones ════════════════════════════════════════

/**

 * @internal

 */
export interface ArcCreaseFoldRequest {
    /** The arc in the sheet's coordinates: center, radius, and the angles it runs over (signed sweep, `|sweep| < 2π`). */
    readonly center: Vec2;
    readonly radius: number;
    readonly startAngle: number;
    readonly sweepAngle: number;
    /** The side that is held. */
    readonly ground: 'inside' | 'outside';
    /** The fold, degrees: positive a mountain, `0 < |θ| < 180`. The same all along the crease. */
    readonly foldDegrees: number;
    /** Where along the arc the ground is held, 0 to 1. Default 0.5. */
    readonly at?: number;
}

/**

 * @internal

 */
export interface ArcCreaseFold {
    readonly ok: true;
    readonly family: 'cones';
    /** The folded circle's radius over the flat one, `cos(θ/2)`. */
    readonly k: number;
    readonly foldRange: readonly [number, number];
    /** A flat point's side; `null` outside the arc's angular span (or at the center). */
    side(p: Vec2): CreaseSide | null;
    /** A flat point folded; `null` outside the arc's angular span. */
    map(p: Vec2): Vector3 | null;
    /** The folded crease. */
    crease(): CurvedFoldArc;
    /**
     * The flat arc about the crease's center at radius `rho`, between
     * fractions `s0` and `s1` of the crease's sweep, folded (exact).
     * `rho > 0`; its side is read from `rho`.
     */
    ring(rho: number, s0?: number, s1?: number): CurvedFoldArc;
    /** The apex of the cone on the inside (the flat center, folded). */
    apex(): Vector3;
}

/**

 * Plan the two-cone fold of a circular-arc crease.

 * @internal

 */
export function planArcCreaseFold(req: ArcCreaseFoldRequest): ArcCreaseFold | CurvedFoldRefused {
    const theta = Math.abs((req.foldDegrees * Math.PI) / 180);
    if (!(theta > FOLD_FLAT_ANGLE && theta < Math.PI - FOLD_FLAT_ANGLE)) return { ok: false, reason: 'fold-out-of-range' };
    const rho = req.radius, sweep = req.sweepAngle;
    if (!(rho > 0) || !(Math.abs(sweep) > ANGULAR_RESOLUTION)) return { ok: false, reason: 'degenerate-face' };
    const k = libm.cos(theta / 2);
    if (!(Math.abs(sweep) / k < 2 * Math.PI)) {
        return { ok: false, reason: 'arc-wraps', detail: /* internal */ `this arc folds at most ${((2 * libm.acos(Math.abs(sweep) / (2 * Math.PI)) * 180) / Math.PI).toFixed(1)}°` };
    }
    const h = rho * Math.sqrt(1 - k * k);
    const [cx, cy] = req.center;
    const s0 = req.startAngle;
    const at = req.at ?? 0.5;

    // Flat polar (r, ψ relative to the start, same sign as the sweep).
    const polar = (p: Vec2): { r: number; psi: number } | null => {
        const r = hypot2(p[0] - cx, p[1] - cy);
        if (!(r > 0)) return null;
        let psi = libm.atan2(p[1] - cy, p[0] - cx) - s0;
        const tol = ANGULAR_RESOLUTION;
        if (sweep > 0) { psi = ((psi % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI); if (psi > 2 * Math.PI - tol) psi -= 2 * Math.PI; if (psi > sweep + tol) return null; }
        else { psi = -((((-psi) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)); if (psi < -2 * Math.PI + tol) psi += 2 * Math.PI; if (psi < sweep - tol) return null; }
        return { r, psi };
    };
    const sideOfR = (r: number): CreaseSide => ((r <= rho) === (req.ground === 'inside') ? 1 : 2);

    const build = (sigma: number) => {
        // Local: the crease circle in z = 0 about the origin; inside rises (σ) to the apex, outside is its mirror.
        const zOf = (r: number) => (r <= rho ? sigma * h * (1 - r / rho) : sigma * h * (r / rho - 1));
        const localPoint = (r: number, psi: number) => {
            const phi = s0 + psi / k;
            return new Vector3(k * r * libm.cos(phi), k * r * libm.sin(phi), zOf(r));
        };
        // Hold the ground at the crease point ψ_ref: radial (towards the ground's own side) and around.
        const psiRef = at * sweep;
        const phi = s0 + psiRef / k;
        const outward = req.ground === 'inside' ? -sigma : sigma; // dz/dr on the ground side at the crease
        const g = new Vector3(k * libm.cos(phi), k * libm.sin(phi), (outward * h) / rho);
        const c = new Vector3(-libm.sin(phi), libm.cos(phi), 0);
        const flatAngle = s0 + psiRef;
        const rHat = new Vector3(libm.cos(flatAngle), libm.sin(flatAngle), 0), tHat = new Vector3(-libm.sin(flatAngle), libm.cos(flatAngle), 0);
        const motion = Motion.between(
            localPoint(rho, psiRef), g, c, new Vector3().crossVectors(g, c),
            new Vector3(cx + rho * rHat.x, cy + rho * rHat.y, 0), rHat, tHat, new Vector3(0, 0, 1),
        );
        const ringAt = (r: number, f0: number, f1: number): CurvedFoldArc => {
            const a0 = s0 + (f0 * sweep) / k;
            return {
                type: 'arc',
                center: motion.point(new Vector3(0, 0, zOf(r))),
                normal: motion.dir(new Vector3(0, 0, 1)),
                radius: k * r,
                startAngle: 0,
                sweepAngle: ((f1 - f0) * sweep) / k,
                refAxis: motion.dir(new Vector3(libm.cos(a0), libm.sin(a0), 0)),
            };
        };
        return {
            map: (p: Vec2) => { const q = polar(p); return q ? motion.point(localPoint(q.r, q.psi)) : null; },
            ringAt,
            apex: () => motion.point(new Vector3(0, 0, sigma * h)),
        };
    };

    const degrees = (theta * 180) / Math.PI;
    for (const sigma of [1, -1]) {
        const plan = build(sigma);
        // Probe the far side a quarter radius past the crease at the reference.
        const farR = req.ground === 'inside' ? 1.25 * rho : 0.75 * rho;
        const ang = s0 + at * sweep;
        const probe = plan.map([cx + farR * libm.cos(ang), cy + farR * libm.sin(ang)]);
        if ((probe !== null && probe.z < 0) !== req.foldDegrees > 0) continue;
        return {
            ok: true,
            family: 'cones',
            k,
            foldRange: [degrees, degrees],
            side: (p) => { const q = polar(p); return q ? sideOfR(q.r) : null; },
            map: plan.map,
            crease: () => plan.ringAt(rho, 0, 1),
            ring: (r, f0 = 0, f1 = 1) => plan.ringAt(r, f0, f1),
            apex: plan.apex,
        };
    }
    return { ok: false, reason: 'degenerate-face', detail: /* internal */ 'neither sense folds the far side the asked way' };
}
