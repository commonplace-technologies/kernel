/**
 * Does a segment cross a flat,
 * straight-edged face? Decided by exact sign predicates on the stored
 * doubles, for the ray-parity point-in-solid test of the exact Boolean
 * ({@link ./ExactSolidClassify.ts}).
 *
 * The segment `o → q` crosses the face when the line through it passes
 * inside the face's loops and `o` and `q` lie on opposite sides of the
 * face's plane.
 *
 * **Inside the loops, exactly.** Seen along the line, the face's loops are
 * polygons and the line is a point `O`. Even-odd parity of the polygon
 * edges crossing a half-line from `O` decides whether `O` is inside. A
 * third point `r` off the line fixes that half-line's plane: a vertex's
 * side of the plane `(o, q, r)` is the sign of `orient3d(o, q, r, x)`, and
 * the side of `O` against an edge `a → b` is the sign of
 * `orient3d(o, q, a, b)`. Both are exact signs of determinants of stored
 * doubles, so every face sharing an edge reads the same answer for that
 * edge: the line passes on one side of it, or exactly through it. A line
 * exactly through an edge is DEGENERATE (the caller casts the next ray). A
 * vertex on the half-line's plane counts as below it, the usual half-open
 * rule, which reads every face as if `O` were moved a hair off that plane
 * the same way: still the same perturbed line for every face. Nothing here
 * is a band: a line 1e-15 from an edge is decided as surely as one 1e-3
 * from it, at any distance from the origin.
 *
 * **Sides of the plane, in a band.** The face's corners are doubles, so a
 * face of more than three corners is planar only within its plane band.
 * `o` (the point being classified) or `q` within `band` of the face's
 * plane, while the line passes inside its loops, is DEGENERATE: the
 * crossing is at the point itself, or the segment runs along the face.
 * Past the band by more than the floating dot product's rounding, that
 * product's sign decides; between the two, the exact sign of
 * `(p − anchor) · n` ({@link planeSide}), as `BspTree`'s
 * `classifyVertexAgainstPlane` does.
 *
 * @internal
 */
import { Vector3 } from '../math/linear';
import { boxDiag, type Box3 } from '../math/CurveSurfaceSolve';
import { orient3d, planeSide } from '../math/ExactPredicates';
import { FLOAT64_EPSILON, TINY } from '../math/tolerances/basis';
import { hypot3 } from '../math/hypot';

/**
 * Relative rounding of a three-term dot product, the margin past which its
 * floating sign is certain (`BspTree`'s `DOT_ROUNDING_REL`).
 */
const DOT_ROUNDING_REL = 64 * FLOAT64_EPSILON;

/** @internal */
export type SegmentCrossing = 'cross' | 'miss' | 'degenerate';

/**
 * A flat face's boundary as its stored corners: each loop (outer and
 * holes, in any orientation) as the positions of its vertices in order.
 * Every edge between consecutive corners is straight.
 * @internal
 */
export interface StraightPolygon {
    loops: readonly (readonly Vector3[])[];
    /** A corner of the face: the plane's anchor. */
    anchor: Vector3;
    /** The face's plane normal (any length). */
    normal: Vector3;
}

/**
 * The side of `p` against the plane through `anchor` with normal `n`:
 * `0` within `band` (world units), else `±1`.
 */
function sideInBand(p: Vector3, anchor: Vector3, n: Vector3, band: number): -1 | 0 | 1 {
    const dx = p.x - anchor.x, dy = p.y - anchor.y, dz = p.z - anchor.z;
    const len = hypot3(n.x, n.y, n.z);
    if (!(len > 0)) return 0;
    const dist = (dx * n.x + dy * n.y + dz * n.z) / len;
    if (Math.abs(dist) <= band) return 0;
    if (Math.abs(dist) > DOT_ROUNDING_REL * (Math.abs(dx) + Math.abs(dy) + Math.abs(dz))) return dist > 0 ? 1 : -1;
    return planeSide(p, anchor, n);
}

/**
 * Is `O`, the line `o q` seen along itself, inside the polygon's loops?
 * `null` when the line passes exactly through an edge. `r` is any point
 * off the line.
 * @internal
 */
export function lineInsideLoops(o: Vector3, q: Vector3, r: Vector3, loops: StraightPolygon['loops']): boolean | null {
    let inside = false;
    for (const loop of loops) {
        const n = loop.length;
        if (n < 2) continue;
        let a = loop[n - 1];
        let sa = orient3d(o, q, r, a) > 0;
        for (let i = 0; i < n; i++) {
            const b = loop[i];
            const sb = orient3d(o, q, r, b) > 0;
            if (sa !== sb) {
                const t = orient3d(o, q, a, b);
                if (t === 0) return null;
                if ((t > 0) === sb) inside = !inside;
            }
            a = b;
            sa = sb;
        }
    }
    return inside;
}

/**
 * Does the segment `o → q` cross the face? See the module doc. `r` is a
 * point off the line `o q`, the same for every face one ray is tested
 * against; `band` is the plane band in world units.
 * @internal
 */
export function segmentCrossesPolygon(
    o: Vector3, q: Vector3, r: Vector3, poly: StraightPolygon, band: number,
): SegmentCrossing {
    const inside = lineInsideLoops(o, q, r, poly.loops);
    if (inside === null) return 'degenerate';
    if (!inside) return 'miss';
    const so = sideInBand(o, poly.anchor, poly.normal, band);
    const sq = sideInBand(q, poly.anchor, poly.normal, band);
    if (so === 0 || sq === 0) return 'degenerate';
    return so !== sq ? 'cross' : 'miss';
}

