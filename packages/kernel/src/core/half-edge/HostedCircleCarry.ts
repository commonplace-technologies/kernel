/**
 * ADR-107 Q3 (decision 2026-10-15) — put the circles drawn on a wall
 * back on the wall after a transform changed the wall.
 *
 * A circle drawn on a curved wall (a decal; the rims of an Offset bump) is
 * a `developed-arc` trim: a center in the wall's `(u, v)` and an
 * ON-SURFACE radius `r`, read through the wall's development. Development
 * is metric, so the image of such a circle under a map that is not a
 * similarity is not a circle on the image of the wall. The ruling: the
 * circle keeps its center in `(u, v)` and its on-surface radius on the
 * new wall, as Offset of a `trimmed-rail` face already carries what it
 * hosts. Under a similarity of the whole wall (factor `s`) the image IS a
 * circle, of radius `s·r`, and that is what it becomes; offsets (a bump's
 * height) scale the same way, and stay as they were otherwise.
 *
 * `CarryTransform` (eager) carries the rails; this module (lazy, in the
 * developed-arc chunk) then, for each wall whose rails changed:
 *
 *  1. rescales radii and offsets under a whole-wall similarity;
 *  2. picks the trim kind the wall now takes (a wall that stopped
 *     unrolling takes a geodesic circle, ADR-108 D7, and back);
 *  3. moves each ring's one vertex to the ring's start on the new wall;
 *  4. re-admits each circle with the imprint's own admission (inside the
 *     face it is a hole of, clear of every other loop, not wrapping the
 *     band) and checks every lifted rim against the wall's focal distance.
 *
 * A wall that fails any step is reported, with the refusal; the caller
 * (`CarryTransform`) has tried the whole carry on a copy first and leaves
 * such a wall as it was.
 *
 * Under a mirror that is a similarity of the whole wall the image is a circle too: its radius scales, and its lift is
 * negated with the scale, since the mirror turns the wall's front
 * (`S_u × S_v`) over; `MirrorPlacement.rewindForMirror` then turns the wall
 * back and negates the lift again.
 *
 * Not carried, and reported: a circle that is not a whole ring on its own
 * vertex (a sub-arc meeting another edge, ADR-108 K1), a lifted circle on
 * a wall that stopped unrolling, and a circle under a mirror that also
 * stretches the wall.
 * @internal
 */
import { say, sentences } from '../messages/say';
import { Vector3, type Matrix4 } from '../math/linear';
import { matrix4Determinant } from '../math/PinnedThreeMath';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { CarryCurves, CarryReport } from './CarryTransform';
import { TOLERANCES } from '../math/KernelTolerances';
import { isIntrinsicCircleTrim, type IntrinsicCircleTrim } from './EdgeCurve';
import { DevelopedTrimRejection } from './DevelopedArcCore';
import { RAIL_ACCESS, developSurfaceTrimHost, developedArcPoints } from './DevelopedArcHost';
import { readmitHostedCircle } from './DevelopedCircleImprint';
import { assertBelowFocal } from './DevelopedDiscBump';
import { railHostOf } from './RailHostView';
import { hasRails } from './FaceSurface';
import { CurveRewrite } from './EdgeCurveCopy';
import type { WritableRecord } from '../math/Writable';

/**
 * What the eager caller says about one wall whose rails changed.
 * @internal
 */
export interface HostedCircleHost {
    /** The face the trims name (`hostFaceId`). */
    hostId: string;
    /**
     * The factor of a similarity that took the WHOLE wall (both rails), or
     * `null` when the wall changed some other way (a stretch, one rim moved).
     */
    similarity: number | null;
    /** The map is a reflection. */
    mirror?: boolean;
}

/**
 * The lazy half registered with `DevelopedArcCore`.
 * @internal
 */
