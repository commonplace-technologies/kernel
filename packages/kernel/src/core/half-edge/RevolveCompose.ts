/**
 * Revolve, composed (ADR-028 R1/R2/R4, ADR-108 Layer 4):
 * one kernel that takes a profile (a closed face or an open wire chain),
 * an axis and a sweep, and builds the revolve exactly as the Revolve tool
 * always has: the faceted sweep (`revolveProfileFaceted` /
 * `revolveOpenProfile`) with its walls made exact surfaces of revolution
 * (`exactRevolutionWalls`), a face with an edge on the axis as the open
 * chain ending in two poles, and a profile the axis crosses cut there and
 * each piece revolved on its own as a pole chain, exact (`revolveAcrossAxis`,
 * slice 7). Owner
 * rule R1: the composition lives here, so the tool and the headless verb
 * get the same exact walls.
 *
 * {@link planRevolve} reads the operands and refuses typed, touching
 * nothing; {@link applyRevolve} builds (call it inside a command that
 * rolls back: the kernels throw on a degenerate piece); {@link revolve}
 * is the two together.
 * @internal
 */
import { say, sentences } from '../messages/say';
import { sentencesAtLoad } from '../messages/sayAtLoad';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { writeRingFromThreading } from './VertexRing';
import { retargetEnd, setOutgoing } from './LinkSplice';
import { isDegenerateAxis, revolveOpenProfile, revolveProfileFaceted } from './Revolve';
import { recordRevolve } from './RecordRevolution';
import { faceHasSharedEdge } from './RadialRingCore';
import { detachSharedProfile, joinNeighborsToSolid, sharedProfileIsSheetPiece } from './RevolveSharedProfile';
import {
    exactRevolutionWalls,
    facePoleChainPlan,
    profileTouchesAxis,
    REVOLVE_EXACT_ARC_TURN,
    REVOLVE_FACETED_ARC_TURN,
    revolveCurveRefusal,
    revolveMeridianIsSimple,
    revolveStations,
    splitFaceProfile,
} from './RevolveExact';
import {
    isCubicProfileCurve,
    isProfileCurve,
    pointOnProfileCurve,
    splitProfileSegments,
    type ProfileCurve,
    type ProfileSegment,
} from './RevolvePatch';
import { LINE_CURVE, type EdgeCurve } from './EdgeCurve';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import {
    planRevolveAcrossAxis,
    profileCurveCrossesAxis,
    revolveAcrossAxis,
    wireMeetsAxis,
    type RevolveAcrossAxisPlan,
    type RevolveAcrossAxisRefusal,
} from './RevolveAcrossAxis';
import {
    axisPassesThroughProfile,
    curvedProfileAxisRefusalOf,
    type AxisEnds,
    type CurvedProfileAxisRefusalReason,
    type RevolveProfile,
} from './RevolveOperands';
import { MIN_REVOLVE_DEGREES } from '../math/tolerances/halfEdge';

/**
 * The segments of a profile chain (`closed`: the last runs back to the
 * first point).
 * @internal
 */
export function profileSegmentsOf(points: readonly Vector3[], curves: readonly (ProfileCurve | null)[], closed: boolean): ProfileSegment[] {
    const n = points.length;
    const out: ProfileSegment[] = [];
    for (let k = 0; k < (closed ? n : n - 1); k++) out.push({ a: points[k], b: points[(k + 1) % n], curve: curves[k] ?? null });
    return out;
}

/**
 * ADR-028 R2 / R4 — revolve the open chain `profileVerts` (the vertices in
 * walk order; `conics[k]` the curve of the edge from vertex `k` to the
 * next, `null` straight) round `axis` through `sweepRadians`, in (0, 2π],
 * as the Revolve tool's open-profile commit does: the source wire
 * `consumeEdgeIds` is deleted first (the kernel builds the surface on the
 * profile vertices), arcs and ellipses are cut into quarter-turn pieces,
 * the walls are made exact, and the solid is recorded to follow its
 * profile (ADR-091 band 4). `segments` is the faceted station count, used
 * while the cone-tip implementation has not loaded. Call inside a
 * `SnapshotCommand`. `simple`: the meridian provably cannot cross itself.
 *
 * @throws the kernel's reason when it refuses.
 * @internal
 */
