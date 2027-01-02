/**
 * An exact sweep along a path of lines, circular arcs and flat curves.
 *
 * The faceted sweep ({@link sweepProfileAlongPath}) places the profile at
 * stations along the path and rules a strip between each pair, so a curved
 * profile edge has no exact strip and an arc of the path is a polygon. Here
 * every piece of the path moves the profile by a map whose strips are
 * already in the vocabulary:
 *
 *  - a straight run moves it by a translation: each strip is `ruled`
 *    between a profile edge and its translate (a curved edge too);
 *  - an arc run turns it about the arc's axis: the run is a revolve piece,
 *    made exact by {@link exactRevolutionWalls} (arcs on the round sides,
 *    rational patches for curved profile edges);
 *  - a sharp corner between two straight runs is a miter: the profile is
 *    carried along the incoming run onto the corner's bisector plane, an
 *    oblique projection, so a circle there is an ellipse and both strips
 *    meeting it stay ruled.
 *
 * The frame the profile is carried in must be the one these maps give:
 * constant along a line, turned about the axis along an arc, turned by the
 * least turn at a miter. Parallel transport and the rotation-minimizing
 * frame are exactly that on such a path; the fixed-up frame is when its up
 * stays square to every arc's plane (a path in a horizontal plane). Along a
 * flat ellipse or Bézier the profile turns in the curve's plane, each
 * corner's edge the curve's offset (`SweepPlanarCurve.ts`); a curve that is
 * not flat, or under a frame that does not turn that way, is followed
 * along its chords. A path whose frame is not carried (a tilted arc under
 * fixed-up, a closed path whose frame comes back turned), a sharp corner
 * beside an arc or curve, or a Bézier profile edge is left to the faceted
 * sweep: {@link planExactSweep} returns `null`.
 *
 * The sweep records itself (ADR-091 band 4, `SweepRecord.ts`) with how
 * each strip moves the profile, so a direct edit of one ring re-fits the
 * rest (`SweepExactRefit.ts`).
 * @internal
 */
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { invertMatrix4 } from '../math/PinnedThreeMath';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { reindexMovedVertices } from './ReindexMovedVertices';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { topVerticesInProfileOrder } from './ExtrudeCorrespondence';
import { makeQuadRuledSurface } from './FaceSurface';
import { setEdgeCurve } from './RadialRingCore';
import { exactRevolutionWalls, splitFaceProfile } from './RevolveExact';
import { isConicCurve, isProfileCurve, type ProfileCurve, type ProfileSegment } from './RevolvePatch';
import { trackImage, translationPatch } from './SweepTranslation';
import type { ArcCurve } from './EdgeCurve';
import { TOLERANCES } from '../math/KernelTolerances';
import { toleranceContext } from '../ToleranceContext';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { degenerateLoopAreaFloorSq, PATH_NORMAL_AREA_CALIBRATION } from './FaceDetection';
import { coordinateFloor, magnitudeFor, scaleFor } from '../math/ScaleRelativeTolerance';
import type { Frame, FrameMode } from './Sweep';
import { computeProfileBasis, fixedUpFrame, type ProfileBasis } from './SweepFrame';
import { curveImage } from './SweepMaps';
import { applyPlanarCurveRun, planarCurvePieces, planarCurveRims, planarCurveTangent, type PlanarCurveRun } from './SweepPlanarCurve';

// Out of this module so the refit reads it without importing it (plan 132 W1).
export { curveImage } from './SweepMaps';
import { PROFILE_FIRST_STEP_REL } from '../math/tolerances/halfEdge';
import { recordSweep } from './RecordSweep';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';
import * as libm from '../math/fdlibm';

/**
 * How the profile moves along one strip of the sweep.
 * @internal
 */
export type Run =
    | { kind: 'line' }
    | { kind: 'arc'; axis: { origin: Vector3; direction: Vector3 }; step: number }
    /**
     * A translation along a path piece (`SweepTranslation.ts`): `curve` is
     * the piece (`null` straight), walked from `from`, the path point at
     * the run's first station.
     */
    | { kind: 'track'; curve: ProfileCurve | null; from: Vector3 }
    /**
     * A flat ellipse or Bézier piece, the profile turning with it
     * (`SweepPlanarCurve.ts`): each corner's edge an offset of the curve.
     */
    | PlanarCurveRun;

