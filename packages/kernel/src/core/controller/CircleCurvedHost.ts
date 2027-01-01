/**
 * ADR-026 Phase 4c, slice 4c-6 — the Circle tool on a CURVED wall (§4c.9).
 *
 * The curved-host half of the circle tool, kept in its own module so it
 * rides in a lazy chunk with the developed-arc evaluator it drives
 * (`DevelopedCircleImprint` → `DevelopedArcTrim`). The circle tool loads it
 * when it activates with the
 * host's curved-circle gate on; with the gate off nothing here is ever
 * fetched. It lives in the core so the Circle verb
 * (`core/verbs/circleVerb.ts`) draws on a curved wall as the tool does.
 *
 * Pure functions over the kernel — no tool state. The tool holds a
 * {@link CurvedCircleHost} between the center click and the commit.
 *
 * All positions here are in the ACTIVE Context's local frame (the frame
 * of the mesh); the tool maps world ↔ local.
 *
 * @see ADR-026 §4c.9
 * @internal
 */
import { say, sentences } from '../messages/say';
import { railHostOf as railViewOf } from '../half-edge/RailHostView';
import type { Ray } from '../math/linear';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { isGeodesicCircleTrim, type IntrinsicCircleTrim } from '../half-edge/EdgeCurve';
import { hasRails } from '../half-edge/FaceSurface';
import { raycastFace } from '../half-edge/RuledSurface';
import { projectPointToRuledUV } from '../half-edge/PointLocation';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import { DevelopedTrimRejection, type DevelopedTrimRejectionReason } from '../half-edge/DevelopedArcCore';
import { RAIL_ACCESS, developSurfaceTrimHost, developedArcTrimPointsAt } from '../half-edge/DevelopedArcTrim';
import { geodesicRadiusTo, geodesicSurfaceOf } from '../half-edge/GeodesicCircleTrim';
import { checkDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { checkCircleOnWall, imprintCircleOnWall } from '../half-edge/DevelopedCircleCrossing';
import { developedRingInDomain } from '../half-edge/DevelopedArcCrossing';
import { geodesicRingInDomain } from '../half-edge/GeodesicArcCrossing';
import { relativeCoincidenceTolerance } from '../math/ScaleRelativeTolerance';
import { developPoint, developedPartials, type AnyDevelopment } from '../math/RuledDevelopment';
import { geodesicLog } from '../math/GeodesicCircle';
import * as libm from '../math/fdlibm';
import { APPROXIMATION_REL, PARAM_RESOLUTION, UNIT_ZERO } from '../math/tolerances/basis';
import { CURVED_PICK_ON_SURFACE_REL, PARAM_FD_STEP } from '../math/tolerances/other';
import { hypot2 } from '../math/hypot';

/**
 * A refusal the tool shows: the kernel's typed reason and its
 * toast-ready sentence.
 * @internal
 */
export interface CurvedCircleRefusal {
    reason: DevelopedTrimRejectionReason;
    message: string;
}

/**
 * The curved host a center click resolved.
 * @internal
 */
export interface CurvedCircleHost {
    /** The face the circle imprints on: the rail host, or a `host-patch` on it. */
    faceId: string;
    /** The rail-pair face whose surface carries the circle. */
    railHostId: string;
    /** The rail host's development; `null` on a wall that does not unroll
     * (ADR-108 D7), where the circle is a geodesic circle. */
    dev: AnyDevelopment | null;
    /** Which circle the wall takes (ADR-108 D7). */
    kind: 'developed-arc' | 'geodesic-circle';
    /** The wall's `u` wraps (a full band). */
    closed: boolean;
    /** The wall's size, the tolerance anchor. */
    scale: number;
    /** The center on the rail host, `(u, v)`, `u` canonical. */
    center: [number, number];
    /** `S(center)` — the center ON the surface (local frame). */
    centerLocal: Vector3;
}

/**
 * What a center click on a curved face resolves to: a host, a refusal the
 * tool shows at the click (the host has no v1 development — the person
 * never gets to draw a circle that will be refused on commit), or `null`
 * when the face is not a curved face this path handles.
 * @internal
 */
export type CurvedCenterResolution =
    | { ok: true; host: CurvedCircleHost }
    | { ok: false; refusal: CurvedCircleRefusal }
    | null;

/** Scale-relative tolerance for "this snapped point lies on the surface". */
const ON_SURFACE_REL = APPROXIMATION_REL;

/**
 * Scale-relative tolerance for "this pick lies on the surface". A pick
 * lands on the strip's TESSELLATION, which sags off the true surface by
 * up to its chord error; the point is projected onto the exact surface
 * afterwards, so this only rejects gross misses.
 */
const PICK_ON_SURFACE_REL = CURVED_PICK_ON_SURFACE_REL;

/** Samples in the on-surface preview ring. */
const PREVIEW_SAMPLES = 96;

/**
 * Is `face` a curved face this path handles — a rail-pair face, or a
 * `host-patch` lying on one? (The caller has already offered the face to
 * the planar path, so a flat ruled quad never reaches here.)
 * @internal
 */
export function isCurvedCircleCandidate(face: Face): boolean {
    return hasRails(face.surface) || face.surface.kind === 'host-patch' || face.surface.kind === 'trimmed-rail';
}

/**
 * The rail host of a candidate face, or `null`: the face whose rails give
 * the surface. A `trimmed-rail` face (ADR-026 §G slice 3), or a patch on
 * one, is read through its rail view (`RailHostView`), which has the
 * face's id but is not the face in the mesh.
 */
function railHostOf(mesh: HalfEdgeMesh, face: Face): Face | null {
    if (face.surface.kind === 'host-patch') return railViewOf(mesh.faces.get(face.surface.hostFaceId));
    return railViewOf(face);
}

/** The rail host with id `id`, for reading the surface. */
function surfaceHostById(mesh: HalfEdgeMesh, id: string): Face | null {
    return railViewOf(mesh.faces.get(id));
}

/** `S(u, v) = (1 − v)·A(u) + v·B(1 − u)` — the SurfaceTrim convention. */
function surfacePoint(host: Face, u: number, v: number): Vector3 {
    if (!hasRails(host.surface)) return new Vector3();
    const [a] = sampleHalfEdgeAtParameters(host.surface.railA, [u]);
    const [b] = sampleHalfEdgeAtParameters(host.surface.railB, [1 - u]);
    return a.multiplyScalar(1 - v).addScaledVector(b, v);
}

/**
 * Pull a pick on the strip's TESSELLATION onto the exact surface along the
 * ray: repeatedly project onto the surface and re-intersect the ray with
 * the tangent plane there (Newton on `S(u, v) = o + t·d`, quadratic). A
 * tessellation hit sags off the surface by the chord error, and seen
 * obliquely that sag shifts the surface point sideways — millimeters of
 * radius on a 5 m wall, where the preview must sit under the cursor.
 */
function refineOntoSurface(host: Face, ray: Ray, hit: Vector3): Vector3 {
    if (!hasRails(host.surface)) return hit;
    const p = hit.clone();
    for (let i = 0; i < 6; i++) {
        const uv = projectPointToRuledUV(p, host);
        if (!uv) break;
        const h = PARAM_FD_STEP;
        const s = surfacePoint(host, uv.u, uv.v);
        const su = surfacePoint(host, uv.u + h, uv.v).sub(surfacePoint(host, uv.u - h, uv.v));
        const sv = surfacePoint(host, uv.u, 1).sub(surfacePoint(host, uv.u, 0));
        const n = su.cross(sv);
        const dn = ray.direction.dot(n);
        if (!(n.lengthSq() > 0) || Math.abs(dn) < UNIT_ZERO * n.length() * ray.direction.length()) break;
        const t = s.clone().sub(ray.origin).dot(n) / dn;
        const next = ray.origin.clone().addScaledVector(ray.direction, t);
        const moved = next.distanceTo(p);
        p.copy(next);
        if (moved <= UNIT_ZERO * Math.max(1, p.length())) break;
    }
    return p;
}

/** `(u, v)` of a local point on the rail host, `null` when it is off the surface or its domain. */
function uvOnHost(host: Face, closed: boolean, p: Vector3, tol: number): [number, number] | null {
    const uv = projectPointToRuledUV(p, host);
    if (!uv || !(uv.distSq <= tol * tol)) return null;
    const eps = PARAM_RESOLUTION;
    if (uv.v < -eps || uv.v > 1 + eps) return null;
    if (!closed && (uv.u < -eps || uv.u > 1 + eps)) return null;
    return [uv.u, uv.v];
}

/**
 * Resolve a center click on `face` (a {@link isCurvedCircleCandidate}) at
 * the local point `hit` (the pick on the face's tessellation, pulled onto
 * the exact surface along `ray` when given). A snapped position
 * is preferred when it lies on the surface.
 * @internal
 */
export function resolveCurvedCenter(
    mesh: HalfEdgeMesh,
    face: Face,
    hit: Vector3,
    snapped: Vector3 | null,
    ray: Ray | null = null,
): CurvedCenterResolution {
    if (!isCurvedCircleCandidate(face)) return null;
    if (face.surface.kind === 'host-patch' && face.surface.offset !== 0) {
        return {
            ok: false,
            refusal: { reason: 'host-kind-unsupported', message: sentences(say('host-kind-unsupported#circle-drawn')) },
        };
    }
    const railHost = railHostOf(mesh, face);
    if (!railHost) {
        return {
            ok: false,
            refusal: { reason: 'host-kind-unsupported', message: sentences(say('host-kind-unsupported#circle-curved-face')) },
        };
    }
    // The host's development decides at the click (§4c.9 step 1). The
    // radius-independent refusals come straight from the imprint's own
    // dry run, so the wording is the one the imprint would throw.
    const hd = developSurfaceTrimHost(railHost);
    // ADR-108 D7 — a wall that does not unroll takes a geodesic circle.
    const geodesic = !hd.ok && hd.reason === 'non-developable-host' ? geodesicSurfaceOf(railHost, RAIL_ACCESS) : null;
    if (!hd.ok && !geodesic) {
        const refusal = checkDevelopedCircle(mesh, face, [0.5, 0.5], 1);
        return {
            ok: false,
            refusal: refusal
                ? { reason: refusal.reason, message: refusal.message }
                : { reason: 'development-deferred', message: hd.detail },
        };
    }
    const dev = hd.ok ? hd.development : null;
    const closed = dev ? dev.closed : geodesic!.surface.closed;
    const scale = dev ? dev.scale : geodesic!.surface.scale;
    let uv = snapped ? uvOnHost(railHost, closed, snapped, ON_SURFACE_REL * Math.max(1, scale)) : null;
    uv ??= uvOnHost(railHost, closed, ray ? refineOntoSurface(railHost, ray, hit) : hit, PICK_ON_SURFACE_REL * scale);
    if (!uv) {
        return { ok: false, refusal: { reason: 'exits-host-face', message: sentences(say('exits-host-face#center-face')) } };
    }
    const u = closed ? uv[0] - Math.floor(uv[0]) : uv[0];
    const center: [number, number] = [u >= 1 ? 0 : u, uv[1]];
    return {
        ok: true,
        host: {
            faceId: face.id,
            railHostId: railHost.id,
            dev,
            kind: dev ? 'developed-arc' : 'geodesic-circle',
            closed,
            scale,
            center,
            centerLocal: surfacePoint(railHost, center[0], center[1]),
        },
    };
}

/**
 * The developed (on-surface) distance from the center to the local point
 * `p` on the rail host — the radius the drag sets (§4c.9 step 2). On a
 * wall that does not unroll it is the geodesic distance (ADR-108 D7, the
 * inverse of the exponential map). `null` when `p` is not on the rail
 * host.
 * @internal
 */
export function developedRadiusTo(mesh: HalfEdgeMesh, host: CurvedCircleHost, p: Vector3): number | null {
    const railHost = surfaceHostById(mesh, host.railHostId);
    if (!railHost) return null;
    const uv = uvOnHost(railHost, host.closed, p, PICK_ON_SURFACE_REL * host.scale);
    if (!uv) return null;
    const [uc, vc] = host.center;
    if (!host.dev) return geodesicRadiusTo(railHost, host.center, uv, RAIL_ACCESS);
    // Measure the short way round a closed band.
    const u = host.dev.closed ? uv[0] + Math.round(uc - uv[0]) : uv[0];
    const a = developPoint(host.dev, uc, vc);
    const b = developPoint(host.dev, u, uv[1]);
    return hypot2(b.x - a.x, b.y - a.y);
}

/**
 * Where the local point `p` lies about the center on the rail host: its
 * developed (on-surface) distance and its angle, from the developed
 * `+∂S/∂u` at the center, counter-clockwise about the host's front (a
 * developed arc's `startAngle`). On a wall that does not unroll, the
 * geodesic distance and angle (ADR-108 D7, the inverse of the exponential
 * map). `null` when `p` is not on the rail host.
 * @internal
 */
export function polarOnHost(mesh: HalfEdgeMesh, host: CurvedCircleHost, p: Vector3): { distance: number; angle: number } | null {
    const railHost = surfaceHostById(mesh, host.railHostId);
    if (!railHost) return null;
    const uv = uvOnHost(railHost, host.closed, p, ON_SURFACE_REL * Math.max(1, host.scale));
    if (!uv) return null;
    const [uc, vc] = host.center;
    if (!host.dev) {
        const sk = geodesicSurfaceOf(railHost, RAIL_ACCESS);
        const log = sk ? geodesicLog(sk.surface, host.center, uv) : null;
        return log ? { distance: log.distance, angle: log.angle } : null;
    }
    // The short way round a closed band.
    const u = host.dev.closed ? uv[0] + Math.round(uc - uv[0]) : uv[0];
    const a = developPoint(host.dev, uc, vc);
    const b = developPoint(host.dev, u, uv[1]);
    const { du } = developedPartials(host.dev, uc, vc);
    const len = hypot2(du.x, du.y);
    if (!(len > 0)) return null;
    const x = b.x - a.x, y = b.y - a.y;
    const e1x = du.x / len, e1y = du.y / len;
    // ê₂ = ê₁ turned +90° (counter-clockwise about the host's front).
    return { distance: hypot2(x, y), angle: libm.atan2(x * -e1y + y * e1x, x * e1x + y * e1y) };
}

/**
 * Where the cursor ray meets the rail host's surface (local frame): the
 * nearest hit on the rail host or on any `host-patch` lying on it at
 * offset 0 (an existing decal is still the same surface — the radius
 * drag must not fall through it to the far side of the wall). `null` when
 * the ray misses the host.
 * @internal
 */
export function rayOnRailHost(mesh: HalfEdgeMesh, host: CurvedCircleHost, ray: Ray): Vector3 | null {
    const railHost = mesh.faces.get(host.railHostId);
    if (!railHost) return null;
    let best: Vector3 | null = null;
    let bestDist = Infinity;
    const hit = new Vector3();
    for (const face of mesh.faces.values()) {
        const onHost = face === railHost
            || (face.surface.kind === 'host-patch' && face.surface.hostFaceId === railHost.id && face.surface.offset === 0);
        if (!onHost) continue;
        if (!raycastFace(face, mesh.getFaceVertices(face), ray, hit)) continue;
        const d = hit.distanceTo(ray.origin);
        if (d < bestDist) {
            bestDist = d;
            best = hit.clone();
        }
    }
    const surface = surfaceHostById(mesh, host.railHostId);
    return best ? (surface ? refineOntoSurface(surface, ray, best) : best) : null;
}

/** The trim descriptor the imprint would build. */
function candidateTrim(host: CurvedCircleHost, radius: number): IntrinsicCircleTrim {
    const circle = { center: [host.center[0], host.center[1]] as [number, number], radius, startAngle: 0, sweepAngle: 2 * Math.PI };
    return host.kind === 'geodesic-circle'
        ? { type: 'surface-trim', hostFaceId: host.railHostId, uvCurve: { type: 'geodesic-circle', ...circle } }
        : { type: 'surface-trim', hostFaceId: host.railHostId, uvCurve: { type: 'developed-arc', ...circle } };
}

/**
 * Would the imprint accept this radius? `null` = yes; otherwise the
 * refusal the imprint would throw (§4c.9 step 3: the preview goes red and
 * commit is disabled).
 * @internal
 */
export function checkCurvedCircle(mesh: HalfEdgeMesh, host: CurvedCircleHost, radius: number): CurvedCircleRefusal | null {
    const face = mesh.faces.get(host.faceId);
    if (!face) return { reason: 'face-not-in-mesh', message: sentences(say('face-not-in-mesh#face-longer-model')) };
    // ADR-026 4c-X — a circle that crosses an edge, runs off the wall or
    // meets the seam is imprinted with its crossings: no longer refused.
    const r = checkCircleOnWall(mesh, face, host.center, radius);
    return r ? { reason: r.reason, message: r.message } : null;
}

/**
 * The on-surface ring (local frame, closed polyline) at preview density.
 * Evaluated even for a refused radius, so the red preview shows WHY; empty
 * when the ring has no pre-image (a cone ring through its apex).
 * @internal
 */
export function previewRingLocal(mesh: HalfEdgeMesh, host: CurvedCircleHost, radius: number): Vector3[] {
    const railHost = surfaceHostById(mesh, host.railHostId);
    if (!railHost || !(radius > 0)) return [];
    const trim = candidateTrim(host, radius);
    try {
        // ADR-026 4c-X — a circle that runs off the wall is drawn up to the
        // wall's edge: its stretches on the wall, joined along the edge (the
        // outline of what the imprint will draw).
        // (On a wall that does not unroll, the geodesic ring's own stretches.)
        const iv = host.dev && trim.uvCurve.type === 'developed-arc'
            ? developedRingInDomain(host.dev, trim.uvCurve, relativeCoincidenceTolerance(host.dev.scale))
            : isGeodesicCircleTrim(trim) ? geodesicRingInDomain(trim, railHost, RAIL_ACCESS) : null;
        if (iv !== null && iv !== 'whole' && iv.length > 0) {
            const ts: number[] = [];
            for (const [t0, t1] of iv) {
                const n = Math.max(8, Math.ceil(PREVIEW_SAMPLES * (t1 - t0)));
                for (let i = 0; i <= n; i++) ts.push(t0 + ((t1 - t0) * i) / n);
            }
            const pts = developedArcTrimPointsAt(trim, railHost, ts);
            pts.push(pts[0].clone());
            return pts;
        }
        const ts = Array.from({ length: PREVIEW_SAMPLES + 1 }, (_, i) => i / PREVIEW_SAMPLES);
        return developedArcTrimPointsAt(trim, railHost, ts);
    } catch {
        return [];
    }
}

/**
 * Imprint the circle (§4c.9 step 4), its one vertex at `startAngle`
 * ({@link polarOnHost}; default 0). Must run inside a `SnapshotCommand`.
 * Returns the produced half-edges for lineage stamping.
 * @throws {DevelopedTrimRejection} when refused; the mesh is untouched.
 * @internal
 */
export function imprintCurvedCircle(mesh: HalfEdgeMesh, host: CurvedCircleHost, radius: number, startAngle?: number): HalfEdge[] {
    const face = mesh.faces.get(host.faceId);
    if (!face) throw new DevelopedTrimRejection('face-not-in-mesh', sentences(say('face-not-in-mesh#face-longer-model')));
    const res = imprintCircleOnWall(mesh, face, host.center, radius, startAngle === undefined ? {} : { startAngle });
    return res.edges;
}
