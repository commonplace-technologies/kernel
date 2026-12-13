/**
 * ADR-026 Phase 4c, slice 4c-7 — the Offset BUMP of a developed-circle
 * disc (a decal imprinted on a curved wall by `imprintDevelopedCircle`).
 *
 * Pushing the disc along the wall's normal field builds (ADR §4c.8):
 *
 *  - a TOP RIM: the same `developed-arc` descriptor with `offset = d` —
 *    the ring `S(uv(t)) + d·N(uv(t))`, carried exactly by the descriptor
 *    rather than by moved vertices;
 *  - a SIDE WALL: a `ruled` face whose two rails are the two rims (offset
 *    `o₀` and `o₀ + d`). Rail A walks the ring forward, rail B in reverse,
 *    so the ruled pairing `A(u) ↔ B(1 − u)` joins the SAME ring parameter
 *    at both offsets: every ruling is the normal segment `S + s·N`,
 *    `s ∈ [o₀, o₀ + d]`;
 *  - a TOP CAP: a `host-patch` with `offset = o₀ + d`.
 *
 * Topology `ΔV = 1, ΔE = 2, ΔF = 1` (the disc face is replaced by wall +
 * cap), so `Δχ = 0` and the genus is unchanged. On a cylinder of radius
 * `R` the cap is the disc on the coaxial cylinder of radius `R + d`, whose
 * development is the disc's stretched by `(R + d)/R` along the
 * circumference: area `πr²·(1 + d/R)`.
 *
 * **The focal guard.** An offset that reaches the host's focal distance
 * over the disc folds the offset surface (`d = −R` collapses a cylinder's
 * offset onto its axis). For the v1 host classes (surfaces of revolution)
 * the focal point of a surface point `P` along its normal is where the
 * normal line meets the axis, at distance `ρ(P)/|n_r|` (`ρ` the distance
 * to the axis, `n_r` the normal's radial component — `1` on a cylinder,
 * `cos α` on a cone), on the side the normal points toward the axis. The
 * guard is the minimum over the disc (attained on the ring, since `ρ` is
 * linear in `v`); a total offset at or past it is refused with
 * `offset-past-focal`.
 *
 * **A geodesic disc (ADR-108 D7).** A circle on a wall that does not
 * unroll bumps the same way: the top rim is the same `geodesic-circle`
 * with `offset = d` (the ring's `(u, v)`, lifted along the wall's unit
 * front normal there), the wall and the cap as above. Such a wall has
 * `K < 0`, so its two principal curvatures have opposite signs and the
 * offset surface folds on BOTH sides: the guard is `min 1/κ` over the
 * disc for each sign, read off the surface's first and second fundamental
 * forms (`HostSurfaceView.principalCurvatures`) at the ring's samples, its
 * center and a grid over its inside — a sampled bound.
 *
 * **Off the first-paint path.** This module rides in the developed-arc
 * evaluator's lazy chunk (`DEVELOPED_ARC_IMPL.bump`); `extrudeFace`
 * reaches it through the registry. A mesh holds a `host-patch` disc only
 * after that chunk has loaded.
 *
 * @see ADR-026 §4c.8
 * @internal
 */