/**
 * An exact sweep's stations, decided before the mesh changes: where the
 * profile is placed at each one (an affine map of the authored profile),
 * and how each strip between two stations moves it.
 * @internal
 */
export interface ExactSweepPlan {
    /** One placement per station; a closed path's last station is its first. */
    readonly placements: Matrix4[];
    /** `runs[s]` moves station `s` to station `s + 1` (to station 0 at a closed path's seam). */
    readonly runs: Run[];
    readonly closed: boolean;
    /** The profile's authoring basis the placements read. */
    readonly basis: ProfileBasis;
}

/** A path edge read for the plan: a line, or an arc as a turn about its axis. */
interface PathPiece {
    from: Vector3;
    to: Vector3;
    arc: { center: Vector3; normal: Vector3; angle: number } | null;
    /** A flat curve piece followed exactly (`SweepPlanarCurve.ts`). */
    curve?: PlanarCurveRun;
}

/** Most an arc run turns between two stations (as {@link exactRevolutionWalls} asks). */
const MAX_STEP = Math.PI / 2;

/**
 * A profile swept where it stands (`SweepOptions.placed`): its own basis
 * (the point of it on the path's start and two unit axes square to the
 * path there) and the reference its first station's `up` is set by.
 * @internal
 */
export interface SweepPlacement {
    basis: ProfileBasis;
    up: Vector3;
}

/**
 * The plan of an exact sweep of `profileFace` along `path`, or `null` when
 * the sweep is not one of the module's cases (it is then the faceted
 * sweep's). Reads the mesh only.
 * @internal
 */
export function planExactSweep(
    mesh: HalfEdgeMesh,
    profileFace: Face,
    path: readonly HalfEdge[],
    frameMode: FrameMode,
    opts: { polygonOnPolyline?: boolean; placed?: SweepPlacement } = {},
): ExactSweepPlan | null {
    if (path.length === 0 || profileFace.innerLoops.length > 0) return null;
    const profileEdges = mesh.getFaceHalfEdges(profileFace, 'outer');
    if (profileEdges.some((h) => h.curve.type !== 'line' && !isConicCurve(h.curve))) return null;
    // Only a curved profile or a path with a curve gains anything here: a
    // polygon swept along a polyline stays the faceted sweep's, unless the
    // caller asks (`polygonOnPolyline`: mitered at its corners, every wall
    // flat, where the faceted strips cut the corners and twist off the
    // ground plane).
    if (!opts.polygonOnPolyline && !profileEdges.some((h) => h.curve.type !== 'line') && path.every((h) => h.curve.type === 'line')) return null;
    // A curved profile edge has no exact sweep along a turning curve: such
    // a path is followed along its chords.
    const curvedProfile = profileEdges.some((h) => h.curve.type !== 'line');
    // Placed where it stands: never along chords.
    if (opts.placed && curvedProfile && path.some((h) => h.curve.type !== 'line' && h.curve.type !== 'arc')) return null;
    const up = opts.placed?.up;
    // A curved profile placed where it stands takes a path of lines and
    // arcs only (above), which the stations carry exactly.
    const stations = (curvedProfile ? null : planPathStations(path, frameMode, { exactCurves: true, up }))
        ?? (opts.placed ? (curvedProfile ? planPathStations(path, frameMode, { up }) : null) : planPathStations(path, frameMode));
    if (!stations) return null;
    const basis = opts.placed?.basis ?? profileBasisOf(mesh, profileFace);
    if (!basis) return null;
    const basisMatrix = new Matrix4().makeBasis(basis.u, basis.v, basis.u.clone().cross(basis.v)).setPosition(basis.centroid);
    const toProfile = invertMatrix4(basisMatrix.clone());
    const placements = stations.frames.map((m) => m.clone().multiply(toProfile));
    // A polygon's walls are flat quads, each with its two rulings along the
    // run. A corner too tight for the profile miters a corner back past
    // the start of the run before it, a ruling turns round and its wall
    // crosses itself: no valid flat wall. Such a sweep stays faceted.
    if (opts.polygonOnPolyline && !rulingsAdvance(mesh.getFaceVertices(profileFace).map((v) => v.position), placements, stations.runs.length, basis.centroid)) return null;
    // Along a flat curve, every corner's offset must not fold where the
    // curve bends tighter than the corner reaches; else the chords again.
    if (stations.runs.some((r) => r.kind === 'offset')) {
        const authored = mesh.getFaceVertices(profileFace).map((v) => v.position);
        const ok = stations.runs.every((r, s) => r.kind !== 'offset' || planarCurveRims(r, authored.map((p) => p.clone().applyMatrix4(placements[s]))) !== null);
        if (!ok) {
            const chords = opts.placed ? null : planPathStations(path, frameMode);
            if (!chords) return null;
            return { placements: chords.frames.map((m) => m.clone().multiply(toProfile)), runs: chords.runs, closed: chords.closed, basis };
        }
    }
    return { placements, runs: stations.runs, closed: stations.closed, basis };
}

