/**
 * ADR-026 §G slice 2 — Offset on a `trimmed-rail` face.
 *
 * The face is a region of a rail-pair surface `S`; its offset by `d` is
 * the SAME `(u, v)` region of `S + d·N`, `N` the front normal. Where that
 * offset surface is again a rail pair (`offsetRailPair`: right cylinders
 * and cones — the normal is constant along each ruling and each rail
 * offsets to a circle about the same axis) the op is exact:
 *
 * - the **cap** is the face itself, moved: every boundary vertex goes to
 *   `p + d·N(u, v)`, the face now carries the offset rail pair, an arc
 *   along a section becomes the arc along the same section of the offset
 *   pair, a ruling stays a ruling, and a chord chain stays a chord chain
 *   with its vertices on the offset surface;
 * - a **side wall** joins each boundary edge to its lift by two pillars
 *   along the normal — a `ruled` quad (rails: the edge and its lift);
 * - where a wall would lie IN the flat face across the edge (a rim's
 *   wall in its cap's plane), that face absorbs it instead: its boundary
 *   moves with the cap. Outward the neighbor grows by the wall, inward
 *   it gives it up — the same splice either way — so a wall pushed in
 *   from a rim shortens the cap rather than doubling it.
 *
 * One op serves both directions: outward adds the swept shell, inward
 * leaves a recess with the same walls.
 *
 * ADR-106: an edge the face shares with another CURVED face (a `track`)
 * keeps its half-edges, and the neighbor extends or shrinks to the new
 * curve, growing along its rulings past its own rails where it must; a
 * corner where two curved neighbors meet goes where all three surfaces
 * meet, and the curve the neighbors share follows it. An edge shared
 * with a cutter no face lies on (a `tube`: the island Imprint Intersections
 * cuts from a sheet) gets a wall on the cutter's surface, and the face
 * slides along the cutter.
 *
 * **Refused, typed, mesh untouched** (`TrimmedRailOffsetRejection`):
 * `surface-cannot-offset` (an oblique or Bezier-railed wall, a
 * twisted quad: the offset rails are not circles or the normal turns
 * along a ruling), `past-center` (a rail would collapse onto its
 * axis), `reaches-far-wall` (the push runs into another face, or the far
 * side of this one), `boundary-unsupported` (a curved edge that is not
 * along a section, a pinched boundary).
 *
 * Lazy (the developed-arc chunk, through `TRIMMED_RAIL_IMPL.offset`).
 * @internal
 */
import { setEdgeCurve, faceMeetsAnotherUse } from './RadialRingCore';
import { ringNext, writeRingFromThreading } from './VertexRing';
import { setOutgoing } from './LinkSplice';
import { straightenPillarSpikes } from './PillarSpike';
import { Ray, Vector3 } from '../math/linear';
import { newEntityId } from './EntityId';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { rewriteEdgeCurve } from './EdgeCurveCopy';
import {
    LINE_CURVE, isSurfaceTrim, isDevelopedArcTrim,
    type ArcCurve, type EdgeCurve, type EllipseCurve, type SurfaceTrim, type DevelopedArcTrim,
} from './EdgeCurve';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { railViewOf } from './RailHostViewBuild';
import { makeQuadRuledSurface } from './FaceSurface';
import { tessellateHalfEdge, selfLoopArcForward } from './EdgeTessellation';
import { raycastFace } from './RuledSurface';
import {
    type RailPairValue,
    offsetRailPair,
    projectToRailPair,
    railPairIsClosed,
    railPairNormal,
    railPairPoint,
    railPairScale,
    railSectionCurve,
    restrictRailPairV,
    cloneRailPair,
    solvePointOnSurfaces,
    solveRailPairOnPlanes,
} from '../math/RailPairSurface';
import { pointOnArc } from '../math/ArcMath';
import { pointOnEllipse, pointToEllipseAngle } from '../math/EllipseMath';
import { planeSectionEllipse } from '../math/PlaneRailSection';
import type { UvPoint } from '../math/RuledStripTrim';
import { TOLERANCES } from '../math/KernelTolerances';
import { loopUV, loopVertexUV, uvInRing, validateTrimmedRailFaces } from './TrimmedRail';
import {
    CUTTER_MARGIN, TRACK_V_PAD, cutterWallRails, planeCutsOnRows, rowsOutlineUncarried, toCutterWide, trimPoints, trimPointsToWrite, widenAlong,
} from './TrimmedRailOffsetRails';
import type { SurfaceIntersectionCurve } from './EdgeCurve';
import { checkSurfaceIntersectionEdges, forgetSurfaceIntersection } from './SurfaceIntersectionCore';
import {
    type RuledIntersectionHold,
    type RuledIntersectionNode,
    type RuledPair,
    prepareRuledPair,
    projectToRuledIntersection,
    projectToRuledIntersectionOnPlane,
    solveRuledIntersectionHeld,
} from '../math/RuledRuledIntersection';
import { followRuledIntersectionNode, ruledIntersectionChart } from '../math/RuledIntersectionChart';
import { flatPlane, planTrimmedRailSweep, type Plane } from './TrimmedRailSweepPlan';
import { capLoopsStayInNeighbor, lineWallsStayFlat, outerLoopStaysSimple } from './TrimmedRailNeighborLoops';
import { newFace } from './KernelJournal';
import { sliceRowEdge } from './RowEdge';
import { journalFaceMemo } from './JournalFaceMemo';
import { asTrimmedRail, baseRows, offsetDevelopableSheet, placeRows, railRowOf, type RigRow } from './DevelopableSheetOffset';
import { deviationOf, deviationOfSurface } from './RenderDeviation';
import { say, sentencesAtLoad } from '../messages/sayAtLoad';

/** Why an offset of a `trimmed-rail` face was refused.
 * @internal */
export type TrimmedRailOffsetRejectionReason =
    | 'surface-cannot-offset'
    | 'past-center'
    | 'reaches-far-wall'
    | 'boundary-would-change'
    | 'boundary-unsupported';

/** Typed refusal; the mesh is as it was.
 * @internal */
export class TrimmedRailOffsetRejection extends Error {
    readonly reason: TrimmedRailOffsetRejectionReason;
    constructor(reason: TrimmedRailOffsetRejectionReason, message: string) {
        super(message);
        this.name = 'TrimmedRailOffsetRejection';
        this.reason = reason;
    }
}

const MESSAGES: Record<TrimmedRailOffsetRejectionReason, string> = {
    'surface-cannot-offset': sentencesAtLoad(say('surface-cannot-offset')),
    'past-center': sentencesAtLoad(say('past-center')),
    'reaches-far-wall': sentencesAtLoad(say('reaches-far-wall')),
    'boundary-would-change': sentencesAtLoad(say('boundary-would-change')),
    'boundary-unsupported': sentencesAtLoad(say('boundary-unsupported')),
};

const refuse = (reason: TrimmedRailOffsetRejectionReason): never => {
    throw new TrimmedRailOffsetRejection(reason, MESSAGES[reason]);
};

/** How close to a limit a push may come (fraction of the limit). */
const LIMIT_BACKOFF = TOLERANCES.refitSeamClearance;
const UV_EPS = TOLERANCES.railSurfaceParam;
/** A probe ray starts this fraction of the surface's scale off it. */
const PROBE_NUDGE_REL = TOLERANCES.refitSeamClearance;
/** "Can this surface be offset at all?" is asked this fraction of its
 * scale either way (the same relative probe the flat-pattern net uses). */
const OFFSET_PROBE_REL = TOLERANCES.flatPatternProbeRel;

/** A face's loops as half-edge lists, outer first. */
function loopsOf(mesh: HalfEdgeMesh, face: Face): HalfEdge[][] {
    const out = [mesh.getFaceHalfEdges(face, 'outer')];
    for (let i = 0; i < face.innerLoops.length; i++) out.push(mesh.getFaceHalfEdges(face, i));
    return out;
}

interface Placed {
    rails: RailPairValue;
    scale: number;
    loops: HalfEdge[][];
    /** `(u, v)` of each half-edge's DESTINATION, per loop. */
    uv: UvPoint[][];
}

function place(mesh: HalfEdgeMesh, face: Face): Placed {
    if (face.surface.kind !== 'trimmed-rail') throw new Error('not a trimmed-rail face');
    const rails = face.surface.rails;
    const loops = loopsOf(mesh, face);
    const uv = loops.map((loop) => loopVertexUV(rails, loop, (h) => tessellateHalfEdge(h, deviationOf(h), mesh)));
    return { rails, scale: railPairScale(rails), loops, uv };
}

/** The front normal at the middle of the face's `(u, v)` extent. */
function frontNormal(mesh: HalfEdgeMesh, face: Face): Vector3 {
    const p = place(mesh, face);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [u, v] of p.uv[0]) {
        u0 = Math.min(u0, u); u1 = Math.max(u1, u);
        v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    return railPairNormal(p.rails, (u0 + u1) / 2, (v0 + v1) / 2);
}

/** Limits of a push, and what sets each.
 * @internal */
export interface TrimmedRailDragLimits {
    toFront: number;
    toBack: number;
    /** What stops the push in each direction. */
    frontBy: TrimmedRailOffsetRejectionReason | null;
    backBy: TrimmedRailOffsetRejectionReason | null;
    /** ADR-026 §G slice 4 — how far a Boolean SWEEP may go: to the focal
     * distance only (it re-derives the outline, and cuts or merges
     * whatever face it meets). */
    openFront: number;
    openBack: number;
    openFrontBy: TrimmedRailOffsetRejectionReason | null;
    openBackBy: TrimmedRailOffsetRejectionReason | null;
    /** How far the direct op may go when another solid's faces are not
     * walls (a push out into another solid joins it, decision
     * 2026-11-25): its own far side, the focal distance and the outline
     * only. `toFront` / `toBack` stop at the first face of any solid. */
    ownFront: number;
    ownBack: number;
    ownFrontBy: TrimmedRailOffsetRejectionReason | null;
    ownBackBy: TrimmedRailOffsetRejectionReason | null;
}

/** {@link dragLimits}'s, cleared by any write to the mesh: any face may be a wall in the way. */
const limitsMemoOf = journalFaceMemo<TrimmedRailDragLimits>();

/**
 * How far the face can go along its front normal (`toFront`) and against
 * it (`toBack`): until it meets a face it does not touch (or its own far
 * side), until a rail of the offset surface collapses (the focal
 * distance), or until its outline would have to change shape — a
 * boundary vertex sliding in a neighbor's plane runs off the end of
 * that neighbor, or past another vertex.
 */