import { newFace, newHalfEdge } from './KernelJournal';
import { writeRingFromThreading } from './VertexRing';
import { newEntityId } from './EntityId';
import { Ray, Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import {
    bindSurfaceTrimHost,
    isIntrinsicCircleTrim,
    isSurfaceTrim,
    type ArcCurve,
    type EllipseCurve,
    type IntrinsicCircleTrim,
} from './EdgeCurve';
import {
    DevelopedTrimRejection,
    developedArcImplOrNull,
    selfLoopTrimForward,
    type DevelopedArcImpl,
    type HostSurfaceView,
} from './DevelopedArcCore';
import type { HostDevelopment } from './DevelopedArcTrim';
import { raycastFace } from './RuledSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { discDrillFrame, discGraphConditionRefusal, healDevelopedDisc } from './DevelopedDiscThroughCut';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { developedDiscOf, type DevelopedDisc } from './DevelopedDisc';
import { WALL_PROBE_NUDGE_REL } from '../math/tolerances/halfEdge';
import { renderDeviationFor, surfaceTrimSize } from './RenderDeviation';
import { cutBumpWallAt, ringPieceWalksForward } from './BumpWallCut';
import { rewriteEdgeCurve } from './EdgeCurveCopy';

// This module is reached through `DEVELOPED_ARC_IMPL.bump` and reads the
// evaluator back through the same registry, never by a static import of
// `DevelopedArcTrim` (which imports THIS module: a cycle).
function impl(): DevelopedArcImpl {
    const i = developedArcImplOrNull();
    if (!i) throw new Error('DevelopedDiscBump: the developed-arc evaluator is not registered');
    return i;
}
const developSurfaceTrimHost = (host: Face): HostDevelopment => impl().developHost(host);
const hostSurface = (host: Face): HostSurfaceView | null => impl().hostSurface(host);
const developedArcPoints = (trim: IntrinsicCircleTrim, host: Face, ts: readonly number[]): Vector3[] =>
    impl().developedArcPoints(trim, host, ts);
const developedArcUVSamples = (trim: IntrinsicCircleTrim, host: Face, dev: number): Array<[number, number]> =>
    impl().developedArcUVSamples(trim, host, dev);

// ─── Recognizing a disc ─────────────────────────────────────────

export { developedDiscOf, type DevelopedDisc } from './DevelopedDisc';

/**
 * Is `face` the side wall of a bump — a `ruled` face whose two rails are
 * `surface-trim`s? (The eager twin of this predicate is
 * `HostPatchCore.isTrimRailWall`.)
 * @internal
 */
export function isBumpWall(face: Face): boolean {
    const s = face.surface;
    return s.kind === 'ruled' && isSurfaceTrim(s.railA.curve) && isSurfaceTrim(s.railB.curve);
}

// ─── Geometry ───────────────────────────────────────────────────

/**
 * Relative slack on offsets along the host normal (ADR-083 D1: a ratio of
 * two lengths on the same normal line, so dimensionless).
 *
 *  - The focal guard refuses `|o| ≥ limit·(1 − OFFSET_REL)`, so an offset
 *    exactly AT the focal distance (the degenerate surface) is refused
 *    whichever way the last bit of `limit` rounds, while
 *    `limit·(1 − 1e-6)` still passes.
 *  - A cap pushed back to within this fraction of its bump's height is ON
 *    its base (a zero-height wall), and is refused.
 *  - The wall-depth probe starts this fraction of the model's scale off
 *    the disc (floored at `TOLERANCES.rayParity`), clear of the faces it
 *    lies on.
 */
const OFFSET_REL = WALL_PROBE_NUDGE_REL;

/**
 * The host's focal limits over a disc: the offset surface `S + o·n̂` folds
 * once a TOTAL offset `o` reaches `toFront` along the host's front, or
 * `toBack` against it (`Infinity` where it never does). A developable host
 * curves one way only, so one of the two is infinite; a wall that does not
 * unroll (`K < 0`, ADR-108 D7) curves both ways and folds on both sides.
 * @internal
 */
export interface FocalLimit {
    /** Focal distance along `+n̂`, world units. */
    toFront: number;
    /** Focal distance along `−n̂`, world units. */
    toBack: number;
}

/** Interior grid (per side) the focal guard samples on a wall that does not unroll. */
const FOCAL_GRID = 15;

/**
 * See {@link FocalLimit}. `null` when the host is not a surface the ring
 * evaluator reads, or never folds over the disc.
 * @internal
 */
export function discFocalLimit(host: Face, trim: IntrinsicCircleTrim): FocalLimit | null {
    const ring = developedArcUVSamples(trim, host, renderDeviationFor(surfaceTrimSize(trim)));
    return focalLimitOver(host, ring, [trim.uvCurve.center[0], trim.uvCurve.center[1]]);
}

/**
 * {@link FocalLimit} over the region of `host` inside the closed `(u, v)`
 * polygon `ring`, `inside` a point of it (a disc's center; ADR-026 4c-X, a
 * point inside a piece of a split circle).
 * @internal
 */
export function focalLimitOver(host: Face, ring: ReadonlyArray<[number, number]>, inside: [number, number]): FocalLimit | null {
    const hd = developSurfaceTrimHost(host);
    if (hd.ok) {
        // The offset surface S + d·N folds where d·κ reaches 1, κ the non-zero
        // principal curvature: the focal distance is min 1/|κ| over the disc,
        // on the side the surface curves toward. On a cylinder and a cone that
        // is ρ/|n_r| (R, ρ/cos α), on the side away from the axis; on a torsal
        // host it is read off the surface's own curvature (4c-T).
        const uvs = [...ring, inside];
        let limit = Infinity;
        let side: 1 | -1 = -1;
        for (let i = uvs.length - 1; i >= 0; i--) {
            const [u, v] = uvs[i];
            const k = hd.signedNormalCurvature(u, v);
            if (!(Math.abs(k) > TOLERANCES.zeroVectorLength)) continue;
            // The inside point (visited first) fixes the side: over a disc the
            // curvature keeps one sign (the host is torsal and has no
            // inflection inside an admissible disc).
            if (i === uvs.length - 1) side = k < 0 ? -1 : 1;
            limit = Math.min(limit, 1 / Math.abs(k));
        }
        if (!Number.isFinite(limit)) return null;
        return side > 0 ? { toFront: limit, toBack: Infinity } : { toFront: Infinity, toBack: limit };
    }
    // ADR-108 D7 — a wall that does not unroll: both principal curvatures,
    // at the ring's samples, its center and a grid over its inside (the
    // largest |κ| need not be on the ring: on a hypar it is at the saddle
    // point). A sampled bound, like the ring check.
    const view = hostSurface(host);
    if (!view) return null;
    const samples: Array<[number, number]> = [...ring, inside];
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [u, v] of ring) {
        u0 = Math.min(u0, u); u1 = Math.max(u1, u);
        v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    for (let i = 1; i < FOCAL_GRID; i++) {
        for (let j = 1; j < FOCAL_GRID; j++) {
            const u = u0 + ((u1 - u0) * i) / FOCAL_GRID;
            const v = v0 + ((v1 - v0) * j) / FOCAL_GRID;
            if (insideRing(ring, u, v)) samples.push([u, v]);
        }
    }
    let toFront = Infinity, toBack = Infinity;
    for (const [u, v] of samples) {
        const k = view.principalCurvatures(u, v);
        if (!k) continue;
        if (k[1] > TOLERANCES.zeroVectorLength) toFront = Math.min(toFront, 1 / k[1]);
        if (k[0] < -TOLERANCES.zeroVectorLength) toBack = Math.min(toBack, -1 / k[0]);
    }
    return Number.isFinite(toFront) || Number.isFinite(toBack) ? { toFront, toBack } : null;
}

/**
 * Even-odd: `(u, v)` inside the closed `(u, v)` polygon `ring`.
 * @internal
 */
export function insideRing(ring: ReadonlyArray<[number, number]>, u: number, v: number): boolean {
    let odd = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ui, vi] = ring[i];
        const [uj, vj] = ring[j];
        if ((vi > v) !== (vj > v) && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) odd = !odd;
    }
    return odd;
}

