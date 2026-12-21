/**
 * The small amount of geometry the tools do themselves: a Bézier through
 * given points, and the matrices for moving bodies and entities.
 */
import type { Vec3 } from './render';

/**
 * The cubic Bézier controls of the curve through four points, met at equal
 * steps of its parameter (0, 1/3, 2/3, 1): an agent knows where a curve
 * should pass more often than where its handles go.
 */
export function bezierThrough(q: readonly [Vec3, Vec3, Vec3, Vec3]): [Vec3, Vec3, Vec3, Vec3] {
    const [p0, q1, q2, p3] = q;
    const a = [0, 1, 2].map((k) => 27 * q1[k] - 8 * p0[k] - p3[k]);
    const b = [0, 1, 2].map((k) => 27 * q2[k] - p0[k] - 8 * p3[k]);
    const p1 = [0, 1, 2].map((k) => (2 * a[k] - b[k]) / 18) as Vec3;
    const p2 = [0, 1, 2].map((k) => (2 * b[k] - a[k]) / 18) as Vec3;
    return [p0, p1, p2, p3];
}

// --- matrices (column-major, as the kernel takes them) -----------------------

export type Mat4 = number[];
const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function multiply(a: Mat4, b: Mat4): Mat4 {
    const out = new Array<number>(16).fill(0);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[4 * c + r] += a[4 * k + r] * b[4 * c + k];
    return out;
}
const translation = (t: Vec3): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t[0], t[1], t[2], 1];
const scaling = (s: Vec3): Mat4 => [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, 0, 0, 0, 1];
function rotation(axis: Vec3, degrees: number): Mat4 {
    const l = Math.hypot(...axis) || 1;
    const [x, y, zz] = [axis[0] / l, axis[1] / l, axis[2] / l];
    const a = (degrees * Math.PI) / 180;
    const c = Math.cos(a), s = Math.sin(a), t = 1 - c;
    return [
        t * x * x + c, t * x * y + s * zz, t * x * zz - s * y, 0,
        t * x * y - s * zz, t * y * y + c, t * y * zz + s * x, 0,
        t * x * zz + s * y, t * y * zz - s * x, t * zz * zz + c, 0,
        0, 0, 0, 1,
    ];
}
/** Scale, then rotate, both about `about`, then translate. */
export function placement(o: { translate?: Vec3; rotate?: { axis: Vec3; degrees: number }; scale?: Vec3; about?: Vec3 }): Mat4 {
    const about = o.about ?? [0, 0, 0];
    let m = IDENTITY;
    if (o.scale) m = multiply(scaling(o.scale), m);
    if (o.rotate) m = multiply(rotation(o.rotate.axis, o.rotate.degrees), m);
    m = multiply(translation(about), multiply(m, translation([-about[0], -about[1], -about[2]])));
    if (o.translate) m = multiply(translation(o.translate), m);
    return m;
}
