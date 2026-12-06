/**
 * ADR-026 4c-X (ADR-108 K1, K7) — a circle on a curved wall that crosses
 * what is already there.
 *
 * `imprintDevelopedCircle` places a circle on a wall that unrolls as a
 * decal: one self-loop `developed-arc` trim, a hole in the wall and a
 * `host-patch` disc in it. It refuses a circle that touches or crosses an
 * edge of the face (`crosses-edge`), leaves it (`exits-host-face`), or —
 * round a closed band — meets the seam pillar with no ruling clear to move
 * it to. {@link imprintCircleOnWall} imprints those too, the way a circle
 * on a flat face is imprinted (K7): with its crossings.
 *
 * ## How
 *
 * 1. **The seam.** On a monogon wall the pillar is moved off the circle
 *    (and everything else drawn there) first, as for a decal (4c-S), so
 *    the circle does not cut the wall's outline at the seam.
 * 2. **The domain.** The ring is crossed with the wall's own edges in its
 *    development (the rails `v = 0`, `v = 1`, and an open band's end
 *    rulings) and only the stretches inside the wall are kept
 *    (`DevelopedArcCrossing.developedRingInDomain`): a circle that runs
 *    off the wall over a rim leaves the part on the wall. A stretch is a
 *    `developed-arc` SUB-arc of the same circle (a sweep span). Where the
 *    circle runs on over an end ruling onto a wall of the same surface
 *    (the other half of a digon cylinder; closed-form walls only), it is
 *    restated in that wall's own descriptor and drawn there too.
 * 3. **What it meets.** Every edge of every face on the wall is crossed
 *    with the circle first (K1, in the development, `intersectCurves`'
 *    `development` method). A run along an edge and a crossing with the
 *    foot of something standing off the wall (a raised or recessed
 *    circle) are refused. A tangent touch is a crossing at one point: the
 *    edge is split there and the circle cut there, as on a flat face
 *    (ADR-108 D4), so the region it bounds is a face whose loop passes the
 *    point twice where the touch closes it against another loop. (The
 *    decal's own check reads each loop as its render chords, which pass
 *    inside a curved edge by their sag; a circle it admits is crossed
 *    exactly here too, `touchOnWall`.) A circle that meets nothing but goes
 *    round what is there (an opening, another circle, a window) is a
 *    decal whose disc takes those holes.
 * 4. **The imprint.** The stretches go through the general imprint
 *    (`Imprint.imprint`, ADR-108 K7) on every face lying on the wall —
 *    the wall itself and each `host-patch` on it (a decal's disc, a
 *    window's pane) — under the decal rule (`ImprintOptions.decal`): each
 *    crossed edge is split where the circle crosses it, and each face the
 *    circle runs across is divided along it. A wall whose outline the
 *    circle does not reach keeps its rails, and what is cut off it is a
 *    `host-patch` on it; pieces of a patch are patches on the same wall.
 *    A circle that does reach the outline cuts the wall into
 *    `trimmed-rail` pieces (ADR-026 §G), as Imprint Intersections does.
 *
 * Validate or refuse: the mesh is checked after the imprint, and anything
 * the imprint skipped for a reason (or a mesh that fails a validator rule
 * it passed before) puts the mesh back and refuses, typed.
 *
 * **A wall that does not unroll** (ADR-108 D7) takes the same path with a
 * geodesic circle: the ring is the exponential map's, its stretches on
 * the wall are solved along it (`GeodesicArcCrossing.geodesicRingInDomain`),
 * what it meets is K1's `geodesic` method (`ring(t) = path(s)` in the
 * wall's `(u, v)`), and its pieces are sweep spans of the same circle.
 * The ring must still be an embedded disc on the wall carried on past its
 * edges (`checkGeodesicRingEmbedded`): one that meets itself is refused
 * `past-cut-locus`, as a decal is.
 *
 * **Not here.** A circle wider than a closed band (it would overlap
 * itself round the band) is still `wraps-band`: its ring would have to be
 * cut at its own crossings and the seam pillar crossed, and the pieces of
 * a band it leaves are not yet read back as `trimmed-rail` faces. The
 * part of a circle that runs off a torsal wall, or a wall that does not
 * unroll, onto a neighbor is not drawn there.
 *
 * Lazy: rides with the Circle tool's curved-host chunk (it imports the
 * general imprint).
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { Vector3 } from 'three';
import {
    bindSurfaceTrimHost, isIntrinsicCircleTrim, type DevelopedArc, type DevelopedArcTrim, type GeodesicCircleTrim,
    type IntrinsicCircleTrim,
} from './EdgeCurve';
import { hasRails } from './FaceSurface';
import { railHostOf, isRailView } from './RailHostView';
import { DevelopedTrimRejection } from './DevelopedArcCore';
import {
    RAIL_ACCESS, developSurfaceTrimHost, developedArcTrimPointsAt, developedArcUV, developedArcSampleCount,
    type HostDevelopment,
} from './DevelopedArcTrim';
import {
    geodesicCircleSampleCount, geodesicCircleUVAt, geodesicDiscTest, geodesicHostSurface, geodesicRingOfTrim, geodesicSurfaceOf,
} from './GeodesicCircleTrim';
import { geodesicRingInDomain } from './GeodesicArcCrossing';
import { checkGeodesicRingEmbedded } from '../math/GeodesicCircle';
import {
    checkDevelopedCircle, imprintDevelopedCircle, type ImprintDevelopedCircleResult,
} from './DevelopedCircleImprint';
import { developedFrame, developedSubArc, polishOntoHost } from './DevelopedArcSplit';
import { developedRingInDomain } from './DevelopedArcCrossing';
import { relocateClosedBandSeam, seamRelocationRefusal, type SeamRelocationOutcome } from './ClosedBandSeamRelocation';
import { imprint, type ImprintCurve, type ImprintSkipReason } from './Imprint';
import { attachMonogon } from './ImprintMonogon';
import { pointInFaceTrimmedTriState } from './PointLocation';
import { intersectCurves } from '../math/CurveIntersection';
import { validateMesh } from './MeshValidator';
import { activeWeldTolerance } from './Cutter';
import { canonicalU, developPoint } from '../math/RuledDevelopment';
import { relativeCoincidenceTolerance } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import { APPROXIMATION_REL, TINY } from '../math/tolerances/basis';
import { renderDeviationFor, surfaceTrimSize } from './RenderDeviation';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { ringSelfCrossings, rulingCrossings } from './WrappingRingCrossings';
import { isTrimRailWall } from './HostPatchCore';
import { faceRegionWires } from './FaceRegion';

/**
 * What {@link imprintCircleOnWall} built.
 * @internal
 */