export interface HostedCircleCarryImpl {
    carry(
        mesh: HalfEdgeMesh,
        moved: ReadonlySet<string>,
        matrix: Matrix4,
        probe: boolean,
        carryCurves: CarryCurves,
    ): CarryReport;
    scaleImage(mesh: HalfEdgeMesh, s: number): void;
    replace(
        mesh: HalfEdgeMesh,
        hosts: readonly HostedCircleHost[],
        moved: ReadonlySet<string>,
    ): Map<string, DevelopedTrimRejection>;
}

const FULL_TURN = 2 * Math.PI;

function refuse(detail: string): DevelopedTrimRejection {
    return new DevelopedTrimRejection('stretch-unsupported', detail);
}

/** The rail face a trim on `host` is read on (a `trimmed-rail` face's view). */
function railFaceOf(host: Face): Face | null {
    if (host.surface.kind === 'trimmed-rail') return railHostOf(host);
    return hasRails(host.surface) ? host : null;
}

/** Each trim object hosted by `hostId`, with one of its half-edges. */
function trimsOf(mesh: HalfEdgeMesh, hostId: string): Map<IntrinsicCircleTrim, HalfEdge> {
    const out = new Map<IntrinsicCircleTrim, HalfEdge>();
    for (const he of mesh.halfEdges.values()) {
        const c = he.curve;
        if (isIntrinsicCircleTrim(c) && c.hostFaceId === hostId && !out.has(c)) out.set(c, he);
    }
    return out;
}

/** The face whose inner loop is this ring, and that loop's head. */
function holeOf(he: HalfEdge): { face: Face; own: HalfEdge } | null {
    for (const h of [he, he.twin]) {
        if (h?.face && h.face.innerLoops.includes(h)) return { face: h.face, own: h };
    }
    return null;
}

function replaceOne(mesh: HalfEdgeMesh, host: HostedCircleHost, moved: ReadonlySet<string>): DevelopedTrimRejection | null {
    const face = mesh.faces.get(host.hostId);
    if (!face) return refuse(/* internal */ 'the wall is not in the model');
    const railFace = railFaceOf(face);
    if (!railFace) return refuse(/* internal */ 'the wall no longer has a rail pair');
    let trims = trimsOf(mesh, host.hostId);
    for (const [trim, he] of trims) {
        if (!he.twin || he.twin.vertex !== he.vertex || Math.abs(Math.abs(trim.uvCurve.sweepAngle) - FULL_TURN) > TOLERANCES.developedFullSweep) {
            return refuse(/* internal */ 'a circle on it meets another edge');
        }
    }
    const lifted = [...trims.keys()].some((t) => (t.offset ?? 0) !== 0);

    // 1. A similarity of the whole wall: the image of a circle is a circle.
    // A mirror turns the wall's front over, so a lift is negated with it.
    const s = host.similarity;
    if (host.mirror) {
        if (s === null) return refuse(sentences(say('stretch-unsupported#mirror')));
        scaleCircles(mesh, s, host.hostId, -1);
    } else if (s !== null && s !== 1) scaleCircles(mesh, s, host.hostId);
    // The trims as they are now: a scale assigns new records.
    trims = trimsOf(mesh, host.hostId);

    // 2. The kind the wall now takes.
    const hd = developSurfaceTrimHost(railFace);
    let kind: 'developed-arc' | 'geodesic-circle';
    if (hd.ok) kind = 'developed-arc';
    else if (hd.reason === 'non-developable-host' && !lifted) kind = 'geodesic-circle';
    else if (hd.reason === 'non-developable-host') return refuse(/* internal */ 'the wall would no longer unroll under a raised or recessed circle');
    else return refuse(hd.detail);
    if ([...trims.keys()].some((t) => t.uvCurve.type !== kind)) {
        const rewrite = new CurveRewrite();
        for (const he of mesh.halfEdges.values()) {
            const c = he.curve;
            if (!isIntrinsicCircleTrim(c) || !trims.has(c) || c.uvCurve.type === kind) continue;
            const next = rewrite.take(he) as typeof c;
            if (next.uvCurve.type !== kind) next.uvCurve = { ...next.uvCurve, type: kind };
        }
        rewrite.commit();
        trims = trimsOf(mesh, host.hostId);
    }

    // 3. Each ring's vertex at the ring's start on the new wall. Under a
    // similarity a vertex that took the map is already there.
    for (const [trim, he] of trims) {
        const v = he.vertex;
        if (s !== null && moved.has(v.id)) continue;
        let p: Vector3;
        try {
            [p] = developedArcPoints(trim, railFace, RAIL_ACCESS, [0]);
        } catch (e) {
            return refuse(e instanceof Error ? e.message : String(e));
        }
        v.position.copy(p);
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
    }

    // 4. Each circle still fits; each lifted rim stays short of the focal
    // distance.
    for (const [trim, he] of trims) {
        const offset = trim.offset ?? 0;
        if (offset !== 0) {
            if (trim.uvCurve.type !== 'developed-arc') return refuse(/* internal */ 'a raised circle on a wall that does not unroll');
            try {
                assertBelowFocal(railFace, trim as Parameters<typeof assertBelowFocal>[1], offset);
            } catch (e) {
                if (e instanceof DevelopedTrimRejection) return e;
                throw e;
            }
            continue;
        }
        const hole = holeOf(he);
        if (!hole) continue;
        const r = readmitHostedCircle(mesh, hole.face, trim, hole.own);
        if (r instanceof DevelopedTrimRejection) return r;
    }
    return null;
}