function dragLimits(mesh: HalfEdgeMesh, face: Face): TrimmedRailDragLimits {
    const memo = limitsMemoOf(mesh), known = memo.get(face);
    if (known) return known;
    const p = place(mesh, face);
    const nudge = PROBE_NUDGE_REL * p.scale;
    const tol = TOLERANCES.railSurfaceIncidenceRel * p.scale;
    const hit = new Vector3();
    // Faces sharing an edge with this one follow it (their planes carry its
    // boundary); only the others are walls to run into.
    const adjacent = new Set<Face>();
    for (const loop of p.loops) for (const h of loop) if (h.twin?.face) adjacent.add(h.twin.face);
    adjacent.delete(face);
    // The face's own solid: the faces joined to it across edges. A face of
    // another solid is run into only by the drag, not by the op.
    const own = new Set<Face>([face]);
    for (const queue = [face]; queue.length > 0;) {
        for (const h of mesh.getFaceHalfEdges(queue.pop()!, 'all')) {
            const g = h.twin?.face;
            if (g && !own.has(g)) { own.add(g); queue.push(g); }
        }
    }
    const ring = p.uv[0];
    const onFace = (u: number, v: number): boolean =>
        uvInRing(u, v, ring) && !p.uv.slice(1).some((hole) => uvInRing(u, v, hole));
    const samples: UvPoint[] = [];
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [u, v] of ring) { u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    for (let i = 0; i < 16; i++) for (let j = 0; j < 6; j++) {
        const u = u0 + (u1 - u0) * (i + 0.5) / 16, v = v0 + (v1 - v0) * (j + 0.5) / 6;
        if (onFace(u, v)) samples.push([u, v]);
    }
    // The soundness of a push is tried on a copy, with the op's own rig.
    let trial: { mesh: HalfEdgeMesh; cap: Face } | null = null;
    // A rig that cannot be built even where the face is because its
    // outline must change at any distance (a flat face running tangent
    // into the wall, DeepCAD 0070 and 0095): the direct op has no room,
    // and a push goes to the sweep, which re-derives the outline.
    let outlineFixed = false;
    try {
        const copy = new (mesh.constructor as new () => HalfEdgeMesh)();
        copy.fromJSON(mesh.toJSON());
        const cap = copy.faces.get(face.id);
        if (cap) {
            offsetTrimmedRailFace(copy, cap, 0, undefined, { check: false });
            trial = { mesh: copy, cap };
        }
    } catch (e) {
        trial = null;
        outlineFixed = e instanceof TrimmedRailOffsetRejection && e.reason === 'boundary-would-change';
    }
    const sound = (d: number): boolean => !!trial && setTrimmedRailOffset(trial.cap, d) && rigIsSound(trial.mesh, trial.cap);
    type Limit = { limit: number; by: TrimmedRailOffsetRejectionReason | null };
    let other = Infinity;
    const ownDeviation = deviationOfSurface(face);
    const reach = (sign: 1 | -1): Limit & { open: Limit; others: number } => {
        let best = Infinity;
        other = Infinity;
        let by: TrimmedRailOffsetRejectionReason | null = null;
        for (const [u, v] of samples) {
            const n = railPairNormal(p.rails, u, v);
            if (n.lengthSq() === 0) continue;
            const dir = n.multiplyScalar(sign);
            const origin = railPairPoint(p.rails, u, v).addScaledVector(dir, nudge);
            const ray = new Ray(origin, dir);
            for (const f of mesh.faces.values()) {
                if (!f.outerLoop || adjacent.has(f)) continue;
                if (!raycastFace(f, mesh.getFaceVertices(f, 'outer'), ray, hit)) continue;
                const d = hit.distanceTo(origin) + nudge;
                // The pick casts against each face's render facets, which
                // lie up to the face's render deviation inside the true
                // surface: its own facets under the ray's start are not a wall.
                if (f === face && d <= 4 * ownDeviation) continue;
                if (!(d > 2 * nudge)) continue;
                if (!own.has(f)) other = Math.min(other, d);
                else if (d < best) { best = d; by = 'reaches-far-wall'; }
            }
        }
        // The focal distance, and the last distance at which the outline
        // keeps its shape: bisect each inside what is left.
        const bisect = (ok: (d: number) => boolean, reason: TrimmedRailOffsetRejectionReason): void => {
            const top = Number.isFinite(best) ? best : 4 * p.scale;
            if (ok(sign * top * (1 - LIMIT_BACKOFF))) return;
            // Bisected to a tenth of the backoff a push keeps from the
            // limit: finer is unused, and each try re-solves the rig.
            let lo = 0, hi = top;
            for (let i = 0; i < 40 && hi - lo > 0.1 * LIMIT_BACKOFF * top; i++) {
                const mid = (lo + hi) / 2;
                if (ok(sign * mid)) lo = mid; else hi = mid;
            }
            // A limit within a hair of the one already found is that one
            // (the outline degenerates as the surface does, at the focus).
            if (lo < 0.999 * top || by === null) by = reason;
            best = lo;
        };
        // What a SWEEP is held to: the focal distance alone. A sweep is a
        // Boolean, so a face in the way is cut or merged, not run into.
        const focal = ((): Limit => {
            const ok = (d: number): boolean => !!offsetRailPair(p.rails, d, tol);
            const top = 4 * p.scale;
            if (ok(sign * top)) return { limit: Infinity, by: null };
            let lo = 0, hi = top;
            for (let i = 0; i < 40; i++) {
                const mid = (lo + hi) / 2;
                if (ok(sign * mid)) lo = mid; else hi = mid;
            }
            return { limit: lo, by: 'past-center' };
        })();
        bisect((d) => !!offsetRailPair(p.rails, d, tol), 'past-center');
        if (trial) bisect(sound, 'boundary-would-change');
        else if (outlineFixed) { best = 0; by = 'boundary-would-change'; }
        return { limit: best, by, open: focal, others: other };
    };
    const front = reach(1), back = reach(-1);
    const first = (r: typeof front): Limit => (r.others < r.limit ? { limit: r.others, by: 'reaches-far-wall' } : r);
    const limits: TrimmedRailDragLimits = {
        toFront: first(front).limit, toBack: first(back).limit, frontBy: first(front).by, backBy: first(back).by,
        openFront: front.open.limit, openBack: back.open.limit,
        openFrontBy: front.open.by, openBackBy: back.open.by,
        ownFront: front.limit, ownBack: back.limit, ownFrontBy: front.by, ownBackBy: back.by,
    };
    memo.set(face, limits);
    return limits;
}

/**
 * ADR-026 §G slice 3 — what a `trimmed-rail` face HOSTS at offset 0: decals
 * and window panes (`host-patch` faces naming it) and the `surface-trim`
 * edges that bound them. They ride with the face when it is offset (see
 * {@link Hosted} on the rig).
 */
interface HostedFeatures {
    /** The patches lying on the face. */
    patches: Set<Face>;
    /** Every trim curve hosted on the face, and the half-edges holding it. */
    trims: Map<SurfaceTrim, HalfEdge[]>;
}

/**
 * The hosted features of `face`, or `null` when the face carries something
 * an offset cannot take with it:
 *
 *  - a boundary edge that is neither a line, an arc, nor a hosted trim with
 *    a patch across it (a freeform edge, or a trim left bounding an
 *    opening);
 *  - a patch or trim OFF the surface (`offset ≠ 0`: a raised or recessed
 *    decal) or a `uv-arc` trim (a `v` rescale would make it an ellipse);
 *  - a feature inside a feature (a decal on a decal): only its parent's
 *    loops are placed by this op.
 */
function hostedFeatures(mesh: HalfEdgeMesh, face: Face): HostedFeatures | null {
    const patches = new Set<Face>();
    const trims = new Map<SurfaceTrim, HalfEdge[]>();
    for (const f of mesh.faces.values()) {
        if (f.surface.kind !== 'host-patch' || f.surface.hostFaceId !== face.id) continue;
        if (f.surface.offset !== 0 || f.innerLoops.length > 0) return null;
        patches.add(f);
    }
    for (const h of mesh.halfEdges.values()) {
        const c = h.curve;
        if (!isSurfaceTrim(c) || c.hostFaceId !== face.id) continue;
        // (A geodesic circle is a circle of the face's own metric: the
        // offset surface's geodesic circle about the same center is another
        // curve, ADR-108 D7.)
        if ((c.offset ?? 0) !== 0 || c.uvCurve.type === 'uv-arc' || c.uvCurve.type === 'geodesic-circle') return null;
        // On the face's own boundary, with a patch across it: nothing nested.
        const pair = [h.face, h.twin?.face];
        if (!pair.includes(face) || !pair.some((f) => !!f && patches.has(f))) return null;
        trims.set(c, [...(trims.get(c) ?? []), h]);
    }
    for (const loop of loopsOf(mesh, face)) {
        for (const h of loop) {
            const across = h.twin?.face;
            if (across && patches.has(across)) {
                if (h.curve.type !== 'line' && !isSurfaceTrim(h.curve)) return null;
            } else if (h.curve.type !== 'arc' && h.curve.type !== 'line' && h.curve.type !== 'ellipse'
                && !trackNeighbor(h, face) && !tubeCutter(h, face) && !(!across && face.surface.kind === 'trimmed-rail'
                    && railRowOf(mesh, h, face.surface.rails) !== null)) { // (a free edge on a rail)
                // (An ellipse is a plane's section of the wall, ADR-106 Q4:
                // the op takes it when the face across is that plane.)
                return null;
            }
        }
    }
    // Every patch is bounded by the face alone (a pane or a disc IN the wall).
    for (const f of patches) {
        for (const h of mesh.getFaceHalfEdges(f, 'outer')) if (h.twin?.face !== face) return null;
    }
    return { patches, trims };
}

/**
 * ADR-106 Phase 5 — the face across `h` when `h` is the curve `face`
 * shares with another curved face that holds its surface by value. Offset
 * EXTENDS that neighbor (decision, 2026-10-04): its surface stays,
 * and the shared edge becomes the curve it shares with the offset surface.
 */
function trackNeighbor(h: HalfEdge, face: Face): Face | null {
    if (h.curve.type !== 'surface-intersection' || face.surface.kind !== 'trimmed-rail') return null;
    const nb = h.twin?.face;
    if (!nb || nb === face) return null;
    const mine = capIndexOf(h.curve, face.surface.rails);
    if (nb.surface.kind !== 'trimmed-rail') {
        // ADR-106 Q4 — a flat face across a plane cut: the curve's other
        // surface is that face's plane, standing as flat rails. The plane
        // stays, as a curved neighbor's surface does.
        const other = h.curve.surfaces[1 - mine];
        return other.railA.type === 'segment' && other.railB.type === 'segment' ? nb : null;
    }
    // The neighbor must lie on the curve's OTHER surface. An island cut
    // from a sheet (Imprint Intersections) has the rest of the sheet across its
    // edge: the same surface, which the moved face would leave behind.
    return mine !== capIndexOf(h.curve, nb.surface.rails) ? nb : null;
}

/**
 * ADR-106 (decision 2026-10-05) — the CUTTER's surface when `h` is a
 * curve `face` shares with a surface no face across it lies on: the island
 * Imprint Intersections cuts from a sheet has the rest of the sheet across its
 * edge, on its own surface. Offset slides such a face along the cutter:
 * its wall is a region of the cutter's surface, and each corner rises on
 * the cutter's ruling through it.
 */
function tubeCutter(h: HalfEdge, face: Face): RailPairValue | null {
    if (h.curve.type !== 'surface-intersection' || face.surface.kind !== 'trimmed-rail') return null;
    const nb = h.twin?.face;
    if (!nb || nb === face || nb.surface.kind !== 'trimmed-rail') return null;
    const cap = capIndexOf(h.curve, face.surface.rails);
    if (cap !== capIndexOf(h.curve, nb.surface.rails)) return null;
    // The cutter extended along its rulings: a face may slide past where
    // the cutter's own rails end (its wall extends the cutter's surface).
    return restrictRailPairV(h.curve.surfaces[1 - cap], -CUTTER_MARGIN, 1 + CUTTER_MARGIN);
}

/**
 * Which of a shared curve's two surfaces is `base`'s: the one whose
 * normal lines up with `base`'s at a node (the two surfaces cross there,
 * so their normals differ; a near-tangent pair is never charted).
 */
function capIndexOf(curve: SurfaceIntersectionCurve, base: RailPairValue): 0 | 1 {
    const [u, v, s, t] = curve.nodes[Math.floor(curve.nodes.length / 2)];
    const p = railPairPoint(curve.surfaces[0], u, v);
    const q = projectToRailPair(base, p);
    const n = railPairNormal(base, q.u, q.v);
    const n0 = railPairNormal(curve.surfaces[0], u, v);
    const n1 = railPairNormal(curve.surfaces[1], s, t);
    return Math.abs(n.dot(n0)) >= Math.abs(n.dot(n1)) ? 0 : 1;
}

