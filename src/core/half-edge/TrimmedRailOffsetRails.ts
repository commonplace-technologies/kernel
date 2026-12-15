/**
 * The rail-pair side of an Offset on a `trimmed-rail` face
 * (`TrimmedRailOffset.ts`): the surfaces a face slides on, extended along
 * their rulings, a wall's rails on a cutter, and which outlines a lifted
 * rows surface can carry. Split out to keep the op's file
 * under its size entry.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { setEdgeCurve } from './RadialRingCore';
import type { SurfaceTrim } from './EdgeCurve';
import type { WritableRecord } from '../math/Writable';
import { surfaceIntersectionAlong } from './SurfaceIntersectionAlong';
import { flatPlane, type Plane } from './TrimmedRailSweepPlan';
import { pointOnArc } from '../math/ArcMath';
import { pointOnEllipse } from '../math/EllipseMath';
import { flatRailPair } from '../math/PlaneRailSection';
import { MAX_BOUNDARY_WALK_STEPS } from './FaceBounds';
import { railRowOf } from './DevelopableSheetOffset';
import { TOLERANCES } from '../math/KernelTolerances';
import {
    cloneRailPair, offsetRailPair, railPairIsClosed, railPairPoint, railPairScale, restrictRailPairV, type RailCurveValue, type RailPairValue,
} from '../math/RailPairSurface';

const UV_EPS = TOLERANCES.railSurfaceParam;

/**
 * How far past `[0, 1]` along its rulings a cutter (or a curved
 * neighbor) is extended for a face to slide on.
 * @internal
 */
export const CUTTER_MARGIN = 4;

/**
 * Room left in the cap's `v` span beyond its shared curves' nodes, as a fraction of it.
 * @internal
 */
export const TRACK_V_PAD = 0.05;

const widened = new WeakMap<RailPairValue, RailPairValue | null>();
/**
 * A neighbor's surface extended along its rulings (one object per input,
 * so pairs prepared on it are shared); `null` when its rails cannot be
 * extended (they are not arcs about one axis or segments).
 * @internal
 */
export function widenAlong(r: RailPairValue): RailPairValue | null {
    if (!widened.has(r)) widened.set(r, restrictRailPairV(r, -CUTTER_MARGIN, 1 + CUTTER_MARGIN));
    return widened.get(r) ?? null;
}
/**
 * A cutter's `t` read on its extension.
 * @internal
 */
export const toCutterWide = (t: number): number => (t + CUTTER_MARGIN) / (1 + 2 * CUTTER_MARGIN);

/**
 * The rails of a wall on `cutter` between charts whose cutter parameters
 * are `st`: the same surface over the `t` they span (and a little more),
 * and on a closed band started at the
 * ruling opposite the wall so the wall does not cross `u = 0`. `null`
 * when the wall runs more than all the way round.
 * @internal
 */
export function cutterWallRails(cutter: RailPairValue, st: Array<[number, number]>): RailPairValue | null {
    let tLo = Infinity, tHi = -Infinity;
    for (const [, t] of st) { tLo = Math.min(tLo, t); tHi = Math.max(tHi, t); }
    // Room past the wall's own span (a curve bulges past its nodes), never
    // less than a share of the cutter's own length.
    const pad = TRACK_V_PAD * Math.max(tHi - tLo, toCutterWide(1) - toCutterWide(0));
    let reached = restrictRailPairV(cutter, tLo - pad, tHi + pad);
    if (!reached) return null;
    const scale = railPairScale(cutter);
    const closed = railPairIsClosed(cutter, TOLERANCES.railSurfaceIncidenceRel * scale);
    // The wall's `s`, read continuously round a closed band.
    const s: number[] = [];
    for (const [x] of st) {
        let y = x;
        if (closed && s.length) { const prev = s[s.length - 1]; while (y - prev > 0.5) y -= 1; while (prev - y > 0.5) y += 1; }
        s.push(y);
    }
    if (closed) {
        if (reached.railA.type !== 'arc' || reached.railB.type !== 'arc') return null;
        const lo = Math.min(...s), hi = Math.max(...s);
        if (hi - lo >= 1 - UV_EPS) return null;
        const shift = (lo + hi) / 2 - 0.5;
        const turn = (c: RailCurveValue): RailCurveValue =>
            (c.type === 'arc' ? { ...c, startAngle: c.startAngle + c.sweepAngle * shift } : c);
        reached = { railA: turn(reached.railA), railB: turn(reached.railB) };
    }
    // `st` runs round the wall's loop; the loop must be counter-clockwise
    // in `(u, v)`, so a wall that winds the other way reads `v` downward.
    let area = 0;
    for (let i = 0; i < s.length; i++) {
        const j = (i + 1) % s.length;
        area += s[i] * st[j][1] - s[j] * st[i][1];
    }
    return area < 0 ? { railA: reached.railB, railB: reached.railA } : reached;
}

/** Whether `rails` lift to rows where they are not rows already. */
function liftsToRows(rails: RailPairValue, probe: number, tol: number): boolean {
    const lifted = offsetRailPair(rails, probe, tol) ?? offsetRailPair(rails, -probe, tol);
    return !!lifted && lifted.railA.type === 'trim-rim' && rails.railA.type !== 'trim-rim';
}

