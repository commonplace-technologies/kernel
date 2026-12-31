/**
 * ADR-108 K5 — a section cut's rings in its own plane, and its cut through
 * a face or along an edge.
 *
 * - {@link onFaceSide}: where a face lies in the cut's plane, or the plane
 *   runs along an edge, `SectionCut.ts` finds the faces that bound the cut
 *   by moving the plane a hair toward the viewer, then cuts those faces
 *   again on the plane itself; this keeps of each face's curves the
 *   stretches that bound that limit.
 * - {@link clipRingsToHalfPlane} and {@link groupRingsWithHoles}: the
 *   rings clipped to a strip of the plane (a stepped section's run) and
 *   grouped into regions with holes.
 * @internal
 */
import { Vector2, Vector3 } from '../math/linear';
import type { PlaneFaceCurve, PlaneFaceSegment } from '../math/PlaneFaceIntersection';
import { COINCIDENT_ROUNDING_REL } from '../math/tolerances/scene';

// ─── A cut through a face or along an edge ───────────────────────────

/**
 * One boundary edge of a face, as {@link onFaceSide} reads it: from `a` to
 * `b` in the loop's direction, with its midpoint when it is curved.
 * @internal
 */
export interface SectionFaceEdge {
    a: Vector3;
    b: Vector3;
    mid: Vector3 | null;
}

/**
 * A face's boundary (every loop), and its normal when it is flat
 * (`planar`; outer loop counter-clockwise about it).
 * @internal
 */
export interface SectionFaceBoundary {
    edges: SectionFaceEdge[];
    planarNormal: Vector3 | null;
}

/**
 * Distance from `p` to the segment `a–b`.
 * @internal
 */
export function distToSegment(p: Vector3, a: Vector3, b: Vector3): number {
    const ab = b.clone().sub(a);
    const l2 = ab.lengthSq();
    if (!(l2 > 0)) return p.distanceTo(a);
    const t = Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / l2));
    return p.distanceTo(a.clone().addScaledVector(ab, t));
}

/** Distance from `p` to the line through `o` along `d`. */
function distToLine(p: Vector3, o: Vector3, d: Vector3): number {
    const q = p.clone().sub(o);
    return q.addScaledVector(d, -q.dot(d) / d.lengthSq()).length();
}

/** The stretch `[t0, t1]` of a segment record, as a record. */
function subSegment(rec: PlaneFaceSegment, t0: number, t1: number): PlaneFaceSegment {
    const at = (s: number) => t0 + s * (t1 - t0);
    const start = rec.point(t0), end = rec.point(t1);
    return {
        kind: 'segment', start, end, tangent: rec.tangent, closed: false,
        point: (s) => rec.point(at(s)),
        uv: (s) => rec.uv(at(s)),
    };
}

/**
 * The parts of a face's curves on `plane` that bound the cut taken a hair
 * to `side` of it: a stretch of a curve that runs along an edge of the face
 * lying in the plane is kept only when the face leaves that edge toward
 * `side` (the face across it is in the plane, or leaves to the other side,
 * and bounds nothing there). A curve inside the face crosses the plane and
 * is kept whole. Null when a curve runs along an edge whose side this does
 * not read (a curved face's edge, or a curved record along an edge); the
 * caller then keeps the moved cut.
 * @internal
 */