/**
 * The rig entry for a `track` edge `h` of the cap whose surface is `base`:
 * its chart read origin to destination, `(u, v)` on `base`, `(s, t)` on
 * the neighbor's surface; `null` when the chart cannot be read so.
 */
function rigTrack(
    h: HalfEdge, base: RailPairValue, face: Face, from: RigVertex, to: RigVertex, fromOnSeam: boolean, toOnSeam: boolean,
    widen = true,
): RigTrack | null {
    const curve = h.curve as SurfaceIntersectionCurve;
    const cap = capIndexOf(curve, base);
    // The neighbor is read extended along its rulings, so the edge can run
    // past where the neighbor's rails end (the neighbor grows with it).
    const wide = widen ? widenAlong(curve.surfaces[1 - cap]) : null;
    const nbT = (t: number): number => (wide ? toCutterWide(t) : t);
    const pts = curve.nodes.map((n) => railPairPoint(curve.surfaces[0], n[0], n[1]));
    const origin = from.vertex.position, dest = to.vertex.position;
    const forward = pts[0].distanceToSquared(origin) <= pts[0].distanceToSquared(dest);
    const order = curve.nodes.map((_, i) => (forward ? i : curve.nodes.length - 1 - i));
    // The ruling the chart follows across span `k` (curve order), named
    // for this rig: `u` the face's own, `s` the neighbor's.
    const spanBy = (k: number): 'u' | 's' | null => {
        const hold = curve.hold[k];
        if (hold !== 'u' && hold !== 's') return null;
        return (hold === 'u') === (cap === 0) ? 'u' : 's';
    };
    const nodeBy = (i: number): 'u' | 's' => {
        for (let d = 0; d < curve.hold.length; d++) {
            const by = spanBy(Math.min(curve.hold.length - 1, i + d)) ?? spanBy(Math.max(0, i - 1 - d));
            if (by) return by;
        }
        return 's';
    };
    const base_: RigTrack['base'] = [];
    let near: { u: number; v: number } | undefined;
    for (const i of order) {
        const n = curve.nodes[i];
        const q = projectToRailPair(base, pts[i], near);
        near = { u: q.u, v: q.v };
        const [s, t] = cap === 0 ? [n[2], n[3]] : [n[0], n[1]];
        base_.push({ u: q.u, v: q.v, s, t: nbT(t), by: nodeBy(i) });
    }
    // The first point had nothing before it to read from: on a closed band
    // a point on the seam ruling is both `u = 0` and `u = 1`; take the
    // reading that continues toward the second point.
    if (base_.length > 1 && railPairIsClosed(base, TOLERANCES.railSurfaceIncidenceRel * railPairScale(base))
        && Math.abs(base_[0].u - base_[1].u) > 0.5 && curve.hold[forward ? 0 : curve.hold.length - 1] !== 'seam') {
        base_[0].u = base_[0].u < 0.5 ? Math.min(1, base_[0].u + 1) : Math.max(0, base_[0].u - 1);
    }
    const seam: RigTrack['seam'] = [];
    for (let k = 0; k + 1 < order.length; k++) {
        const i = order[k], j = order[k + 1];
        const hold = curve.hold[Math.min(i, j)];
        if (hold !== 'seam') { seam.push(null); continue; }
        const a = curve.nodes[i], b = curve.nodes[j];
        const capJump = Math.abs((cap === 0 ? b[0] : b[2]) - (cap === 0 ? a[0] : a[2]));
        const nbJump = Math.abs((cap === 0 ? b[2] : b[0]) - (cap === 0 ? a[2] : a[0]));
        if (capJump >= nbJump) {
            // The cap's seam: the two copies sit on `u = 0` and `u = 1`.
            base_[k].u = base_[k].u < 0.5 ? 0 : 1;
            base_[k + 1].u = 1 - base_[k].u;
            seam.push('u');
        } else {
            seam.push('s');
        }
    }
    if (base_.length < 2) return null;
    const neighbor = wide ?? curve.surfaces[1 - cap];
    // A point that only slides along the curve keeps its ruling on the neighbor.
    const end = base_[base_.length - 1];
    if (!from.planes.length && !from.held) from.held = { s: base_[0].s, u: base_[0].u, by: fromOnSeam ? 'u' : base_[0].by };
    if (!to.planes.length && !to.held) to.held = { s: end.s, u: end.u, by: toOnSeam ? 'u' : end.by };
    return { h, face, neighbor, from, to, base: base_, seam };
}

/** What an Offset of `face` by `distance` would be.
 * @internal */
export type TrimmedRailOffsetPlan =
    | { kind: 'offset' }
    /** ADR-026 §G slice 4 — past where the outline keeps its shape: a
     * Boolean with the swept shell (`bsp/TrimmedRailSweep`). */
    | { kind: 'sweep' }
    | { kind: 'reject'; code: TrimmedRailOffsetRejectionReason; reason: string };

function planOffset(mesh: HalfEdgeMesh, face: Face, distance: number): TrimmedRailOffsetPlan {
    const reject = (code: TrimmedRailOffsetRejectionReason): TrimmedRailOffsetPlan =>
        ({ kind: 'reject', code, reason: MESSAGES[code] });
    const sweepOr = (code: TrimmedRailOffsetRejectionReason): TrimmedRailOffsetPlan =>
        (hostedFeatures(mesh, face)?.patches.size === 0 && planTrimmedRailSweep(mesh, face, distance).ok ? { kind: 'sweep' } : reject(code));
    if (face.surface.kind !== 'trimmed-rail') {
        return asTrimmedRail(mesh, face, () => planOffset(mesh, face, distance)) ?? reject('boundary-unsupported');
    }
    if (!hostedFeatures(mesh, face)) return reject('boundary-unsupported');
    // ADR-110 phase 3 — an outline edge another face stands on (a fin),
    // or a corner another fan meets: the neighbor across is not one
    // face, and a corner the offset re-seats would leave the other fan.
    // Guarded until the offset carries a second use.
    if (faceMeetsAnotherUse(face, mesh.loopWalkBound())) return reject('boundary-unsupported');
    const rails = face.surface.rails;
    const scale = railPairScale(rails);
    const tol = TOLERANCES.railSurfaceIncidenceRel * scale;
    // Offsettable at all? Probe a hair either way.
    const probe = OFFSET_PROBE_REL * scale;
    if (!offsetRailPair(rails, probe, tol) && !offsetRailPair(rails, -probe, tol)) {
        return reject('surface-cannot-offset');
    }
    if (rowsOutlineUncarried(mesh, face, rails, probe, tol)) return sweepOr('boundary-unsupported'); // swept at any distance
    const limits = dragLimits(mesh, face);
    // Another solid in the way is joined after the push (`joinSolidsThePushMet`), not run into.
    const room = distance > 0 ? limits.ownFront : limits.ownBack;
    if (Math.abs(distance) < room * (1 - LIMIT_BACKOFF)) return { kind: 'offset' };
    const by = (distance > 0 ? limits.ownFrontBy : limits.ownBackBy) ?? 'reaches-far-wall';
    // The outline is what binds the direct op, or (pushed IN) a face
    // behind this one. A Boolean sweep re-derives the outline, and a push
    // in cuts whatever it reaches, as far as the focal distance. A push
    // OUT into its own solid's far side stays refused (another solid is
    // not a wall here: the push joins it, above).
    if (by !== 'boundary-would-change' && !(by === 'reaches-far-wall' && distance < 0)) return reject(by);
    const open = distance > 0 ? limits.openFront : limits.openBack;
    if (Math.abs(distance) >= open * (1 - LIMIT_BACKOFF)) {
        return reject((distance > 0 ? limits.openFrontBy : limits.openBackBy) ?? 'reaches-far-wall');
    }
    return sweepOr(by);
}

// ─── The op ──────────────────────────────────────────────────────

/** How far past `[0, 1]` in `v` a boundary may slide along the rulings. */
const V_MARGIN = 1;

/** One boundary vertex of the cap, and how it follows the offset. */
interface RigVertex {
    vertex: Vertex;
    /** Its `(u, v)` on the base surface. */
    uv: UvPoint;
    /** Planes of the flat faces it slides in (none: it rides the normal). */
    planes: Plane[];
    /** ADR-106 Phase 5 — the surface of the curved neighbor it slides on
     * (along a `track` edge), and the face that lies on it. */
    surface: RailPairValue | null;
    surfaceFace: Face | null;
    /** A second curved neighbor (two shared curves meet here, 2026-10-05):
     * the point is where the offset surface and both neighbors meet. */
    surface2: RailPairValue | null;
    surfaceFace2: Face | null;
    /** With that surface and no plane, the point has one degree of
     * freedom along the new curve: it keeps the neighbor's ruling `s`
     * or its own `u`, as the chart does at that end (its own ruling
     * whenever it ends the face's own seam: the seam is a ruling). */
    held: { s: number; u: number; by: 'u' | 's'; strict?: boolean } | null;
}

/**
 * ADR-106 Phase 5 — a boundary edge that is the curve the face shares
 * with a curved neighbor. It keeps its half-edges; at every distance its
 * chart is solved again on the offset surface and the neighbor's
 * (unchanged) surface, each node on the neighbor's ruling it was on.
 */
interface RigTrack {
    /** The cap's half-edge. */
    h: HalfEdge;
    /** The neighbor, and its surface by value. */
    face: Face;
    neighbor: RailPairValue;
    /** The rig vertices at the half-edge's origin and destination. */
    from: RigVertex;
    to: RigVertex;
    /** The base chart, origin to destination: `(u, v)` on the base
     * surface, `(s, t)` on the neighbor's, and the ruling the chart
     * follows the curve by there (`u`: the face's own, `s`: the
     * neighbor's); the node is solved again on that ruling. */
    base: Array<{ u: number; v: number; s: number; t: number; by: 'u' | 's' }>;
    /** Per base span: the ruling parameter a seam join jumps (`null`: not a seam). */
    seam: Array<'u' | 's' | null>;
}

/** One boundary edge of the cap whose curve follows a section. */
interface RigArc {
    curve: ArcCurve;
    edge: HalfEdge; // a half; each placing assigns it a new record (`EdgeCurveCopy.ts`)
    /** Indices into `RigLoop.at` of its two ends. */
    from: number;
    to: number;
    /** A whole turn (a self-loop rail). */
    closed: boolean;
    /** The edge's curve is parameterized against the cap's walk. */
    flip: boolean;
}

/**
 * ADR-106 Q4 — a boundary edge of the cap that is the section of the wall
 * by the plane of the flat face across it (an ellipse). At every distance
 * it is that plane's section of the offset surface, between its ends' new
 * places, walked the same way round.
 */
interface RigEllipse {
    curve: EllipseCurve;
    edge: HalfEdge; // a half; each placing assigns it a new record
    plane: Plane;
    /** The rig vertices at the curve's `t = 0` and `t = 1`. */
    start: RigVertex;
    end: RigVertex;
    /** A whole turn (a self-loop). */
    closed: boolean;
}

interface RigLoop {
    /** The loop's vertex occurrences, in walk order (a seam vertex twice). */
    at: Array<{ rig: RigVertex; u0: number; v0: number }>;
    arcs: RigArc[];
    ellipses: RigEllipse[];
}