export interface CircleOnWallResult {
    /** The rail host the circle's trims name. */
    railHost: Face;
    /** One half-edge of each edge of the circle (one for a decal), walking it forward. */
    edges: HalfEdge[];
    /** The faces inside the circle (on its left): the disc for a decal, the pieces otherwise. */
    inside: Face[];
    /** The decal, when the circle crossed nothing (`imprintDevelopedCircle`'s own result). */
    decal: ImprintDevelopedCircleResult | null;
    /** What the seam-pillar check did (`null` when it did not run). */
    seam: SeamRelocationOutcome | null;
}

/** Refusals of the decal that this module answers by imprinting with crossings. */
const CROSSING_REASONS: ReadonlySet<string> = new Set(['crosses-edge', 'exits-host-face', 'wraps-band']);

/**
 * Would {@link imprintCircleOnWall} take this circle? `null` = yes (as a
 * decal, or with its crossings); otherwise the refusal. The dry run the
 * Circle tool colors its preview from: it does not run the imprint, so a
 * crossing circle the imprint then cannot place is refused at the click.
 * @internal
 */
export function checkCircleOnWall(
    mesh: HalfEdgeMesh, face: Face, center: readonly [number, number], radius: number,
): DevelopedTrimRejection | null {
    const r = checkDevelopedCircle(mesh, face, center, radius) ?? touchOnWall(mesh, face, center, radius);
    if (!r || !(CROSSING_REASONS.has(r.reason) || r.reason === 'past-cut-locus')) return r;
    const pre = crossingPrecheck(mesh, face, center, radius, r.reason);
    return pre.kind === 'refused' ? pre.refusal : null;
}

/**
 * Imprint a circle of on-surface radius `radius` about `center` on the
 * curved face `face`: a decal when it crosses nothing
 * (`imprintDevelopedCircle`), otherwise with its crossings (module
 * header).
 * @throws {DevelopedTrimRejection} when refused; the mesh is untouched.
 * @internal
 */
export function imprintCircleOnWall(
    mesh: HalfEdgeMesh,
    face: Face,
    center: readonly [number, number],
    radius: number,
    opts: { startAngle?: number } = {},
): CircleOnWallResult {
    const refusal = checkDevelopedCircle(mesh, face, center, radius) ?? touchOnWall(mesh, face, center, radius);
    if (!refusal) {
        const d = imprintDevelopedCircle(mesh, face, center, radius, { startAngle: opts.startAngle });
        return { railHost: d.railHost, edges: [d.discEdge], inside: [d.disc], decal: d, seam: d.seam };
    }
    // (A geodesic ring that meets its own copy round a closed band is
    // `past-cut-locus` to the decal: here it is a circle wider than the
    // band is round, below.)
    if (!(CROSSING_REASONS.has(refusal.reason) || refusal.reason === 'past-cut-locus')) throw refusal;
    const pre = crossingPrecheck(mesh, face, center, radius, refusal.reason);
    if (pre.kind === 'refused') throw pre.refusal;
    if (pre.kind === 'wrap') return imprintWrappingCircle(mesh, face, center, radius, opts.startAngle ?? 0);
    return imprintDevelopedCircleWithCrossings(mesh, face, center, radius, opts.startAngle ?? 0);
}

/**
 * A circle the decal admits (clear of every edge by its sampled check)
 * that still TOUCHES an edge on its wall, read exactly (K1, a tangent
 * crossing within the tolerance): the decal's check reads each loop as
 * its render chords, which pass inside a curved edge by their sag. Such a
 * circle is imprinted with its crossings (the touch), so this answers it
 * as `crosses-edge`; `null` when it meets nothing.
 */
function touchOnWall(
    mesh: HalfEdgeMesh, face: Face, center: readonly [number, number], radius: number,
): DevelopedTrimRejection | null {
    const w = resolveWall(mesh, face);
    if (w instanceof DevelopedTrimRejection) return null;
    const ws = wallSurfaceOf(w.railHost);
    if (!ws) return null;
    const ring = ringOf(w.railHost, ws, [canonicalCenterU(ws, center[0]), center[1]], radius, 0);
    const tol = Math.max(activeWeldTolerance(), relativeCoincidenceTolerance(ws.scale));
    const plan = planWall(w.wall, w.railHost, ws, ring, tol);
    if (!plan || plan.intervals !== 'whole') return null;
    return meetings(mesh, plan, tol).kind === 'some'
        ? new DevelopedTrimRejection('crosses-edge', 'The circle touches an edge on the wall.')
        : null;
}

/** What {@link crossingPrecheck} decided. */
type Precheck =
    | { kind: 'refused'; refusal: DevelopedTrimRejection }
    /** Imprint with its crossings. */
    | { kind: 'cross' }
    /** A circle wider than its closed band is round: {@link imprintWrappingCircle}. */
    | { kind: 'wrap' };

const refused = (refusal: DevelopedTrimRejection): Precheck => ({ kind: 'refused', refusal });

/**
 * The wall's surface as the circle reads it: its development when it
 * unrolls (the circle a `developed-arc`), else (ADR-108 D7) the geodesic
 * integrator's view (the circle a `geodesic-circle`). `surfaceAt` is the
 * chart every trim uses.
 */
type WallSurface =
    | { kind: 'developed-arc'; hd: Extract<HostDevelopment, { ok: true }>; closed: boolean; scale: number; surfaceAt: (u: number, v: number) => Vector3 }
    | { kind: 'geodesic-circle'; closed: boolean; scale: number; surfaceAt: (u: number, v: number) => Vector3 };

function wallSurfaceOf(railHost: Face): WallSurface | null {
    const hd = developSurfaceTrimHost(railHost);
    if (hd.ok) {
        return { kind: 'developed-arc', hd, closed: hd.development.closed, scale: hd.development.scale, surfaceAt: hd.surfaceAt };
    }
    if (hd.reason !== 'non-developable-host') return null;
    const sk = geodesicSurfaceOf(railHost, RAIL_ACCESS);
    const hs = geodesicHostSurface(railHost, RAIL_ACCESS);
    if (!sk || !hs) return null;
    return { kind: 'geodesic-circle', closed: sk.surface.closed, scale: sk.surface.scale, surfaceAt: hs.surfaceAt };
}

/** The center's `u`, canonical `[0, 1)` on a closed band. */
function canonicalCenterU(ws: WallSurface, u: number): number {
    if (ws.kind === 'developed-arc') return canonicalU(ws.hd.development, u);
    if (!ws.closed) return u;
    const w = u - Math.floor(u);
    return w >= 1 ? 0 : w;
}

