/**
 * Allocation-free evaluation for the curve-surface Newton loop
 * (`CurveSurfaceSolve`): a homogeneous Bézier's point and first
 * derivative, and a 3 × 3 solve. A profile of ABC 0007 00076995 spent a
 * fifth of its time collecting what that loop allocated per step.
 */
import { Vector3 } from './linear';
/** A homogeneous control point `[w·x, w·y, w·z, w]` (`CurveSurfaceSolve`'s `Hom`). */
type Hom = readonly number[];

/** Scratch for {@link homEvalInto}: the de Casteljau rows, flat (the Newton loop calls it per step). */
let HOM_SCRATCH = new Float64Array(64);

/** `ctrl` at `s` by de Casteljau, into `out` (the same arithmetic as a copy of the rows, without one).
 * @internal
 */
export function homEvalInto(ctrl: readonly Hom[], s: number, out: number[]): void {
    const n = ctrl.length;
    if (HOM_SCRATCH.length < 4 * n) HOM_SCRATCH = new Float64Array(8 * n);
    const b = HOM_SCRATCH;
    for (let i = 0; i < n; i++) for (let d = 0; d < 4; d++) b[4 * i + d] = ctrl[i][d];
    const r = 1 - s;
    for (let k = n - 1; k > 0; k--) {
        for (let i = 0; i < k; i++) {
            for (let d = 0; d < 4; d++) b[4 * i + d] = r * b[4 * i + d] + s * b[4 * i + 4 + d];
        }
    }
    for (let d = 0; d < 4; d++) out[d] = b[d];
}

/** Each control net's hodograph, made once (a curve's net is read many times by one solve). */
const HODOGRAPHS = new WeakMap<readonly Hom[], Hom[]>();

function hodographOf(ctrl: readonly Hom[]): Hom[] {
    let hod = HODOGRAPHS.get(ctrl);
    if (!hod) {
        const n = ctrl.length - 1;
        hod = [] as number[][];
        for (let i = 0; i < n; i++) {
            hod.push([0, 1, 2, 3].map((k) => n * (ctrl[i + 1][k] - ctrl[i][k])));
        }
        HODOGRAPHS.set(ctrl, hod);
    }
    return hod;
}

const PD_H: number[] = [0, 0, 0, 0];
const PD_D: number[] = [0, 0, 0, 0];

/** Point of a homogeneous Bézier at `s`.
 * @internal
 */
export function homPoint(ctrl: readonly Hom[], s: number): Vector3 {
    const H = PD_H;
    homEvalInto(ctrl, s, H);
    return new Vector3(H[0] / H[3], H[1] / H[3], H[2] / H[3]);
}

/** First derivative of a homogeneous Bézier at `s`.
 * @internal
 */
export function homDeriv(ctrl: readonly Hom[], s: number): Vector3 {
    const n = ctrl.length - 1;
    const H = PD_H;
    homEvalInto(ctrl, s, H);
    const px = H[0] / H[3], py = H[1] / H[3], pz = H[2] / H[3];
    if (n === 0) return new Vector3();
    const D = PD_D;
    homEvalInto(hodographOf(ctrl), s, D);
    return new Vector3(
        (D[0] - px * D[3]) / H[3],
        (D[1] - py * D[3]) / H[3],
        (D[2] - pz * D[3]) / H[3],
    );
}

/** Scratch for {@link solve3}: the augmented 3 × 4 matrix, row-major. */
const SOLVE_AUG = new Float64Array(12);

/**
 * `M·x = f` (`M` 3 × 3 row-major) by elimination with partial pivoting,
 * into `out`; `false` when singular or not finite.
 * @internal
 */
export function solve3(M: Float64Array, f: Float64Array, out: Float64Array): boolean {
    const a = SOLVE_AUG;
    for (let i = 0; i < 3; i++) {
        a[4 * i] = M[3 * i]; a[4 * i + 1] = M[3 * i + 1]; a[4 * i + 2] = M[3 * i + 2]; a[4 * i + 3] = f[i];
    }
    for (let c = 0; c < 3; c++) {
        let p = c;
        for (let r = c + 1; r < 3; r++) if (Math.abs(a[4 * r + c]) > Math.abs(a[4 * p + c])) p = r;
        if (a[4 * p + c] === 0) return false;
        if (p !== c) for (let q = 0; q < 4; q++) { const x = a[4 * c + q]; a[4 * c + q] = a[4 * p + q]; a[4 * p + q] = x; }
        for (let r = c + 1; r < 3; r++) {
            const k = a[4 * r + c] / a[4 * c + c];
            for (let q = c; q < 4; q++) a[4 * r + q] -= k * a[4 * c + q];
        }
    }
    for (let r = 2; r >= 0; r--) {
        let x = a[4 * r + 3];
        for (let q = r + 1; q < 3; q++) x -= a[4 * r + q] * out[q];
        out[r] = x / a[4 * r + r];
    }
    return Number.isFinite(out[0]) && Number.isFinite(out[1]) && Number.isFinite(out[2]);
}
