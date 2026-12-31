/**
 * Does a face of the mesh meet the open inside of a loop about to close
 * as a sheet (`SheetOnSharedEdge`)?
 *
 * A wall drawn across a solid closes on edges that are all on the
 * solid's faces, so nothing in the loop says whether another face already
 * runs through the region it would fill: a wall drawn across a box
 * through which an earlier wall was drawn on another diagonal (two walls
 * crossing on a line through the inside of both). Filled, the two faces
 * would cross with no edge where they meet, and the cells of the complex
 * no longer close (b1 < 0, the validator's Complex check). Such a loop is
 * not filled: the drawn line stays the line it is, dividing the face it
 * was drawn on.
 *
 * The test reads each face near the loop: the points where its outline
 * meets the loop's plane (a corner on the plane, or a crossing between
 * two corners on either side). A face meets the loop's open inside when
 * one of those points lies inside the loop (not on its outline), or when
 * the chord between two of them runs through the face and the middle of
 * that chord lies inside the loop.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { halfEdgesOfEdge } from './RadialRingCore';
import type { ArcCurve } from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { pointInLoopDropAxis } from './PointInLoop2D';
import { segDistance as distanceToSegment } from '../math/CurveExtent';
import { hasRails } from './FaceSurface';
import { isFlatFace } from './FlatFace';
import { sampleHalfEdgeUniform } from './EdgeTessellation';

const origin = (h: HalfEdge): Vertex => h.twin!.vertex;

/** Arc interiors are read at this many points per arc. */
const ARC_SAMPLES = 16;

/** A twisted face is read on a grid of this many lines each way. */
const GRID_LINES = 16;

/**
 * The points of a loop of half-edges in order, an arc's interior sampled.
 * @internal
 */
export function loopPolygon(loop: readonly HalfEdge[]): Vector3[] {
    const pts: Vector3[] = [];
    for (const h of loop) {
        pts.push(origin(h).position.clone());
        if (h.curve.type !== 'arc') continue;
        const arc = h.curve as ArcCurve;
        // Which way the curve runs relative to h: t = 0 at the arc's start.
        const start = pointOnArc(arc, 0);
        const forward = start.distanceToSquared(origin(h).position) <= start.distanceToSquared(h.vertex.position);
        for (let i = 1; i < ARC_SAMPLES; i++) pts.push(pointOnArc(arc, forward ? i / ARC_SAMPLES : 1 - i / ARC_SAMPLES));
    }
    return pts;
}

function dropAxisOf(n: Vector3): 0 | 1 | 2 {
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    return ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
}

/** Is `q` (on the plane) inside `poly` and farther than `margin` from its outline? */
function strictlyInside(poly: readonly Vector3[], n: Vector3, q: Vector3, margin: number): boolean {
    const d = dropAxisOf(n);
    const a = d === 0 ? q.y : d === 1 ? q.z : q.x;
    const b = d === 0 ? q.z : d === 1 ? q.x : q.y;
    if (!pointInLoopDropAxis(a, b, poly, d)) return false;
    for (let i = 0; i < poly.length; i++) {
        if (distanceToSegment(q, poly[i], poly[(i + 1) % poly.length]) <= margin) return false;
    }
    return true;
}

/** The points where `outline` (closed) meets the plane through `p` with unit normal `n`. */
function planeMeets(outline: readonly Vector3[], p: Vector3, n: Vector3, band: number): Vector3[] {
    const out: Vector3[] = [];
    const ds = outline.map((q) => q.clone().sub(p).dot(n));
    for (let i = 0; i < outline.length; i++) {
        const j = (i + 1) % outline.length;
        const di = ds[i], dj = ds[j];
        if (Math.abs(di) <= band) { out.push(outline[i].clone()); continue; }
        if (Math.abs(dj) <= band || (di > 0) === (dj > 0)) continue;
        out.push(outline[i].clone().lerp(outline[j], di / (di - dj)));
    }
    return out;
}

/**
 * Does a face of `mesh` meet the open inside of the loop `poly` (in the
 * plane through `p` with unit normal `n`, held to it by `band`)? A point
 * within `margin` of the loop's outline is on it, not inside. With `only`,
 * those faces alone are read, each stretch of a line between the outline's
 * crossings by itself. A face that passes through the plane, not lying in
 * it, and that `apart` holds, is not read: it is cut along the crossing
 * when the drawing is committed.
 * @internal
 */