/**
 * Does every corner of the profile move forward along each straight run,
 * as the run's own center line does (no ruling of zero length or turned
 * round)?
 */
function rulingsAdvance(corners: readonly Vector3[], placements: readonly Matrix4[], runs: number, centroid: Vector3): boolean {
    const tol = toleranceContext.linear;
    for (let s = 0; s < runs; s++) {
        const from = placements[s];
        const to = placements[(s + 1) % placements.length];
        const along = centroid.clone().applyMatrix4(to).sub(centroid.clone().applyMatrix4(from));
        const length = along.length();
        if (!(length > tol)) return false;
        along.divideScalar(length);
        for (const c of corners) {
            const ruling = c.clone().applyMatrix4(to).sub(c.clone().applyMatrix4(from));
            if (!(ruling.dot(along) > tol)) return false;
        }
    }
    return true;
}

/**
 * The stations of a sweep along a path of lines and circular arcs (an
 * ellipse or Bézier on it followed exactly where it is flat and
 * `exactCurves` is asked, `SweepPlanarCurve.ts`, else along its chords),
 * decided before the
 * mesh changes: at each, the map from the carried frame's own axes (right,
 * up, forward, at its origin) into the world, mitered at a sharp corner; and
 * how each strip between two stations moves what is carried. `start` is
 * station 0's frame unmitered (a closed path whose seam is a corner miters
 * station 0). `null` when the path is not one this module carries (a sharp
 * corner beside an arc, a chord of a curve meeting an arc, a frame the mode
 * does not carry as the pieces do, a closed path whose frame comes back
 * turned). Reads the path only.
 * @internal
 */