export function revolveOpenChain(
    mesh: HalfEdgeMesh,
    profileVerts: readonly Vertex[],
    conics: readonly (ProfileCurve | null)[],
    axis: { origin: Vector3; direction: Vector3 },
    segments: number,
    sweepRadians: number,
    consumeEdgeIds: readonly string[] = [],
): { sideFaces: Face[]; simple: boolean } {
    const curved = conics.some((c) => c !== null);
    // Consume the source profile wire FIRST: the kernel rebuilds the
    // surface on the profile vertices, so leftover wire edges would
    // orphan inside the solid.
    if (consumeEdgeIds.length > 0) mesh.deleteEntities(new Set(consumeEdgeIds));
    // ADR-028 R4: the walls are exact, a quarter-turn per station, poles
    // too (slice 2: a cone tip). A cone tip is a `trimmed-rail`, whose
    // implementation loads lazily; until it has, a profile with a pole
    // keeps the fine faceted count.
    const loaded = !!trimmedRailImplOrNull();
    // Slice 3: an arc or ellipse (slice 4: a cubic Bézier, by its control
    // polygon's turn) is cut into quarter-turn pieces, each a patch at
    // every station (the chunk again); until it loads, into fine chords.
    const split = splitProfileSegments(
        profileVerts.map((v) => v.position), conics, false,
        loaded ? REVOLVE_EXACT_ARC_TURN : REVOLVE_FACETED_ARC_TURN,
    );
    const verts = split.source.map((k, i) => (k >= 0 ? profileVerts[k] : mesh.addVertex(split.points[i].clone())));
    const profile = verts.map((v) => v.position.clone());
    const stations = profileTouchesAxis(profile, axis) && !loaded
        ? segments : revolveStations(sweepRadians);
    const { sideFaces } = revolveOpenProfile(
        mesh,
        verts,
        { origin: axis.origin.clone(), direction: axis.direction.clone() },
        stations,
        sweepRadians,
    );
    exactRevolutionWalls(
        mesh, sideFaces, axis, sweepRadians / stations,
        curved && loaded ? profileSegmentsOf(profile, split.curves, false) : undefined,
    );
    // ADR-091 band 4: the solid follows its profile.
    recordRevolve(mesh, profile, axis, stations, sweepRadians);
    const simple = revolveMeridianIsSimple(profile, axis, false, curved && loaded ? split.curves : undefined);
    return { sideFaces, simple };
}

/**
 * ADR-108 Layer 4 — what to change when a revolve crosses itself (two
 * points of the profile lie at the same height and distance from the
 * axis, so they sweep the same circle).
 * @internal
 */
export const REVOLVE_SELF_CROSSING_HINT = sentencesAtLoad(say('self-crossing.hint#revolve'));

/**
 * A revolve's axis: a point on it and its direction (need not be unit
 * length). The sweep turns right-handed about `direction`.
 * @internal
 */
export interface RevolveAxis {
    origin: Vector3;
    direction: Vector3;
}

/**
 * A revolve's sweep: the angle, and the faceted station count the
 * kernels use where a wall stays faceted (a corner on the axis while the
 * cone-tip implementation loads).
 * @internal
 */
export interface RevolveSweep {
    /** In (0, 2π]; exactly 2π is a full turn (the seam is welded). */
    radians: number;
    /** At least 3. */
    segments: number;
}

/** Faceted stations for a full turn; a partial sweep gets its share. */
const DEFAULT_FULL_SEGMENTS = 24;
/** The largest sweep, in degrees: a full turn (the kernel refuses more). */
const MAX_DEGREES = 360;

/**
 * The sweep the Revolve tool commits for `degrees`: clamped into
 * `[0.001°, 360°]`, a full turn mapped to exactly 2π (so the kernel takes
 * the weld path whatever the float drift), and a faceted station count
 * of 24 per turn, never fewer than 3.
 * @internal
 */