/** The wall a curved face reads its surface from, with its development; or a refusal. */
function resolveWall(mesh: HalfEdgeMesh, face: Face): { railHost: Face; wall: Face } | DevelopedTrimRejection {
    const s = face.surface;
    let railHost: Face | null = null;
    if (hasRails(s) || s.kind === 'trimmed-rail') railHost = railHostOf(face);
    else if (s.kind === 'host-patch' && s.offset === 0) railHost = railHostOf(mesh.faces.get(s.hostFaceId));
    if (!railHost || !hasRails(railHost.surface)) {
        return new DevelopedTrimRejection('host-kind-unsupported', 'A circle on a curved face needs a ruled wall (or a patch lying on one).');
    }
    const wall = mesh.faces.get(railHost.id);
    if (!wall) return new DevelopedTrimRejection('face-not-in-mesh', 'That face is no longer in the model.');
    return { railHost, wall };
}

/**
 * The refusals that remain for a circle that crosses: a geodesic ring
 * that meets itself (`past-cut-locus`), a circle wholly off the wall, what
 * it meets that the imprint does not build (a touch, a run along an edge,
 * the foot of a raised shape), and a circle wider than its closed band
 * that {@link imprintWrappingCircle} cannot draw. Otherwise how it is
 * imprinted.
 */
function crossingPrecheck(
    mesh: HalfEdgeMesh, face: Face, center: readonly [number, number], radius: number, decalReason: string,
): Precheck {
    const w = resolveWall(mesh, face);
    if (w instanceof DevelopedTrimRejection) return refused(w);
    const ws = wallSurfaceOf(w.railHost);
    if (!ws) return refused(new DevelopedTrimRejection('crosses-edge', 'The circle could not be placed on this wall.'));
    if (!(radius > relativeCoincidenceTolerance(ws.scale)) || !Number.isFinite(radius)) {
        return refused(new DevelopedTrimRejection('invalid-radius', 'The radius must be a positive length.'));
    }
    const c: [number, number] = [canonicalCenterU(ws, center[0]), center[1]];
    const ring = ringOf(w.railHost, ws, c, radius, 0);
    let wide = false;
    if (ws.kind === 'geodesic-circle') {
        // ADR-108 D7 — still a circle where it is cut: the ring, on the
        // wall carried on past its edges, does not meet itself.
        const g = geodesicRingOfTrim(ring as GeodesicCircleTrim, w.railHost, RAIL_ACCESS);
        const emb = g ? checkGeodesicRingEmbedded(g, { selfOnly: true }) : null;
        if (!emb || !emb.ok) return refused(geodesicRingRefusal(emb));
        // Round a closed band it may meet its own copy one period over: it
        // is wider than the band is round.
        wide = ws.closed && !!g && !checkGeodesicRingEmbedded(g).ok;
    } else if (ws.hd.development.closed) {
        const dev = ws.hd.development;
        // Two copies of the circle round the band would overlap.
        wide = dev.class === 'cylindrical'
            ? 2 * radius >= (dev.period as number)
            : dev.class === 'conical'
                ? 2 * Math.asin(Math.min(1, radius / Math.max(dev.rhoA + center[1] * (dev.rhoB - dev.rhoA), TINY))) >= Math.abs(dev.phiRate)
                : decalReason === 'wraps-band';
    }
    if (decalReason === 'past-cut-locus' && !wide) {
        return refused(new DevelopedTrimRejection('past-cut-locus', 'At this radius the circle meets itself on the wall (the wall bends it back). Make it smaller.'));
    }
    const tol = Math.max(activeWeldTolerance(), relativeCoincidenceTolerance(ws.scale));
    const plan = planWall(w.wall, w.railHost, ws, ring, tol);
    if (!plan) return refused(new DevelopedTrimRejection('crosses-edge', 'The circle could not be placed on this wall.'));
    if (plan.intervals !== 'whole' && plan.intervals.length === 0) {
        return refused(new DevelopedTrimRejection('exits-host-face', 'The circle is not on the face.'));
    }
    if (wide) {
        const why = wrapRefusal(mesh, w, ws, ring, c);
        if (why) return refused(why);
    }
    // What it meets on its wall (a touch, the foot of a raised shape). (A
    // circle wider than its band is read with the seam pillar left out:
    // the pillar moves to the ruling through its center before it is cut.)
    const met = meetings(mesh, plan, tol, wide ? pillarHalves(mesh, w.wall) : undefined);
    if (met.kind === 'refused') return refused(met.refusal);
    return { kind: wide ? 'wrap' : 'cross' };
}

/** Why a geodesic ring is not a circle the wall can hold (it meets itself, or goes all the way round). */
function geodesicRingRefusal(emb: ReturnType<typeof checkGeodesicRingEmbedded> | null): DevelopedTrimRejection {
    if (emb && !emb.ok && emb.reason === 'wraps-band') {
        return new DevelopedTrimRejection('wraps-band', 'This circle is wider than the wall is round, so it would overlap itself. Make it smaller.');
    }
    if (emb && !emb.ok && emb.reason === 'past-cut-locus') {
        return new DevelopedTrimRejection('past-cut-locus', 'At this radius the circle meets itself on the wall (the wall bends it back). Make it smaller.');
    }
    if (emb && !emb.ok && emb.reason === 'unconverged') {
        return new DevelopedTrimRejection('geodesic-unconverged', 'The circle could not be computed to the model’s accuracy on this wall. Try a smaller radius.');
    }
    return new DevelopedTrimRejection('degenerate-host', 'The wall folds or pinches inside this circle, so it has no smooth circle there.');
}

/** The full-ring trim about `c` on `railHost` (a developed arc, or a geodesic circle on a wall that does not unroll), bound. */
function ringOf(
    railHost: Face, ws: WallSurface, c: readonly [number, number], radius: number, startAngle: number,
): IntrinsicCircleTrim {
    const circle = { center: [c[0], c[1]] as [number, number], radius, startAngle, sweepAngle: 2 * Math.PI };
    const trim: IntrinsicCircleTrim = ws.kind === 'geodesic-circle'
        ? { type: 'surface-trim', hostFaceId: railHost.id, uvCurve: { type: 'geodesic-circle', ...circle } }
        : { type: 'surface-trim', hostFaceId: railHost.id, uvCurve: { type: 'developed-arc', ...circle } };
    bindSurfaceTrimHost(trim, railHost);
    return trim;
}

/** Skip reasons that only say a face was not the circle's to cut. */
const BENIGN_SKIPS: ReadonlySet<ImprintSkipReason> = new Set(['outside-face', 'off-face']);

function imprintDevelopedCircleWithCrossings(
    mesh: HalfEdgeMesh,
    face: Face,
    center: readonly [number, number],
    radius: number,
    startAngle: number,
): CircleOnWallResult {
    const before = mesh.toJSON();
    const errorsBefore = validateMesh(mesh).length;
    try {
        return build(mesh, face, center, radius, startAngle, errorsBefore);
    } catch (e) {
        mesh.fromJSON(before);
        if (e instanceof DevelopedTrimRejection) throw e;
        throw new DevelopedTrimRejection(
            'crosses-edge',
            `The circle could not be cut into the edges it crosses here (${e instanceof Error ? e.message : String(e)}). Move it a little.`,
        );
    }
}