/** What moves a cap: built once, re-applied for every distance. */
interface Rig {
    /** The flat faces whose boundary slides with the cap, and the way
     * each faced before it moved. */
    neighbors: Array<{ face: Face; normal: Vector3 }>;
    face: Face;
    base: RailPairValue;
    scale: number;
    vertices: RigVertex[];
    loops: RigLoop[];
    /** ADR-026 §G slice 3 — the decals and panes that ride with the cap. */
    hosted: Hosted;
    /** ADR-106 Phase 5 — the curves shared with curved neighbors. */
    tracks: RigTrack[];
    /** ADR-106 (2026-10-05) — walls on a cutter's surface (a face slid
     * along its cutter): each spans its base edge's chart and its
     * track's, so its rails are re-read at every distance. */
    cutterWalls: Array<{ face: Face; cutter: RailPairValue; base: Array<[number, number]>; track: RigTrack }>;
    /** Curves between two curved neighbors that end at a point the cap
     * moves (where all three meet): each end slides along the curve. */
    followers: RigFollower[];
    /** Each curved neighbor across a track, with its rails as they were:
     * where the moved curve runs past them, the neighbor's rails reach
     * along its rulings to cover it (its region grows). */
    grown: Array<{ face: Face; base: RailPairValue }>;
    /** Cap edges on rows of the offset, and their walls. */
    rows: RigRow[];
}

/** A curve two of the cap's curved neighbors share, ending at a moved vertex. */
interface RigFollower {
    h: HalfEdge;
    /** The curve as it was. */
    base: SurfaceIntersectionCurve;
    /** The rig vertices at its first and last node (`null`: that end stays). */
    first: RigVertex | null;
    last: RigVertex | null;
}

/**
 * A follower's chart with its moving ends at `firstAt` / `lastAt` (points
 * of the curve): the base nodes between, with any the ends passed
 * dropped, and a node added where an end ran past the old one.
 */
function followerChart(
    f: RigFollower, pair: RuledPair, firstAt: RuledIntersectionNode | null, lastAt: RuledIntersectionNode | null,
): SurfaceIntersectionCurve | null {
    const b = f.base;
    const asNode = (n: [number, number, number, number]): RuledIntersectionNode | null =>
        solveRuledIntersectionHeld(pair, 's', n[2], n[0], TRACK_REACH) ?? solveRuledIntersectionHeld(pair, 'u', n[0], n[2], TRACK_REACH);
    const nodes: RuledIntersectionNode[] = [];
    const fixed: Array<RuledIntersectionHold | null> = [];
    for (let i = 0; i < b.nodes.length; i++) {
        const end = i === 0 ? firstAt : i === b.nodes.length - 1 ? lastAt : null;
        const n = end ?? asNode(b.nodes[i]);
        if (!n) return null;
        nodes.push(n);
        if (i > 0) fixed.push(b.hold[i - 1] === 'seam' ? 'seam' : null);
    }
    const back = (i: number): boolean => {
        if (fixed[i - 1] || fixed[i]) return false;
        const d1 = nodes[i].point.clone().sub(nodes[i - 1].point);
        const d2 = nodes[i + 1].point.clone().sub(nodes[i].point);
        return d1.dot(d2) < 0;
    };
    // Nodes a moved end has passed are behind it.
    for (let i = 1; i + 1 < nodes.length;) {
        if (!back(i)) { i++; continue; }
        if (fixed[i - 1] || fixed[i]) return null;
        nodes.splice(i, 1);
        fixed.splice(i, 1);
        i = Math.max(1, i - 1);
    }
    const chart = ruledIntersectionChart(pair, nodes, fixed);
    if (!chart) return null;
    return {
        type: 'surface-intersection', surfaces: b.surfaces,
        nodes: chart.nodes.map((n) => [n.u, n.v, n.s, n.t] as [number, number, number, number]), hold: chart.hold,
    };
}

/**
 * What rides with a cap. A hosted trim is stored in the host's `(u, v)`;
 * the cap's rails at a distance are the offset surface over the `v` range
 * its outline spans, so each trim's `(u, v)` is re-read from its BASE value
 * through that `v` rescale (`u` is unchanged: an offset keeps each ruling's
 * parameter). A window keeps its `(u, v)` rectangle (its corners ride the
 * normal, as the rig's plane-less vertices do). A decal keeps its center's
 * `(u, v)` and its on-surface RADIUS — it stays a circle of that radius on
 * the moved wall — so its one vertex is re-read from the trim.
 */
interface Hosted {
    /** Each trim's holders (its record read off `holders[0]`) and base `(u, v)`. */
    trims: Array<{ holders: HalfEdge[]; base: Array<[number, number]> }>;
    /** A decal's ring vertex, re-read from its trim (on `edge`) at `t = 0`. */
    rings: Array<{ vertex: Vertex; edge: HalfEdge }>;
    /** The cap's loops that bound a patch (indices into the cap's loops). */
    loops: number[];
}
const rigOf = new WeakMap<Face, Rig>();

/** How far (in a ruling parameter) a node may move along the curve in one solve. */
const TRACK_REACH = 0.25;
/** Points a plane section is read at for the `v` it spans. */
const ELLIPSE_V_SAMPLES = 64;

/**
 * A point of the shared curve on the ruling `by` names (`u`: the face's
 * own at `u`, `s`: the neighbor's at `s`), else on the other.
 */
function heldNode(pair: RuledPair, s: number, u: number, by: 'u' | 's', strict = false): RuledIntersectionNode | null {
    const onS = (): RuledIntersectionNode | null => solveRuledIntersectionHeld(pair, 's', s, u, TRACK_REACH);
    const onU = (): RuledIntersectionNode | null => solveRuledIntersectionHeld(pair, 'u', u, s, TRACK_REACH);
    if (strict) return by === 'u' ? onU() : onS();
    return by === 'u' ? onU() ?? onS() : onS() ?? onU();
}

/**
 * The chart of a `track` edge on `pair` (the offset surface and the
 * neighbor's): its ends where the rig put its vertices, each interior
 * node on the ruling it was on (a seam join on the seam). Nodes the moved
 * ends have passed are dropped; `null` when the curve does not come out
 * in order or a node will not solve.
 */
function trackChart(
    tr: RigTrack, pair: RuledPair, onTrack: ReadonlyMap<RigVertex, ReadonlyArray<{ face: Face | null; node: RuledIntersectionNode }>>,
): { nodes: RuledIntersectionNode[]; hold: RuledIntersectionHold[] } | null {
    // A vertex where two shared curves meet holds a point for each.
    const at = (rv: RigVertex): RuledIntersectionNode | undefined => {
        const list = onTrack.get(rv);
        return !list ? undefined : list.length === 1 ? list[0].node : list.find((x) => x.face === tr.face)?.node;
    };
    const atFrom = at(tr.from), atTo = at(tr.to);
    if (!atFrom || !atTo) return null;
    // A vertex on a closed band's seam is `0` and `1` at once: each curve
    // reads it the way its own chart does at that end.
    const asBase = (n: RuledIntersectionNode, base: { u: number; s: number }): RuledIntersectionNode => {
        const wrap = (x: number, b: number, closed: boolean): number =>
            closed && Math.abs(x - b) > 0.5 ? (x < 0.5 ? Math.min(1, x + 1) : Math.max(0, x - 1)) : x;
        return { ...n, u: wrap(n.u, base.u, pair.closed1), s: wrap(n.s, base.s, pair.closed2) };
    };
    const a = asBase(atFrom, tr.base[0]);
    const b = asBase(atTo, tr.base[tr.base.length - 1]);
    const nodes: RuledIntersectionNode[] = [a];
    for (let i = 1; i + 1 < tr.base.length; i++) {
        const bn = tr.base[i];
        const jump = tr.seam[i - 1] ?? tr.seam[i];
        const n = jump === 'u' ? solveRuledIntersectionHeld(pair, 'u', bn.u, bn.s, TRACK_REACH)
            : jump === 's' ? solveRuledIntersectionHeld(pair, 's', bn.s, bn.u, TRACK_REACH)
                : followRuledIntersectionNode(pair, nodes[nodes.length - 1], tr.base[i - 1], bn, TRACK_REACH) ?? heldNode(pair, bn.s, bn.u, bn.by);
        if (!n) return null;
        nodes.push(n);
    }
    nodes.push(b);
    const fixed: Array<RuledIntersectionHold | null> = tr.seam.map((x) => (x ? 'seam' : null));
    // Does the curve turn back at node `i`? (A seam join has no length.)
    const turnsBack = (i: number): boolean => {
        if (fixed[i - 1] || fixed[i]) return false;
        const d1 = nodes[i].point.clone().sub(nodes[i - 1].point);
        const d2 = nodes[i + 1].point.clone().sub(nodes[i].point);
        return d1.dot(d2) < 0;
    };
    const drop = (i: number): boolean => {
        if (fixed[i - 1] || fixed[i]) return false;
        nodes.splice(i, 1);
        fixed.splice(i, 1);
        return true;
    };
    // An end that moved past its first interior nodes leaves them behind it.
    while (nodes.length > 2 && turnsBack(1)) if (!drop(1)) return null;
    while (nodes.length > 2 && turnsBack(nodes.length - 2)) if (!drop(nodes.length - 2)) return null;
    // An interior node that has fallen behind its neighbor (two base
    // nodes a hair apart, held on different rulings, can swap) is dropped.
    for (let i = 1; i + 1 < nodes.length;) {
        if (!turnsBack(i)) { i++; continue; }
        if (!drop(i)) return null;
        i = Math.max(1, i - 1);
    }
    return ruledIntersectionChart(pair, nodes, fixed);
}

/**
 * Put the rig's cap at `distance`: rails, vertices, section arcs. `false`
 * (nothing moved) when the offset surface does not exist there or a
 * vertex cannot be placed on it.
 */