export function revolveSweepOfDegrees(degrees: number): RevolveSweep {
    const clamped = Math.min(Math.max(degrees, MIN_REVOLVE_DEGREES), MAX_DEGREES);
    const radians = clamped >= MAX_DEGREES ? 2 * Math.PI : (clamped * Math.PI) / 180;
    const segments = Math.max(3, Math.round((clamped / 360) * DEFAULT_FULL_SEGMENTS));
    return { radians, segments };
}

/**
 * Why a revolve was refused before anything ran: a zero-length axis; an
 * axis across the profile that cannot be built (`RevolveAcrossAxis`'s
 * reasons); a curved profile edge that is not an arc, ellipse or cubic
 * Bézier (`curve-not-revolvable`); a curved profile the axis crosses or
 * meets mid-arc; a Bézier face profile while its evaluator loads.
 * @internal
 */
export type RevolveRefusalReason =
    | 'degenerate-axis'
    | RevolveAcrossAxisRefusal
    | 'curve-not-revolvable'
    | CurvedProfileAxisRefusalReason
    | 'corner-touches-axis'
    | 'curve-evaluator-loading';

/**
 * A typed refusal, with the sentence the tool shows.
 * @internal
 */
export interface RevolveRefusal {
    ok: false;
    reason: RevolveRefusalReason;
    message: string;
}

/**
 * {@link revolve}'s throw for a refusal (`reason` is read by the verb
 * runner as the error's code).
 * @internal
 */
export class RevolveRefusalError extends Error {
    readonly reason: RevolveRefusalReason;
    constructor(refusal: RevolveRefusal) {
        super(refusal.message);
        this.name = 'RevolveRefusalError';
        this.reason = refusal.reason;
    }
}

/**
 * A revolve read off its operands, ready to build. Holds live mesh
 * objects: apply it to the mesh it was planned on, before anything else
 * edits it.
 * @internal
 */
export interface RevolvePlan {
    profile: RevolveProfile;
    axis: RevolveAxis;
    /** The pieces, when the axis crosses the profile. */
    across: RevolveAcrossAxisPlan | null;
    /** A face profile: whether its outline carries a curve. */
    curved: boolean;
    /** A wire profile: the curve of the edge from vertex `k` to the next, `null` straight. */
    conics: (ProfileCurve | null)[];
    /**
     * A face profile that is a piece of an open sheet: detached from the
     * sheet before it is built, the sheet joined to the solid after
     * (`RevolveSharedProfile.ts`).
     */
    detach?: boolean;
    /** The axis as the tool holds it (`PlanRevolveOptions.axisEnds`), for a plan made again. */
    axisEnds?: AxisEnds;
}

/**
 * The outcome of {@link planRevolve}.
 * @internal
 */
export type RevolvePlanResult = { ok: true; plan: RevolvePlan } | RevolveRefusal;

/**
 * What {@link planRevolve} may also be told.
 * @internal
 */
export interface PlanRevolveOptions {
    /**
     * The axis as the edge the tool holds (unsigned, `twin.vertex` →
     * `vertex`), for the test whether it passes through a face profile.
     * Default: `origin` → `origin + direction`.
     */
    axisEnds?: AxisEnds;
}

const refused = (reason: RevolveRefusalReason, message: string): RevolveRefusal => ({ ok: false, reason, message });

/**
 * The sentence for a face profile with a corner alone on its axis.
 * @internal
 */
export const CORNER_TOUCHES_AXIS_MESSAGE =
    'Revolve: a corner of the profile touches the axis on its own, so the solid would touch itself at a single point there. '
    + 'Move the axis off the profile, or onto one of its straight edges.';

/**
 * How many separate stretches of the axis a face profile's outline
 * (`points[k]` the corner `curves[k]` leaves) lies along: runs of corners
 * on the axis joined by straight edges along it (a corner alone on the
 * axis counts as one).
 */