function build(
    mesh: HalfEdgeMesh,
    face: Face,
    center: readonly [number, number],
    radius: number,
    startAngle: number,
    errorsBefore: number,
): CircleOnWallResult {
    const w = resolveWall(mesh, face);
    if (w instanceof DevelopedTrimRejection) throw w;
    const { wall } = w;
    let railHost = w.railHost;
    let ws = wallSurfaceOf(railHost);
    if (!ws) throw new DevelopedTrimRejection('crosses-edge', 'The circle could not be placed on this wall.');
    let c: [number, number] = [canonicalCenterU(ws, center[0]), center[1]];

    // 1. The seam pillar, off the circle (and everything else drawn here).
    let seam: SeamRelocationOutcome | null = null;
    if (ws.closed && !isRailView(railHost)) {
        // The ring's `u` where it is on the wall (a point past a rim has
        // no pre-image on a torsal wall).
        const paths = ringUOnWall(railHost, ws, ringOf(railHost, ws, c, radius, startAngle));
        seam = relocateClosedBandSeam(mesh, wall, { extraPaths: paths });
        if (seam.status === 'relocated') {
            railHost = railHostOf(mesh.faces.get(wall.id)) ?? railHost;
            ws = wallSurfaceOf(railHost);
            if (!ws) throw new DevelopedTrimRejection('crosses-edge', 'The wall could not be read after its seam moved.');
            c = [canonicalCenterU(ws, c[0] - seam.deltaU), c[1]];
        }
    }
    const tol = Math.max(activeWeldTolerance(), relativeCoincidenceTolerance(ws.scale));

    // 2. The stretches on the wall, and on any wall the circle runs on
    //    to over a shared ruling (the other half of a digon cylinder).
    const first = planWall(wall, railHost, ws, ringOf(railHost, ws, c, radius, startAngle), tol);
    if (!first) throw new DevelopedTrimRejection('crosses-edge', 'The circle could not be placed on this wall.');
    if (first.intervals !== 'whole' && first.intervals.length === 0) {
        throw new DevelopedTrimRejection('exits-host-face', 'The circle is not on the face.');
    }
    // What the circle meets on this wall, read first: a touch, a run
    // along an edge, or the foot of something standing off the wall are
    // refused here; meeting nothing at all (it goes round an opening or
    // another circle) is a decal that holds them.
    const met = meetings(mesh, first, tol);
    if (met.kind === 'refused') throw met.refusal;
    if (met.kind === 'none' && first.intervals === 'whole') {
        return encloseAsDecal(mesh, first, seam);
    }
    const plans: WallPlan[] = [first];
    for (let i = 0; i < plans.length && plans.length < MAX_WALLS; i++) {
        for (const next of neighborWalls(mesh, plans[i], tol)) {
            if (!plans.some((p) => p.wall === next.wall)) plans.push(next);
        }
    }

    // 3. Each wall: every face lying on it, cut by its stretches. (A
    //    stretch the same circle already runs along is not drawn again:
    //    its edges are this circle's too.)
    const edges: HalfEdge[] = [];
    const inside: Face[] = [];
    const already: Array<Along & { plan: WallPlan }> = [];
    // (Read on every wall before any is cut.)
    const alongOf = new Map(plans.map((plan) => {
        const m = plan === first ? met : meetings(mesh, plan, tol);
        return [plan, m.kind === 'refused' ? [] : m.along] as const;
    }));
    for (const plan of plans) {
        // (A wall a neighbor's imprint has already cut is read through
        // its rail view.)
        const live = mesh.faces.get(plan.wall.id);
        const view = railHostOf(live);
        if (!live || !view) throw new DevelopedTrimRejection('crosses-edge', 'A wall the circle runs onto is no longer in the model.');
        const along = alongOf.get(plan) ?? [];
        for (const a of along) already.push({ ...a, plan });
        const left = along.length > 0 ? uncovered(plan, along, tol) : plan.intervals;
        if (left !== 'whole' && left.length === 0) continue;
        bindSurfaceTrimHost(plan.ring, live);
        const curves = curvesOf({ ...plan, intervals: left, railHost: view });
        if (curves.length === 0) continue;
        const faces: Face[] = [plan.wall];
        for (const f of mesh.faces.values()) {
            if (f.surface.kind === 'host-patch' && f.surface.hostFaceId === plan.wall.id && f.surface.offset === 0) faces.push(f);
        }
        const res = imprint(mesh, curves, faces, { decal: true });
        const reasons = res.faces.flatMap((f) => f.skipped).filter((x) => !BENIGN_SKIPS.has(x.reason));
        if (reasons.length > 0) throw new DevelopedTrimRejection('crosses-edge', reasons[0].message);
        if (plan === first && res.edges.length === 0) {
            throw new DevelopedTrimRejection('exits-host-face', 'The circle does not lie on this face.');
        }
        // The faces on the circle's left (its inside): each piece walked
        // forward. (The wall may now be a `trimmed-rail` face: read it
        // through its view.)
        const after = railHostOf(mesh.faces.get(plan.wall.id)) ?? view;
        for (const he of res.edges) {
            const fwd = forwardHalf(he, after);
            if (!fwd) continue;
            edges.push(fwd);
            if (fwd.face && !inside.includes(fwd.face)) inside.push(fwd.face);
        }
    }
    const view = railHostOf(mesh.faces.get(wall.id)) ?? railHost;
    for (const { he, t, plan } of already) {
        if (!mesh.halfEdges.has(he.id)) continue;
        const fwd = halfInside(mesh, { ...plan, railHost: railHostOf(mesh.faces.get(plan.wall.id)) ?? view }, he, t);
        if (edges.includes(fwd)) continue;
        edges.push(fwd);
        if (fwd.face && !inside.includes(fwd.face)) inside.push(fwd.face);
    }
    const errorsAfter = validateMesh(mesh);
    if (errorsAfter.length > errorsBefore) {
        throw new DevelopedTrimRejection('crosses-edge', `The circle could not be cut into the edges it crosses here (${errorsAfter[0]}). Move it a little.`);
    }
    return { railHost: railHostOf(mesh.faces.get(wall.id)) ?? railHost, edges, inside, decal: null, seam };
}

// ─── A circle wider than its band is round ───────────────────────

/**
 * The seam pillar's two half-edges on a monogon wall's loop (the edge
 * joining its two self-loop rails), or an empty set.
 */
