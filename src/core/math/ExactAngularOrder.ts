/**
 * Exact angular order of directions in a plane (the vertex fan
 * sort decided ties and near-ties with `atan2`).
 *
 * A direction is projected onto a fixed frame `(u, v)` of doubles. The
 * projection `(d · u, d · v)` is carried EXACTLY, as expansions
 * (`ExactArithmetic.ts`), so every comparison below is the sign of a
 * polynomial in the input doubles, decided as given: two directions that
 * differ by less than `atan2`'s resolution (about an ulp of the angle)
 * are still told apart, and two that are truly collinear tie, every time.
 *
 * Each comparison first tries the floating value against a forward error
 * bound and falls back to expansion arithmetic only where the rounding
 * could reach zero, as the adaptive predicates do. The bound is the
 * standard one for a dot product of length three (at most 4 roundings on
 * each projected coordinate, 11 on a 2×2 determinant of them) doubled
 * for margin, and is not trusted for a magnitude under the basis's `TINY`
 * (1e-300), where underflow could outgrow it.
 *
 * The frame need not be orthonormal: any two independent doubles `u`,
 * `v` give a linear bijection of their plane, and the order is the exact
 * order of the projections.
 */

import { expansionDiff, expansionSum, scaleExpansion, twoDiff } from './ExactArithmetic';
import { TINY, UNIT_ROUNDOFF } from './tolerances/basis';

/**
 * A 3D vector by its coordinates (a `three` `Vector3`, or any `{ x, y, z }`).
 * @internal
 */
export interface Vec3Coords {
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

/**
 * A direction whose coordinates are exact expansions (non-overlapping,
 * increasing magnitude), with each coordinate's rounded value.
 * @internal
 */
export interface ExactDirection {
    readonly e: readonly [readonly number[], readonly number[], readonly number[]];
    readonly f: readonly [number, number, number];
}

/** One expansion for `a − b`, exactly. */
function diff(a: number, b: number): readonly number[] {
    const [lo, hi] = twoDiff(a, b);
    return lo === 0 ? [hi] : [lo, hi];
}

/**
 * `to − from`, exactly: the direction of a straight edge from its two
 * stored endpoints, before the subtraction rounds.
 * @internal
 */
export function exactChord(from: Vec3Coords, to: Vec3Coords): ExactDirection {
    return {
        e: [diff(to.x, from.x), diff(to.y, from.y), diff(to.z, from.z)],
        f: [to.x - from.x, to.y - from.y, to.z - from.z],
    };
}

/**
 * A direction given as doubles (a curve's computed tangent), taken as
 * exact.
 * @internal
 */
export function exactOfVector(d: Vec3Coords): ExactDirection {
    return { e: [[d.x], [d.y], [d.z]], f: [d.x, d.y, d.z] };
}

/**
 * A direction projected onto a frame: exact coordinates `x`, `y`, their
 * rounded values `fx`, `fy`, and the magnitudes `px`, `py` the rounding
 * error is proportional to (`Σ |d_k| |u_k|`).
 * @internal
 */
export interface ProjectedDirection {
    readonly x: readonly number[];
    readonly y: readonly number[];
    readonly fx: number;
    readonly fy: number;
    readonly px: number;
    readonly py: number;
}

const EPS = UNIT_ROUNDOFF;
/** Relative error of a projected coordinate (4 roundings, doubled). */
const PROJECT_ERR = 8 * EPS;
/** Relative error of a 2×2 determinant of projected coordinates (11 roundings, rounded up and doubled). */
const DET_ERR = 24 * EPS;

/** The exact sign of an expansion: its largest non-zero component's. */
function signOf(e: readonly number[]): -1 | 0 | 1 {
    for (let i = e.length - 1; i >= 0; i--) if (e[i] !== 0) return e[i] > 0 ? 1 : -1;
    return 0;
}

/** `e · f`, exactly. */
function product(e: readonly number[], f: readonly number[]): number[] {
    let acc: number[] = [];
    for (const fi of f) if (fi !== 0) acc = expansionSum(acc, scaleExpansion(e, fi));
    return acc;
}

/** The sign of `e`, certified from its rounded value `approx` and error `err` when it can be. */
function certifiedSign(approx: number, err: number, scale: number, exact: () => readonly number[]): -1 | 0 | 1 {
    if (scale > TINY && Math.abs(approx) > err) return approx > 0 ? 1 : -1;
    return signOf(exact());
}

/**
 * A fixed frame `(u, v)` of a plane, and the exact angular order of
 * directions projected onto it.
 * @internal
 */
export class ExactPlaneFrame {
    private readonly u: readonly [number, number, number];
    private readonly v: readonly [number, number, number];

