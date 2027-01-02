/**
 * ADR-134 ("recognize, don't add") — a B-spline face that is a developable ruled patch, read back as the
 * kernel's paper face. The kernel writes a paper face (a `developable-bezier` face, a tangent developable, a cut
 * one of either) to STEP as a `B_SPLINE_SURFACE_WITH_KNOTS` of degree 3 by 1, one span, every weight 1: the
 * ruled surface `S(u, v) = (1 − v)·A(u) + v·B(u)` between two cubic Bézier rails. STEP has no way to say the
 * face lays flat, so the reader asks the surface: when the patch is linear in one direction and its rulings do
 * not twist (every Bernstein coefficient of `det(A, A′, B, B′)` zero to rounding, `rulingTwistRatio`: the
 * condition itself, where the Lang–Röschel ladder is only sufficient and a tangent developable's middle rung
 * fails it), the face is built as a cut ruled face (`trimmed-rail`, `developable-bezier`) on those rails, its
 * loops its own edges, so unfold lays it flat exactly.
 *
 * A tangent developable `c(t) + s·c′(t)` (the kernel's own Developable verb's face) is written the same way, its
 * rails `c + s_min·c′` and `c + s_max·c′`; when the rails are that (`tangentOf`), the face is built as a
 * tangent developable again, which unfolds even with its edge of regression on its boundary (a cut ruled face's
 * development cannot cross where its rulings meet).
 *
 * The NURBS form and its trims stay beside the rails: the builder tries the rails first and falls back to the
 * trimmed patch when the shell does not build or validate with them.
 * @internal
 */
import { Vector3 } from '../../../math/linear';
import { rulingTwistRatio } from '../../../math/RulingTwist';
import { LANG_ROSCHEL_TOLERANCE } from '../../../math/LangRoschel';
import type { ImportNurbsSurface, ImportShellBezierRail, ImportShellTangent, Vec3 } from '../ImportIR';
import { toClampedBicubic } from '../importNurbs';
import { RESOLUTION_REL } from '../../../math/tolerances/basis';
import { maxOf } from '../../../lists';

type Cubic = [Vec3, Vec3, Vec3, Vec3];

const gap = (a: Vec3, b: Vec3) => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);

/** A row of four controls that is a straight line raised to degree 3: its inner two a third and two thirds along. */
function straight(row: Cubic, tol: number): boolean {
    const at = (t: number): Vec3 => [0, 1, 2].map((k) => row[0][k] + t * (row[3][k] - row[0][k])) as Vec3;
    return gap(row[1], at(1 / 3)) <= tol && gap(row[2], at(2 / 3)) <= tol;
}

/**
 * The rails of a B-spline face that is a developable ruled patch, or `null`: a surface of more than one span either
 * way, rational, curved both ways, or whose rulings twist. `a` and `b` are the rails at `v = 0` and
 * `v = 1` of `(1 − v)·A(u) + v·B(u)`, so that `S_u × S_v` is the face's front (`reversed`: the face runs against
 * its surface, so the rails are exchanged). `tol` is how far an inner control may stand off a straight row.
 * @internal
 */