function pillarHalves(mesh: HalfEdgeMesh, wall: Face): Set<HalfEdge> {
    const out = new Set<HalfEdge>();
    if (!hasRails(wall.surface)) return out;
    const { railA, railB } = wall.surface;
    for (const h of mesh.getFaceHalfEdges(wall, 'outer')) {
        if (h === railA || h === railB || h.twin === railA || h.twin === railB || !h.twin) continue;
        if (h.twin.vertex !== h.vertex) { out.add(h); out.add(h.twin); }
    }
    return out;
}

/** The ring's `(u, v)` at its curve parameter (`u` continuous about the center), or `null`. */
function ringUVFn(ws: WallSurface, railHost: Face, ring: IntrinsicCircleTrim): ((t: number) => [number, number] | null) | null {
    if (ws.kind === 'developed-arc') {
        const dev = ws.hd.development;
        const arc = (ring as DevelopedArcTrim).uvCurve;
        return (t) => {
            const uv = developedArcUV(dev, arc, t - Math.floor(t));
            return uv ? [uv.u, uv.v] : null;
        };
    }
    const g = geodesicRingOfTrim(ring as GeodesicCircleTrim, railHost, RAIL_ACCESS);
    if (!g) return null;
    return (t) => {
        const r = g.uvAt([t - Math.floor(t)]);
        return r ? r[0] : null;
    };
}

/** The refusal sentence for a circle wider than its band that cannot be drawn. */
function wrapsBand(detail: string): DevelopedTrimRejection {
    return new DevelopedTrimRejection('wraps-band', `This circle is wider than the wall is round, and ${detail}. Make it smaller.`);
}

/**
 * Why {@link imprintWrappingCircle} cannot draw this circle, or `null`. It
 * needs a monogon wall (one seam pillar it can move), a circle that goes
 * less than twice round and runs off the wall over a rim before it comes
 * round to the ruling through its center, and that ruling clear of
 * everything already drawn on the wall (the pillar moves there).
 */
function wrapRefusal(
    mesh: HalfEdgeMesh, w: { railHost: Face; wall: Face }, ws: WallSurface, ring: IntrinsicCircleTrim, c: readonly [number, number],
): DevelopedTrimRejection | null {
    if (isRailView(w.railHost)) return wrapsBand('the wall has already been cut into pieces');
    const uvAt = ringUVFn(ws, w.railHost, ring);
    const self = uvAt ? ringSelfCrossings(uvAt) : null;
    if (self === null) return wrapsBand('it could not be placed on the wall');
    if (self === 'too-wide') return wrapsBand('it goes more than twice round it');
    if (self.length === 0) return wrapsBand('it runs all the way round the wall without crossing itself');
    // Where it stays on the wall all the way round (a tall, narrow band: a
    // column), it crosses every ruling there, the seam included, and the
    // band would be cut all the way round from both sides of the seam,
    // which a face split on a curved band cannot place yet.
    const across = rulingCrossings(uvAt!, c[0]);
    if (!across) return wrapsBand('it could not be placed on the wall');
    if (across.some((t) => { const p = uvAt!(t); return !!p && p[1] >= 0 && p[1] <= 1; })) {
        return wrapsBand('it would run all the way round the wall between its edges, which cannot be cut yet');
    }
    const seam = seamRelocationRefusal(mesh, w.wall, c[0]);
    if (seam !== null) {
        return wrapsBand(seam.includes('crosses the ruling')
            ? 'something drawn on the wall lies across the line through its center, where the wall\'s seam has to go'
            : 'the wall has no seam it can move (it is not one face all the way round)');
    }
    return null;
}

/**
 * ADR-026 4c-X — a circle wider than its closed band is round. Round the
 * band it meets itself, one period over (twice, on a cylinder: on the
 * ruling opposite its center). It is drawn as what it is on the wall:
 *
 * 1. the wall's seam pillar is moved to the ruling through the circle's
 *    center (4c-S, to a given ruling), the one farthest from where the
 *    circle overlaps itself;
 * 2. the ring is cut where it meets itself, where it crosses that ruling,
 *    and where it runs off the wall over a rim, and each piece on the wall
 *    is a sub-arc of the same circle (a sweep span);
 * 3. the pieces are imprinted together (K7, the decal rule): they reach
 *    the wall's outline, so every region of the wall between them is a
 *    `trimmed-rail` face, each simple in the wall's own `(u, v)` with the
 *    seam where the pillar now is — the region inside both the circle and
 *    its copy (where the disc overlaps itself) is one of them.
 *
 * Validate or refuse (`wraps-band`), the mesh untouched on refusal.
 */
function imprintWrappingCircle(
    mesh: HalfEdgeMesh, face: Face, center: readonly [number, number], radius: number, startAngle: number,
): CircleOnWallResult {
    const before = mesh.toJSON();
    const errorsBefore = validateMesh(mesh).length;
    try {
        return buildWrap(mesh, face, center, radius, startAngle, errorsBefore);
    } catch (e) {
        mesh.fromJSON(before);
        if (e instanceof DevelopedTrimRejection) throw e;
        throw wrapsBand(`it could not be cut where it overlaps itself (${e instanceof Error ? e.message : String(e)})`);
    }
}