function faceAxisStretches(
    points: readonly Vector3[],
    curves: readonly EdgeCurve[],
    axis: RevolveAxis,
): number {
    const n = points.length;
    const on = points.map((q) => profileTouchesAxis([q], axis));
    if (on.every((x) => x)) return 1;
    let runs = 0;
    // A run starts at a corner on the axis not reached along it from the corner before.
    for (let k = 0; k < n; k++) if (on[k] && !(on[(k + n - 1) % n] && curves[(k + n - 1) % n].type === 'line')) runs++;
    return runs;
}

/**
 * Whether a face profile's outline (`points[k]` the corner `curves[k]`
 * leaves) has a corner on the axis whose two edges both leave it: neither
 * is a straight edge to another corner on the axis.
 */
function faceCornerTouchesAxis(
    points: readonly Vector3[],
    curves: readonly EdgeCurve[],
    axis: RevolveAxis,
): boolean {
    const n = points.length;
    const on = points.map((q) => profileTouchesAxis([q], axis));
    const alongAxis = (k: number) => on[k] && on[(k + 1) % n] && curves[k].type === 'line';
    return on.some((x, k) => x && !alongAxis(k) && !alongAxis((k + n - 1) % n));
}

/**
 * The sentence for a face profile that shares an edge with another face
 * where it cannot be detached: a piece of a closed shell, or an edge
 * another solid also uses (a piece of an open sheet is revolved,
 * `RevolveSharedProfile.ts`).
 * @internal
 */
export const PROFILE_SHARES_EDGES_MESSAGE = sentencesAtLoad(say('profile-shares-edges#solid'));

/**
 * Read a revolve of `profile` about `axis` and refuse it, typed, before
 * anything runs. Nothing is changed. The checks, in order: a zero-length
 * axis; an axis across the profile that `planRevolveAcrossAxis` cannot
 * build; a curve the revolve cannot sweep exactly, or a curved profile
 * the axis crosses or meets mid-arc; a face with a Bézier edge while the
 * curve evaluator is still loading.
 * @internal
 */