export function planPathStations(
    path: readonly HalfEdge[],
    frameMode: FrameMode,
    opts: { exactCurves?: boolean; up?: Vector3 } = {},
): { frames: Matrix4[]; start: Matrix4; runs: Run[]; closed: boolean } | null {
    if (path.length === 0) return null;
    const pieces: PathPiece[] = [];
    for (const h of path) {
        const from = h.twin ? h.twin.vertex.position : null;
        if (!from) return null;
        const to = h.vertex.position;
        if (h.curve.type === 'line') pieces.push({ from: from.clone(), to: to.clone(), arc: null });
        else if (h.curve.type === 'arc') {
            const arc = arcTurn(h.curve, from, to);
            if (!arc) return null;
            pieces.push({ from: from.clone(), to: to.clone(), arc });
        } else if (opts.exactCurves && planarCurvePieces(h, from, to, frameMode)) {
            for (const p of planarCurvePieces(h, from, to, frameMode)!) pieces.push({ from: p.from, to: p.to, arc: null, curve: p.run });
        } else if (isProfileCurve(h.curve)) {
            // An ellipse or Bézier is followed along its chords, each
            // turning at most a few degrees, mitered where they meet: the
            // one faceted piece of the plan.
            const chords = curveChords(h);
            for (let i = 0; i + 1 < chords.length; i++) pieces.push({ from: chords[i], to: chords[i + 1], arc: null });
        } else return null;
    }

    // The path's own size, not its distance from the origin: scaled by
    // that, a 0.5 path past a northing of 5e6 read as closed and its end
    // was welded back onto its start. The coordinates' rounding is the floor.
    const ends = pieces.flatMap((p) => [p.from, p.to]);
    const linTol = Math.max(toleranceContext.linear, TOLERANCES.derivedFollowRel * scaleFor(ends), coordinateFloor(magnitudeFor(ends)));
    const closed = pieces[0].from.distanceTo(pieces[pieces.length - 1].to) <= linTol;

    const place = (f: Frame) => new Matrix4().makeBasis(f.right, f.up, f.forward).setPosition(f.origin);

    const tangentIn = (p: PathPiece) => tangentAt(p, 1);
    const tangentOut = (p: PathPiece) => tangentAt(p, 0);
    const sharp = (a: Vector3, b: Vector3) => a.dot(b) < 1 - TOLERANCES.tangentParallelism;

    // The frame carried along the path: constant on a line, turned with an
    // arc, turned by the least turn at a corner.
    let frame = fixedUpFrame(pieces[0].from, tangentOut(pieces[0]), opts.up);
    const start = frame;
    const frames: Matrix4[] = [];
    const runs: Run[] = [];
    const fixedUpOk = (f: Frame) => frameMode !== 'fixed-up' || sameFrame(f, fixedUpFrame(f.origin, f.forward));

    // Station 0: a closed path whose seam is a corner is mitered there.
    const seamSharp = closed && sharp(tangentIn(pieces[pieces.length - 1]), tangentOut(pieces[0]));
    if (seamSharp && (pieces[0].arc || pieces[pieces.length - 1].arc || pieces[0].curve || pieces[pieces.length - 1].curve)) return null;
    frames.push(place(frame));
    if (!fixedUpOk(frame)) return null;

    for (let k = 0; k < pieces.length; k++) {
        const p = pieces[k];
        if (p.arc) {
            const n = Math.max(1, Math.ceil(Math.abs(p.arc.angle) / MAX_STEP - TOLERANCES.derivedFollowRel));
            const step = p.arc.angle / n;
            const run: Run = { kind: 'arc', axis: { origin: p.arc.center.clone(), direction: p.arc.normal.clone() }, step };
            const turn = new Quaternion().setFromAxisAngle(p.arc.normal, step);
            for (let i = 1; i <= n; i++) {
                frame = turnFrame(frame, turn, p.arc.center);
                if (!fixedUpOk(frame)) return null;
                runs.push(run);
                const last = i === n && k === pieces.length - 1;
                if (!(last && closed)) frames.push(place(frame));
            }
        } else if (p.curve) {
            // Turned in the curve's plane by the tangent's turn, carried to its end.
            const t0 = planarCurveTangent(p.curve, 0), t1 = planarCurveTangent(p.curve, 1);
            const angle = libm.atan2(t0.clone().cross(t1).dot(p.curve.normal), t0.dot(t1));
            const turned = turnFrame(frame, new Quaternion().setFromAxisAngle(p.curve.normal, angle), frame.origin);
            frame = { ...turned, origin: p.to.clone() };
            if (!fixedUpOk(frame)) return null;
            runs.push(p.curve);
            const last = k === pieces.length - 1;
            if (!(last && closed)) frames.push(place(frame));
        } else {
            frame = { ...frame, origin: p.to.clone() };
            runs.push({ kind: 'line' });
            const last = k === pieces.length - 1;
            if (!(last && closed)) frames.push(place(frame));
        }
        // The joint at the end of this piece.
        const next = k + 1 < pieces.length ? pieces[k + 1] : closed ? pieces[0] : null;
        if (!next) continue;
        const tIn = tangentIn(p);
        const tOut = tangentOut(next);
        // Between two lines every bend is a corner, however slight (#1791):
        // a bend let go unturned left the profile square to the run before
        // it, and a closed path's frame did not come back.
        const lines = !(p.arc || next.arc || p.curve || next.curve);
        if (!lines && !sharp(tIn, tOut)) continue;
        if (!lines) return null;
        // A miter: the station at the corner is the incoming placement
        // carried along the incoming run onto the bisector plane.
        const corner = p.to;
        const miter = obliqueProjection(corner, tIn.clone().add(tOut).normalize(), tIn);
        const atCorner = miter.multiply(place(frame));
        frame = turnFrame(frame, new Quaternion().setFromUnitVectors(tIn, tOut), corner);
        if (!fixedUpOk(frame)) return null;
        if (k + 1 < pieces.length) frames[frames.length - 1] = atCorner;
        else frames[0] = atCorner;
    }
    // A closed path's frame must come back to where it started.
    if (closed && !sameFrame(frame, start)) return null;
    return { frames, start: place(start), runs, closed };
}

/**
 * The shortest in-plane first step of a sampled curved profile that can
 * seed its basis, as a fraction of the profile's extent (ADR-083 D2).
 */