/**
 * Throw `offset-past-focal` when a TOTAL normal offset `o` would fold the
 * offset surface over the disc.
 * @internal
 */
export function assertBelowFocal(host: Face, trim: IntrinsicCircleTrim | FocalLimit | null, o: number): void {
    const fl = trim && 'toFront' in trim ? trim : trim ? discFocalLimit(host, trim) : null;
    const limit = !fl ? Infinity : o > 0 ? fl.toFront : fl.toBack;
    if (Math.abs(o) >= limit * (1 - OFFSET_REL)) {
        throw new DevelopedTrimRejection(
            'offset-past-focal',
            `That push is deeper than the wall's curvature allows (${limit.toPrecision(4)} here): ` +
            'the surface would turn inside out. Try a smaller distance.',
        );
    }
}

/**
 * The disc's center on its (offset) surface and the host's unit FRONT
 * normal there: the analytic probe the wall-depth measure casts from
 * (ADR §4c.8 — a monogon disc has one corner, so the corner centroid and
 * Newell normal the polygonal path uses do not exist).
 * @internal
 */
export function discProbe(disc: DevelopedDisc): { origin: Vector3; front: Vector3 } | null {
    const hs = hostSurface(disc.host);
    if (!hs) return null;
    const [u, v] = disc.trim.uvCurve.center;
    const front = hs.frontNormal(u, v);
    if (front.lengthSq() === 0) return null;
    const origin = hs.surfaceAt(u, v).addScaledVector(front, disc.offset);
    return { origin, front };
}

/**
 * How far the disc can be pushed along `−front` (inward, `sign = −1`) or
 * `+front` (`sign = +1`) before its center ray meets another face of the
 * mesh — the disc and the faces of its own bump stack are not counted.
 * `+∞` when nothing is hit.
 *
 * The rail HOST is counted (ADR-026 slice 4c-9, the monogon self-hit): the
 * host's pick trims the disc's own hole analytically (4c-5), so the ray
 * leaving the disc center does not hit the wall it starts on, and on a
 * monogon cylinder — one face all the way round — it meets the same face
 * again on the far side. Before 4c-9 the host was skipped and a monogon
 * wall measured `+∞` (the Phase 2(b) limitation).
 * @internal
 */
export function discWallDepth(mesh: HalfEdgeMesh, disc: DevelopedDisc, sign: 1 | -1): number {
    const probe = discProbe(disc);
    return probe ? wallDepthFrom(mesh, probe, disc.face, disc.host.id, sign) : Infinity;
}

/**
 * {@link discWallDepth} from any probe on a patch of the wall `hostId`
 * (ADR-026 4c-X: a piece of a split circle): `face` and every bump wall on
 * that host are not counted.
 * @internal
 */