export function planRevolve(
    mesh: HalfEdgeMesh,
    profile: RevolveProfile,
    axis: RevolveAxis,
    options: PlanRevolveOptions = {},
): RevolvePlanResult {
    if (isDegenerateAxis(axis)) {
        return refused('degenerate-axis', sentences(say('degenerate-axis')));
    }
    const ends: AxisEnds = options.axisEnds ?? {
        vertex: { position: axis.origin.clone().add(axis.direction) },
        twin: { vertex: { position: axis.origin } },
    };
    // ADR-028 R4 slices 3 and 4 — arcs, ellipses and cubic Béziers revolve
    // exact; anything else curved is refused.
    let points: Vector3[];
    let curves: EdgeCurve[];
    let detach = false;
    if (profile.kind === 'face') {
        const loop = mesh.getFaceHalfEdges(profile.face, 'outer');
        // The sweep takes its profile as a loose sheet: it leaves the
        // profile's outline behind as the start cap's, or welds it to the
        // end ring at a full turn. A profile that shares an edge with
        // another face (drawn across a solid's face, or split out of a
        // larger sheet) has no free outline for either (verb fuzz
        // 2026-11-27: a second revolve's profile drawn across the first's
        // start cap threw part-way). An edge another solid's faces also
        // use (a radial ring) is shared the same way: the sweep would
        // leave it a fourth use the walls are not radially ordered with.
        // A piece of an open sheet is revolved detached from the sheet,
        // which is joined to the solid again afterwards
        // (`RevolveSharedProfile.ts`).
        if (loop.some((h) => h.twin?.face)) {
            if (!sharedProfileIsSheetPiece(mesh, profile.face)) return refused('profile-shares-edges', PROFILE_SHARES_EDGES_MESSAGE);
            detach = true;
        } else if (faceHasSharedEdge(profile.face)) {
            return refused('profile-shares-edges', PROFILE_SHARES_EDGES_MESSAGE);
        }
        points = loop.map((h) => h.twin?.vertex.position ?? h.vertex.position);
        curves = loop.map((h) => h.curve);
    } else {
        const verts = profile.chain.vertices;
        points = verts.map((v) => v.position);
        curves = [];
        for (let k = 0; k + 1 < verts.length; k++) {
            curves.push(mesh.findHalfEdge(verts[k], verts[k + 1])?.curve ?? LINE_CURVE);
        }
    }
    const conics = curves.map((c) => (isProfileCurve(c) ? c : null));
    const notRevolvable = revolveCurveRefusal(curves);
    if (notRevolvable) return refused('curve-not-revolvable', notRevolvable);
    // ADR-108 Layer 4 — an axis through the profile is built as the union
    // of what each side sweeps (`RevolveAcrossAxis.ts`); slice 7, a curve
    // the axis passes through is cut there too (a disc centered on its axis).
    // A face meeting its axis along two stretches or more (a U whose prongs
    // end on it) is built the same way: one piece for each run of its outline
    // between them, combined by how they nest.
    const crosses = profile.kind === 'face'
        ? axisPassesThroughProfile(mesh, profile, ends) || profileCurveCrossesAxis(points, conics, axis)
            || (faceAxisStretches(points, curves, axis) > 1 && !faceCornerTouchesAxis(points, curves, axis))
        : wireMeetsAxis(points, axis, conics);
    let across: RevolveAcrossAxisPlan | null = null;
    if (crosses) {
        const result = planRevolveAcrossAxis(
            mesh,
            profile.kind === 'face'
                ? { kind: 'face', face: profile.face }
                : { kind: 'wire', vertices: profile.chain.vertices, edgeIds: profile.chain.edgeIds },
            axis,
            { detached: detach },
        );
        if (result.kind === 'refused') return refused(result.reason, result.message);
        across = result.plan;
    }
    // A curve the axis meets between its ends without crossing (touching
    // it) would sweep through itself: refused, on each side's pieces when
    // the axis crosses the profile.
    const atAxis = across
        ? across.chains.map((c, i) => curvedProfileAxisRefusalOf(c, across!.curves?.[i] ?? [], axis)).find((r) => r) ?? null
        : curvedProfileAxisRefusalOf(points, conics, axis);
    if (atAxis) return refused(atAxis.reason, atAxis.message);
    // A face corner on the axis with neither edge at it along the axis
    // sweeps to a point the solid touches itself at (a circle tangent to
    // its axis, a horn torus): refused, as an open profile's interior
    // vertex on the axis is (`revolveOpenProfile`). Built, each station
    // left its own copy of the corner on the axis, joined by edges of no
    // length, which a Boolean welds to the pinch and refuses (weekly fuzz
    // 2026-11-28: three `cannot-build` pushes).
    if (profile.kind === 'face' && !across && faceCornerTouchesAxis(points, curves, axis)) {
        return refused('corner-touches-axis', CORNER_TOUCHES_AXIS_MESSAGE);
    }
    // A Bézier is cut on the face, which needs the lazy curve evaluator.
    if (profile.kind === 'face' && curves.some((c) => isCubicProfileCurve(c)) && !trimmedRailImplOrNull()) {
        return refused(
            'curve-evaluator-loading',
            sentences(say('curve-evaluator-loading')),
        );
    }
    return {
        ok: true,
        plan: {
            profile,
            axis,
            across,
            curved: profile.kind === 'face' && conics.some((c) => c !== null),
            conics: profile.kind === 'wire' ? conics : [],
            detach,
            ...(options.axisEnds ? { axisEnds: options.axisEnds } : {}),
        },
    };
}

/**
 * What {@link applyRevolve} built.
 * @internal
 */
export interface RevolveApplied {
    /**
     * The profile's meridian provably cannot cross itself
     * (`revolveMeridianIsSimple`), so the self-crossing check after the
     * commit can be skipped (ADR-108 D8).
     */
    simple: boolean;
    /**
     * A profile across its axis: the faces of each piece's closed shell,
     * in the plan's order (`RevolveAcrossAxisPlan.chains`).
     */
    pieces?: readonly (readonly Face[])[];
}