function applyRig(rig: Rig, distance: number): boolean {
    const tol = TOLERANCES.railSurfaceIncidenceRel * rig.scale;
    const lifted = offsetRailPair(rig.base, distance, tol);
    if (!lifted) return false;
    // The offset surface, extended along its rulings: a boundary that
    // slides in a neighboring plane may leave the rails' own span.
    const span = 1 + 2 * V_MARGIN;
    const wide = restrictRailPairV(lifted, -V_MARGIN, 1 + V_MARGIN) ?? lifted;
    const isWide = wide !== lifted;
    const toWide = (v: number): number => (isWide ? (v + V_MARGIN) / span : v);
    const fromWide = (w: number): number => (isWide ? w * span - V_MARGIN : w);
    const solved = new Map<RigVertex, { p: Vector3; v: number }>();
    /** Each vertex's `(u, v)` on the widened offset surface. */
    const uwOf = new Map<RigVertex, { u: number; w: number }>();
    // ADR-106 Phase 5 — the offset surface paired with each curved neighbor.
    const pairs = new Map<RailPairValue, RuledPair>();
    const pairOf = (nb: RailPairValue): RuledPair => {
        let pr = pairs.get(nb);
        if (!pr) { pr = prepareRuledPair(wide, nb); pairs.set(nb, pr); }
        return pr;
    };
    const onTrack = new Map<RigVertex, Array<{ face: Face | null; node: RuledIntersectionNode }>>();
    const reachMove = 4 * Math.abs(distance) + OFFSET_PROBE_REL * rig.scale;
    for (const rv of rig.vertices) {
        let u = rv.uv[0], w = toWide(rv.uv[1]);
        if (rv.surface && rv.surface2) {
            // Where the offset surface and both neighbors meet; each shared
            // curve reads that point on its own pair.
            const sol = solvePointOnSurfaces(
                railPairPoint(wide, u, w), [wide, rv.surface, rv.surface2], rv.planes,
                TOLERANCES.refitSnapResidualRel * rig.scale, reachMove, TOLERANCES.ruledIntersectionNearTangentSin,
            );
            if (sol.kind !== 'point') return false;
            const nodes: Array<{ face: Face | null; node: RuledIntersectionNode }> = [];
            for (const [f, nb] of [[rv.surfaceFace, rv.surface], [rv.surfaceFace2, rv.surface2]] as const) {
                const node = projectToRuledIntersection(pairOf(nb), sol.point, reachMove);
                if (!node) return false;
                nodes.push({ face: f, node });
            }
            onTrack.set(rv, nodes);
            u = nodes[0].node.u; w = nodes[0].node.v;
        } else if (rv.surface) {
            const pr = pairOf(rv.surface);
            const node = rv.planes.length === 1
                ? projectToRuledIntersectionOnPlane(pr, railPairPoint(wide, u, w), rv.planes[0], reachMove)
                : rv.held ? heldNode(pr, rv.held.s, rv.held.u, rv.held.by, rv.held.strict) : null;
            if (!node) return false;
            onTrack.set(rv, [{ face: rv.surfaceFace, node }]);
            u = node.u; w = node.v;
        } else if (rv.planes.length > 0) {
            const sol = solveRailPairOnPlanes(wide, rv.planes, u, w, TOLERANCES.refitSnapResidualRel * rig.scale);
            if (!sol) return false;
            u = sol.u; w = sol.v;
        }
        solved.set(rv, { p: railPairPoint(wide, u, w), v: fromWide(w) });
        uwOf.set(rv, { u, w });
    }
    // ADR-106 Q4 — a vertex held by planes alone at the end of a plane cut
    // (where two cuts meet, or a cut meets a cap): its node on that cut is
    // where the planes put it, read on the plane's flat rails.
    for (const tr of rig.tracks) {
        if (tr.neighbor.railA.type !== 'segment' || tr.neighbor.railB.type !== 'segment') continue;
        for (const rv of [tr.from, tr.to]) {
            const list = onTrack.get(rv) ?? [];
            if (list.some((x) => x.face === tr.face)) continue;
            const at = solved.get(rv)!.p, uw = uwOf.get(rv)!;
            const q = projectToRailPair(tr.neighbor, at);
            if (q.dist > 100 * tol) return false;
            onTrack.set(rv, [...list, { face: tr.face, node: { u: uw.u, v: uw.w, s: q.u, t: q.v, point: at } }]);
        }
    }
    // ADR-106 Phase 5 — each shared curve, solved again node by node.
    const charts: Array<{ track: RigTrack; nodes: RuledIntersectionNode[]; hold: RuledIntersectionHold[] }> = [];
    for (const tr of rig.tracks) {
        const chart = trackChart(tr, pairOf(tr.neighbor), onTrack);
        if (!chart) return false;
        charts.push({ track: tr, ...chart });
    }
    // Curves between two neighbors, their moved ends slid along them.
    const followed: Array<{ f: RigFollower; curve: SurfaceIntersectionCurve }> = [];
    for (const f of rig.followers) {
        const pr = prepareRuledPair(f.base.surfaces[0], f.base.surfaces[1]);
        const endAt = (rv: RigVertex | null): RuledIntersectionNode | null | undefined =>
            rv ? projectToRuledIntersection(pr, solved.get(rv)!.p, reachMove) ?? undefined : null;
        const a = endAt(f.first), b = endAt(f.last);
        if (a === undefined || b === undefined) return false;
        const curve = followerChart(f, pr, a, b);
        if (!curve) return false;
        followed.push({ f, curve });
    }
    // Each curved neighbor reaches along its rulings over its moved curves.
    const grownRails: Array<{ face: Face; rails: RailPairValue }> = [];
    for (const g of rig.grown) {
        const reach = widenAlong(g.base);
        let lo = 0, hi = 1;
        if (reach) {
            for (const c of charts) {
                if (c.track.face !== g.face) continue;
                for (const n of c.nodes) {
                    const w = projectToRailPair(reach, n.point).v * (1 + 2 * CUTTER_MARGIN) - CUTTER_MARGIN;
                    lo = Math.min(lo, w); hi = Math.max(hi, w);
                }
            }
        }
        if (lo >= 0 && hi <= 1) { grownRails.push({ face: g.face, rails: g.base }); continue; }
        const pad = TRACK_V_PAD * (hi - lo);
        const r = restrictRailPairV(g.base, Math.min(0, lo - pad), Math.max(1, hi + pad));
        if (!r) return false;
        grownRails.push({ face: g.face, rails: r });
    }
    // ADR-106 — each wall on a cutter, over its base edge and its new edge.
    const wallRails: Array<{ face: Face; rails: RailPairValue }> = [];
    for (const w of rig.cutterWalls) {
        const chart = charts.find((c) => c.track === w.track)!;
        const top = chart.nodes.map((n) => [n.s, n.t] as [number, number]).reverse();
        const r = cutterWallRails(w.cutter, [...w.base, ...top]);
        if (!r) return false;
        wallRails.push({ face: w.face, rails: r });
    }
    // ADR-106 Q4 — plane sections, from their planes and their ends' new places.
    const newEllipses: Array<{ el: RigEllipse; c: EllipseCurve }> = [];
    for (const loop of rig.loops) {
        for (const el of loop.ellipses) {
            const c = sectionEllipseBetween(lifted, el, solved.get(el.start)!.p, solved.get(el.end)!.p, 100 * tol);
            if (!c) return false;
            newEllipses.push({ el, c });
        }
    }
    // The cap's rails: the offset surface over the `v` the boundary spans
    // (a plane section's between its ends too).
    let vLo = Infinity, vHi = -Infinity;
    for (const s of solved.values()) { vLo = Math.min(vLo, s.v); vHi = Math.max(vHi, s.v); }
    for (const c of charts) for (const n of c.nodes) { const v = fromWide(n.v); vLo = Math.min(vLo, v); vHi = Math.max(vHi, v); }
    for (const { c } of newEllipses) {
        for (let i = 1; i < ELLIPSE_V_SAMPLES; i++) {
            const v = fromWide(projectToRailPair(wide, pointOnEllipse(c, i / ELLIPSE_V_SAMPLES)).v);
            vLo = Math.min(vLo, v); vHi = Math.max(vHi, v);
        }
    }
    if ((charts.length > 0 || newEllipses.length > 0) && vHi > vLo) {
        // Between its nodes a shared curve bulges past the `v` of the
        // nearest node; a point evaluated there must not be clamped to the
        // rails' span, so the span keeps some room.
        const pad = TRACK_V_PAD * (vHi - vLo);
        vLo -= pad;
        vHi += pad;
    }
    const rails = vHi - vLo > UV_EPS ? restrictRailPairV(lifted, vLo, vHi) ?? lifted : lifted;
    // Section arcs, from their ends' new places.
    const newArcs: Array<{ arc: RigArc; c: ArcCurve }> = [];
    for (const loop of rig.loops) {
        for (const arc of loop.arcs) {
            const a = loop.at[arc.from], b = loop.at[arc.to];
            const pa = solved.get(a.rig)!.p, pb = solved.get(b.rig)!.p;
            const ua = projectToRailPair(rails, pa, { u: a.u0, v: a.v0 });
            let u1 = projectToRailPair(rails, pb, { u: b.u0, v: b.v0 }).u;
            if (arc.closed) u1 = ua.u + (ua.u < 0.5 ? 1 : -1);
            const c = railSectionCurve(rails, ua.u, u1, ua.v, 10 * tol);
            if (!c || c === 'line' || c.type !== 'arc') return false;
            if (!arc.closed && pointOnArc(c, 1).distanceTo(pb) > 100 * tol) return false;
            newArcs.push({ arc, c });
        }
    }
    // Commit.
    if (rig.face.surface.kind !== 'trimmed-rail' || !placeRows(rig.rows, lifted)) return false;
    const previous = rig.face.surface.rails;
    rig.face.surface = { ...rig.face.surface, rails };
    // ADR-026 §G slice 3 — hosted trims follow the `v` rescale, and each
    // decal's vertex is re-read on the moved surface. A decal the moved
    // surface cannot carry (no development there) undoes the move.
    if (rig.hosted.trims.length > 0) {
        const restricted = rails !== lifted;
        const mapV = (v: number): number => (restricted ? (v - vLo) / (vHi - vLo) : v);
        const kept = rig.hosted.trims.map((t) => t.holders[0].curve);
        for (const t of rig.hosted.trims) {
            rewriteEdgeCurve<SurfaceTrim>(t.holders[0], (x) => trimPointsToWrite(x).forEach((q, i) => { q[0] = t.base[i][0]; q[1] = mapV(t.base[i][1]); }));
        }
        const ringAt: Vector3[] = [];
        try {
            const view = railViewOf(rig.face);
            const arcs = developedArcImplOrNull();
            if (rig.hosted.rings.length > 0 && (!view || !arcs)) throw new Error('no rail view');
            for (const r of rig.hosted.rings) ringAt.push(arcs!.developedArcPoints(r.edge.curve as DevelopedArcTrim, view!, [0])[0]);
        } catch {
            rig.face.surface = { ...rig.face.surface, rails: previous };
            rig.hosted.trims.forEach((t, k) => { for (const h of t.holders) h.curve = kept[k]; });
            return false;
        }
        for (const [rv, s] of solved) rv.vertex.position.copy(s.p);
        rig.hosted.rings.forEach((r, k) => r.vertex.position.copy(ringAt[k]));
    } else {
        for (const [rv, s] of solved) rv.vertex.position.copy(s.p);
    }
    // ADR-106 Phase 5 — the shared curves, on the cap's new rails and the
    // neighbors' unchanged ones. The neighbor's boundary is the same edge.
    const restrictedNow = rails !== lifted;
    for (const { track, nodes, hold } of charts) {
        const old = track.h.curve;
        const curve: SurfaceIntersectionCurve = {
            type: 'surface-intersection',
            surfaces: [rails, track.neighbor],
            nodes: nodes.map((n) => {
                const v = fromWide(n.v);
                return [n.u, restrictedNow ? (v - vLo) / (vHi - vLo) : v, n.s, n.t] as [number, number, number, number];
            }),
            hold,
        };
        if (old.type === 'surface-intersection') forgetSurfaceIntersection(old);
        setEdgeCurve(track.h, curve);
    }
    for (const w of [...wallRails, ...grownRails]) if (w.face.surface.kind === 'trimmed-rail') w.face.surface = { ...w.face.surface, rails: w.rails };
    for (const { f, curve } of followed) {
        if (f.h.curve.type === 'surface-intersection') forgetSurfaceIntersection(f.h.curve);
        setEdgeCurve(f.h, curve);
    }
    for (const { arc, c } of newArcs) {
        arc.curve = rewriteEdgeCurve<ArcCurve>(arc.edge, (x) => {
            x.center.copy(c.center);
            x.normal.copy(c.normal);
            x.refAxis.copy(c.refAxis);
            x.radius = c.radius;
            // `flip`: the edge's stored curve runs the other way along the same
            // arc (which way an edge's curve is parameterized is its own; the
            // half-edges read their direction off it).
            x.startAngle = arc.flip ? c.startAngle + c.sweepAngle : c.startAngle;
            x.sweepAngle = arc.flip ? -c.sweepAngle : c.sweepAngle;
        });
    }
    for (const { el, c } of newEllipses) {
        el.curve = rewriteEdgeCurve<EllipseCurve>(el.edge, (x) => {
            x.center.copy(c.center);
            x.axisU.copy(c.axisU);
            x.axisV.copy(c.axisV);
            x.startAngle = c.startAngle;
            x.sweepAngle = c.sweepAngle;
        });
    }
    return true;
}

/**
 * ADR-106 Q4 — the section of `rails` by `el`'s plane, from `start` to
 * `end`, walked the way `el.curve` walks now: its semi-diameters turned so
 * their plane normal `U × V` points as the old one did (which half of a
 * self-loop walks it forward is read off that normal), its sweep the same
 * sign. `null` when the section is not an ellipse or misses an end.
 */