export function faceMeetsSheetInside(
    mesh: HalfEdgeMesh,
    poly: readonly Vector3[],
    p: Vector3,
    n: Vector3,
    band: number,
    margin: number,
    only?: Iterable<Face>,
    apart?: (f: Face) => boolean,
): boolean {
    const lo = new Vector3(Infinity, Infinity, Infinity);
    const hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const q of poly) { lo.min(q); hi.max(q); }
    lo.addScalar(-band);
    hi.addScalar(band);
    for (const f of only ?? mesh.faces.values()) {
        if (!nearBox(mesh, f, lo, hi)) continue;
        const outline = loopPolygon(mesh.getFaceHalfEdges(f, 'outer'));
        if (outline.length < 3) continue;
        const meets = planeMeets(outline, p, n, band);
        if (apart && meets.length < outline.length && apart(f)) continue;
        if (meets.some((q) => strictlyInside(poly, n, q, margin))) return true;
        if (twistedFaceMeets(mesh, f, poly, p, n, band, margin)) return true;
        for (let i = 0; i < meets.length; i++) {
            for (let j = i + 1; j < meets.length; j++) {
                const mids = only ? stretchMiddles(meets[i], meets[j], poly, n) : [meets[i].clone().add(meets[j]).multiplyScalar(0.5)];
                for (const mid of mids) {
                    if (strictlyInside(poly, n, mid, margin) && mesh.pointInFaceTrimmed(mid, f)) return true;
                }
            }
        }
    }
    return false;
}

/**
 * Does the twisted face `f` (on a rail pair, not flat) meet the plane
 * through `p` (unit normal `n`) at a point strictly inside `poly`? Its
 * outline's crossings and the chords between them say nothing of where its
 * surface runs between them, so the surface is read itself: where its
 * rulings, and the lines across them, cross the plane (fuzz hunt bucket
 * 8f2232579e: a box with a bottom corner dragged far off, its sides
 * twisted, and a wall closed across it on two of its edges and two lines
 * drawn on its top and below its bottom; a twisted side ran through the
 * wall's inside).
 */
function twistedFaceMeets(
    mesh: HalfEdgeMesh,
    f: Face,
    poly: readonly Vector3[],
    p: Vector3,
    n: Vector3,
    band: number,
    margin: number,
): boolean {
    const surface = f.surface;
    if (!hasRails(surface) || isFlatFace(mesh, f)) return false;
    const a = sampleHalfEdgeUniform(surface.railA, GRID_LINES + 1, mesh);
    const b = sampleHalfEdgeUniform(surface.railB, GRID_LINES + 1, mesh).slice().reverse();
    if (a.length !== b.length) return false;
    const at = (i: number, t: number): Vector3 => a[i].clone().lerp(b[i], t);
    const lines: Vector3[][] = [];
    for (let i = 0; i < a.length; i++) lines.push([a[i], b[i]]);
    for (let k = 1; k < GRID_LINES; k++) lines.push(a.map((_, i) => at(i, k / GRID_LINES)));
    for (const line of lines) {
        for (let i = 0; i + 1 < line.length; i++) {
            const di = line[i].clone().sub(p).dot(n), dj = line[i + 1].clone().sub(p).dot(n);
            if (Math.abs(di) <= band || Math.abs(dj) <= band || (di > 0) === (dj > 0)) continue;
            if (strictlyInside(poly, n, line[i].clone().lerp(line[i + 1], di / (di - dj)), margin)) return true;
        }
    }
    return false;
}

/** The middle of each stretch the outline `poly` (plane normal `n`) divides the line `a`–`b` into. */
function stretchMiddles(a: Vector3, b: Vector3, poly: readonly Vector3[], n: Vector3): Vector3[] {
    const side = n.clone().cross(b.clone().sub(a));
    const along = b.clone().sub(a);
    const len2 = along.lengthSq();
    if (len2 === 0) return [];
    const ts = [0, 1];
    for (const q of planeMeets(poly, a, side.normalize(), 0)) {
        const t = q.sub(a).dot(along) / len2;
        if (t > 0 && t < 1) ts.push(t);
    }
    ts.sort((x, y) => x - y);
    return ts.slice(1).map((t, i) => a.clone().addScaledVector(along, (t + ts[i]) / 2));
}

/** Does the box of `f`'s corners overlap the box `lo`–`hi`? */
function nearBox(mesh: HalfEdgeMesh, f: Face, lo: Vector3, hi: Vector3): boolean {
    const vs = mesh.getFaceVertices(f, 'outer');
    if (vs.length === 0) return false;
    const a = new Vector3(Infinity, Infinity, Infinity);
    const b = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of vs) { a.min(v.position); b.max(v.position); }
    // (An arc bulges past its corners: the test is a prefilter, and an
    // arc face outside the box by its bulge only is read too.)
    const pad = a.distanceTo(b) * 0.5;
    return a.x - pad <= hi.x && b.x + pad >= lo.x && a.y - pad <= hi.y && b.y + pad >= lo.y && a.z - pad <= hi.z && b.z + pad >= lo.z;
}

/**
 * Whether a face lies apart from every face on an edge of `loop`: no chain
 * of faces joined edge to edge reaches it from them. A face of a solid the
 * loop runs along (a section through it) is not apart; a sheet standing
 * across the loop's plane on its own is.
 * @internal
 */
export function apartFromLoop(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): (f: Face) => boolean {
    let reached: Set<Face> | null = null;
    return (f) => {
        if (!reached) {
            reached = new Set(loop.flatMap((h) => halfEdgesOfEdge(h).flatMap((x) => (x.face ? [x.face] : []))));
            for (const g of reached) {
                for (const h of mesh.getFaceHalfEdges(g, 'all')) for (const x of halfEdgesOfEdge(h)) if (x.face) reached.add(x.face);
            }
        }
        return !reached.has(f);
    };
}