export function wallDepthFrom(
    mesh: HalfEdgeMesh, probe: { origin: Vector3; front: Vector3 }, face: Face, hostId: string, sign: 1 | -1,
): number {
    const dir = probe.front.clone().multiplyScalar(sign);
    const nudge = Math.max(TOLERANCES.rayParity, probe.origin.length() * OFFSET_REL);
    const ray = new Ray(probe.origin.clone().addScaledVector(dir, nudge), dir);
    const skip = new Set<Face>([face]);
    for (const f of mesh.faces.values()) {
        if (isBumpWall(f)) {
            const s = f.surface as { railA: HalfEdge };
            if (isIntrinsicCircleTrim(s.railA.curve) && s.railA.curve.hostFaceId === hostId) skip.add(f);
        }
    }
    const hit = new Vector3();
    let best = Infinity;
    for (const f of mesh.faces.values()) {
        if (skip.has(f)) continue;
        const verts = mesh.getFaceVertices(f, 'outer');
        if (verts.length === 0) continue;
        if (!raycastFace(f, verts, ray, hit)) continue;
        const d = hit.distanceTo(ray.origin) + nudge;
        if (d < best) best = d;
    }
    return best;
}

/** Relative back-off below a measured wall depth (the Phase 2(b) value, shared with `SubRegionExtrude`). */
const WALL_DEPTH_REL_TOL = TOLERANCES.wallDepthBackoffRel;

// ─── Planning ───────────────────────────────────────────────────

/**
 * What an Offset of `distance` along the disc's front would do (ADR-078:
 * one classifier for preview and commit):
 *
 *  - `bump`: raise a wall and a cap (`extrudeFace`'s disc path). A disc
 *    lying on the wall bumps either way; a bump's cap bumps again only
 *    further along its own stack's direction.
 *  - `reoffset`: move a bump's cap back toward its base — the cap's
 *    offset changes, no new topology (the ADR-014 inward-translate).
 *  - `through-cut` (slice 4c-8): an inward push (along `−front`, into the
 *    material) of a disc on its wall, or of a recess's cap, that reaches
 *    the far side of the wall — or the host's focal distance, past which
 *    no recess exists — while the probe ray does meet a far wall. Drilled
 *    straight along `−N(c)` by `DevelopedDiscThroughCut`.
 *  - `reject`: `offset-past-focal` (a bump past the focal distance with no
 *    far wall to drill out of); `reaches-far-wall` (an OUTWARD push
 *    reaching another face — a bump cannot grow into it);
 *    `decal-too-wide-for-straight-cut` (the graph condition fails, so no
 *    straight drill exists); `bump-unsupported` (the cap pushed through
 *    its own base — a raised circle pushed back past the wall it stands
 *    on; push it down first).
 * @internal
 */
export type DiscOffsetPlan =
    | { kind: 'bump' }
    | { kind: 'reoffset' }
    | { kind: 'through-cut'; depth: number }
    | {
        kind: 'reject';
        code: 'offset-past-focal' | 'reaches-far-wall' | 'bump-unsupported' | 'decal-too-wide-for-straight-cut';
        reason: string;
      };

/** The offset of the rail across the wall below a cap, or `null`. */
function baseOffsetBelow(disc: DevelopedDisc): number | null {
    const wall = disc.edge.twin?.face;
    if (!wall || !isBumpWall(wall)) return null;
    const s = wall.surface as { railA: HalfEdge; railB: HalfEdge };
    const other = s.railA === disc.edge.twin ? s.railB : s.railA;
    return isSurfaceTrim(other.curve) ? other.curve.offset ?? 0 : null;
}

/**
 * The inward push at which a disc (or a recess's cap) becomes a
 * through-cut: the far wall on its center ray, or the focal distance if
 * that comes first (no recess exists past it) — but only when the ray
 * does meet a far wall. `null` when nothing is behind the disc.
 * @internal
 */
export function discThroughThreshold(mesh: HalfEdgeMesh, disc: DevelopedDisc): number | null {
    if (disc.offset > 0) return null;
    const depth = discWallDepth(mesh, disc, -1);
    if (!Number.isFinite(depth)) return null;
    const fl = discFocalLimit(disc.host, disc.trim);
    const focalRoom = fl ? fl.toBack + disc.offset : Infinity;
    return Math.min(depth, focalRoom);
}

/**
 * Classify an Offset of the disc `face` (see {@link DiscOffsetPlan}).
 * `null` when `face` is not a developed disc.
 * @internal
 */
