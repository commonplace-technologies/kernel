/**
 * A curve's track in one face's domain and its crossings of the face's
 * boundary, for the face × face clip (moved out of
 * `FaceFaceIntersection.ts`, at its size cap).
 *
 * Closed-form crossings of a track that runs round an ellipse in its
 * region's coordinates (a plane section's circle or ellipse, on the flat
 * face it lies in) with the region's straight pieces, and with its arcs
 * when the track is a circle.
 *
 * The clip otherwise finds a track's crossings of each piece by sign
 * changes at 16, then 32, … samples, stopping when two resolutions agree
 * (`signChanges`). Two crossings of one piece's line closer together than
 * a sample step are both missed at every resolution, and the two agree on
 * none: a circle that only clips a corner of the face is never cut, and
 * the stretch inside the face is lost (fuzz hunt fb9ff3ce53, run 57: a
 * cylinder 3e-4 into a box's bottom, its end 1e-3 past the box's side;
 * on that side the section is an arc of 0.025 cutting the corner, 0.4% of
 * the circle, never cut, so the side was never divided and the union was
 * refused).
 */
import { pieceBox, type P2, type Piece2, type PieceBounds, type Region } from './FaceTrimRegion';
import { hypot2 } from './hypot';
import { UNIT_ZERO } from './tolerances/basis';
import type { PlaneModel } from './CurveSurfaceIntersection';
import { toFrame } from './CurveSurfaceIntersection';
import { signChanges } from './FaceFaceRoots';
import { pieceReach, trackReaches } from './TrackCutReach';
import type { PlaneFaceCircle, PlaneFaceEllipse } from './PlaneFaceIntersection';
import * as libm from './fdlibm';

const TWO_PI = 2 * Math.PI;

/**
 * A track round an ellipse in its region's coordinates:
 * `q(s) = c + U·cos θ + V·sin θ`, `θ = a0 + s·da`.
 * @internal
 */
export interface TrigTrack {
    c: P2;
    U: P2;
    V: P2;
    a0: number;
    da: number;
}

/** The parameters `s ∈ [0, 1]` where `A + B·cos θ + C·sin θ` is zero along the track. */
function trigRoots(t: TrigTrack, A: number, B: number, C: number): number[] {
    const R = hypot2(B, C);
    if (!(R > 0) || Math.abs(A) > R || t.da === 0) return [];
    const phi = libm.atan2(C, B), w = libm.acos(Math.min(1, Math.max(-1, -A / R)));
    const lo = Math.min(t.a0, t.a0 + t.da), hi = Math.max(t.a0, t.a0 + t.da);
    const out: number[] = [];
    for (const th of w === 0 ? [phi] : [phi - w, phi + w]) {
        for (let k = Math.ceil((lo - th) / TWO_PI); th + k * TWO_PI <= hi; k++) out.push((th + k * TWO_PI - t.a0) / t.da);
    }
    return out.filter((s) => s >= 0 && s <= 1);
}

/**
 * The track's crossings of piece `p`'s line (a segment) or circle (an arc,
 * when the track is a circle), in closed form: every crossing, also off
 * the piece's own extent (a cut where the inside does not change is
 * merged away by the split). `null` for a piece not solved here.
 * @internal
 */
export function trigPieceCuts(t: TrigTrack, p: Piece2): number[] | null {
    const [cx, cy] = t.c, [ux, uy] = t.U, [vx, vy] = t.V;
    if (p.kind === 'seg') {
        const ex = p.b[0] - p.a[0], ey = p.b[1] - p.a[1];
        return trigRoots(t, ex * (cy - p.a[1]) - ey * (cx - p.a[0]), ex * uy - ey * ux, ex * vy - ey * vx);
    }
    if (p.kind === 'arc') {
        const ru = hypot2(ux, uy), rv = hypot2(vx, vy);
        if (Math.abs(ru - rv) > UNIT_ZERO * ru || Math.abs(ux * vx + uy * vy) > UNIT_ZERO * ru * rv) return null;
        const dx = cx - p.c[0], dy = cy - p.c[1];
        return trigRoots(t, dx * dx + dy * dy + ru * ru - p.r * p.r, 2 * (dx * ux + dy * uy), 2 * (dx * vx + dy * vy));
    }
    return null;
}