function buildWrap(
    mesh: HalfEdgeMesh, face: Face, center: readonly [number, number], radius: number, startAngle: number, errorsBefore: number,
): CircleOnWallResult {
    const w = resolveWall(mesh, face);
    if (w instanceof DevelopedTrimRejection) throw w;
    const { wall } = w;
    let railHost = w.railHost;
    let ws = wallSurfaceOf(railHost);
    if (!ws) throw wrapsBand('it could not be placed on the wall');
    let c: [number, number] = [canonicalCenterU(ws, center[0]), center[1]];
    // 1. The pillar to the ruling through the center.
    const seam = relocateClosedBandSeam(mesh, wall, { to: c[0] });
    if (seam.status === 'refused') throw wrapsBand('the wall\'s seam could not be moved out of its way');
    if (seam.status === 'relocated') {
        railHost = railHostOf(mesh.faces.get(wall.id)) ?? railHost;
        ws = wallSurfaceOf(railHost);
        if (!ws) throw wrapsBand('the wall could not be read after its seam moved');
        c = [canonicalCenterU(ws, c[0] - seam.deltaU), c[1]];
    }
    const tol = Math.max(activeWeldTolerance(), relativeCoincidenceTolerance(ws.scale));
    const ring = ringOf(railHost, ws, c, radius, startAngle);
    const plan = planWall(wall, railHost, ws, ring, tol);
    if (!plan || (plan.intervals !== 'whole' && plan.intervals.length === 0)) throw wrapsBand('it is not on the face');
    const met = meetings(mesh, plan, tol);
    if (met.kind === 'refused') throw met.refusal;
    // 2. The cuts: where it meets itself, the seam ruling, and the rims.
    const uvAt = ringUVFn(ws, railHost, ring);
    const self = uvAt ? ringSelfCrossings(uvAt) : null;
    const seamTs = uvAt ? rulingCrossings(uvAt, c[0]) : null;
    if (!uvAt || !Array.isArray(self) || self.length === 0 || !seamTs) throw wrapsBand('it could not be cut where it overlaps itself');
    const cuts = [...self.flat(), ...seamTs];
    if (plan.intervals !== 'whole') for (const [t0, t1] of plan.intervals) cuts.push(t0 - Math.floor(t0), t1 - Math.floor(t1));
    cuts.sort((a, b) => a - b);
    const ts: number[] = [];
    for (const t of cuts) {
        const x = t >= 1 ? 0 : t;
        if (!ts.some((y) => Math.abs(y - x) <= TOLERANCES.curveSplitParamInset || Math.abs(Math.abs(y - x) - 1) <= TOLERANCES.curveSplitParamInset)) ts.push(x);
    }
    ts.sort((a, b) => a - b);
    const curves: ImprintCurve[] = [];
    const a = ring.uvCurve;
    for (let i = 0; i < ts.length; i++) {
        const t0 = ts[i], t1 = i + 1 < ts.length ? ts[i + 1] : ts[0] + 1;
        const mid = uvAt(0.5 * (t0 + t1));
        if (!mid || !(mid[1] > 0 && mid[1] < 1)) continue;
        const piece = developedSubArc(ring, a.startAngle + t0 * a.sweepAngle, (t1 - t0) * a.sweepAngle);
        const [p0, p1] = developedArcTrimPointsAt(piece, railHost, [0, 1]);
        curves.push({ curve: piece, start: p0, end: p1 });
    }
    if (curves.length === 0) throw wrapsBand('it is not on the face');
    // 3. Imprinted together.
    const res = imprint(mesh, curves, wallFaces(mesh, wall), { decal: true });
    const reasons = res.faces.flatMap((f) => f.skipped).filter((x) => !BENIGN_SKIPS.has(x.reason));
    if (reasons.length > 0) throw wrapsBand(`it could not be cut into the wall here (${reasons[0].message})`);
    if (res.edges.length !== curves.length) throw wrapsBand('not every piece of it could be drawn');
    const errorsAfter = validateMesh(mesh);
    if (errorsAfter.length > errorsBefore) throw wrapsBand(`it could not be cut into the wall here (${errorsAfter[0]})`);
    const after = railHostOf(mesh.faces.get(wall.id)) ?? railHost;
    const edges: HalfEdge[] = [];
    const inside: Face[] = [];
    for (const he of res.edges) {
        const fwd = forwardHalf(he, after);
        if (!fwd) continue;
        edges.push(fwd);
        if (fwd.face && !inside.includes(fwd.face)) inside.push(fwd.face);
    }
    return { railHost: after, edges, inside, decal: null, seam };
}

/** The ring's `u` where it is on the wall, run by run (the seam pillar must keep clear of it). */
function ringUOnWall(railHost: Face, ws: WallSurface, ring: IntrinsicCircleTrim): number[][] {
    const uvs: Array<{ u: number; v: number } | null> = [];
    if (ws.kind === 'developed-arc') {
        const arc = (ring as DevelopedArcTrim).uvCurve;
        const n = developedArcSampleCount(ws.hd.development, arc, renderDeviationFor(arc.radius));
        for (let i = 0; i < n; i++) uvs.push(developedArcUV(ws.hd.development, arc, i / (n - 1)));
    } else {
        const g = ring as GeodesicCircleTrim;
        const n = geodesicCircleSampleCount(g, railHost, RAIL_ACCESS, renderDeviationFor(surfaceTrimSize(g)));
        const ts = Array.from({ length: n }, (_, i) => i / (n - 1));
        for (const [u, v] of geodesicCircleUVAt(g, railHost, RAIL_ACCESS, ts)) uvs.push({ u, v });
    }
    const paths: number[][] = [];
    let run: number[] = [];
    for (const uv of uvs) {
        if (uv && uv.v >= 0 && uv.v <= 1) run.push(uv.u);
        else if (run.length > 0) { paths.push(run); run = []; }
    }
    if (run.length > 0) paths.push(run);
    return paths;
}

/** Every face lying on the wall `wall` (offset 0): itself and its patches. */
function wallFaces(mesh: HalfEdgeMesh, wall: Face): Face[] {
    const out: Face[] = [wall];
    for (const f of mesh.faces.values()) {
        if (f.surface.kind === 'host-patch' && f.surface.hostFaceId === wall.id && f.surface.offset === 0) out.push(f);
    }
    return out;
}

/**
 * Of an edge the circle runs along (over its parameters `t`), the half
 * whose face is inside the circle: the face holding a point just inside
 * the circle there (the circle's inside is its center's side, as for a
 * stretch it draws).
 */
function halfInside(mesh: HalfEdgeMesh, plan: WallPlan, h: HalfEdge, t: [number, number]): HalfEdge {
    const a = plan.ring.uvCurve;
    const inner = { ...plan.ring, uvCurve: { ...a, radius: a.radius * (1 - INSIDE_STEP) } } as IntrinsicCircleTrim;
    const [p] = developedArcTrimPointsAt(inner, plan.railHost, [(t[0] + t[1]) / 2]);
    return h.face && pointInFaceTrimmedTriState(mesh, p, h.face) === 'inside' ? h : h.twin ?? h;
}

/** How far inside the circle `halfInside` looks, as a share of its radius:
 * the square root of the approximation basis, well clear of both the
 * circle's own tolerance and anything else drawn near it. */
const INSIDE_STEP = Math.sqrt(APPROXIMATION_REL);

/** A stretch of the circle an edge already runs along: the edge (a half of it), and the circle's parameters there. */
interface Along { he: HalfEdge; t: [number, number] }

/**
 * Where the circle of `plan` meets the edges of the faces on its wall
 * (K1, in the development): `none`, `some` (a crossing, or a tangent
 * touch, which the imprint builds through the point it touches), or a
 * refusal — a run along an edge, or a crossing with an edge whose other
 * face stands off the wall (the foot of a raised or recessed circle),
 * which it does not.
 */