export function planDiscOffset(mesh: HalfEdgeMesh, face: Face, distance: number): DiscOffsetPlan | null {
    const disc = developedDiscOf(face, mesh);
    if (!disc) return null;
    const base = baseOffsetBelow(disc);
    const o1 = disc.offset + distance;
    let kind: 'bump' | 'reoffset' = 'bump';
    if (base !== null && Math.sign(distance) !== Math.sign(disc.offset - base)) {
        // Toward the base: shorten the bump. Onto the base, the circle is
        // flat on its wall again; past it, it is raised or recessed the
        // other way (`reoffsetDevelopedCap` takes the bump off and offsets
        // the circle again) — for a circle standing on its wall.
        if (Math.sign(o1 - base) !== Math.sign(disc.offset - base) || Math.abs(o1 - base) <= OFFSET_REL * Math.abs(disc.offset - base)) {
            return pastBase(mesh, disc, base, o1);
        }
        kind = 'reoffset';
    }
    // ADR-026 4c-8 — an inward push that reaches the far side (or the focal
    // distance, with a far side behind it) drills through.
    if (kind === 'bump' && distance < 0) {
        const threshold = discThroughThreshold(mesh, disc);
        if (threshold !== null && Math.abs(distance) >= threshold * (1 - WALL_DEPTH_REL_TOL)) {
            const frame = discDrillFrame(mesh, face);
            const refusal = frame ? discGraphConditionRefusal(frame) : null;
            if (refusal) return { kind: 'reject', code: 'decal-too-wide-for-straight-cut', reason: refusal.message };
            return { kind: 'through-cut', depth: threshold };
        }
    }
    try {
        assertBelowFocal(disc.host, disc.trim, o1);
    } catch (err) {
        if (err instanceof DevelopedTrimRejection) {
            return { kind: 'reject', code: 'offset-past-focal', reason: err.message };
        }
        throw err;
    }
    if (kind === 'bump' && distance > 0) {
        const depth = discWallDepth(mesh, disc, 1);
        if (Number.isFinite(depth) && distance >= depth * (1 - WALL_DEPTH_REL_TOL)) {
            return {
                kind: 'reject',
                code: 'reaches-far-wall',
                reason: 'That push runs into another face. Try a smaller distance.',
            };
        }
    }
    return { kind };
}

/**
 * A bump's cap pushed onto or past its base: `reoffset` (flat again, or
 * the other way) for a circle standing on its wall with nothing on its
 * cap, when the push the other way is one the wall takes (short of the
 * focal distance and of any face behind it); else refused.
 */
function pastBase(mesh: HalfEdgeMesh, disc: DevelopedDisc, base: number, o1: number): DiscOffsetPlan {
    const refuse = (reason: string): DiscOffsetPlan => ({ kind: 'reject', code: 'bump-unsupported', reason });
    if (base !== 0 || disc.face.innerLoops.length > 0) {
        return refuse(disc.offset > base
            ? 'That would push a raised circle through the wall it stands on. Push it back down first, then push it through.'
            : 'That would push the circle through its own base. Try a smaller distance.');
    }
    const rest = o1 - base;
    if (Math.abs(rest) <= OFFSET_REL * Math.abs(disc.offset - base)) return { kind: 'reoffset' };
    const flat = { ...disc, offset: 0 };
    const room = rest < 0 ? discThroughThreshold(mesh, flat) : discWallDepth(mesh, flat, 1);
    if (room !== null && Number.isFinite(room) && Math.abs(rest) >= room * (1 - WALL_DEPTH_REL_TOL)) {
        if (rest > 0) return { kind: 'reject', code: 'reaches-far-wall', reason: 'That push runs into another face. Try a smaller distance.' };
        // Through the wall it stands on: drilled, as the circle flat on its
        // wall would be (the drill takes the bump off first).
        const frame = discDrillFrame(mesh, disc.face);
        const refusal = frame ? discGraphConditionRefusal(frame) : null;
        if (refusal) return { kind: 'reject', code: 'decal-too-wide-for-straight-cut', reason: refusal.message };
        return { kind: 'through-cut', depth: disc.offset - base + room };
    }
    try {
        assertBelowFocal(disc.host, disc.trim, rest);
    } catch (err) {
        if (err instanceof DevelopedTrimRejection) return { kind: 'reject', code: 'offset-past-focal', reason: err.message };
        throw err;
    }
    return { kind: 'reoffset' };
}

/**
 * The largest offset MAGNITUDE the live drag may preview in each
 * direction of the disc's front: the focal limit on the side it folds,
 * the measured wall depth, and — back toward a bump's base — the base.
 * @internal
 */
export function discDragLimits(mesh: HalfEdgeMesh, face: Face): { toFront: number; toBack: number } | null {
    const disc = developedDiscOf(face, mesh);
    if (!disc) return null;
    let toFront = discWallDepth(mesh, disc, 1);
    let toBack = discWallDepth(mesh, disc, -1);
    const fl = discFocalLimit(disc.host, disc.trim);
    if (fl) {
        toFront = Math.min(toFront, fl.toFront - disc.offset);
        toBack = Math.min(toBack, fl.toBack + disc.offset);
    }
    const base = baseOffsetBelow(disc);
    if (base !== null) {
        // Back past the wall it stands on, a circle standing on its wall is
        // offset the other way (`pastBase`): as far as a flat circle goes.
        const flips = base === 0 && disc.face.innerLoops.length === 0;
        const flat = { ...disc, offset: 0 };
        const flatFocal = discFocalLimit(disc.host, disc.trim);
        if (disc.offset > base) {
            const beyond = flips ? Math.min(discThroughThreshold(mesh, flat) ?? Infinity, flatFocal?.toBack ?? Infinity) : 0;
            toBack = disc.offset - base + beyond;
        } else {
            const beyond = flips ? Math.min(discWallDepth(mesh, flat, 1), flatFocal?.toFront ?? Infinity) : 0;
            toFront = base - disc.offset + beyond;
        }
    }
    return { toFront, toBack };
}

