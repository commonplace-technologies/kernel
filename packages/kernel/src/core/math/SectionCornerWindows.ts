/**
 * The cuts of a closed section curve against a face's region where a
 * piece of it is shorter than the sampling can see: a plane passing a
 * hair below a corner of the face cuts the corner off along a stretch of
 * about the corner's height times the slopes of its two edges. ABC
 * 0007-72586: a torus fillet's corner 2.1e-6 above the plane, the stretch
 * 1.4e-5 long on a circle 7e-3 round; `splitStretch` samples it 32 to 256
 * times and missed it, and the cut lost that piece of its seam.
 *
 * Each corner of the region near the plane (within a sample step) is
 * looked at in a window about its nearest parameter on the curve, at a
 * fraction of its height; each change of `inside` found there is bisected.
 * @internal
 */
import type { Vector3 } from './linear';
import { piecePoint, type Region } from './FaceTrimRegion';

/** Samples across each corner's window. */
const WINDOW_SAMPLES = 64;
/** The window's half-width, in the corner's heights off the plane. */
const WINDOW_HEIGHTS = 32;
/** Bisection steps for each change found. */
const BISECT_STEPS = 60;

/**
 * Parameters in `(0, 1)` where `inside` changes near a corner of `region`
 * that the plane `n·P = d` passes within `step` of. `at(s)` is the curve
 * (closed, `s` in `[0, 1)`), `nearest(P)` the parameter of its point
 * nearest `P`, `length` its length, `corner(q)` the surface's point at a
 * region corner `q`.
 * @internal
 */
export function cornerWindowCuts(
    region: Region, corner: (q: [number, number]) => Vector3, n: Vector3, d: number, tol: number,
    length: number, step: number, nearest: (P: Vector3) => number, inside: (s: number) => boolean,
): number[] {
    const cuts: number[] = [];
    if (!(length > 0)) return cuts;
    for (const loop of [...(region.outer ? [region.outer] : []), ...region.holes]) {
        if (loop.kind !== 'path') continue;
        for (const p of loop.pieces) {
            const K = corner(piecePoint(p, 0) as [number, number]);
            const h = Math.abs(n.dot(K) - d);
            if (!(h <= step)) continue;
            const half = (WINDOW_HEIGHTS * Math.max(h, tol)) / length;
            const s0 = nearest(K) - half, ds = (2 * half) / WINDOW_SAMPLES;
            const wrap = (s: number) => s - Math.floor(s);
            let prev = inside(wrap(s0));
            for (let i = 1; i <= WINDOW_SAMPLES; i++) {
                const s = s0 + i * ds;
                const c = inside(wrap(s));
                if (c !== prev) {
                    let lo = s - ds, hi = s;
                    for (let k = 0; k < BISECT_STEPS; k++) {
                        const mid = (lo + hi) / 2;
                        if (inside(wrap(mid)) === prev) lo = mid; else hi = mid;
                    }
                    const w = wrap(hi);
                    if (w > 0 && w < 1) cuts.push(w);
                }
                prev = c;
            }
        }
    }
    return cuts;
}