const PROFILE_STEP_REL = PROFILE_FIRST_STEP_REL;

/**
 * The profile's authoring basis: the faceted sweep's
 * ({@link computeProfileBasis}, from the corners) for a polygon, and from
 * the boundary sampled along its curves for a profile with a curved edge
 * (a circle has one corner).
 * @internal
 */
export function profileBasisOf(mesh: HalfEdgeMesh, face: Face): ProfileBasis | null {
    const edges = mesh.getFaceHalfEdges(face, 'outer');
    if (edges.every((h) => h.curve.type === 'line')) {
        try {
            return computeProfileBasis(mesh, mesh.getFaceVertices(face));
        } catch {
            return null;
        }
    }
    const pts: Vector3[] = [];
    for (const h of edges) pts.push(...sampleHalfEdgeUniform(h, 17, mesh).slice(0, -1));
    if (pts.length < 3) return null;
    const centroid = new Vector3();
    const normal = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        normal.x += (a.y - b.y) * (a.z + b.z);
        normal.y += (a.z - b.z) * (a.x + b.x);
        normal.z += (a.x - b.x) * (a.y + b.y);
        centroid.add(a);
    }
    // The raw Newell ([L⁴]) against Family 5's deriver on the profile's
    // extent, 1e-12 at unit extent as `zeroVectorLength` was (ADR-083 Wave
    // 1): the unsquared constant refused any profile under ~5e-7 in area.
    if (normal.lengthSq() < degenerateLoopAreaFloorSq(pts, PATH_NORMAL_AREA_CALIBRATION)) return null;
    normal.normalize();
    centroid.divideScalar(pts.length);
    const u = pts[1].clone().sub(pts[0]);
    u.addScaledVector(normal, -u.dot(normal));
    // The first sample step in the plane, a squared length: against
    // `(1e-6 · L)²`, `L` the profile's extent (1e-12 at unit extent, as
    // `zeroVectorLength` was; ADR-083 Wave 2).
    const stepFloor = PROFILE_STEP_REL * scaleFor(pts);
    if (u.lengthSq() < stepFloor * stepFloor) return null;
    u.normalize();
    return { centroid, u, v: normal.clone().cross(u).normalize() };
}

/**
 * Build the exact sweep `plan` describes: the same strips the faceted
 * sweep makes, then each made exact. Returns the caps (`null` on a closed
 * path) and the side faces.
 * @internal
 */