/**
 * Radius of every circle on `hostId` (every wall when `null`) times `s`,
 * and its lift and the lift of every patch raised off it times `sign·s`:
 * the image of the circles under a similarity of factor `s` (`sign` −1
 * for a mirror, which turns the wall's front over).
 */
function scaleCircles(mesh: HalfEdgeMesh, s: number, hostId: string | null, sign: 1 | -1 = 1): void {
    // New records, assigned to every half-edge that holds each (`EdgeCurveCopy.ts`).
    const rewrite = new CurveRewrite();
    const seen = new Set<unknown>();
    for (const he of mesh.halfEdges.values()) {
        const was = he.curve;
        if (!isIntrinsicCircleTrim(was) || (hostId !== null && was.hostFaceId !== hostId)) continue;
        const c = rewrite.take(he) as WritableRecord<typeof was>;
        if (seen.has(c)) continue;
        seen.add(c);
        c.uvCurve = { ...c.uvCurve, radius: c.uvCurve.radius * s };
        if (c.offset !== undefined && c.offset !== 0) c.offset *= sign * s;
    }
    rewrite.commit();
    for (const f of mesh.faces.values()) {
        const fs = f.surface;
        if (fs.kind === 'host-patch' && fs.offset !== 0 && (hostId === null || fs.hostFaceId === hostId)) f.surface = { ...fs, offset: fs.offset * sign * s };
    }
}

/**
 * See the module header. Mutates `mesh`; returns the walls that failed,
 * by host id, with why. The caller runs it on a copy first.
 * @internal
 */
function replaceHostedCircles(
    mesh: HalfEdgeMesh,
    hosts: readonly HostedCircleHost[],
    moved: ReadonlySet<string>,
): Map<string, DevelopedTrimRejection> {
    const out = new Map<string, DevelopedTrimRejection>();
    for (const host of hosts) {
        const r = replaceOne(mesh, host, moved);
        if (r) out.set(host.hostId, r);
    }
    return out;
}

/**
 * The implementation registered with `DevelopedArcCore`.
 * @internal
 */
export const HOSTED_CIRCLE_CARRY_IMPL: HostedCircleCarryImpl = {
    carry: carryWithHostedCircles,
    scaleImage: (mesh, s) => scaleCircles(mesh, s, null),
    replace: replaceHostedCircles,
};

// ─── The carry (called by `CarryTransform`) ─────────────────────