function sectionEllipseBetween(
    rails: RailPairValue, el: RigEllipse, start: Vector3, end: Vector3, tol: number,
): EllipseCurve | null {
    const sec = planeSectionEllipse(rails, el.plane.point, el.plane.normal);
    if (sec.kind !== 'ellipse') return null;
    const { center, axisU } = sec.ellipse;
    let axisV = sec.ellipse.axisV;
    const was = new Vector3().crossVectors(el.curve.axisU, el.curve.axisV);
    if (new Vector3().crossVectors(axisU, axisV).dot(was) < 0) axisV = axisV.clone().negate();
    const full: EllipseCurve = { type: 'ellipse', center, axisU, axisV, startAngle: 0, sweepAngle: 2 * Math.PI };
    const th0 = pointToEllipseAngle(full, start);
    const sign = Math.sign(el.curve.sweepAngle) || 1;
    let sweep: number;
    if (el.closed) {
        sweep = sign * 2 * Math.PI;
    } else {
        let d = pointToEllipseAngle(full, end) - th0;
        d = ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        sweep = sign > 0 ? d : d - 2 * Math.PI;
    }
    const c: EllipseCurve = { ...full, startAngle: th0, sweepAngle: sweep };
    if (pointOnEllipse(c, 0).distanceTo(start) > tol || pointOnEllipse(c, 1).distanceTo(end) > tol) return null;
    return c;
}

/**
 * Offset a `trimmed-rail` face by `distance` along its front normal (see
 * the module docstring). Returns the cap's boundary vertices, in loop
 * order; the cap is `face` itself (`out.topFace`).
 *
 * `check: false` skips the far-wall probe (the tool's zero-length drag
 * seed, which only builds the topology the live drag then moves).
 * @internal
 */
function offsetTrimmedRailFace(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    out?: { topFace?: Face },
    opts: { check?: boolean } = {},
): Vertex[] {
    return offsetDevelopableSheet(mesh, face, distance, (d) => offsetCap(mesh, face, d, out, opts), () => refuse('boundary-unsupported'))
        ?? offsetCap(mesh, face, distance, out, opts);
}