// ─── The bump ───────────────────────────────────────────────────

/** What {@link extrudeDevelopedDisc} publishes on `extrudeFace`'s `out`. */
interface ExtrudeOut {
    topFace?: Face;
    topArcCurves?: Array<ArcCurve | EllipseCurve>;
    topBezierCurves?: unknown[];
}

function refuseUnsupported(detail: string): never {
    throw new DevelopedTrimRejection('bump-unsupported', `That face cannot be offset this way: ${detail}.`);
}

/**
 * `extrudeFace` on a `host-patch` face (see the module header). `distance`
 * is along the disc's front (the host's front normal: the disc winds
 * counter-clockwise about it).
 *
 * @throws {DevelopedTrimRejection} `bump-unsupported` (not a single
 *   developed disc, a taper, a degenerate distance, or a cap pushed back
 *   into its own stack — that is a re-offset), `offset-past-focal`. The
 *   mesh is untouched.
 * @internal
 */
export function extrudeDevelopedDisc(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    out?: ExtrudeOut,
    scale: number = 1,
): Vertex[] {
    const disc = developedDiscOf(face, mesh);
    if (!disc) refuseUnsupported('only a single circle drawn on a curved wall can be raised or recessed');
    if (scale !== 1) refuseUnsupported('a tapered push of a circle on a curved wall is not supported');
    if (distance === 0 || !Number.isFinite(distance)) refuseUnsupported(`the distance ${distance} is degenerate`);
    const base = baseOffsetBelow(disc);
    if (base !== null && Math.sign(distance) !== Math.sign(disc.offset - base)) {
        refuseUnsupported('a raised circle is pushed back by moving its top, not by a new wall');
    }
    const o1 = disc.offset + distance;
    assertBelowFocal(disc.host, disc.trim, o1);

    const { host, meshHost, trim: base0, edge: discEdge } = disc;
    const v = discEdge.vertex;

    // The top rim: the same ring (of the same kind), lifted by the new
    // total offset.
    const topTrim = {
        type: 'surface-trim',
        hostFaceId: host.id,
        uvCurve: {
            ...base0.uvCurve,
            center: [base0.uvCurve.center[0], base0.uvCurve.center[1]],
        },
        offset: o1,
    } as IntrinsicCircleTrim;
    bindSurfaceTrimHost(topTrim, meshHost);
    const [topPos] = developedArcPoints(topTrim, host, [0]);
    const topV = mesh.addVertex(topPos);

    // The pillar (a ruling of the wall) and the top self-loop pair.
    const { h1: pillarUp, h2: pillarDown } = mesh.createHalfEdgePair(v, topV);
    const capEdge: HalfEdge = newHalfEdge({
        id: newEntityId(), vertex: topV, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: topTrim,
    });
    const wallTop: HalfEdge = newHalfEdge({
        id: newEntityId(), vertex: topV, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: topTrim,
    });
    capEdge.twin = wallTop;
    wallTop.twin = capEdge;
    capEdge.next = capEdge;
    capEdge.prev = capEdge;
    for (const h of [capEdge, wallTop]) {
        mesh.halfEdges.set(h.id, h);
        mesh.spatialIndex.insert({ id: h.id, position: topV.position, type: 'edge', start: topV.position, end: topV.position });
    }
    topV.halfEdge = capEdge;

    // The wall: railA (the old disc half, forward) → up → railB (reverse) → down.
    const wall: Face = newFace({
        id: newEntityId(),
        outerLoop: discEdge,
        innerLoops: [],
        surface: { kind: 'ruled', railA: discEdge, railB: wallTop },
    });
    const loop = [discEdge, pillarUp, wallTop, pillarDown];
    for (let i = 0; i < 4; i++) {
        loop[i].next = loop[(i + 1) % 4];
        loop[(i + 1) % 4].prev = loop[i];
        loop[i].face = wall;
    }
    writeRingFromThreading([...loop, capEdge]); // ADR-109 phase 1 (capEdge's twin is wallTop)
    mesh.faces.set(wall.id, wall);

    const cap: Face = newFace({
        id: newEntityId(),
        outerLoop: capEdge,
        innerLoops: [],
        surface: { kind: 'host-patch', hostFaceId: host.id, offset: o1 },
    });
    capEdge.face = cap;
    mesh.faces.set(cap.id, cap);

    // The disc is consumed (as `extrudeFace` consumes its source face).
    mesh.spatialIndex.remove(face.id);
    mesh.faces.delete(face.id);

    mesh.indexFace(wall);
    const probe = discProbe({ face: cap, host, meshHost, trim: topTrim, edge: capEdge, offset: o1 });
    mesh.spatialIndex.insert({ id: cap.id, position: probe ? probe.origin : topV.position.clone(), type: 'face' });

    if (out) {
        out.topFace = cap;
        out.topArcCurves = [];
        out.topBezierCurves = [];
    }
    return [topV];
}