export function sweepExact(
    mesh: HalfEdgeMesh,
    profileFace: Face,
    plan: ExactSweepPlan,
): { finalCap: Face | null; startCap: Face | null; sideFaces: Face[] } {
    // Each curved profile edge in pieces a run can turn exactly, the edges
    // made straight while the strips are built (as the revolve does).
    const segs = splitFaceProfile(mesh, profileFace, MAX_STEP);
    const profile = mesh.getFaceVertices(profileFace);
    const M = profile.length;
    const authored = profile.map((v) => v.position.clone());
    // Each segment's ends as profile indices.
    const ends = segs.map((sg) => [indexOf(authored, sg.a), indexOf(authored, sg.b)] as const);
    if (ends.some(([a, b]) => a < 0 || b < 0)) throw new Error('sweepExact: a profile segment does not meet the profile corners.');

    const baseOuterTwin = profileFace.outerLoop?.twin;
    if (!baseOuterTwin) throw new Error('sweepExact: the profile has no outer loop.');
    for (let j = 0; j < M; j++) profile[j].position.copy(authored[j]).applyMatrix4(plan.placements[0]);
    mesh.reindexFace(profileFace);
    reindexMovedVertices(mesh, new Set(profile.map((v) => v.id)));

    const rings: Vertex[][] = [profile];
    const strips: Face[][] = [];
    let current = profileFace;
    let ring = profile;
    for (let s = 1; s < plan.placements.length; s++) {
        const before = new Set(mesh.faces.keys());
        const out: { topFace?: Face } = {};
        const source = mesh.getFaceVertices(current, 'outer');
        const raw = mesh.extrudeFace(current, TOLERANCES.minExtrudeDistance, out);
        if (!out.topFace || raw.length !== M) throw new Error(`sweepExact: the strip to station ${s} did not form.`);
        const top = topVerticesInProfileOrder(ring, source, raw, 'sweepExact');
        for (let j = 0; j < M; j++) top[j].position.copy(authored[j]).applyMatrix4(plan.placements[s]);
        // The moved vertices and their edges too, not only the faces.
        reindexMovedVertices(mesh, new Set(top.map((v) => v.id)));
        const made: Face[] = [];
        for (const f of mesh.faces.values()) {
            if (before.has(f.id) || f === out.topFace) continue;
            made.push(f);
            mesh.reindexFace(f);
        }
        mesh.reindexFace(out.topFace);
        strips.push(made);
        rings.push(top);
        ring = top;
        current = out.topFace;
    }

    let startCap: Face | null = null;
    let finalCap: Face | null = current;
    if (plan.closed) {
        const edges = mesh.getFaceEdges(current, 'outer');
        for (const e of edges) e.face = null;
        mesh.faces.delete(current.id);
        mesh.spatialIndex.remove(current.id);
        const a = rings[0];
        const b = ring;
        const free = (from: Vertex, to: Vertex) => {
            const h = mesh.findHalfEdge(from, to);
            if (!h || h.face !== null) throw new Error('sweepExact: the seam ring is not free.');
            return h;
        };
        const aFree: HalfEdge[] = [];
        const bFree: HalfEdge[] = [];
        for (let j = 0; j < M; j++) {
            const jn = (j + 1) % M;
            aFree.push(free(a[jn], a[j]));
            bFree.push(free(b[j], b[jn]));
        }
        strips.push(mesh.weldSeamRingsToTube(a, aFree, b, bFree));
        finalCap = null;
    } else {
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
        startCap = baseOuterTwin.face;
    }

    // Arc runs: each a revolve piece about its axis, made exact with the
    // profile as it stands at the run's first station.
    for (let s = 0; s < plan.runs.length; ) {
        const run = plan.runs[s];
        if (run.kind !== 'arc') { s++; continue; }
        let e = s;
        const walls: Face[] = [];
        while (e < plan.runs.length && plan.runs[e] === run) walls.push(...strips[e++]);
        exactRevolutionWalls(mesh, walls, run.axis, run.step, segs.map((sg) => placedSegment(sg, plan.placements[s])));
        s = e;
    }
    // Every station edge a curved profile edge left straight takes that
    // edge's image there.
    for (let s = 0; s < rings.length; s++) {
        const r = s < plan.placements.length ? rings[s] : rings[0];
        for (let i = 0; i < segs.length; i++) {
            const c = segs[i].curve;
            if (!c) continue;
            const h = mesh.findHalfEdge(r[ends[i][0]], r[ends[i][1]]) ?? mesh.findHalfEdge(r[ends[i][1]], r[ends[i][0]]);
            if (!h || h.curve.type !== 'line') continue;
            const img = curveImage(c, plan.placements[s]);
            if (!img) throw new Error('sweepExact: a profile curve flattened at a station.');
            setEdgeCurve(h, img);
        }
    }
    // Track runs (a translation along a curved path piece): each long edge
    // of a strip is the piece moved to its corner; a wall between two
    // curved station edges is their translational patch.
    for (let s = 0; s < plan.runs.length; s++) {
        const run = plan.runs[s];
        if (run.kind !== 'track' || !run.curve) continue;
        const a = rings[s];
        const b = rings[s + 1];
        for (let j = 0; j < M; j++) {
            const h = mesh.findHalfEdge(a[j], b[j]) ?? mesh.findHalfEdge(b[j], a[j]);
            const img = trackImage(run, a[j].position);
            if (!h || !img) throw new Error('sweepExact: a strip edge along the path did not form.');
            setEdgeCurve(h, img);
        }
        for (let i = 0; i < segs.length; i++) {
            const c = segs[i].curve;
            if (!c) continue;
            const [ia, ib] = ends[i];
            const placed = placedSegment(segs[i], plan.placements[s]);
            const wall = strips[s].find((f) => {
                const vs = mesh.getFaceVertices(f, 'outer');
                return vs.includes(a[ia]) && vs.includes(a[ib]) && vs.includes(b[ia]) && vs.includes(b[ib]);
            });
            if (!wall || !placed.curve) continue;
            const corners = mesh.getFaceVertices(wall, 'outer').map((v) => v.position);
            const patch = translationPatch(placed.curve, placed.a, run, corners);
            if (!patch) throw new Error('sweepExact: a translational wall has no patch.');
            wall.surface = patch;
            mesh.reindexFace(wall);
        }
    }
    // Flat curve runs: each corner's edge its offset of the curve, the walls ruled between.
    for (let s = 0; s < plan.runs.length; s++) {
        const run = plan.runs[s];
        if (run.kind !== 'offset') continue;
        applyPlanarCurveRun(mesh, run, rings[s], s + 1 < rings.length ? rings[s + 1] : rings[0], strips[s]);
    }
    // Straight runs (and any arc-run wall left a quad): ruled between the
    // station edges, read now they carry their curves.
    const sideFaces = strips.flat().filter((f) => mesh.faces.has(f.id));
    for (const f of sideFaces) {
        if (f.surface.kind !== 'ruled' && f.surface.kind !== 'planar') continue;
        const hes = mesh.getFaceHalfEdges(f, 'outer');
        if (hes.length === 4 && hes.some((h) => h.curve.type !== 'line')) f.surface = makeQuadRuledSurface(hes);
    }
    // The caps are placed copies of the flat profile. One built as a quad
    // is tagged `ruled` (ADR-002), which may not have curved rulings: a
    // disc's four quarter arcs. It is the flat face it is.
    for (const cap of [startCap, finalCap]) {
        if (!cap || cap.surface.kind === 'planar') continue;
        cap.surface = { kind: 'planar' };
        mesh.reindexFace(cap);
    }
    // ADR-091 band 4: the record, so an edited ring re-fits the rest. A
    // profile of two corners has two edges between one pair of vertices,
    // which the re-fit could not tell apart: it stays ordinary geometry.
    if (M >= 3) {
        const kinds = plan.runs.map((r) => (r.kind === 'arc' ? 'arc' : r.kind === 'offset' ? 'offset' : r.kind === 'track' && r.curve ? 'track' : 'line'));
        recordSweep(mesh, rings, plan.placements.map((m) => invertiblePlacement(m, plan.basis)), kinds);
    }
    return { finalCap, startCap, sideFaces };
}

