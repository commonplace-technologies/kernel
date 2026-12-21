/**
 * Poles of the NURBS surfaces a shell's curved faces are cut into
 * (`brepShell.ts`): a side of a surface's domain that is one point, kept
 * one point exactly through a cut and turned to a `v`-side where the
 * kernel reads it.
 */
import { nurbsDomain, nurbsSurfacePoint, transposeNurbsSurface } from '../importNurbs';
import type { ImportNurbsSurface, Vec3 } from '../ImportIR';
import { RESOLUTION_REL } from '../../../math/tolerances/basis';
import { hypot3 } from '../../../math/hypot';

const dist = (a: Vec3, b: Vec3) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * The halves of a surface cut across, each pole of the whole (a `v`-side
 * row of controls that is one point) one point exactly on each half too:
 * the cut's knot insertion leaves it so only within rounding, and the
 * kernel reads a pole only where the row is one point exactly.
 * @internal
 */
export function keepPoles(s: ImportNurbsSurface, halves: [ImportNurbsSurface, ImportNurbsSurface]): [ImportNurbsSurface, ImportNurbsSurface] {
    for (const j of [0, s.countV - 1]) {
        if (!isPoleRow(s, j)) continue;
        const c = s.controls[j];
        for (const h of halves) {
            if (h.countV !== s.countV) continue;
            for (let i = 0; i < h.countU; i++) h.controls[i * h.countV + j] = [c[0], c[1], c[2]];
        }
    }
    return halves;
}

/**
 * A piece of a surface whose `u`-side column of controls is one point
 * (the pole of a profile turned about an axis it starts on, ABC 00069756):
 * within `tol`, and within {@link RESOLUTION_REL} of the piece's control
 * net, so a file's loose tolerance does not make a pole of a short side
 * (NIST CTC 02 states 0.12 mm: its small fillets' ends are no poles), turned so that point is a `v`-side row: transposed, and
 * run the other way in its new `u` so it faces as it did. The row is made
 * one point exactly, as the kernel reads a pole only there
 * ({@link keepPoles}). Any other piece is returned as it is.
 * @internal
 */
export function poleToV(s: ImportNurbsSurface, tol: number): ImportNurbsSurface {
    const cv = s.countV;
    let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const p of s.controls) { lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1]), Math.min(lo[2], p[2])]; hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1]), Math.max(hi[2], p[2])]; }
    tol = Math.min(tol, RESOLUTION_REL * dist(lo, hi));
    const point = (i: number) => { for (let j = 1; j < cv; j++) if (dist(s.controls[i * cv + j], s.controls[i * cv]) > tol) return false; return true; };
    if (!(point(0) || point(s.countU - 1)) || isPoleRow(s, 0) || isPoleRow(s, cv - 1)) return s;
    const t = reverseU(transposeNurbsSurface(s));
    for (const j of [0, t.countV - 1]) {
        let row = true;
        for (let i = 1; i < t.countU && row; i++) row = dist(t.controls[i * t.countV + j], t.controls[j]) <= tol;
        if (!row) continue;
        const c = t.controls[j];
        for (let i = 1; i < t.countU; i++) t.controls[i * t.countV + j] = [c[0], c[1], c[2]];
    }
    return t;
}

/**
 * Whether `v`-side row `j` of `s`'s controls is one point exactly (a pole, as the kernel reads one).
 * @internal
 */
export function isPoleRow(s: ImportNurbsSurface, j: number): boolean {
    const c = s.controls[j];
    for (let i = 1; i < s.countU; i++) { const q = s.controls[i * s.countV + j]; if (q[0] !== c[0] || q[1] !== c[1] || q[2] !== c[2]) return false; }
    return true;
}

/**
 * The same surface with `u` run the other way over the same domain: `S'(u, v) = S(u0 + u1 − u, v)`.
 * @internal
 */
export function reverseU(s: ImportNurbsSurface): ImportNurbsSurface {
    const controls: Vec3[] = [], weights: number[] = [];
    for (let i = 0; i < s.countU; i++) for (let j = 0; j < s.countV; j++) {
        const k = (s.countU - 1 - i) * s.countV + j;
        controls.push(s.controls[k]);
        weights.push(s.weights[k]);
    }
    const sum = s.knotsU[0] + s.knotsU[s.knotsU.length - 1];
    return { ...s, controls, weights, knotsU: s.knotsU.map((k) => sum - k).reverse() };
}

/** Points sampled along a side of a surface's domain to tell whether the side is one point (a pole). */
const POLE_SIDE_SAMPLES = 8;

/**
 * Whether a side of `s`'s domain through `(u, v)` is one point on the
 * surface, within `tol`; at a corner of the domain, either side through it
 * (ABC 00068270: a disc's center, where its seam meets its pole).
 * @internal
 */
export function sideCollapsedAt(s: ImportNurbsSurface, u: number, v: number, tol: number): boolean {
    const [u0, u1, v0, v1] = nurbsDomain(s);
    const p = nurbsSurfacePoint(s, u, v);
    const one = (alongU: boolean) => {
        for (let k = 0; k <= POLE_SIDE_SAMPLES; k++) {
            const x = k / POLE_SIDE_SAMPLES;
            const q = alongU ? nurbsSurfacePoint(s, u, v0 + (v1 - v0) * x) : nurbsSurfacePoint(s, u0 + (u1 - u0) * x, v);
            if (dist(p, q as Vec3) > tol) return false;
        }
        return true;
    };
    return ((u === u0 || u === u1) && one(true)) || ((v === v0 || v === v1) && one(false));
}