function offsetCap(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    out?: { topFace?: Face },
    opts: { check?: boolean } = {},
): Vertex[] {
    if (face.surface.kind !== 'trimmed-rail') refuse('boundary-unsupported');
    if (faceMeetsAnotherUse(face, mesh.loopWalkBound())) refuse('boundary-unsupported'); // ADR-110 phase 3 guard
    // Before anything is built: the plan and the op refuse the same faces
    // (ADR-078), and a refusal leaves the mesh untouched.
    if (!hostedFeatures(mesh, face) || face.surface.kind !== 'trimmed-rail') return refuse('boundary-unsupported');
    const rails0 = face.surface.rails;
    {
        const scale0 = railPairScale(rails0);
        const tol0 = TOLERANCES.railSurfaceIncidenceRel * scale0, probe = OFFSET_PROBE_REL * scale0;
        if (opts.check !== false) {
            const plan = planOffset(mesh, face, distance);
            if (plan.kind === 'reject') refuse(plan.code);
        }
        if (!offsetRailPair(rails0, distance, tol0)) {
            refuse(offsetRailPair(rails0, probe, tol0) || offsetRailPair(rails0, -probe, tol0)
                ? 'past-center' : 'surface-cannot-offset');
        }
        if (rowsOutlineUncarried(mesh, face, rails0, probe, tol0)) refuse('boundary-unsupported');
    }
    const before = mesh.toJSON();
    // On rows, the outline's plane sections become plane cuts.
    let converted = false;
    try {
        converted = planeCutsOnRows(mesh, face, rails0, OFFSET_PROBE_REL * railPairScale(rails0),
            TOLERANCES.railSurfaceIncidenceRel * railPairScale(rails0));
    } catch {
        converted = false;
    }
    if (!converted) {
        mesh.fromJSON(before);
        refuse('boundary-unsupported');
    }
    const hosted = hostedFeatures(mesh, face);
    if (!hosted) return refuse('boundary-unsupported');
    const { rails, scale, loops, uv } = place(mesh, face);
    const tol = TOLERANCES.railSurfaceIncidenceRel * scale;
    const cap = mesh.halfEdges.size + 8;

    // ── Classify (nothing is mutated here) ──────────────────────────
    // `carried` (slice 3): a patch lying on this face is across the edge;
    // the edge, its vertices and the patch ride with the cap.
    // `track` (ADR-106 Phase 5): the curve shared with a curved neighbor;
    // the edge stays, and the neighbor extends or shrinks to the new curve.
    // `tube` (ADR-106, 2026-10-05): a curve shared with a cutter no face
    // across it lies on (the face across is the cap's own surface); the old
    // edge stays with that face, and a wall on the cutter's surface joins
    // it to a fresh edge on the cap.
    type EdgeKind = 'seam' | 'slide' | 'wall' | 'carried' | 'track' | 'tube';
    const planeOf = new Map<Face, Plane | null>();
    const flat = (f: Face | null | undefined): Plane | null => {
        if (!f || f === face) return null;
        if (!planeOf.has(f)) planeOf.set(f, flatPlane(mesh, f));
        return planeOf.get(f) ?? null;
    };
    const kindOf = (h: HalfEdge): EdgeKind =>
        h.twin?.face === face ? 'seam'
            : h.twin?.face && hosted.patches.has(h.twin.face) ? 'carried'
                : trackNeighbor(h, face) ? 'track'
                    : tubeCutter(h, face) ? 'tube'
                        : flat(h.twin?.face) ? 'slide' : 'wall';
    /** The neighbor's surface across a `track` edge, as the edge holds it. */
    const trackSurface = (h: HalfEdge): RailPairValue => {
        const nb = (h.curve as SurfaceIntersectionCurve).surfaces[1 - capIndexOf(h.curve as SurfaceIntersectionCurve, rails)];
        return widenAlong(nb) ?? nb;
    };
    /** Faces around the vertex `into` ends at. */
    const around = (into: HalfEdge): Face[] => {
        const fs: Face[] = [];
        let h: HalfEdge | null = into.next;
        const first = h;
        for (let i = 0; h && i <= cap; i++) {
            if (h.face) fs.push(h.face);
            h = ringNext(h);
            if (h === first) return fs;
        }
        return refuse('boundary-unsupported');
    };
    const addPlane = (list: Plane[], p: Plane): void => {
        const same = list.some((q) => Math.abs(q.normal.dot(p.normal)) > 1 - TOLERANCES.normalParallelism
            && Math.abs(q.normal.dot(new Vector3().subVectors(p.point, q.point))) < TOLERANCES.refitNeighborPlaneRel * scale);
        if (!same) list.push(p);
    };

    interface Occ { h: HalfEdge; kind: EdgeKind; uv: UvPoint }
    const occ: Occ[][] = loops.map((loop, li) => loop.map((h, k) => ({ h, kind: kindOf(h), uv: uv[li][k] })));
    /** Per vertex: does a wall edge of the cap meet it? Then it splits. */
    const split = new Set<Vertex>();
    for (const row of occ) for (let k = 0; k < row.length; k++) {
        if (row[k].kind !== 'wall' && row[k].kind !== 'tube') continue;
        if (!row[k].h.twin) refuse('boundary-unsupported');
        split.add(row[k].h.vertex);
        split.add(row[(k - 1 + row.length) % row.length].h.vertex);
    }
    const rigVertex = new Map<Vertex, RigVertex>();
    /** Vertices on a track that end the face's own seam ruling. */
    const seamEnds = new Set<Vertex>();
    const rig: Rig = {
        face, base: rails, scale, vertices: [], loops: [], neighbors: [],
        hosted: { trims: [], rings: [], loops: [] },
        tracks: [],
        cutterWalls: [],
        followers: [],
        grown: [],
        rows: [],
    };
    for (const [curve, holders] of hosted.trims) {
        rig.hosted.trims.push({ holders, base: trimPoints(curve).map((q) => [q[0], q[1]] as [number, number]) });
    }
    occ.forEach((row, li) => {
        if (!row.some((e) => e.kind === 'carried')) return;
        // A loop is a patch's rim or it is not: a pane that touches the
        // face's own outline is not carried.
        if (!row.every((e) => e.kind === 'carried')) refuse('boundary-unsupported');
        rig.hosted.loops.push(li);
        for (const e of row) {
            if (isDevelopedArcTrim(e.h.curve)) rig.hosted.rings.push({ vertex: e.h.vertex, edge: e.h });
        }
    });
    for (const row of occ) for (let k = 0; k < row.length; k++) {
        const arriving = row[k], leaving = row[(k + 1) % row.length];
        const v = arriving.h.vertex;
        if (rigVertex.has(v)) continue;
        const planes: Plane[] = [];
        // ADR-106 Phase 5 — the curved neighbor across a `track` edge here.
        let surface: RailPairValue | null = null;
        let surfaceFace: Face | null = null;
        let surface2: RailPairValue | null = null;
        let surfaceFace2: Face | null = null;
        for (const e of [arriving, leaving]) {
            if (e.kind !== 'track') continue;
            const nb = trackNeighbor(e.h, face)!;
            // A plane across a plane cut (ADR-106 Q4) holds the vertex as
            // any flat face does (its plane is read with the others below).
            if (nb.surface.kind !== 'trimmed-rail') continue;
            if (!surfaceFace || surfaceFace === nb) {
                surfaceFace = nb;
                surface ??= trackSurface(e.h);
            } else {
                // Two curved neighbors meet here (2026-10-05).
                surfaceFace2 = nb;
                surface2 = trackSurface(e.h);
            }
        }
        if (split.has(v) && (arriving.kind === 'tube' || leaving.kind === 'tube')) {
            // A corner slid along a cutter rises on the cutter's ruling
            // through it, so the pillar lies on the cutter: both its edges
            // must be on that cutter.
            if (arriving.kind !== 'tube' || leaving.kind !== 'tube') refuse('boundary-unsupported');
            surface = tubeCutter(arriving.h, face);
        } else if (split.has(v)) {
            // Only the flat faces that follow the cap along a sliding edge.
            for (const e of [arriving, leaving]) {
                if (e.kind === 'slide') addPlane(planes, flat(e.h.twin!.face)!);
            }
        } else {
            for (const f of around(arriving.h)) {
                if (f === face || hosted.patches.has(f) || f === surfaceFace || f === surfaceFace2) continue;
                const p = flat(f);
                // Something that is not flat reaches this vertex without
                // sharing an edge of the cap: it cannot follow.
                if (!p) refuse('boundary-unsupported');
                addPlane(planes, p!);
            }
        }
        if (planes.length + (surface ? 1 : 0) + (surface2 ? 1 : 0) > 2) refuse('boundary-unsupported');
        // A plane tangent to the surface cannot place the vertex: the flat
        // face runs on smoothly from the wall, and at any distance the
        // offset wall would cross it or fall short of it, so the outline
        // must change (the sweep's to make).
        const n = railPairNormal(rails, arriving.uv[0], arriving.uv[1]);
        if (planes.some((p) => Math.abs(p.normal.dot(n)) > 1 - TOLERANCES.refitSeamClearance)) refuse('boundary-would-change');
        rigVertex.set(v, { vertex: v, uv: arriving.uv, planes, surface, surfaceFace, surface2, surfaceFace2, held: null });
        if (surface && planes.length === 0 && (arriving.kind === 'seam' || leaving.kind === 'seam')) seamEnds.add(v);
    }
    // One wall arriving and one leaving at most, per split vertex.
    const wallsAt = new Map<Vertex, number>();
    for (const row of occ) for (const e of row) {
        if (e.kind !== 'wall' && e.kind !== 'tube') continue;
        wallsAt.set(e.h.vertex, (wallsAt.get(e.h.vertex) ?? 0) + 1);
    }
    for (const n of wallsAt.values()) if (n > 1) refuse('boundary-unsupported');
    const selfLoops: Array<{ h: HalfEdge; forward: boolean }> = [];
    for (const row of occ) for (const e of row) {
        if (e.kind === 'wall' && e.h.curve.type === 'arc' && e.h.twin?.vertex === e.h.vertex) {
            selfLoops.push({ h: e.h, forward: selfLoopArcForward(e.h) });
        }
    }

    /** Each loop edge's destination vertex, before anything moves. */
    const destOf: Vertex[][] = occ.map((row) => row.map((e) => e.h.vertex));
    // A seam ending at a vertex that splits would need the cap's seam to
    // leave the base's: not built.
    // A curve shared with a curved neighbor ending at a vertex that
    // splits (a wall beside it) would need the pillar to run on that
    // neighbor: not built.
    for (const row of occ) for (let k = 0; k < row.length; k++) {
        if (row[k].kind !== 'track') continue;
        if (split.has(row[k].h.vertex) || split.has(row[(k - 1 + row.length) % row.length].h.vertex)) {
            refuse('boundary-unsupported');
        }
    }
    for (const row of occ) for (let k = 0; k < row.length; k++) {
        if (row[k].kind !== 'seam') continue;
        if (split.has(row[k].h.vertex) || split.has(row[(k - 1 + row.length) % row.length].h.vertex)) {
            refuse('boundary-unsupported');
        }
    }
    // Or above a free edge on a rail of a base whose offset is rows.
    const below = baseRows(rails);
    const rowOf = (h: HalfEdge): 0 | 1 | null => (h.twin?.face ? null : railRowOf(mesh, h, rails));
    // A wall is built above an arc or a line only; refused here, before
    // anything is built, so the mesh is untouched.
    for (const row of occ) for (const e of row) {
        if (e.kind === 'wall' && e.h.curve.type !== 'arc' && e.h.curve.type !== 'line' && !(below && rowOf(e.h) !== null)) refuse('boundary-unsupported');
    }

    // ── Topology: split vertices, pillars, walls ────────────────────
    const lift = new Map<Vertex, Vertex>();
    const pillar = new Map<Vertex, { up: HalfEdge; down: HalfEdge }>();
    for (const v of split) {
        const top = mesh.addVertex(v.position.clone());
        lift.set(v, top);
        const { h1, h2 } = mesh.createHalfEdgePair(v, top, LINE_CURVE);
        pillar.set(v, { up: h1, down: h2 });
        rigVertex.get(v)!.vertex = top;
    }
    const capVertex = (v: Vertex): Vertex => lift.get(v) ?? v;
    const capLoops: HalfEdge[][] = [];
    const walls: Array<{ h: HalfEdge; gt: HalfEdge; o: Vertex; t: Vertex; cutter: RailPairValue | null; face?: Face; row?: Omit<RigRow, 'wall'> }> = [];
    for (let li = 0; li < occ.length; li++) {
        const row = occ[li];
        const capRow: HalfEdge[] = [];
        for (let k = 0; k < row.length; k++) {
            const e = row[k];
            const o = destOf[li][(k - 1 + row.length) % row.length], t = destOf[li][k];
            if (e.kind === 'tube') {
                // The cap's fresh edge starts as the same curve; the rig
                // solves it again on the offset surface and the cutter.
                // The cutter is held extended, with its `t` read on the extension.
                const c = e.h.curve as SurfaceIntersectionCurve;
                const cutter = tubeCutter(e.h, face)!;
                const k = 1 - capIndexOf(c, rails);
                const fresh: SurfaceIntersectionCurve = {
                    type: 'surface-intersection',
                    surfaces: k === 1 ? [c.surfaces[0], cutter] : [cutter, c.surfaces[1]],
                    nodes: c.nodes.map((n) => {
                        const m = [n[0], n[1], n[2], n[3]] as [number, number, number, number];
                        m[2 * k + 1] = toCutterWide(m[2 * k + 1]);
                        return m;
                    }),
                    hold: [...c.hold],
                };
                const pair = mesh.createHalfEdgePair(capVertex(o), capVertex(t), fresh);
                capRow.push(pair.h1);
                walls.push({ h: e.h, gt: pair.h2, o, t, cutter });
                continue;
            }
            if (e.kind === 'wall') {
                // The old edge stays with its curved neighbor and bounds a
                // wall; the cap gets a fresh edge above it.
                const v = e.h.curve.type === 'arc' || e.h.curve.type === 'line' ? null : rowOf(e.h);
                const u0 = row[(k - 1 + row.length) % row.length].uv[0], u1 = e.uv[0];
                const rowCut = v === null ? null : sliceRowEdge(below![v], u0, u1);
                if (v !== null && !rowCut) { mesh.fromJSON(before); refuse('boundary-unsupported'); }
                const curve: EdgeCurve = rowCut ? { ...rowCut } : e.h.curve.type === 'arc' ? { ...(e.h.curve as ArcCurve),
                    center: (e.h.curve as ArcCurve).center.clone(), normal: (e.h.curve as ArcCurve).normal.clone(),
                    refAxis: (e.h.curve as ArcCurve).refAxis.clone() } : LINE_CURVE;
                const pair = mesh.createHalfEdgePair(capVertex(o), capVertex(t), curve);
                capRow.push(pair.h1);
                walls.push({ h: e.h, gt: pair.h2, o, t, cutter: null,
                    row: rowCut ? { edge: pair.h1, v: v!, u0, u1, below: rowCut } : undefined });
                continue;
            }
            // A seam or a sliding edge keeps its half-edge; where an end split, it now ends at the lifted vertex.
            if (lift.has(t)) e.h.vertex = lift.get(t)!;
            if (e.kind === 'slide' && lift.has(o)) e.h.twin!.vertex = lift.get(o)!;
            if (e.kind !== 'carried' && e.kind !== 'track' && e.h.curve.type !== 'arc' && e.h.curve.type !== 'line'
                && !(e.kind === 'slide' && e.h.curve.type === 'ellipse')) {
                mesh.fromJSON(before);
                refuse('boundary-unsupported');
            }
            capRow.push(e.h);
        }
        capLoops.push(capRow);
    }
    // ADR-109 phase 1: half-edges re-nexted below; ring entries written once the relinking is done.
    const ringTouched: HalfEdge[] = [];
    for (const capRow of capLoops) {
        for (let k = 0; k < capRow.length; k++) {
            const g = capRow[k], nx = capRow[(k + 1) % capRow.length];
            g.next = nx; nx.prev = g;
            ringTouched.push(g);
            g.face = face;
        }
    }
    face.outerLoop = capLoops[0][0];
    face.innerLoops = capLoops.slice(1).map((l) => l[0]);
    // Pillars: each half goes to the wall on its side, or into the flat
    // face whose sliding edge left the old vertex.
    const placedHalves = new Set<HalfEdge>();
    for (const w of walls) {
        const U = pillar.get(w.t)!.up, D = pillar.get(w.o)!.down;
        const wall: Face = newFace({ id: newEntityId(), outerLoop: w.h, innerLoops: [], surface: { kind: 'planar' } });
        const loop = [w.h, U, w.gt, D];
        for (let k = 0; k < 4; k++) {
            const x = loop[k], nx = loop[(k + 1) % 4];
            x.next = nx; nx.prev = x;
            ringTouched.push(x);
            x.face = wall;
        }
        if (w.cutter) {
            const c = w.h.curve as SurfaceIntersectionCurve;
            const k = 1 - capIndexOf(c, rails);
            const r = cutterWallRails(w.cutter, c.nodes.map((n) => [n[2 * k], toCutterWide(n[2 * k + 1])] as [number, number]));
            if (!r) {
                mesh.fromJSON(before);
                return refuse('boundary-unsupported');
            }
            wall.surface = { kind: 'trimmed-rail', rails: cloneRailPair(r), sourceKind: 'ruled' };
        } else if (w.row) {
            wall.surface = { kind: 'trimmed-rail', rails: { railA: { ...w.row.below }, railB: { ...w.row.below } }, sourceKind: 'ruled' };
            rig.rows.push({ ...w.row, wall });
        } else {
            wall.surface = makeQuadRuledSurface(loop);
        }
        w.face = wall;
        mesh.faces.set(wall.id, wall);
        placedHalves.add(U); placedHalves.add(D);
    }
    for (let li = 0; li < occ.length; li++) {
        const row = occ[li];
        for (let k = 0; k < row.length; k++) {
            const v = destOf[li][k];
            const p = pillar.get(v);
            if (!p) continue;
            const arriving = row[k], leaving = row[(k + 1) % row.length];
            // `up` (v → v'): the wall of the edge ARRIVING at v has it, or
            // it goes before the twin of the arriving sliding edge (which
            // now leaves from v'). `down` (v' → v): the wall of the edge
            // LEAVING v, or after the twin of the leaving sliding edge.
            if (arriving.kind === 'slide' && !placedHalves.has(p.up)) {
                const t1 = arriving.h.twin!;
                const prev = t1.prev!;
                prev.next = p.up; p.up.prev = prev; p.up.next = t1; t1.prev = p.up;
                ringTouched.push(prev, p.up);
                p.up.face = t1.face;
                if (t1.face) t1.face.surface = { kind: 'planar' };
                placedHalves.add(p.up);
            }
            if (leaving.kind === 'slide' && !placedHalves.has(p.down)) {
                const t2 = leaving.h.twin!;
                const next = t2.next!;
                t2.next = p.down; p.down.prev = t2; p.down.next = next; next.prev = p.down;
                ringTouched.push(t2, p.down);
                p.down.face = t2.face;
                if (t2.face) t2.face.surface = { kind: 'planar' };
                placedHalves.add(p.down);
            }
        }
    }
    writeRingFromThreading(ringTouched);
    for (const [v, p] of pillar) { // a split corner's half-edge may be a sliding edge that now leaves its lifted copy
        if (v.halfEdge?.twin?.vertex !== v) setOutgoing(v, p.up);
        if (!placedHalves.has(p.up) || !placedHalves.has(p.down)) {
            mesh.fromJSON(before);
            refuse('boundary-unsupported');
        }
    }

    // ── The rig, and the first move ─────────────────────────────────
    for (let li = 0; li < occ.length; li++) {
        const row = occ[li];
        const loopRig: RigLoop = { at: [], arcs: [], ellipses: [] };
        for (let k = 0; k < row.length; k++) {
            loopRig.at.push({ rig: rigVertex.get(destOf[li][k])!, u0: row[k].uv[0], v0: row[k].uv[1] });
        }
        for (let k = 0; k < row.length; k++) {
            const g = capLoops[li][k];
            if (g.curve.type === 'ellipse') {
                // ADR-106 Q4 — a plane section, sliding with its plane.
                const plane = flat(row[k].h.twin?.face);
                if (!plane) { mesh.fromJSON(before); return refuse('boundary-unsupported'); }
                const o = destOf[li][(k - 1 + row.length) % row.length], t = destOf[li][k];
                const p0 = pointOnEllipse(g.curve, 0);
                const fromOrigin = p0.distanceToSquared(o.position) <= p0.distanceToSquared(t.position);
                loopRig.ellipses.push({
                    curve: g.curve, edge: g, plane,
                    start: rigVertex.get(fromOrigin ? o : t)!, end: rigVertex.get(fromOrigin ? t : o)!,
                    closed: g.twin?.vertex === g.vertex,
                });
                continue;
            }
            if (g.curve.type !== 'arc') continue;
            const from = (k - 1 + row.length) % row.length;
            const closed = g.twin?.vertex === g.vertex;
            // Which way does the edge's curve run, against the cap's walk
            // (`u` from this edge's start to its end)?
            let flip: boolean;
            if (closed) {
                const natural = railSectionCurve(rails, row[from].uv[0], row[from].uv[0] + (row[from].uv[0] < 0.5 ? 1 : -1), row[from].uv[1], 10 * tol);
                const sign = natural && natural !== 'line' && natural.type === 'arc' ? Math.sign(natural.sweepAngle) : 1;
                flip = Math.sign(g.curve.sweepAngle) !== sign;
            } else {
                const start = destOf[li][from].position, end = destOf[li][k].position;
                const p0 = pointOnArc(g.curve, 0);
                flip = p0.distanceToSquared(end) < p0.distanceToSquared(start);
            }
            loopRig.arcs.push({ curve: g.curve, edge: g, from, to: k, closed, flip });
        }
        rig.loops.push(loopRig);
    }
    rig.vertices = [...new Set(rig.loops.flatMap((l) => l.at.map((a) => a.rig)))];
    for (let li = 0; li < occ.length; li++) {
        const row = occ[li];
        for (let k = 0; k < row.length; k++) {
            if (row[k].kind !== 'track') continue;
            const o = destOf[li][(k - 1 + row.length) % row.length], t = destOf[li][k];
            const track = rigTrack(row[k].h, rails, trackNeighbor(row[k].h, face)!,
                rigVertex.get(o)!, rigVertex.get(t)!, seamEnds.has(o), seamEnds.has(t));
            if (!track) {
                mesh.fromJSON(before);
                return refuse('boundary-unsupported');
            }
            rig.tracks.push(track);
            const nb = track.face;
            if (nb.surface.kind === 'trimmed-rail' && !rig.grown.some((g) => g.face === nb)) {
                rig.grown.push({ face: nb, base: nb.surface.rails });
            }
        }
    }
    // Where two curved neighbors meet the cap, the curve they share ends
    // at the moving point: it follows.
    for (const rv of rig.vertices) {
        if (!rv.surfaceFace2) continue;
        const v = rv.vertex;
        for (const h of mesh.halfEdges.values()) {
            if (h.vertex !== v || h.curve.type !== 'surface-intersection' || !h.twin) continue;
            const faces = [h.face, h.twin.face];
            if (!faces.includes(rv.surfaceFace) || !faces.includes(rv.surfaceFace2)) continue;
            const base = h.curve;
            if (rig.followers.some((f) => f.base === base)) continue;
            const p0 = railPairPoint(base.surfaces[0], base.nodes[0][0], base.nodes[0][1]);
            const atFirst = (x: Vertex): boolean =>
                p0.distanceToSquared(x.position) < railPairPoint(base.surfaces[0], base.nodes[base.nodes.length - 1][0], base.nodes[base.nodes.length - 1][1]).distanceToSquared(x.position);
            const origin = h.twin.vertex;
            const moving = (x: Vertex): RigVertex | null => rig.vertices.find((r) => r.vertex === x && r.surfaceFace2) ?? null;
            const [first, last] = atFirst(v) ? [moving(v), moving(origin)] : [moving(origin), moving(v)];
            rig.followers.push({
                h, first, last,
                base: { ...base, nodes: base.nodes.map((n) => [...n] as [number, number, number, number]), hold: [...base.hold] },
            });
        }
    }
    // ADR-106 — each fresh edge on a cutter is a track on that cutter, whose
    // ends keep the cutter's ruling (the pillars are those rulings).
    for (const w of walls) {
        if (!w.cutter) continue;
        const capHalf = w.gt.twin!;
        const track = rigTrack(capHalf, rails, w.face!, rigVertex.get(w.o)!, rigVertex.get(w.t)!, false, false, false);
        if (!track) {
            mesh.fromJSON(before);
            return refuse('boundary-unsupported');
        }
        for (const end of [track.from, track.to]) if (end.held) { end.held.by = 's'; end.held.strict = true; }
        rig.tracks.push(track);
        const c = w.h.curve as SurfaceIntersectionCurve;
        const k = 1 - capIndexOf(c, rails);
        // Base chart in the cap half-edge's direction (origin `o` to `t`).
        const st = c.nodes.map((n) => [n[2 * k], toCutterWide(n[2 * k + 1])] as [number, number]);
        const p0 = railPairPoint(c.surfaces[0], c.nodes[0][0], c.nodes[0][1]);
        if (p0.distanceToSquared(w.o.position) > p0.distanceToSquared(w.t.position)) st.reverse();
        rig.cutterWalls.push({ face: w.face!, cutter: w.cutter, base: st, track });
    }
    for (const h of mesh.halfEdges.values()) {
        const origin = h.twin?.vertex;
        if (origin && (!origin.halfEdge || !mesh.halfEdges.has(origin.halfEdge.id))) origin.halfEdge = h;
    }
    // Self-loop arcs: a base rail whose faces changed keeps walking the
    // way it did; a lifted rail walks the way its section runs.
    for (const s of selfLoops) {
        if (s.h.curve.type === 'arc' && selfLoopArcForward(s.h) !== s.forward) {
            setEdgeCurve(s.h, { ...s.h.curve, sweepAngle: -s.h.curve.sweepAngle });
        }
    }
    // A FRESH lifted rail (a self-loop above a wall) starts as a copy of
    // the base rail's curve; the kernel reads which of its halves walks it
    // forward off the faces beside it, which are new. Make the curve run
    // the way the cap's half is read.
    for (let li = 0; li < capLoops.length; li++) {
        for (const arc of rig.loops[li].arcs) {
            if (!arc.closed) continue;
            const g = capLoops[li][arc.to];
            if (!walls.some((w) => w.gt === g.twin)) continue;
            // Read forward, the curve must run with the walk; read backward, against it.
            arc.flip = !selfLoopArcForward(g);
        }
    }
    for (const [f, plane] of planeOf) if (plane) rig.neighbors.push({ face: f, normal: plane.normal.clone() });
    rigOf.set(face, rig);
    if (!applyRig(rig, distance)) {
        mesh.fromJSON(before);
        // The offset surface exists (checked above): a boundary that will
        // not place on it is an outline that would change shape (a plane
        // cut that no longer meets a rim where it did, ADR-106 Q4).
        refuse(rig.tracks.length > 0 || rig.loops.some((l) => l.ellipses.length > 0)
            ? 'boundary-would-change' : 'past-center');
    }
    if (opts.check !== false && !rigIsSound(mesh, face)) {
        mesh.fromJSON(before);
        refuse('boundary-would-change');
    }
    if (opts.check !== false) straightenPillarSpikes(mesh, [...pillar.values()].flatMap((p) => [p.up, p.down]), tol); // a flat outline run out along a pillar and back (PillarSpike.ts)
    for (const v of rigVertex.values()) mesh.spatialIndex.update({ id: v.vertex.id, position: v.vertex.position, type: 'vertex' });
    if (out) out.topFace = face;
    const order: Vertex[] = [];
    const seen = new Set<Vertex>();
    for (const capRow of capLoops) for (const g of capRow) {
        if (!seen.has(g.vertex)) { seen.add(g.vertex); order.push(g.vertex); }
    }
    return order;
}