/**
 * Move a bump's cap to a new TOTAL offset in place (no topology change):
 * the shared top trim's `offset`, the cap's `offset`, and the top vertex.
 * Used by the re-offset executor and by the Offset tool's live drag.
 * @internal
 */
export function setCapOffset(mesh: HalfEdgeMesh, cap: Face, offset: number): void {
    const disc = developedDiscOf(cap, mesh);
    if (!disc || cap.surface.kind !== 'host-patch') return;
    // A new record for the rim (`EdgeCurveCopy.ts`), on both its halves.
    const trim = rewriteEdgeCurve<typeof disc.trim>(disc.edge, (t) => { t.offset = offset; });
    cap.surface = { kind: 'host-patch', hostFaceId: cap.surface.hostFaceId, offset };
    const v = disc.edge.vertex;
    const [p] = developedArcPoints(trim, disc.host, [0]);
    v.position.copy(p);
    mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
    for (const h of [disc.edge, disc.edge.twin]) {
        if (h) mesh.spatialIndex.update({ id: h.id, position: v.position, type: 'edge', start: v.position, end: v.position });
    }
    const wall = disc.edge.twin?.face;
    if (wall) {
        for (const h of mesh.getFaceHalfEdges(wall, 'outer')) {
            if (h.curve.type !== 'line' || !h.twin) continue;
            mesh.spatialIndex.update({
                id: h.id, position: h.twin.vertex.position, type: 'edge',
                start: h.twin.vertex.position, end: h.vertex.position,
            });
        }
        mesh.reindexFace(wall);
    }
    mesh.spatialIndex.remove(cap.id);
    const probe = discProbe({ ...disc, offset });
    mesh.spatialIndex.insert({ id: cap.id, position: probe ? probe.origin : v.position.clone(), type: 'face' });
}

/**
 * The `reoffset` executor: push a bump's cap back toward its base by
 * `distance` (along the cap's front).
 *
 * @throws {DevelopedTrimRejection} as {@link planDiscOffset} refuses.
 * @internal
 */
export function reoffsetDevelopedCap(mesh: HalfEdgeMesh, cap: Face, distance: number): void {
    const plan = planDiscOffset(mesh, cap, distance);
    if (!plan || plan.kind !== 'reoffset') {
        throw new DevelopedTrimRejection(
            plan?.kind === 'reject' && plan.code === 'offset-past-focal' ? 'offset-past-focal' : 'bump-unsupported',
            plan?.kind === 'reject' ? plan.reason : 'That face is not the top of a raised circle.',
        );
    }
    const disc = developedDiscOf(cap, mesh)!;
    const base = baseOffsetBelow(disc);
    const o1 = disc.offset + distance;
    if (base === null || Math.sign(o1 - base) === Math.sign(disc.offset - base) && Math.abs(o1 - base) > OFFSET_REL * Math.abs(disc.offset - base)) {
        setCapOffset(mesh, cap, o1);
        return;
    }
    // Onto or past the base: the bump comes off (the circle flat on its
    // wall, as drawn), and the rest of the push offsets it the other way.
    const { center, radius, startAngle } = disc.trim.uvCurve;
    const holder = disc.meshHost;
    healDevelopedDisc(mesh, cap);
    const live = mesh.faces.get(holder.id);
    if (!live) throw new DevelopedTrimRejection('bump-unsupported', 'The wall under the raised circle could not be read again.');
    const { disc: flat } = imprintDevelopedCircle(mesh, live, [center[0], center[1]], radius, { startAngle, relocateSeam: false });
    const rest = o1 - base;
    if (Math.abs(rest) > OFFSET_REL * Math.abs(disc.offset - base)) extrudeDevelopedDisc(mesh, flat, rest);
}

// ─── Validator rule 7d ──────────────────────────────────────────