function meetings(
    mesh: HalfEdgeMesh, plan: WallPlan, tol: number, skip?: ReadonlySet<HalfEdge>,
): { kind: 'none' | 'some'; along: Along[] } | { kind: 'refused'; refusal: DevelopedTrimRejection } {
    const along: Along[] = [];
    const faces = wallFaces(mesh, plan.wall);
    const onWall = new Set<Face>(faces);
    const outline = new Set(mesh.getFaceHalfEdges(plan.wall, 'outer'));
    const [p] = developedArcTrimPointsAt(plan.ring, plan.railHost, [0]);
    const ringRef = { curve: plan.ring, start: p, end: p };
    const seen = new Set<HalfEdge>();
    let any = false;
    const meet = (h: HalfEdge): DevelopedTrimRejection | null => {
        if (seen.has(h) || !h.twin || skip?.has(h)) return null;
        seen.add(h);
        seen.add(h.twin);
        const r = intersectCurves(
            ringRef,
            { curve: h.curve, start: h.twin.vertex.position, end: h.vertex.position },
            { tol, hostOf: (id) => mesh.faces.get(id) ?? null },
        );
        if (r.kind !== 'ok') {
            return new DevelopedTrimRejection('crosses-edge', 'An edge the circle meets could not be read. Try again once the model has finished loading.');
        }
        if (r.overlaps.length > 0) {
            // Only the same circle runs along a stretch of it (two circles
            // meet in at most two points): that stretch is already drawn.
            const c = h.curve;
            if (!isIntrinsicCircleTrim(c) || c.uvCurve.type !== plan.ring.uvCurve.type) {
                return new DevelopedTrimRejection('crosses-edge', 'The circle runs along an edge already on the wall. Draw it a little larger or smaller.');
            }
            for (const o of r.overlaps) along.push({ he: h, t: o.a });
            any = true;
        } else if (r.crossings.length > 0) {
            const across = [h.face, h.twin.face].filter((x): x is Face => !!x && !onWall.has(x));
            // (The side wall of a raised or recessed circle is cut along its
            // rulings where its foot is crossed, `BumpWallCut.ts`.)
            if (across.some((x) => !isTrimRailWall(x)) && !outline.has(h) && !outline.has(h.twin)) {
                return new DevelopedTrimRejection('crosses-edge', 'The circle crosses the foot of a shape standing on the wall, which cannot be cut yet. Draw it clear of that shape.');
            }
            any = true;
        }
        return null;
    };
    for (const f of faces) {
        // Its loops, and the wires reaching them (slits, bridges).
        const halves: HalfEdge[] = [...faceRegionWires(mesh, f)];
        for (const root of [f.outerLoop, ...f.innerLoops]) {
            let h: HalfEdge | null = root;
            for (let k = 0; h && k <= mesh.loopWalkBound(); k++) {
                halves.push(h);
                h = h.next;
                if (h === root) break;
            }
        }
        for (const h of halves) {
            const refusal = meet(h);
            if (refusal) return { kind: 'refused', refusal };
        }
    }
    return { kind: any ? 'some' : 'none', along };
}

/**
 * A circle that meets nothing on its wall but goes round what is there
 * (an opening, another circle, a window): a decal whose disc holds them.
 * The ring is attached to the face that holds it (as `imprintDevelopedCircle`
 * does), and every hole of that face inside the ring moves to the disc.
 */
function encloseAsDecal(mesh: HalfEdgeMesh, plan: WallPlan, seam: SeamRelocationOutcome | null): CircleOnWallResult {
    const { ring, railHost, ws } = plan;
    const [p0] = developedArcTrimPointsAt(ring, railHost, [0.25]);
    const holder = wallFaces(mesh, plan.wall).find((f) => pointInFaceTrimmedTriState(mesh, p0, f) === 'inside');
    if (!holder) throw new DevelopedTrimRejection('exits-host-face', 'The circle does not lie on this face.');
    const at = developedArcTrimPointsAt(ring, railHost, [0])[0];
    const [uc, vc] = ring.uvCurve.center;
    const built = attachMonogon(mesh, holder, at, ring, { kind: 'host-patch', hostFaceId: plan.wall.id, offset: 0 }, ws.surfaceAt(uc, vc));
    let inDisc: (u: number, v: number) => boolean;
    if (ws.kind === 'developed-arc') {
        const dev = ws.hd.development;
        const C = developPoint(dev, uc, vc);
        inDisc = (u, v) => {
            const D = developPoint(dev, dev.closed ? u + Math.round(uc - u) : u, v);
            return Math.hypot(D.x - C.x, D.y - C.y) < ring.uvCurve.radius;
        };
    } else {
        const test = geodesicDiscTest(ring as GeodesicCircleTrim, railHost, RAIL_ACCESS, renderDeviationFor(surfaceTrimSize(ring)));
        if (!test) throw new DevelopedTrimRejection('crosses-edge', 'The circle could not be placed on this wall.');
        inDisc = test;
    }
    const inRing = (q: Vector3): boolean => {
        const uv = polishOntoHost(ws.surfaceAt, railHost, q);
        return !!uv && inDisc(uv.u, uv.v);
    };
    const keep: HalfEdge[] = [];
    for (const root of holder.innerLoops) {
        if (root === built.holeEdge || !inRing(root.vertex.position)) { keep.push(root); continue; }
        built.disc.innerLoops.push(root);
        let h: HalfEdge | null = root;
        for (let k = 0; h && k <= mesh.loopWalkBound(); k++) {
            h.face = built.disc;
            h = h.next;
            if (h === root) break;
        }
    }
    holder.innerLoops = keep;
    invalidateFaceSimpleCache(mesh, holder);
    invalidateFaceSimpleCache(mesh, built.disc);
    return { railHost, edges: [built.discEdge], inside: [built.disc], decal: null, seam };
}

/** At most this many walls (the first and its neighbors) take one circle. */
const MAX_WALLS = 4;

/** One wall's share of the circle. */
interface WallPlan {
    wall: Face;
    railHost: Face;
    ws: WallSurface;
    /** The circle in this wall's own descriptor (center `(u, v)` may lie off the wall). */
    ring: IntrinsicCircleTrim;
    intervals: Array<[number, number]> | 'whole';
}

function planWall(
    wall: Face, railHost: Face, ws: WallSurface, ring: IntrinsicCircleTrim, tol: number,
): WallPlan | null {
    const intervals = ws.kind === 'developed-arc'
        ? developedRingInDomain(ws.hd.development, (ring as DevelopedArcTrim).uvCurve, tol)
        : geodesicRingInDomain(ring as GeodesicCircleTrim, railHost, RAIL_ACCESS);
    return intervals === null ? null : { wall, railHost, ws, ring, intervals };
}

/**
 * The stretches of `plan` not already drawn: its intervals less the
 * parameter spans `along` where the same circle's edges run (a remnant
 * shorter than `tol` is dropped, so a new stretch ends on an existing
 * vertex).
 */