/**
 * Whether profile piece `b` is piece `a` turned a half-turn about the
 * axis (its mirror image across the axis in their plane): a full turn of
 * either sweeps the same surface. Read on the pieces' corners and curve
 * samples, walked either way.
 */
function mirroredPieces(
    a: { points: Vector3[]; curves: (ProfileCurve | null)[] },
    b: { points: Vector3[]; curves: (ProfileCurve | null)[] },
    axis: RevolveAxis,
    tol: number,
): boolean {
    const samples = (p: { points: Vector3[]; curves: (ProfileCurve | null)[] }): Vector3[] => {
        const out: Vector3[] = [];
        p.points.forEach((pt, k) => {
            out.push(pt);
            const c = p.curves[k];
            if (!c || k + 1 >= p.points.length) return;
            const forward = pointOnProfileCurve(c, 0).distanceToSquared(pt) <= pointOnProfileCurve(c, 1).distanceToSquared(pt);
            for (let q = 1; q < 4; q++) out.push(pointOnProfileCurve(c, forward ? q / 4 : 1 - q / 4));
        });
        return out;
    };
    const sa = samples(a);
    const dir = axis.direction.clone().normalize();
    const sb = samples(b).map((p) => {
        const w = p.clone().sub(axis.origin);
        const along = dir.clone().multiplyScalar(w.dot(dir));
        return axis.origin.clone().add(along).sub(w.sub(along));
    });
    if (sa.length !== sb.length) return false;
    const same = (xs: Vector3[]) => xs.every((p, i) => p.distanceTo(sa[i]) <= tol);
    return same(sb) || same([...sb].reverse());
}

/**
 * ADR-108 Layer 4, ADR-028 R4 slice 7 — revolve a profile its axis
 * crosses: each side is an open chain ending on the axis (a pole), built
 * as the pole chain of a face with an edge on the axis is, its walls
 * exact (a quarter-turn per station; arcs, ellipses and cubic Béziers cut
 * to quarter-turn pieces and swept as patches). Until the cone-tip chunk
 * has loaded, the sides are faceted at the fine count and their curves
 * cut into fine chords. On a full turn, a side that is the other turned a
 * half-turn (a profile symmetric about its axis: a disc centered on it, a
 * rectangle straddling it evenly) sweeps the same surface and is built
 * once. A face's sides are closed solids, each a simple meridian, so the
 * revolve cannot cross itself; a wire's open pieces may cross each other
 * and are left to the self-crossing pass. Not recorded for band 4.
 */
function applyAcrossAxis(mesh: HalfEdgeMesh, across: RevolveAcrossAxisPlan, axis: RevolveAxis, sweep: RevolveSweep): RevolveApplied {
    const { radians: sweepRadians, segments } = sweep;
    const exact = !!trimmedRailImplOrNull();
    const turn = exact ? REVOLVE_EXACT_ARC_TURN : REVOLVE_FACETED_ARC_TURN;
    // A piece needs a corner off the axis to sweep: a curve that runs from
    // the axis back to it (the small side of a disc the axis cuts near its
    // edge) is cut in half until it has one.
    const d = axis.direction.clone().normalize();
    const onAxis = (p: Vector3) => { const w = p.clone().sub(axis.origin); return w.addScaledVector(d, -w.dot(d)).length() <= across.tol; };
    let pieces = across.chains.map((c, i) => {
        let cut = turn;
        let piece = splitProfileSegments(c, across.curves?.[i] ?? [], false, cut);
        while (piece.points.length < 3 && piece.points.every(onAxis) && cut > turn / 64) {
            cut /= 2;
            piece = splitProfileSegments(c, across.curves?.[i] ?? [], false, cut);
        }
        return piece;
    });
    if (sweepRadians >= 2 * Math.PI && pieces.length === 2 && mirroredPieces(pieces[0], pieces[1], axis, across.tol)) {
        pieces = [pieces[0]];
    }
    const stations = exact ? revolveStations(sweepRadians) : segments;
    const { pieceFaces } = revolveAcrossAxis(
        mesh, { ...across, chains: pieces.map((p) => p.points), curves: undefined }, axis, stations, sweepRadians,
    );
    if (exact) {
        pieceFaces.forEach((faces, i) => {
            exactRevolutionWalls(mesh, faces, axis, sweepRadians / stations, profileSegmentsOf(pieces[i].points, pieces[i].curves, false));
        });
    }
    return {
        simple: across.kind === 'face'
            && pieces.every((p) => revolveMeridianIsSimple(p.points, axis, false, p.curves)),
        pieces: pieceFaces,
    };
}