/** The linear part's factor when `matrix` is a similarity (`mirror`: one that reverses orientation, else one that keeps it), else `null`. */
function similarityFactor(matrix: Matrix4, mirror = false): number | null {
    const e = matrix.elements;
    const c = [new Vector3(e[0], e[1], e[2]), new Vector3(e[4], e[5], e[6]), new Vector3(e[8], e[9], e[10])];
    const l = c.map((v) => v.length());
    const s = Math.max(...l);
    if (!(s > 0)) return null;
    const tol = TOLERANCES.carrySimilarityRel;
    if (l.some((x) => Math.abs(x - s) > tol * s)) return null;
    if (Math.abs(c[0].dot(c[1])) > tol * s * s || Math.abs(c[0].dot(c[2])) > tol * s * s
        || Math.abs(c[1].dot(c[2])) > tol * s * s) return null;
    return (c[0].clone().cross(c[1]).dot(c[2]) < 0) === mirror ? s : null;
}

/**
 * The walls that host circles drawn on them and that this carry changes:
 * a wall with a rail end among the moved vertices, or a `trimmed-rail`
 * face whose by-value rails are carried (every vertex on its loops moved).
 * `similarity` is the map's factor when it is a similarity that takes the
 * whole wall, else `null`.
 */
function circleHostsChangedBy(mesh: HalfEdgeMesh, moved: ReadonlySet<string>, matrix: Matrix4): HostedCircleHost[] {
    const hosting = new Set<string>();
    for (const he of mesh.halfEdges.values()) {
        if (isIntrinsicCircleTrim(he.curve)) hosting.add(he.curve.hostFaceId);
    }
    const mirror = matrix4Determinant(matrix) < 0;
    const factor = similarityFactor(matrix, mirror);
    const out: HostedCircleHost[] = [];
    for (const id of hosting) {
        const face = mesh.faces.get(id);
        if (!face) continue;
        const s = face.surface;
        let touched = false;
        let whole = false;
        if (hasRails(s)) {
            const ends = [s.railA, s.railB].flatMap((r) => [r.vertex, r.twin?.vertex]);
            touched = ends.some((v) => !!v && moved.has(v.id));
            whole = ends.every((v) => !!v && moved.has(v.id));
        } else if (s.kind === 'trimmed-rail') {
            touched = whole = mesh.getFaceHalfEdges(face, 'all').every((he) => moved.has(he.vertex.id));
        }
        if (touched) out.push({ hostId: id, similarity: whole ? factor : null, ...(mirror ? { mirror } : {}) });
    }
    return out;
}

/**
 * The carry with the circles on the walls it changes (see the module
 * header). The whole carry is tried on a copy first (with the vertices
 * where the caller puts them: a probe is asked before they move); a wall
 * whose circles cannot stay is left as before (`carryCurves` holds its
 * rails), and its circles are counted in `stretched` with the reason.
 * @internal
 */
function carryWithHostedCircles(
    mesh: HalfEdgeMesh,
    moved: ReadonlySet<string>,
    matrix: Matrix4,
    probe: boolean,
    carryCurves: CarryCurves,
): CarryReport {
    const none = new Set<string>();
    const hosts = circleHostsChangedBy(mesh, moved, matrix);
    if (hosts.length === 0) return carryCurves(mesh, moved, matrix, probe, none, none);
    const refused = new Map<string, string>();
    const trial = new HalfEdgeMesh();
    trial.fromJSON(mesh.toJSON());
    if (probe) {
        for (const id of moved) trial.vertices.get(id)?.position.applyMatrix4(matrix);
    }
    carryCurves(trial, moved, matrix, false, none, none);
    for (const [id, e] of replaceHostedCircles(trial, hosts, moved)) refused.set(id, e.message);
    const kept = new Set(refused.keys());
    const report = carryCurves(mesh, moved, matrix, probe, kept, kept);
    if (!probe) {
        const fine = hosts.filter((h) => !refused.has(h.hostId));
        if (fine.length > 0) replaceHostedCircles(mesh, fine, moved);
    }
    if (refused.size > 0) {
        const circles = new Set<unknown>();
        for (const he of mesh.halfEdges.values()) {
            if (isIntrinsicCircleTrim(he.curve) && refused.has(he.curve.hostFaceId)) circles.add(he.curve);
        }
        report.stretched += circles.size;
        report.refusal = refused.values().next().value;
    }
    return report;
}