/**
 * `m` made invertible without changing what it does to the profile. The
 * profile lies in its basis plane, so only that plane's two directions
 * and its centroid act on it; a miter's placement projects onto the
 * corner's bisector plane and is singular, so it is given the plane's
 * normal taken square to that bisector plane. The record's station maps
 * invert placements.
 */
function invertiblePlacement(m: Matrix4, basis: ProfileBasis): Matrix4 {
    const b = new Matrix4().makeBasis(basis.u, basis.v, basis.u.clone().cross(basis.v)).setPosition(basis.centroid);
    // The placement in the profile's own axes: local `z = 0` is the profile.
    const local = m.clone().multiply(b);
    // The columns read straight from the elements: three's `extractBasis`
    // answers the identity for a singular matrix from three 0.182 on, and
    // a miter's placement is singular.
    const x = new Vector3().setFromMatrixColumn(local, 0);
    const y = new Vector3().setFromMatrixColumn(local, 1);
    const z = new Vector3().setFromMatrixColumn(local, 2);
    // The third column's reach off the image plane, against the
    // placement's own length scale.
    const scale = Math.sqrt(x.length() * y.length());
    const n = x.clone().cross(y).normalize();
    if (Math.abs(n.dot(z)) > TOLERANCES.sinThetaDegeneracy * scale) return m;
    const origin = new Vector3().setFromMatrixPosition(local);
    return new Matrix4().makeBasis(x, y, n.multiplyScalar(scale)).setPosition(origin).multiply(invertMatrix4(b.clone()));
}

/** A profile segment carried by `m`. */
function placedSegment(sg: ProfileSegment, m: Matrix4): ProfileSegment {
    const curve = sg.curve ? curveImage(sg.curve, m) : null;
    return { a: sg.a.clone().applyMatrix4(m), b: sg.b.clone().applyMatrix4(m), curve };
}

function indexOf(points: readonly Vector3[], p: Vector3): number {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < points.length; i++) {
        const d = points[i].distanceToSquared(p);
        if (d < bestD) { bestD = d; best = i; }
    }
    return bestD <= (toleranceContext.linear * 4) ** 2 + TOLERANCES.coincidentPathVertexLengthSq ? best : -1;
}