export function developableRailsOf(raw: ImportNurbsSurface, reversed: boolean, tol: number): { a: ImportShellBezierRail; b: ImportShellBezierRail; tangent?: ImportShellTangent } | null {
    const n = toClampedBicubic(raw);
    if (!n || n.countU !== 4 || n.countV !== 4) return null;
    if (n.weights.some((w) => w !== n.weights[0])) return null; // rational: not the kernel's paper rails
    const ctl = (i: number, j: number) => n.controls[i * 4 + j];
    const rowU = (j: number): Cubic => [ctl(0, j), ctl(1, j), ctl(2, j), ctl(3, j)];
    const rowV = (i: number): Cubic => [ctl(i, 0), ctl(i, 1), ctl(i, 2), ctl(i, 3)];
    let pair: [Cubic, Cubic] | null = null;
    // Straight along v: the rails run along u, at v = 0 and v = 1, and `S_u × S_v` is the surface's own.
    if ([0, 1, 2, 3].every((i) => straight(rowV(i), tol))) pair = [rowU(0), rowU(3)];
    // Straight along u: the rails run along v; taking v as the rails' parameter turns the front over, so B is the row at u = 0.
    else if ([0, 1, 2, 3].every((j) => straight(rowU(j), tol))) pair = [rowV(3), rowV(0)];
    if (!pair) return null;
    const [a, b] = reversed ? [pair[1], pair[0]] : pair;
    const controls = (c: Cubic) => c.map((p) => new Vector3(p[0], p[1], p[2])) as [Vector3, Vector3, Vector3, Vector3];
    if (!(rulingTwistRatio(controls(a), controls(b)) <= LANG_ROSCHEL_TOLERANCE)) return null;
    // A tangent developable's face reads its front off its loops (as the writer did), so either rail may be `s_min`'s.
    // Its rails are `c + s·c′` to the writer's rounding (around 1e-16 of the patch), not to the fit tolerance: a
    // patch only near one (a slightly twisted quad of straight rails, 3e-3 of its size off, ABC 00062894) built on
    // the fitted directrix is another surface, and the part's measures and later Booleans move with it.
    const size = maxOf(a.concat(b).flatMap((p) => a.concat(b).map((q) => gap(p, q))));
    const exact = RESOLUTION_REL * size;
    const tangent = tangentOf(a, b, exact) ?? tangentOf(b, a, exact);
    return { a: { bezier: a.map((p) => [...p] as Vec3) as Cubic }, b: { bezier: b.map((p) => [...p] as Vec3) as Cubic }, ...(tangent ? { tangent } : {}) };
}

/** A quadratic's Bernstein controls raised to degree 3. */
const raised = (q: Vec3[]): Vec3[] => [q[0], lerp(q[0], q[1], 2 / 3), lerp(q[1], q[2], 1 / 3), q[2]];
const lerp = (p: Vec3, q: Vec3, t: number): Vec3 => [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]), p[2] + t * (q[2] - p[2])];
const hodograph = (c: readonly Vec3[]): Vec3[] => [0, 1, 2].map((k) => [0, 1, 2].map((x) => 3 * (c[k + 1][x] - c[k][x])) as Vec3);

/**
 * The tangent developable `c(t) + s·c′(t)`, `s ∈ [s0, s0 + Δ]`, whose rails at `s0` and `s0 + Δ` are `a` and `b`, or
 * `null`. With `D = B − A = Δ·c′` and `c = A − s0·c′`, `c′ = (A − s0·D/Δ)′` reads `D = Δ·A′ − s0·D′`: twelve
 * equations (four Bernstein controls of three coordinates) in `Δ` and `s0`, solved by least squares and accepted
 * when every control meets them within `tol`.
 * @internal
 */
export function tangentOf(a: Cubic, b: Cubic, tol: number): ImportShellTangent | null {
    const d = [0, 1, 2, 3].map((k) => [0, 1, 2].map((x) => b[k][x] - a[k][x]) as Vec3);
    const p = raised(hodograph(a)), q = raised(hodograph(d));
    // Normal equations of Σ |Δ·p_k − s0·q_k − d_k|².
    let pp = 0, pq = 0, qq = 0, pd = 0, qd = 0;
    for (let k = 0; k < 4; k++) for (let x = 0; x < 3; x++) {
        pp += p[k][x] * p[k][x]; pq += p[k][x] * q[k][x]; qq += q[k][x] * q[k][x];
        pd += p[k][x] * d[k][x]; qd += q[k][x] * d[k][x];
    }
    const det = pp * qq - pq * pq;
    if (!(Math.abs(det) > 0)) return null;
    const delta = (pd * qq - qd * pq) / det, s0 = -(pp * qd - pq * pd) / det;
    if (!(delta > 0) || !Number.isFinite(s0)) return null;
    for (let k = 0; k < 4; k++) {
        const r: Vec3 = [0, 1, 2].map((x) => delta * p[k][x] - s0 * q[k][x] - d[k][x]) as Vec3;
        if (gap(r, [0, 0, 0]) > tol) return null;
    }
    const directrix = [0, 1, 2, 3].map((k) => lerp(a[k], b[k], -s0 / delta)) as Cubic;
    return { directrix, sRange: [s0, s0 + delta] };
}