export function onFaceSide(
    boundary: SectionFaceBoundary | null, recs: readonly PlaneFaceCurve[],
    plane: { point: Vector3; normal: Vector3 }, side: 1 | -1, band: number,
): PlaneFaceCurve[] | null {
    if (!boundary) return null;
    const n = plane.normal.clone().normalize();
    const off = (p: Vector3) => Math.abs(p.clone().sub(plane.point).dot(n));
    // The face's edges lying in the plane, and which sides its boundary reaches.
    const lying: SectionFaceEdge[] = [];
    let above = false, below = false;
    for (const e of boundary.edges) {
        for (const p of [e.b, ...(e.mid ? [e.mid] : [])]) {
            const d = p.clone().sub(plane.point).dot(n);
            if (d > band) above = true; else if (d < -band) below = true;
        }
        if (off(e.a) > band || off(e.b) > band || (e.mid && off(e.mid) > band)) continue;
        lying.push(e);
    }
    if (lying.length === 0) return [...recs];
    // A face whose boundary leaves the plane to one side only leaves each
    // of its edges in the plane to that side.
    if (above !== below) return (above ? 1 : -1) === side ? [...recs] : null;
    // A flat face across the plane: each straight edge in it by its own side.
    const faceN = boundary.planarNormal;
    if (!faceN) return null;
    const inPlane: { a: Vector3; b: Vector3; keep: boolean }[] = [];
    for (const { a, b, mid } of lying) {
        if (mid) return null;
        // Counter-clockwise about the face's normal, the face is on the left.
        const left = faceN.clone().cross(b.clone().sub(a)).dot(n);
        if (left === 0) return null;
        inPlane.push({ a, b, keep: Math.sign(left) === side });
    }
    if (inPlane.every((e) => e.keep)) return [...recs];
    const out: PlaneFaceCurve[] = [];
    for (const rec of recs) {
        if (rec.kind !== 'segment') {
            const mid = rec.point(0.5);
            if (inPlane.some((e) => distToSegment(mid, e.a, e.b) <= band)) return null;
            out.push(rec);
            continue;
        }
        const d = rec.end.clone().sub(rec.start);
        const l2 = d.lengthSq();
        if (!(l2 > 0)) { out.push(rec); continue; }
        // The stretches of the segment along a dropped edge, in its parameter.
        const cuts: [number, number][] = [];
        for (const e of inPlane) {
            if (e.keep || distToLine(e.a, rec.start, d) > band || distToLine(e.b, rec.start, d) > band) continue;
            const ta = e.a.clone().sub(rec.start).dot(d) / l2, tb = e.b.clone().sub(rec.start).dot(d) / l2;
            const lo = Math.max(0, Math.min(ta, tb)), hi = Math.min(1, Math.max(ta, tb));
            if (hi > lo) cuts.push([lo, hi]);
        }
        if (cuts.length === 0) { out.push(rec); continue; }
        cuts.sort((x, y) => x[0] - y[0]);
        let t = 0;
        const keep: [number, number][] = [];
        for (const [lo, hi] of cuts) {
            if (lo > t) keep.push([t, lo]);
            t = Math.max(t, hi);
        }
        if (t < 1) keep.push([t, 1]);
        for (const [t0, t1] of keep) out.push(subSegment(rec, t0, t1));
    }
    return out;
}

// ─── Rings in the plane ──────────────────────────────────────────────

/**
 * A filled region of a cut: its outline (counter-clockwise) and holes
 * (clockwise), in the cut's frame.
 * @internal
 */
export interface SectionRegion {
    outer: Vector2[];
    holes: Vector2[][];
}

/**
 * Signed area of a 2D ring (counter-clockwise positive).
 * @internal
 */
export function ringArea(ring: readonly Vector2[]): number {
    let a = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j].x - ring[i].x) * (ring[j].y + ring[i].y);
    return a / 2;
}

/**
 * Is `p` inside `ring` (the even–odd rule)?
 * @internal
 */
export function pointInRing(p: Vector2, ring: readonly Vector2[]): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i], b = ring[j];
        if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
}

/**
 * Clip oriented rings (outlines counter-clockwise, holes clockwise, none
 * crossing another) to the half-plane `m·p ≥ c` (`m` a unit vector). Each
 * ring is cut where it crosses the line; the line's stretches inside the
 * region join the pieces, so a hole the line crosses opens into the
 * outline. Returns oriented rings again.
 * @internal
 */