/**
 * Build a planned revolve through `sweep`. Throws the kernel's reason on a
 * degenerate piece: call it inside a command that rolls back.
 *
 * A face profile: across its axis, the pieces ({@link applyAcrossAxis}); with an edge on
 * the axis (the cone gesture) and the cone-tip implementation loaded, the
 * open chain the rest of its outline is, ending in two poles, exact (arcs,
 * ellipses and Béziers as patches); otherwise the faceted sweep at a
 * quarter turn per station, its walls made exact (a corner on the axis
 * keeps the fine faceted count). A wire profile: across its axis, the
 * pieces, the wire consumed; otherwise {@link revolveOpenChain},
 * consuming the wire. The solid is recorded to follow its profile
 * (ADR-091 band 4) except across the axis.
 * @internal
 */
export function applyRevolve(mesh: HalfEdgeMesh, plan: RevolvePlan, sweep: RevolveSweep): RevolveApplied {
    if (plan.detach && plan.profile.kind === 'face') return applyDetached(mesh, plan, plan.profile.face, sweep);
    const { profile, axis, across } = plan;
    const { radians: sweepRadians, segments } = sweep;
    if (profile.kind === 'wire') {
        if (across) return applyAcrossAxis(mesh, across, axis, sweep);
        const { simple } = revolveOpenChain(
            mesh, profile.chain.vertices, plan.conics, axis, segments, sweepRadians, profile.chain.edgeIds,
        );
        return { simple };
    }
    const face = profile.face;
    // ADR-028 R4 slice 2 — a face with an edge on the axis (the cone
    // gesture) is the open chain the rest of its outline is, ending in two
    // poles: exact, once the cone tip's lazy implementation has loaded.
    // Slice 3: its arcs and ellipses sweep patches (a half disc on its
    // diameter is a sphere), from the same chunk; slice 4 its cubic
    // Béziers too.
    const exactCurves = !!trimmedRailImplOrNull();
    const pole = across || !exactCurves ? null : facePoleChainPlan(mesh, face, axis);
    if (across) return applyAcrossAxis(mesh, across, axis, sweep);
    if (pole) {
        const { curves: poleCurves, ...polePlan } = pole;
        const split = splitProfileSegments(pole.chains[0], poleCurves, false, REVOLVE_EXACT_ARC_TURN);
        const stations = revolveStations(sweepRadians);
        const { faces } = revolveAcrossAxis(mesh, { ...polePlan, chains: [split.points] }, axis, stations, sweepRadians);
        exactRevolutionWalls(mesh, faces, axis, sweepRadians / stations, profileSegmentsOf(split.points, split.curves, false));
        recordRevolve(mesh, split.points, axis, stations, sweepRadians);
        return { simple: revolveMeridianIsSimple(split.points, axis, false, split.curves) };
    }
    if (mesh.getFaceHalfEdges(face, 'outer').every((h) => !h.twin?.face)) splitRepeatedCorners(mesh, face);
    const touches = profileTouchesAxis(mesh.getFaceVertices(face).map((v) => v.position), axis);
    // Slice 3: arcs and ellipses (slice 4: cubic Béziers) are cut to
    // quarter-turn pieces and come back as patches; where that is not
    // available (the chunk is loading, or a corner is on the axis) they
    // are cut into fine chords instead.
    const exact = plan.curved && exactCurves && !touches;
    const segs = plan.curved
        ? splitFaceProfile(mesh, face, exact ? REVOLVE_EXACT_ARC_TURN : REVOLVE_FACETED_ARC_TURN)
        : null;
    const points = mesh.getFaceVertices(face).map((v) => v.position.clone());
    // ADR-028 R4: the walls are exact surfaces of revolution, so a
    // quarter-turn per station is enough; a corner on the axis the chain
    // above does not take stays faceted at the fine count.
    const stations = touches ? segments : revolveStations(sweepRadians);
    const { sideFaces } = revolveProfileFaceted(mesh, face, axis, stations, sweepRadians);
    exactRevolutionWalls(mesh, sideFaces, axis, sweepRadians / stations, exact ? segs ?? undefined : undefined);
    // ADR-091 band 4: the solid follows its profile.
    recordRevolve(mesh, points, axis, stations, sweepRadians);
    return {
        simple: exact && segs
            ? revolveMeridianIsSimple(segs.map((g) => g.a), axis, true, segs.map((g) => g.curve))
            : revolveMeridianIsSimple(points, axis, true),
    };
}