/** An arc or an ellipse the face shares with a flat face: a plane's section of it. */
function planeSectionEdge(mesh: HalfEdgeMesh, face: Face, h: HalfEdge): Plane | null {
    if (h.curve.type !== 'arc' && h.curve.type !== 'ellipse') return null;
    const nb = h.twin?.face;
    return nb && nb !== face ? flatPlane(mesh, nb) : null;
}

function boundaryOf(face: Face): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (const start of [face.outerLoop, ...(face.innerLoops ?? [])]) {
        let h = start;
        let steps = 0;
        while (h) {
            out.push(h);
            h = h.next;
            if (h === start || ++steps > MAX_BOUNDARY_WALK_STEPS) break;
        }
    }
    return out;
}

/**
 * Whether the offset of `face` lies on rows (a developable
 * whose offset is no closed form) and its outline has an edge the rows
 * cannot carry: a line, a curve shared with another surface
 * (`surface-intersection`), and a plane's section (an arc or an ellipse
 * across which a flat face lies; `planeCutsOnRows` makes it a plane cut)
 * are carried; any other curve is not.
 * @internal
 */
export function rowsOutlineUncarried(mesh: HalfEdgeMesh, face: Face, rails: RailPairValue, probe: number, tol: number): boolean {
    if (!liftsToRows(rails, probe, tol)) return false;
    // A free edge on a rail lifts to a row edge.
    return boundaryOf(face).some((h) => h.curve.type !== 'line' && h.curve.type !== 'surface-intersection'
        && !planeSectionEdge(mesh, face, h) && !(!h.twin?.face && railRowOf(mesh, h, rails) !== null));
}

/** A point of `h`'s curve, `s = 0` at its origin and `1` at its end. */
function walkOf(h: HalfEdge): ((s: number) => Vector3) | null {
    const c = h.curve;
    const at = c.type === 'arc' ? (t: number) => pointOnArc(c, t)
        : c.type === 'ellipse' ? (t: number) => pointOnEllipse(c, t) : null;
    if (!at || !h.twin) return null;
    const o = h.twin.vertex.position;
    const forward = at(0).distanceToSquared(o) <= at(1).distanceToSquared(o);
    return forward ? at : (s) => at(1 - s);
}

/**
 * On a face whose offset lies on rows, each plane section of
 * its outline (an arc or an ellipse a flat face lies across) becomes the
 * plane cut it is (ADR-106 Q4): a `surface-intersection` of the face's
 * surface and that plane as flat rails. On the rows it stays a plane cut,
 * where an arc or an ellipse would not (the offset's sections by those
 * planes are neither). A self-loop is split in two first (a closed curve
 * is two edges). `false`, with the mesh perhaps part-changed (the caller
 * restores it), when a chart will not agree with the curve.
 * @internal
 */
export function planeCutsOnRows(mesh: HalfEdgeMesh, face: Face, rails: RailPairValue, probe: number, tol: number): boolean {
    if (!liftsToRows(rails, probe, tol)) return true;
    const todo = boundaryOf(face).filter((h) => planeSectionEdge(mesh, face, h));
    for (const h of todo) {
        if (h.twin && h.twin.vertex === h.vertex) {
            const at = walkOf(h);
            if (!at) return false;
            mesh.splitEdge(h, at(0.5));
        }
    }
    // One flat rail pair per flat face, over all its sections: a vertex
    // two of its cuts share reads one `(s, t)` on it.
    const cuts: Array<{ h: HalfEdge; at: (s: number) => Vector3; nb: Face }> = [];
    const flats = new Map<Face, { plane: Plane; pts: Vector3[]; rails?: RailPairValue }>();
    for (const h of boundaryOf(face)) {
        const plane = planeSectionEdge(mesh, face, h);
        if (!plane) continue;
        const at = walkOf(h);
        if (!at) return false;
        const nb = h.twin!.face!;
        const entry = flats.get(nb) ?? { plane, pts: [] };
        flats.set(nb, entry);
        for (let i = 0; i <= 16; i++) entry.pts.push(at(i / 16));
        cuts.push({ h, at, nb });
    }
    const ruling = railPairPoint(rails, 0.5, 1).sub(railPairPoint(rails, 0.5, 0));
    for (const e of flats.values()) {
        e.rails = flatRailPair(e.plane.normal, e.pts, new Vector3().crossVectors(e.plane.normal, ruling));
    }
    for (const { h, at, nb } of cuts) {
        const curve = surfaceIntersectionAlong(at, cloneRailPair(rails), flats.get(nb)!.rails!);
        if (!curve) return false;
        setEdgeCurve(h, curve);
    }
    return true;
}

/**
 * The `(u, v)` points a trim's descriptor carries.
 * @internal
 */
export function trimPoints(c: SurfaceTrim): Array<readonly [number, number]> {
    const uv = c.uvCurve;
    return uv.type === 'uv-line' ? [uv.start, uv.end] : [uv.center];
}

/**
 * {@link trimPoints} of a copy, to write them.
 * @internal
 */
export function trimPointsToWrite(c: WritableRecord<SurfaceTrim>): Array<[number, number]> {
    const uv = c.uvCurve;
    return uv.type === 'uv-line' ? [uv.start, uv.end] : [uv.center];
}
