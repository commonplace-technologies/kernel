/**
 * Offset (push) on a developable face whose surface is held by
 * its edges (`developable-bezier`) or by a directrix
 * (`tangent-developable`): the face is the same surface held by value, a
 * `trimmed-rail` face (ADR-043 allows the kind to change on an edit that
 * keeps the surface), and the `trimmed-rail` offset pushes it along its
 * normals (`S + d·N`).
 *
 * On a free sheet (no face across any of its edges) the push is the
 * slab between the sheet and its offset, as a flat sketch's push is the
 * prism over it: the sheet's own surface below, facing away, the offset
 * above, and over each edge a wall along the normals. An edge on a rail
 * of the sheet is a row of the offset above (a row edge), and
 * its wall is the rail pair between the two rows, by value: exact.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import { edgeCurveFromJSON, edgeCurveToJSON } from './EdgeCurve';
import { reverseEdgeCurve, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';
import { railPairOfFace } from './RailPairOfFace';
import { sliceRowEdge } from './RowEdge';
import { setEdgeCurve } from './RadialRingCore';
import { tangentDevelopableRails } from '../math/GridSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import {
    cloneRailPair, offsetRailPair, projectToRailPair, railPairNormal, railPairPoint, railPairScale,
    type RailCurveValue, type RailPairValue,
} from '../math/RailPairSurface';
import { flipRailPair, railPoint, type RailTrimRim } from '../math/RailPairEval';

/** Curve kinds a rail edge of a `developable-bezier` face may carry by value. */
const RAIL_KINDS = new Set(['bezier-cubic', 'rational-bezier-cubic', 'bezier-general', 'rational-bezier-general']);

/** Points per edge an edge is checked on a row at. */
const ROW_SAMPLES = 5;

/**
 * A rail edge's curve by value (a Bézier of any degree, rational or not),
 * walked as stored or `reverse`d; `null` for any other curve.
 * @internal
 */
export function railValue(c: EdgeCurve, reverse: boolean): RailCurveValue | null {
    if (!RAIL_KINDS.has(c.type)) return null;
    const json = edgeCurveToJSON(c);
    return edgeCurveFromJSON(reverse ? reverseEdgeCurve(json) : json) as RailCurveValue;
}

/** The boundary of `face` as points, every loop, in walk order. */
function boundaryPoints(mesh: HalfEdgeMesh, face: Face): Vector3[] {
    const pts: Vector3[] = [];
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) pts.push(...tessellateHalfEdge(h, deviationOf(h), mesh).slice(1));
    return pts;
}

/**
 * The surface of a `developable-bezier` or `tangent-developable` face by
 * value, facing the way the face's outer loop winds; `null` for any other
 * face, a rail that is not a Bézier, or a directrix that is not a cubic
 * Bézier.
 * @internal
 */
export function developableRailsOf(mesh: HalfEdgeMesh, face: Face): RailPairValue | null {
    const s = face.surface;
    let rails: RailPairValue | null = null;
    if (s.kind === 'tangent-developable') {
        rails = tangentDevelopableRails(s);
    } else if (s.kind === 'developable-bezier' && s.railA.twin && s.railB.twin) {
        // Rail A as its half-edge walks it; rail B the way that pairs its
        // `u = 0` with rail A's (the loop walks it back).
        const startA = s.railA.twin.vertex.position;
        const a0 = railValue(s.railA.curve, false);
        if (!a0) return null;
        const railA = railPoint(a0, 0).distanceTo(startA) <= railPoint(a0, 1).distanceTo(startA) ? a0 : railValue(s.railA.curve, true)!;
        const b0 = railValue(s.railB.curve, false);
        if (!b0) return null;
        const a = railPoint(railA, 0);
        const railB = railPoint(b0, 0).distanceTo(a) <= railPoint(b0, 1).distanceTo(a) ? b0 : railValue(s.railB.curve, true)!;
        rails = { railA, railB };
    }
    return rails ? railsFacingLoop(mesh, face, rails) : null;
}

/**
 * `rails`, or the same surface turned, so that it faces the way `face`'s
 * outer loop winds: the loop's area vector against the surface's normals
 * at the loop's points. `null` when the loop does not say.
 * @internal
 */
export function railsFacingLoop(mesh: HalfEdgeMesh, face: Face, rails: RailPairValue): RailPairValue | null {
    const pts = boundaryPoints(mesh, face);
    if (pts.length < 3) return null;
    const area = new Vector3();
    for (let i = 0; i < pts.length; i++) area.add(new Vector3().crossVectors(pts[i], pts[(i + 1) % pts.length]));
    const sum = new Vector3();
    for (const p of pts) {
        const q = projectToRailPair(rails, p);
        sum.add(railPairNormal(rails, q.u, q.v));
    }
    const dot = sum.dot(area);
    if (!(Math.abs(dot) > 0)) return null;
    return dot > 0 ? rails : flipRailPair(rails);
}