/**
 * The track of a plane section's circle or ellipse on the flat face `f`
 * it lies in: the record's center and semi-diameters in the face's frame.
 * @internal
 */
export function trigTrackOf(f: PlaneModel, rec: PlaneFaceCircle | PlaneFaceEllipse): TrigTrack {
    return { c: toFrame(f, rec.center), U: [rec.axisU.dot(f.e1), rec.axisU.dot(f.e2)], V: [rec.axisV.dot(f.e1), rec.axisV.dot(f.e2)], a0: rec.startAngle, da: rec.sweepAngle };
}

/**
 * A curve's coordinates in one face's domain, to clip it to that face.
 * @internal
 */
export interface Track {
    region: Region;
    q: (s: number) => P2;
    /** Cuts known in closed form: the track's own crossings are not searched. */
    exact?: number[];
    /** The track runs round an ellipse in the region's coordinates: its crossings of straight pieces (and of arcs, a circle's) in closed form. */
    trig?: TrigTrack;
    /** Also on the face (a stretch along its boundary, `regionLineClip`). */
    along?: (s: number) => boolean;
    /** The curve's point at `s` lies within the solve's tolerance of the face's boundary (`regionBoundaryNear`). */
    near?: (s: number) => boolean;
    /**
     * Can the clip be inside anywhere between `lo` and `hi`? A crossing
     * of the region's boundary there that cannot is not narrowed: a cut
     * between two stretches that both classify outside changes nothing.
     */
    mayBeInside?: (lo: number, hi: number) => boolean;
}

/**
 * The track's crossings of its region's boundary: closed-form implicit pieces, plus whether sampling is needed.
 * @internal
 */
export function trackCuts(t: Track, s0: number, s1: number): { cuts: number[]; sampled: boolean } {
    if (t.exact) return { cuts: t.exact, sampled: false };
    // The bounds of the pieces only a sampled split finds crossings of (`null`: anywhere).
    const unsolved: Array<PieceBounds | null> = [];
    const r = t.region;
    const fns: Array<{ h: (s: number) => number; reach?: (lo: number, hi: number) => boolean; edge?: boolean }> = [];
    const cuts: number[] = [];
    const shifts = r.period === null ? [0] : [-r.period, 0, r.period];
    for (const loop of [...(r.outer ? [r.outer] : []), ...r.holes]) {
        if (loop.kind === 'disc') { unsolved.push(null); continue; }
        for (const p of loop.pieces) {
            const closedForm = t.trig && r.period === null ? trigPieceCuts(t.trig, p) : null;
            if (closedForm) cuts.push(...closedForm.filter((c) => c >= s0 && c <= s1));
            else if (p.kind === 'seg') {
                const ex = p.b[0] - p.a[0], ey = p.b[1] - p.a[1];
                for (const sh of shifts) {
                    fns.push({ h: (s) => { const q = t.q(s); return ex * (q[1] - p.a[1]) - ey * (q[0] - p.a[0] - sh); }, reach: pieceReach(p, sh, t.q), edge: true });
                }
            } else if (p.kind === 'arc') {
                for (const sh of shifts) {
                    fns.push({
                        h: (s) => {
                            const q = t.q(s);
                            const dx = q[0] - p.c[0] - sh, dy = q[1] - p.c[1];
                            return dx * dx + dy * dy - p.r * p.r;
                        },
                        reach: pieceReach(p, sh, t.q),
                        edge: true,
                    });
                }
            } else unsolved.push(pieceBox(p));
        }
    }
    const d = r.domain;
    if (d) {
        fns.push({ h: (s) => t.q(s)[1] - d.y0 }, { h: (s) => t.q(s)[1] - d.y1 });
        if (r.period === null) fns.push({ h: (s) => t.q(s)[0] - d.x0 }, { h: (s) => t.q(s)[0] - d.x1 });
    }
    const may = t.mayBeInside;
    for (const { h, reach, edge } of fns) {
        const keep = reach && may ? (lo: number, hi: number) => reach(lo, hi) && may(lo, hi) : reach ?? may;
        // A dip past a piece of the face's boundary is searched; one past the domain's box is not (a bound, not an edge).
        cuts.push(...signChanges(h, s0, s1, keep, edge ? t.near : undefined));
    }
    return { cuts, sampled: unsolved.length > 0 && trackReaches(t.q, s0, s1, unsolved, shifts) };
}