/**
 * The squared world distance from `p` to the segment `a b` (the caller
 * compares it with a band).
 * @internal
 */
export function segmentDistanceSq(p: Vector3, a: Vector3, b: Vector3): number {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const px = p.x - a.x, py = p.y - a.y, pz = p.z - a.z;
    const uu = ux * ux + uy * uy + uz * uz;
    const t = uu > 0 ? Math.min(1, Math.max(0, (px * ux + py * uy + pz * uz) / uu)) : 0;
    const dx = px - t * ux, dy = py - t * uy, dz = pz - t * uz;
    return dx * dx + dy * dy + dz * dz;
}

/**
 * A face bounded by straight edges as a polygon: its Newell normal, taken
 * about its first corner so that coordinates far from the origin do not
 * cancel, and how far its corners stray from the plane through that corner
 * (`flatness`). Its surface kind is not read: a flat ruled quad is a
 * polygon as much as a planar face is, and the flatness, against the
 * classification's band, is what decides.
 * @internal
 */
export function straightPolygon(loops: Vector3[][]): StraightPolygon & { flatness: number } | null {
    const anchor = loops[0][0];
    const n = new Vector3();
    const outer = loops[0];
    for (let i = 0; i < outer.length; i++) {
        const c = outer[i], d = outer[(i + 1) % outer.length];
        const cy = c.y - anchor.y, cz = c.z - anchor.z, cx = c.x - anchor.x;
        const dy = d.y - anchor.y, dz = d.z - anchor.z, dx = d.x - anchor.x;
        n.x += (cy - dy) * (cz + dz);
        n.y += (cz - dz) * (cx + dx);
        n.z += (cx - dx) * (cy + dy);
    }
    const len = n.length();
    if (!(len > 0)) return null;
    n.divideScalar(len);
    let flatness = 0;
    for (const loop of loops) {
        for (const v of loop) {
            flatness = Math.max(flatness, Math.abs((v.x - anchor.x) * n.x + (v.y - anchor.y) * n.y + (v.z - anchor.z) * n.z));
        }
    }
    return { loops, anchor, normal: n, flatness };
}
/**
 * Is `p` on a straight-edged flat face: within `tol` of its plane with its
 * foot inside the loops, or within `tol` of one of its edges? The band is
 * the classification's stated `'on'` band; the distances are closed form
 * (no probe ring), so an edge within the band is never missed.
 * @internal
 */
export function onPolygon(poly: StraightPolygon, p: Vector3, tol: number): boolean {
    const n = poly.normal, a = poly.anchor;
    const d = Math.abs((p.x - a.x) * n.x + (p.y - a.y) * n.y + (p.z - a.z) * n.z);
    if (d > tol) return false;
    const tol2 = tol * tol;
    for (const loop of poly.loops) {
        for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
            if (segmentDistanceSq(p, loop[j], loop[i]) <= tol2) return true;
        }
    }
    // The foot inside the loops, exactly: the line through `p` along the normal.
    const step = Math.max(1, coordinateStep(p));
    const along = p.clone().addScaledVector(n, step);
    return lineInsideLoops(p, along, offLine(p, n, step), poly.loops) !== false;
}

/**
 * A length well clear of the rounding at `p`: `√ε` of its largest
 * coordinate. A point a step from `p` is a different double.
 */
function coordinateStep(p: Vector3): number {
    return Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) * COORDINATE_STEP_REL;
}

/** `√ε` (about 1.5e-8, some 7e7 units in the last place): see {@link coordinateStep}. */
const COORDINATE_STEP_REL = Math.sqrt(FLOAT64_EPSILON);

/**
 * Two fixed directions off every coordinate axis and face diagonal: the
 * half-line of a crossing test lies in the plane of the ray and one of
 * them, so an edge of an axis-aligned face is not in that plane by
 * construction, and a ray exactly through such an edge is seen to be
 * (`orient3d` zero), not passed by the half-open rule.
 */
const OFF_DIRECTIONS: readonly Vector3[] = [new Vector3(1, 2, 3).normalize(), new Vector3(3, -1, 2).normalize()];

/** `p` moved `step` along whichever of {@link OFF_DIRECTIONS} is least along `dir`: off the line through `p` along `dir`. */
function offLine(p: Vector3, dir: Vector3, step: number): Vector3 {
    const [g1, g2] = OFF_DIRECTIONS;
    const g = Math.abs(g1.dot(dir)) <= Math.abs(g2.dot(dir)) ? g1 : g2;
    return p.clone().addScaledVector(g, step);
}

/**
 * The far end of a ray as a stored point, and a point off its line: the
 * segment `origin → far` passes every face of the shell's box, and every
 * flat straight-edged face is tested against that one segment exactly.
 * @internal
 */
export function raySegment(origin: Vector3, dir: Vector3, box: Box3): { far: Vector3; off: Vector3 } {
    const reach = boxDiag(box) + Math.max(
        Math.abs(origin.x - 0.5 * (box.lo[0] + box.hi[0])),
        Math.abs(origin.y - 0.5 * (box.lo[1] + box.hi[1])),
        Math.abs(origin.z - 0.5 * (box.lo[2] + box.hi[2])),
    ) * 2 + coordinateStep(origin) + TINY;
    const far = origin.clone().addScaledVector(dir, 2 * reach);
    return { far, off: offLine(origin, dir, reach) };
}