/**
 * Validator rule 7d (ADR-026 4c-7) — a `ruled` face whose rails are
 * `surface-trim`s is the side wall of a bump, and its rulings are the
 * normal segments of ONE ring only if:
 *
 *  (a) both rails are ring self-loops (or, on a wall cut along its
 *      rulings, the same stretch of the ring) of the same kind (`developed-arc`,
 *      or `geodesic-circle` on a wall that does not unroll) on the same
 *      rail host with the identical ring (center, radius, start, sweep);
 *  (b) their offsets differ (a zero-height wall is a sliver);
 *  (c) the loop is `railA → line → railB → line`;
 *  (d) rail A and rail B walk the ring opposite ways (A forward on a
 *      disc's wall, A in reverse on a hole's), so the ruled pairing
 *      `A(u) ↔ B(1 − u)` joins equal ring parameters.
 *
 * A wall that fails this is a collapsed or twisted band the rest of the
 * validator cannot see (every other rule passes a wall paired the wrong
 * way round).
 * @internal
 */
export function checkTrimRailWall(face: Face, errors: string[]): void {
    const s = face.surface;
    if (s.kind !== 'ruled') return;
    const tag = `Face ${face.id}: ruled wall with trim rails`;
    const a = s.railA.curve;
    const b = s.railB.curve;
    if (!isIntrinsicCircleTrim(a) || !isIntrinsicCircleTrim(b)) {
        errors.push(`${tag} 7d(a): both rails must be developed-arc or geodesic-circle trims`);
        return;
    }
    const ra = a.uvCurve;
    const rb = b.uvCurve;
    if (a.hostFaceId !== b.hostFaceId || ra.type !== rb.type || ra.center[0] !== rb.center[0] || ra.center[1] !== rb.center[1]
        || ra.radius !== rb.radius || ra.startAngle !== rb.startAngle || ra.sweepAngle !== rb.sweepAngle) {
        errors.push(`${tag} 7d(a): the rails are not the same ring on the same host`);
        return;
    }
    if ((a.offset ?? 0) === (b.offset ?? 0)) {
        errors.push(`${tag} 7d(b): both rails have offset ${a.offset ?? 0} (a zero-height wall)`);
    }
    const loop: HalfEdge[] = [];
    let h: HalfEdge | null = face.outerLoop;
    for (let i = 0; h && i < 5; i++) {
        loop.push(h);
        h = h.next;
        if (h === face.outerLoop) break;
    }
    const at = loop.indexOf(s.railA);
    if (loop.length !== 4 || at < 0 || loop[(at + 2) % 4] !== s.railB
        || loop[(at + 1) % 4].curve.type !== 'line' || loop[(at + 3) % 4].curve.type !== 'line') {
        errors.push(`${tag} 7d(c): the loop is not railA → ruling → railB → ruling`);
        return;
    }
    // (A wall on a stretch of the ring — a wall cut along a ruling,
    // `BumpWallCut.ts`, or raised on a piece of a split circle,
    // `CirclePieceBump.ts` — has open rails; a wall on a hole's ring, rail
    // A reverse and rail B forward. Either way they walk it opposite ways.)
    const open = s.railA.twin?.vertex !== s.railA.vertex;
    const sa = open ? ringPieceWalksForward(s.railA) : selfLoopTrimForward(s.railA);
    const sb = open ? ringPieceWalksForward(s.railB) : selfLoopTrimForward(s.railB);
    if (sa === null || sb === null || sa === sb) {
        errors.push(`${tag} 7d(d): rails A and B must walk the ring opposite ways`);
    }
}

/**
 * The bump implementation registered with `DevelopedArcCore`.
 * @internal
 */
export interface DiscBumpImpl {
    extrudeDisc: typeof extrudeDevelopedDisc;
    reoffsetCap: typeof reoffsetDevelopedCap;
    setCapOffset: typeof setCapOffset;
    planDisc: typeof planDiscOffset;
    /** ADR-026 4c-8 — the inward push at which the disc drills through. */
    throughThreshold(mesh: HalfEdgeMesh, face: Face): number | null;
    dragLimits: typeof discDragLimits;
    wallDepth(mesh: HalfEdgeMesh, face: Face): { depth: number; inward: Vector3 } | null;
    checkTrimRailWall: typeof checkTrimRailWall;
    /** ADR-026 4c-X — cut a wall along a ruling where a rim was split (`BumpWallCut.ts`). */
    cutWallAt: typeof cutBumpWallAt;
}

/** @internal */
export const DISC_BUMP_IMPL: DiscBumpImpl = {
    extrudeDisc: extrudeDevelopedDisc,
    reoffsetCap: reoffsetDevelopedCap,
    setCapOffset,
    planDisc: planDiscOffset,
    throughThreshold(mesh, face) {
        const disc = developedDiscOf(face, mesh);
        return disc ? discThroughThreshold(mesh, disc) : null;
    },
    dragLimits: discDragLimits,
    wallDepth(mesh, face) {
        const disc = developedDiscOf(face, mesh);
        const probe = disc && discProbe(disc);
        if (!disc || !probe) return null;
        return { depth: discWallDepth(mesh, disc, -1), inward: probe.front.clone().negate() };
    },
    checkTrimRailWall,
    cutWallAt: cutBumpWallAt,
};