    constructor(u: Vec3Coords, v: Vec3Coords) {
        this.u = [u.x, u.y, u.z];
        this.v = [v.x, v.y, v.z];
    }

    /**
     * `d` projected onto the frame. A direction projecting to the origin
     * (exactly) is read as `+u`, the direction `atan2(0, 0) = 0` gave it.
     */
    project(d: ExactDirection): ProjectedDirection {
        const along = (w: readonly [number, number, number]): [number[], number, number] => {
            let e: number[] = [];
            let f = 0;
            let p = 0;
            for (let k = 0; k < 3; k++) {
                if (w[k] === 0) continue;
                e = expansionSum(e, scaleExpansion(d.e[k], w[k]));
                f += d.f[k] * w[k];
                p += Math.abs(d.f[k] * w[k]);
            }
            return [e, f, p];
        };
        const [x, fx, px] = along(this.u);
        const [y, fy, py] = along(this.v);
        if (signOf(x) === 0 && signOf(y) === 0) return { x: [1], y: [0], fx: 1, fy: 0, px: 1, py: 0 };
        return { x, y, fx, fy, px, py };
    }
}

/** The sign of `p.x` (exact). */
function signX(p: ProjectedDirection): -1 | 0 | 1 {
    return certifiedSign(p.fx, PROJECT_ERR * p.px, p.px, () => p.x);
}

/** The sign of `p.y` (exact). */
function signY(p: ProjectedDirection): -1 | 0 | 1 {
    return certifiedSign(p.fy, PROJECT_ERR * p.py, p.py, () => p.y);
}

/**
 * The exact sign of `p × q = p.x q.y − p.y q.x`: `+1` when `q` lies
 * counter-clockwise of `p` (within a half-turn), `0` when they are
 * collinear.
 * @internal
 */
export function crossSign(p: ProjectedDirection, q: ProjectedDirection): -1 | 0 | 1 {
    const scale = p.px * q.py + p.py * q.px;
    return certifiedSign(p.fx * q.fy - p.fy * q.fx, DET_ERR * scale, scale, () =>
        expansionDiff(product(p.x, q.y), product(p.y, q.x)));
}

/** The exact sign of `p · q`. */
function dotSign(p: ProjectedDirection, q: ProjectedDirection): -1 | 0 | 1 {
    const scale = p.px * q.px + p.py * q.py;
    return certifiedSign(p.fx * q.fx + p.fy * q.fy, DET_ERR * scale, scale, () =>
        expansionSum(product(p.x, q.x), product(p.y, q.y)));
}

/**
 * Which part of the circle `atan2` puts `p` in, in its order:
 * 0 for `(−π, 0)`, 1 for angle 0, 2 for `(0, π)`, 3 for `π`.
 */
function atan2Class(p: ProjectedDirection): 0 | 1 | 2 | 3 {
    const sy = signY(p);
    if (sy < 0) return 0;
    if (sy > 0) return 2;
    return signX(p) > 0 ? 1 : 3;
}

/**
 * The comparator for sorting directions by `Math.atan2(y, x)` ascending,
 * in `(−π, π]`, decided exactly: negative when `p` comes first, `0` when
 * `p` and `q` have the same direction.
 * @internal
 */
export function compareByAtan2(p: ProjectedDirection, q: ProjectedDirection): number {
    const cp = atan2Class(p), cq = atan2Class(q);
    if (cp !== cq) return cp - cq;
    if (cp === 1 || cp === 3) return 0;
    return crossSign(q, p);
}

/**
 * Which part of the circle `p` is in, turning counter-clockwise from
 * `ref`: 0 for the direction of `ref`, 1 for the open half-turn after it,
 * 2 for the opposite direction, 3 for the open half-turn after that.
 */
function ccwClass(ref: ProjectedDirection, p: ProjectedDirection): 0 | 1 | 2 | 3 {
    const c = crossSign(ref, p);
    if (c > 0) return 1;
    if (c < 0) return 3;
    return dotSign(ref, p) > 0 ? 0 : 2;
}

/**
 * The comparator for sorting directions by their counter-clockwise angle
 * from `ref`, in `[0, 2π)`, decided exactly: negative when `p`'s angle is
 * the smaller, `0` when `p` and `q` have the same direction.
 * @internal
 */
export function compareCcwFrom(ref: ProjectedDirection, p: ProjectedDirection, q: ProjectedDirection): number {
    const cp = ccwClass(ref, p), cq = ccwClass(ref, q);
    if (cp !== cq) return cp - cq;
    if (cp === 0 || cp === 2) return 0;
    return crossSign(q, p);
}