/**
 * A loose profile whose outline passes through one corner twice (a hole
 * touching the outline there, threaded into one loop): each later visit
 * gets its own vertex at the same point, so every station copies the
 * corner once per visit. The solid then touches itself along the circle
 * the corner sweeps, its two edges kept apart, as solids that only touch
 * are. Before, the stations shared the one corner and the revolve threw
 * (fuzz hunt bucket 5ec1b3e312, run 112).
 */
function splitRepeatedCorners(mesh: HalfEdgeMesh, face: Face): void {
    const firstOut = new Map<Vertex, HalfEdge>();
    const touched: HalfEdge[] = [];
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        const v = h.vertex, out = h.next!;
        const first = firstOut.get(v);
        if (!first) { firstOut.set(v, out); continue; }
        const corner = mesh.addVertex(v.position.clone());
        retargetEnd(h, corner);
        if (out.twin) retargetEnd(out.twin, corner);
        setOutgoing(corner, out);
        if (v.halfEdge === out) setOutgoing(v, first);
        touched.push(h, out);
    }
    if (touched.length > 0) writeRingFromThreading(touched);
}

/**
 * {@link applyRevolve} for a profile that is a piece of an open sheet:
 * detach it, plan and build it as a loose face, and join the sheet's
 * pieces beside it to the solid along the edges they shared.
 */
function applyDetached(mesh: HalfEdgeMesh, plan: RevolvePlan, face: Face, sweep: RevolveSweep): RevolveApplied {
    const detached = detachSharedProfile(mesh, face);
    if (!detached) throw new Error('Revolve: the profile was lost while it was detached from its sheet.');
    const again = planRevolve(mesh, { kind: 'face', face: detached.face }, plan.axis, plan.axisEnds ? { axisEnds: plan.axisEnds } : {});
    if (!again.ok) throw new RevolveRefusalError(again);
    const before = new Set(mesh.faces.keys());
    const applied = applyRevolve(mesh, again.plan, sweep);
    const made = new Set([...mesh.faces.keys()].filter((id) => !before.has(id)));
    joinNeighborsToSolid(mesh, detached.neighborHalfIds, made);
    return applied;
}

/**
 * Revolve `profile` about `axis` through `sweep` (plan, then build). A
 * refusal throws {@link RevolveRefusalError} with nothing changed; a
 * kernel failure throws its reason, possibly part-way (call it inside a
 * command that rolls back).
 * @internal
 */
export function revolve(
    mesh: HalfEdgeMesh,
    profile: RevolveProfile,
    axis: RevolveAxis,
    sweep: RevolveSweep,
    options: PlanRevolveOptions = {},
): RevolveApplied {
    const planned = planRevolve(mesh, profile, axis, options);
    if (!planned.ok) throw new RevolveRefusalError(planned);
    return applyRevolve(mesh, planned.plan, sweep);
}