/**
 * Make `face` the `trimmed-rail` face it is ({@link developableRailsOf});
 * `false`, the face unchanged, when it is not one.
 * @internal
 */
function convertToTrimmedRail(mesh: HalfEdgeMesh, face: Face): boolean {
    const rails = face.surface.kind === 'ruled' ? railPairOfFace(face)?.rails : developableRailsOf(mesh, face);
    if (!rails) return false;
    const sourceKind = face.surface.kind === 'ruled' ? 'ruled' : 'developable-bezier';
    face.surface = { kind: 'trimmed-rail', rails: cloneRailPair(rails), sourceKind };
    return true;
}

/**
 * `mesh` with each `tangent-developable` face held as the `trimmed-rail`
 * face it is ({@link developableRailsOf}), as Offset holds it: a copy, or
 * `mesh` itself when it has none; `null` when one cannot be held so (a
 * directrix that is not a cubic Bézier, a loop that does not say which way
 * the face looks). The exact Boolean cuts the copy (ADR-043: the kind may
 * change on an edit that keeps the surface).
 * @internal
 */
export function tangentDevelopablesByValue(mesh: HalfEdgeMesh): HalfEdgeMesh | null {
    if (![...mesh.faces.values()].some((f) => f.surface.kind === 'tangent-developable')) return mesh;
    const copy = mesh.clone();
    for (const f of copy.faces.values()) {
        if (f.surface.kind === 'tangent-developable' && !convertToTrimmedRail(copy, f)) return null;
    }
    return copy;
}

/**
 * `fn` with `face` held as the `trimmed-rail` face it is, put back after
 * (a plan's question, asked without changing the mesh); `null` when it is
 * not one.
 * @internal
 */
export function asTrimmedRail<T>(mesh: HalfEdgeMesh, face: Face, fn: () => T): T | null {
    const was = face.surface;
    if (!convertToTrimmedRail(mesh, face)) return null;
    try {
        return fn();
    } finally {
        face.surface = was;
    }
}

/**
 * Is `face` a free sheet: no face across any edge of any of its loops?
 * @internal
 */
function isFreeSheet(mesh: HalfEdgeMesh, face: Face): boolean {
    const all = mesh.getFaceHalfEdges(face, 'all');
    return all.length > 0 && all.every((h) => h.twin !== null && h.twin.face === null);
}

/**
 * Which rail of `rails` the edge `h` runs along (`0`: rail A, `v = 0`;
 * `1`: rail B), or `null` when it runs along neither: every sample of it
 * on that row, to the surface's incidence band.
 * @internal
 */
export function railRowOf(mesh: HalfEdgeMesh, h: HalfEdge, rails: RailPairValue): 0 | 1 | null {
    if (h.curve.type === 'line') return null;
    const band = TOLERANCES.railSurfaceIncidenceRel * railPairScale(rails);
    const pts = tessellateHalfEdge(h, deviationOf(h), mesh);
    const step = Math.max(1, Math.floor((pts.length - 1) / (ROW_SAMPLES - 1)));
    for (const v of [0, 1] as const) {
        let on = true;
        for (let i = 0; on && i < pts.length; i += step) {
            const q = projectToRailPair(rails, pts[i]);
            on = q.dist <= 100 * band && railPairPoint(rails, q.u, v).distanceTo(pts[i]) <= 100 * band;
        }
        if (on) return v;
    }
    return null;
}

/**
 * Turn a free sheet over: its loops walked the other way, its surface
 * facing the other way.
 * @internal
 */
function turnSheetOver(mesh: HalfEdgeMesh, face: Face): void {
    if (face.surface.kind !== 'trimmed-rail') return;
    mesh.reverseFaceWinding(face);
    face.surface = { ...face.surface, rails: flipRailPair(face.surface.rails) };
}

/**
 * Close a free sheet's slab below: a face on the free loop the sheet's
 * outline left (`start`, the twin of an outline half-edge), on the sheet's
 * own surface facing away.
 * @internal
 */