function uncovered(
    plan: WallPlan, along: ReadonlyArray<{ t: [number, number] }>, tol: number,
): Array<[number, number]> {
    let left: Array<[number, number]> = plan.intervals === 'whole' ? [[0, 1]] : plan.intervals.map(([a, b]) => [a, b]);
    // (A stretch may run past the circle's start, `t` past 1.)
    for (const { t } of along.flatMap((x) => [-1, 0, 1].map((k) => ({ t: [x.t[0] + k, x.t[1] + k] })))) {
        const lo = Math.min(t[0], t[1]);
        const hi = Math.max(t[0], t[1]);
        left = left.flatMap(([a, b]): Array<[number, number]> => {
            if (hi <= a || lo >= b) return [[a, b]];
            const out: Array<[number, number]> = [];
            if (lo > a) out.push([a, lo]);
            if (hi < b) out.push([hi, b]);
            return out;
        });
    }
    // (On a whole circle the stretches either side of its start are one.)
    if (plan.intervals === 'whole' && left.length > 1 && left[0][0] === 0 && left[left.length - 1][1] === 1) {
        const [, end] = left.shift()!;
        left[left.length - 1][1] = 1 + end;
    }
    return left.filter(([a, b]) => {
        const [p0, pm, p1] = developedArcTrimPointsAt(plan.ring, plan.railHost, [a, (a + b) / 2, b]);
        return Math.max(p0.distanceTo(pm), pm.distanceTo(p1)) > tol;
    });
}

/** A wall's stretches as curves to imprint (sub-arcs of its ring, or the whole ring). */
function curvesOf(plan: WallPlan): ImprintCurve[] {
    const { ring, railHost, intervals } = plan;
    if (intervals === 'whole') {
        const [p] = developedArcTrimPointsAt(ring, railHost, [0]);
        return [{ curve: ring, start: p, end: p.clone() }];
    }
    const a = ring.uvCurve;
    return intervals.map(([t0, t1]) => {
        const piece = developedSubArc(ring, a.startAngle + t0 * a.sweepAngle, (t1 - t0) * a.sweepAngle);
        const [p0, p1] = developedArcTrimPointsAt(piece, railHost, [0, 1]);
        return { curve: piece, start: p0, end: p1 };
    });
}

/**
 * The walls next to `plan`'s across its outline that carry on its surface
 * where the circle leaves it (the other half of a digon cylinder; the
 * next band of a revolve on the same cone), each with the circle restated
 * in its own descriptor. Closed-form walls only (a torsal development is
 * not read past its own domain).
 */
function neighborWalls(mesh: HalfEdgeMesh, plan: WallPlan, tol: number): WallPlan[] {
    // (A wall that does not unroll is not read past its own domain.)
    if (plan.intervals === 'whole' || plan.ws.kind !== 'developed-arc' || plan.ws.hd.development.class === 'torsal') return [];
    const from = plan.ws.hd;
    const a = (plan.ring as DevelopedArcTrim).uvCurve;
    // A parameter of the circle off this wall, one per stretch off it.
    const off: number[] = [];
    const iv = plan.intervals;
    if (iv.length === 0) off.push(0.5);
    for (let i = 0; i < iv.length; i++) {
        const t0 = iv[i][1];
        const t1 = i + 1 < iv.length ? iv[i + 1][0] : iv[0][0] + 1;
        off.push(((t0 + t1) / 2) % 1);
    }
    const out: WallPlan[] = [];
    const seen = new Set<Face>([plan.wall]);
    for (const h of mesh.getFaceHalfEdges(plan.wall, 'outer')) {
        const n = h.twin?.face;
        if (!n || seen.has(n) || !hasRails(n.surface)) continue;
        seen.add(n);
        const host = railHostOf(n);
        if (!host) continue;
        const hd = developSurfaceTrimHost(host);
        if (!hd.ok || hd.development.class === 'torsal') continue;
        for (const t of off) {
            const ring = restate(from, a, t, host, hd, tol);
            if (!ring) continue;
            const ws: WallSurface = {
                kind: 'developed-arc', hd, closed: hd.development.closed, scale: hd.development.scale, surfaceAt: hd.surfaceAt,
            };
            const p = planWall(n, host, ws, ring, tol);
            if (p && p.intervals !== 'whole' && p.intervals.length > 0) { out.push(p); break; }
        }
    }
    return out;
}

/**
 * The circle of `plan` restated on the wall `host` (same surface): its
 * center `(u, v)` read on `host`'s surface carried on past its domain, its
 * angles turned by the angle between the two walls' `+∂S/∂u`. Checked at
 * three points of the circle off `plan`'s wall; `null` when the walls are
 * not one surface there, or a point of the circle off `plan`'s wall is not
 * on `host`.
 */
function restate(
    from: Extract<HostDevelopment, { ok: true }>, a: DevelopedArc, tOff: number, host: Face,
    hd: Extract<HostDevelopment, { ok: true }>, tol: number,
): DevelopedArcTrim | null {
    const c3 = from.surfaceAt(a.center[0], a.center[1]);
    const cUV = polishOntoHost(hd.surfaceAt, host, c3);
    if (!cUV || !(cUV.gap <= tol)) return null;
    const pointAt = (t: number): Vector3 | null => {
        const uv = developedArcUV(from.development, a, t);
        return uv ? from.surfaceAt(uv.u, uv.v) : null;
    };
    const p3 = pointAt(tOff);
    if (!p3) return null;
    const pUV = polishOntoHost(hd.surfaceAt, host, p3);
    if (!pUV || !(pUV.gap <= tol) || !(pUV.v >= 0 && pUV.v <= 1 && pUV.u >= 0 && pUV.u <= 1)) return null;
    const f = developedFrame(hd.development, cUV.u, cUV.v);
    if (!f) return null;
    const pD = developPoint(hd.development, pUV.u, pUV.v);
    const phiThere = Math.atan2(pD.y - f.cy, pD.x - f.cx) - f.frame;
    const delta = phiThere - (a.startAngle + tOff * a.sweepAngle);
    const ring: DevelopedArcTrim = {
        type: 'surface-trim',
        hostFaceId: host.id,
        uvCurve: { type: 'developed-arc', center: [cUV.u, cUV.v], radius: a.radius, startAngle: a.startAngle + delta, sweepAngle: a.sweepAngle },
    };
    bindSurfaceTrimHost(ring, host);
    // The same circle: three more points agree.
    for (const dt of [-0.05, 0.03, 0.07]) {
        const t = tOff + dt;
        const q = pointAt(t);
        const uv = developedArcUV(hd.development, ring.uvCurve, t);
        if (!q || !uv || !(hd.surfaceAt(uv.u, uv.v).distanceTo(q) <= tol)) return null;
    }
    return ring;
}

/** The half of a circle-piece edge that walks its sweep forward (its origin at the piece's `t = 0`). */
function forwardHalf(he: HalfEdge, railHost: Face): HalfEdge | null {
    const c = he.curve;
    if (!isIntrinsicCircleTrim(c) || !he.twin) return null;
    const [p0] = developedArcTrimPointsAt(c, railHost, [0]);
    const o = he.twin.vertex.position;
    const d = he.vertex.position;
    return p0.distanceToSquared(o) <= p0.distanceToSquared(d) ? he : he.twin;
}