/**
 * An arc path edge walked from `from` to `to`, as a signed turn about its
 * normal through its center (`null` if its ends are not the arc's).
 */
function arcTurn(c: ArcCurve, from: Vector3, to: Vector3): PathPiece['arc'] {
    const n = c.normal.clone().normalize();
    const ref = c.refAxis.clone().normalize();
    const side = n.clone().cross(ref);
    const at = (t: number) => c.center.clone().addScaledVector(ref, c.radius * libm.cos(t)).addScaledVector(side, c.radius * libm.sin(t));
    const s = at(c.startAngle);
    const e = at(c.startAngle + c.sweepAngle);
    const tol = Math.max(toleranceContext.linear, TOLERANCES.derivedFollowRel * Math.max(1, c.radius)) * 16;
    if (s.distanceTo(from) <= tol && e.distanceTo(to) <= tol) return { center: c.center.clone(), normal: n, angle: c.sweepAngle };
    if (e.distanceTo(from) <= tol && s.distanceTo(to) <= tol) return { center: c.center.clone(), normal: n, angle: -c.sweepAngle };
    return null;
}

/** Most a chord of an ellipse or Bézier on the path turns from the next. */
const CURVED_PATH_CHORD_TURN = Math.PI / 24;
/** Most chords one such edge is followed along. */
const CURVED_PATH_MAX_CHORDS = 96;

/**
 * The points an ellipse or Bézier path edge is followed through, from its
 * origin to its end: as many chords as keep each turn from the last within
 * {@link CURVED_PATH_CHORD_TURN}.
 */
function curveChords(h: HalfEdge): Vector3[] {
    const probe = sampleHalfEdgeUniform(h, CURVED_PATH_MAX_CHORDS + 1);
    let turn = 0;
    for (let i = 1; i + 1 < probe.length; i++) {
        const a = probe[i].clone().sub(probe[i - 1]);
        const b = probe[i + 1].clone().sub(probe[i]);
        if (a.lengthSq() > 0 && b.lengthSq() > 0) turn += a.angleTo(b);
    }
    const n = Math.min(CURVED_PATH_MAX_CHORDS, Math.max(1, Math.ceil(turn / CURVED_PATH_CHORD_TURN)));
    return n === CURVED_PATH_MAX_CHORDS ? probe : sampleHalfEdgeUniform(h, n + 1);
}

/** The unit tangent of a path piece at its start (`t = 0`) or end (`t = 1`). */
function tangentAt(p: PathPiece, t: 0 | 1): Vector3 {
    if (p.curve) return planarCurveTangent(p.curve, t);
    if (!p.arc) return p.to.clone().sub(p.from).normalize();
    const at = t === 0 ? p.from : p.to;
    return p.arc.normal.clone().cross(at.clone().sub(p.arc.center)).multiplyScalar(Math.sign(p.arc.angle)).normalize();
}

/** `f` turned by `q` about the point `about`. */
function turnFrame(f: Frame, q: Quaternion, about: Vector3): Frame {
    return {
        origin: f.origin.clone().sub(about).applyQuaternion(q).add(about),
        right: f.right.clone().applyQuaternion(q),
        up: f.up.clone().applyQuaternion(q),
        forward: f.forward.clone().applyQuaternion(q),
    };
}

function sameFrame(a: Frame, b: Frame): boolean {
    const tol = TOLERANCES.sinThetaDegeneracy;
    return a.right.distanceTo(b.right) <= tol && a.up.distanceTo(b.up) <= tol && a.forward.distanceTo(b.forward) <= tol;
}

/** The projection along `along` onto the plane through `point` square to `normal`. */
function obliqueProjection(point: Vector3, normal: Vector3, along: Vector3): Matrix4 {
    const d = along.dot(normal);
    const t = along;
    const m = normal;
    // x ↦ x − t (x·m − point·m) / d
    const L = new Matrix4().set(
        1 - (t.x * m.x) / d, -(t.x * m.y) / d, -(t.x * m.z) / d, (t.x * point.dot(m)) / d,
        -(t.y * m.x) / d, 1 - (t.y * m.y) / d, -(t.y * m.z) / d, (t.y * point.dot(m)) / d,
        -(t.z * m.x) / d, -(t.z * m.y) / d, 1 - (t.z * m.z) / d, (t.z * point.dot(m)) / d,
        0, 0, 0, 1,
    );
    return L;
}