function closeSheetBottom(mesh: HalfEdgeMesh, start: HalfEdge, holes: readonly HalfEdge[], rails: RailPairValue): Face | null {
    closeBottomFromNullFaceLoop(mesh, start, undefined, holes);
    const bottom = start.face;
    if (!bottom) return null;
    bottom.surface = { kind: 'trimmed-rail', rails: cloneRailPair(flipRailPair(rails)), sourceKind: 'developable-bezier' };
    return bottom;
}

/**
 * The Offset of a developable face held by its edges or a directrix, as
 * the `trimmed-rail` face it is, and of a free sheet, as the slab between
 * it and its offset closed below on its own surface: `inner` offsets the
 * face once it is a `trimmed-rail` face facing the way it is pushed.
 * `null` (nothing done) for a `trimmed-rail` face that is not a free
 * sheet; a refusal puts the mesh back as it was.
 * @internal
 */
export function offsetDevelopableSheet(
    mesh: HalfEdgeMesh, face: Face, distance: number, inner: (d: number) => Vertex[], refuse: () => never,
): Vertex[] | null {
    const developable = face.surface.kind !== 'trimmed-rail';
    const sheet = isFreeSheet(mesh, face);
    if (!developable && !sheet) return null;
    const original = mesh.toJSON();
    try {
        if (developable && !convertToTrimmedRail(mesh, face)) refuse();
        if (sheet && distance < 0) turnSheetOver(mesh, face);
        if (face.surface.kind !== 'trimmed-rail') return refuse();
        const rails = cloneRailPair(face.surface.rails);
        const free = sheet ? [face.outerLoop, ...face.innerLoops].map((h) => h?.twin ?? null) : [];
        const order = inner(sheet ? Math.abs(distance) : distance);
        if (sheet && (!free[0] || !closeSheetBottom(mesh, free[0], free.slice(1).filter((h): h is HalfEdge => !!h), rails))) refuse();
        return order;
    } catch (err) {
        mesh.fromJSON(original);
        throw err;
    }
}

/**
 * An edge of the cap on a row of the offset surface, and the
 * wall over it between the base row and that row: placed again at every
 * distance from the offset surface's rails (rows).
 * @internal
 */
export interface RigRow {
    /** A half of the cap edge, whose curve is replaced when the row is placed. */
    edge: HalfEdge;
    /** Rail A (`0`) or rail B (`1`) of the base. */
    v: 0 | 1;
    /** The row's ends' `u` on the base, in the cap edge's walk order. */
    u0: number;
    u1: number;
    /** The wall, and the base row below it (its rail A), by value. */
    wall: Face;
    below: RailTrimRim;
}

/**
 * The base's rows as row values (`offsetRailPair` at `0`), or `null` when
 * the base offsets in a closed form (arcs, segments) instead.
 * @internal
 */
export function baseRows(base: RailPairValue): [RailTrimRim, RailTrimRim] | null {
    const r = offsetRailPair(base, 0, TOLERANCES.railSurfaceIncidenceRel * railPairScale(base));
    return r && r.railA.type === 'trim-rim' && r.railB.type === 'trim-rim' ? [r.railA, r.railB] : null;
}

/**
 * Place each row edge and its wall on the offset surface `lifted`:
 * `false` when `lifted` is not rows.
 * @internal
 */
export function placeRows(rows: readonly RigRow[], lifted: RailPairValue): boolean {
    for (const r of rows) {
        const rail = r.v === 0 ? lifted.railA : lifted.railB;
        if (rail.type !== 'trim-rim') return false;
        const top = sliceRowEdge(rail, r.u0, r.u1);
        if (!top) return false;
        // A new record for the cap edge (`EdgeCurveCopy.ts`).
        const was = r.edge.curve as RailTrimRim;
        setEdgeCurve(r.edge, { ...was, host: top.host, uvCurve: top.uvCurve, offset: top.offset });
        if (r.wall.surface.kind !== 'trimmed-rail') return false;
        const wall: RailPairValue = { railA: { ...r.below }, railB: { ...top } };
        r.wall.surface = { ...r.wall.surface, rails: wallFacing(r.wall, wall) };
    }
    return true;
}

/** `rails`, or the same surface turned, so it faces the way `wall`'s loop winds. */
function wallFacing(wall: Face, rails: RailPairValue): RailPairValue {
    const pts: Vector3[] = [];
    let h = wall.outerLoop;
    for (let i = 0; h && i < 4; i++, h = h.next) pts.push(h.vertex.position);
    const area = new Vector3();
    for (let i = 0; i < pts.length; i++) area.add(new Vector3().crossVectors(pts[i], pts[(i + 1) % pts.length]));
    return railPairNormal(rails, 0.5, 0.5).dot(area) >= 0 ? rails : flipRailPair(rails);
}