/**
 * After a move: is the cap still a valid region of its surface (rule 21
 * on it alone), does every flat face that followed it still face the way
 * it did (a sliding edge past its far edge turns a neighbor over), and do
 * the loops it bounds in them stay inside (a boss past its plate's side)?
 */
function rigIsSound(mesh: HalfEdgeMesh, cap: Face): boolean {
    const rig = rigOf.get(cap);
    if (!rig) return false;
    if (validateTrimmedRailFaces(mesh, cap).length > 0 || !lineWallsStayFlat(mesh, cap)) return false;
    if (rig.hosted.loops.length > 0 && !hostedStayClear(mesh, cap, rig)) return false;
    // ADR-106 Phase 5 — each curved neighbor and shared curve still valid (rule 37).
    for (const tr of rig.tracks) if (validateTrimmedRailFaces(mesh, tr.face).length > 0) return false;
    if (rig.tracks.length > 0 && checkSurfaceIntersectionEdges(mesh).length > 0) return false;
    for (const nb of rig.neighbors) {
        if (!mesh.faces.has(nb.face.id)) continue;
        const now = flatPlane(mesh, nb.face);
        if (!now || now.normal.dot(nb.normal) < 0.5 || !capLoopsStayInNeighbor(mesh, cap, nb.face, now.normal) || !outerLoopStaysSimple(mesh, nb.face, now.normal)) return false;
    }
    return true;
}

/**
 * ADR-026 §G slice 3 — after a move, is every carried patch still wholly
 * inside the cap's outline and clear of every other loop? (Rule 21 places
 * an inner loop by one point; a decal keeps its radius while the wall under
 * it shrinks, so its ring can come to cross the outline or a neighbor.)
 */
function hostedStayClear(mesh: HalfEdgeMesh, cap: Face, rig: Rig): boolean {
    let placed: Placed;
    try {
        placed = place(mesh, cap);
    } catch {
        return false;
    }
    const dense = placed.loops.map((loop) => {
        const pts: Vector3[] = [];
        for (const h of loop) {
            const s = tessellateHalfEdge(h, deviationOf(h), mesh);
            for (let i = 0; i + 1 < s.length; i++) pts.push(s[i]);
        }
        return loopUV(placed.rails, pts);
    });
    const closed = railPairIsClosed(placed.rails, TOLERANCES.railSurfaceIncidenceRel * placed.scale);
    const inside = (u: number, v: number, ring: UvPoint[]): boolean =>
        uvInRing(u, v, ring) || (closed && (uvInRing(u + 1, v, ring) || uvInRing(u - 1, v, ring)));
    for (const li of rig.hosted.loops) {
        if (li === 0) return false;
        for (const [u, v] of dense[li]) {
            if (!inside(u, v, dense[0])) return false;
            for (let k = 1; k < dense.length; k++) if (k !== li && inside(u, v, dense[k])) return false;
        }
        // … and nothing of another loop has come inside it.
        for (let k = 0; k < dense.length; k++) {
            if (k === li) continue;
            for (const [u, v] of dense[k]) if (inside(u, v, dense[li])) return false;
        }
    }
    return true;
}

/**
 * Move a cap {@link offsetTrimmedRailFace} raised to `distance` from its
 * base (the tool's live drag): vertices, rails and section arcs follow in
 * place; topology is untouched. `false` when the offset surface does not
 * exist at that distance (the cap stays where it was) or `cap` was not
 * raised by this module in this session.
 * @internal
 */
function setTrimmedRailOffset(cap: Face, distance: number): boolean {
    const rig = rigOf.get(cap);
    return !!rig && applyRig(rig, distance);
}

/** The Offset surface of the `trimmed-rail` implementation.
 * @internal */
export interface TrimmedRailOffsetImpl {
    /** Does the face's surface, offset by `distance`, fold or collapse
     * (the focal distance), or is it not offsettable at all? */
    pastFocal(face: Face, distance: number): boolean;
    plan: typeof planOffset;
    offset: typeof offsetTrimmedRailFace;
    setOffset: typeof setTrimmedRailOffset;
    dragLimits: typeof dragLimits;
    frontNormal: typeof frontNormal;
}

/** @internal */
export const TRIMMED_RAIL_OFFSET_IMPL: TrimmedRailOffsetImpl = {
    pastFocal(face, distance) {
        if (face.surface.kind !== 'trimmed-rail') return true;
        const rails = face.surface.rails;
        return !offsetRailPair(rails, distance, TOLERANCES.railSurfaceIncidenceRel * railPairScale(rails));
    },
    plan: planOffset,
    offset: offsetTrimmedRailFace,
    setOffset: setTrimmedRailOffset,
    dragLimits,
    frontNormal,
};