export function clipRingsToHalfPlane(rings: readonly Vector2[][], m: Vector2, c: number): Vector2[][] {
    const d = new Vector2(m.y, -m.x); // along the line, the kept side on its left
    const sOf = (p: Vector2) => p.dot(m) - c;
    const kept: Vector2[][] = [];
    interface Chain { pts: Vector2[]; tIn: number; tOut: number }
    const chains: Chain[] = [];
    let extent = 0;
    for (const ring of rings) for (const p of ring) extent = Math.max(extent, Math.abs(p.x), Math.abs(p.y));
    const eps = COINCIDENT_ROUNDING_REL * Math.max(1, extent);
    const cross = (a: Vector2, b: Vector2): Vector2 => {
        const sa = sOf(a), sb = sOf(b);
        if (sb === 0) return b.clone();
        if (sa === 0) return a.clone();
        return a.clone().lerp(b, sa / (sa - sb));
    };
    for (const ring of rings) {
        const n = ring.length;
        const ins = ring.map((p) => sOf(p) > 0);
        if (ins.every(Boolean)) { kept.push(ring.map((p) => p.clone())); continue; }
        if (!ins.some(Boolean)) continue;
        for (let k = 0; k < n; k++) {
            const prev = (k + n - 1) % n;
            if (!ins[k] || ins[prev]) continue;
            const pts = [cross(ring[prev], ring[k])];
            let j = k;
            while (ins[j]) { pts.push(ring[j].clone()); j = (j + 1) % n; }
            pts.push(cross(ring[(j + n - 1) % n], ring[j]));
            chains.push({ pts, tIn: pts[0].dot(d), tOut: pts[pts.length - 1].dot(d) });
        }
    }
    const used = chains.map(() => false);
    for (let i = 0; i < chains.length; i++) {
        if (used[i]) continue;
        const ring: Vector2[] = [];
        let c0 = i;
        for (let guard = 0; guard <= chains.length; guard++) {
            used[c0] = true;
            for (const p of chains[c0].pts) {
                const last = ring[ring.length - 1];
                if (!last || last.distanceTo(p) > eps) ring.push(p);
            }
            const tOut = chains[c0].tOut;
            let next = -1, best = Infinity;
            for (let e = 0; e < chains.length; e++) {
                if (used[e] && e !== i) continue;
                const gap = chains[e].tIn - tOut;
                if (gap < -eps) continue;
                const g = Math.max(0, gap);
                if (g < best || (g === best && e === i)) { best = g; next = e; }
            }
            if (next < 0 || next === i) break;
            c0 = next;
        }
        if (ring.length > 1 && ring[0].distanceTo(ring[ring.length - 1]) <= eps) ring.pop();
        if (ring.length >= 3 && Math.abs(ringArea(ring)) > eps * eps) kept.push(ring);
    }
    return kept;
}

/**
 * The strip of a cut's plane its rings are kept in: `x ∈ [xFrom, xTo]`,
 * `y ∈ [yFrom, yTo]` in the cut's frame; a bound left out (or infinite)
 * does not clip.
 * @internal
 */
export interface SectionStrip {
    xFrom?: number;
    xTo?: number;
    yFrom?: number;
    yTo?: number;
}

/**
 * Rings clipped to a strip (its finite bounds).
 * @internal
 */
export function clipRingsToStrip(rings: Vector2[][], strip: SectionStrip): Vector2[][] {
    let out = rings;
    const { xFrom, xTo, yFrom, yTo } = strip;
    if (xFrom !== undefined && Number.isFinite(xFrom)) out = clipRingsToHalfPlane(out, new Vector2(1, 0), xFrom);
    if (xTo !== undefined && Number.isFinite(xTo)) out = clipRingsToHalfPlane(out, new Vector2(-1, 0), -xTo);
    if (yFrom !== undefined && Number.isFinite(yFrom)) out = clipRingsToHalfPlane(out, new Vector2(0, 1), yFrom);
    if (yTo !== undefined && Number.isFinite(yTo)) out = clipRingsToHalfPlane(out, new Vector2(0, -1), -yTo);
    return out;
}

/**
 * Group simple rings into regions: counter-clockwise rings are outlines,
 * clockwise rings are holes, and each hole joins the smallest outline that
 * contains it. Orphan holes are dropped.
 * @internal
 */
export function groupRingsWithHoles(rings: readonly Vector2[][]): SectionRegion[] {
    const outers: { ring: Vector2[]; area: number; holes: Vector2[][] }[] = [];
    const holes: Vector2[][] = [];
    for (const ring of rings) {
        if (ring.length < 3) continue;
        const a = ringArea(ring);
        if (a > 0) outers.push({ ring: [...ring], area: a, holes: [] });
        else if (a < 0) holes.push([...ring]);
    }
    outers.sort((p, q) => p.area - q.area); // smallest first
    for (const hole of holes) {
        const host = outers.find((o) => pointInRing(hole[0], o.ring));
        if (host) host.holes.push(hole);
    }
    return outers.map((o) => ({ outer: o.ring, holes: o.holes }));
}
