import { hypot3 } from './hypot';
/**
 * The extents of a (rational) Bézier sub-net, for the generic curve ×
 * surface solve's choice of split direction (`CurveSurfaceSolve.ts`).
 * @module
 */

/** A homogeneous control point `[w·x, w·y, w·z, w]`. */
type Hom = readonly [number, number, number, number];

/**
 * How long a sub-net is along `u` and along `v`: the longest control
 * polygon among its rows, and among its columns. Two
 * corner chords read zero along an edge that is a pole (a sphere's
 * octant) or a row that closes on itself (first control = last), and a
 * split chosen from them then never cuts that way: the boxes stop
 * shrinking and the pair budget runs out with nothing found. A polygon
 * bounds the arc it controls, so the longest one is the direction the
 * piece is long in.
 * @internal
 */
export function netExtents(H: readonly Hom[], du: number, dv: number): [number, number] {
    const at = (i: number, j: number): Hom => H[i * (dv + 1) + j];
    const gap = (a: Hom, b: Hom): number =>
        hypot3(a[0] / a[3] - b[0] / b[3], a[1] / a[3] - b[1] / b[3], a[2] / a[3] - b[2] / b[3]);
    let lu = 0, lv = 0;
    for (let j = 0; j <= dv; j++) {
        let len = 0;
        for (let i = 0; i < du; i++) len += gap(at(i, j), at(i + 1, j));
        lu = Math.max(lu, len);
    }
    for (let i = 0; i <= du; i++) {
        let len = 0;
        for (let j = 0; j < dv; j++) len += gap(at(i, j), at(i, j + 1));
        lv = Math.max(lv, len);
    }
    return [lu, lv];
}
