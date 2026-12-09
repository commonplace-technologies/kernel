/**
 * The frames and small readings the face samplers share (plan
 * 2026-11-24, slice T2′): which faces are strips, which way a strip
 * winds, the trimmed-strip frame of a holed rail host and its lift onto an
 * offset surface, a loop's ring in that frame, and the density bounds.
 *
 * Moved out of `bsp/TessellationGateway.ts` unchanged, so every face
 * sampler ({@link ./FaceSamplers.ts}, {@link ./HostPatchSamplers.ts}) and
 * the shared rim sampler ({@link ./RimSampler.ts}) read one copy. The
 * degeneracy floors read the running Boolean's band
 * (`bsp/BooleanScale.ts`), which outside a Boolean is the table's.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexRing } from './VertexRingWalk';
import { TOLERANCES } from '../math/KernelTolerances';
import { isDevelopableBezier, isRuledSurface } from './FaceSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { isEffectivelyPlanar } from './RuledSurface';
import type { IntrinsicCircleTrim } from './EdgeCurve';
import { developedArcImplOrNull, requireDevelopedArcImpl, selfLoopTrimForward } from './DevelopedArcCore';
import { isTrimRailWall } from './HostPatchCore';
import { columnTaperOf, type ColumnTaper, type UvPoint } from '../math/RuledStripTrim';
import { rotateClosedSamples, wrapU } from '../math/ClosedBandSeam';
import { HOLE_OUTLINE_RESIDUAL_REL } from '../math/tolerances/other';
import { isFlatRuledFace } from './FlatRailPair';
import { booleanChord, booleanZeroCross } from './BooleanScale';
import { BooleanTessellationRejection } from './TessellationRejection';
import type { RimSampler } from './RimSampler';
import type { SampledFaceBuilder } from './SampledFace';


/** Narrowing helper: does `face` carry a `{ railA, railB }` pair?
 * @internal */
export function hasStripRails(
    face: Face,
): face is Face & { surface: { railA: HalfEdge; railB: HalfEdge } } {
    return isRuledSurface(face.surface) || isDevelopableBezier(face.surface);
}

/**
 * Does `face` route to {@link pushRuledStripFace} (as opposed to the
 * planar ear-clip)? Mirrors the dispatch in
 * {@link tessellateMeshForBsp} — only a genuinely curved rail-pair face
 * needs the equal-`N` strip density; a degenerate-planar ruled quad is
 * ear-clipped like any other planar face.
 * @internal
 */
export function routesToStrip(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.surface.kind !== 'ruled' &&
        face.surface.kind !== 'developable-bezier') {
        return false;
    }
    return !isEffectivelyPlanar(mesh, face) && !isFlatRuledFace(mesh, face);
}

// ─── Per-triangle plane normals for CURVED faces ────────────────────

/**
 * Which way a tessellator's PARAMETRIC winding has to be traversed for
 * the emitted triangle to face outward.
 *
 * `1` — emit `(a, b, c)` as the tessellator produced it; `-1` — emit
 * `(a, c, b)`. The value is resolved ONCE per face (see
 * {@link resolveRuledStripOrientation})
 * and then applied verbatim to every triangle of that face, which is
 * what makes the winding globally consistent even where the surface
 * normal sweeps far from any single reference direction.
 * @internal
 */
export type Orientation = 1 | -1;

/**
 * Squared-cross-product floor below which a triangle has no usable
 * plane normal (its area has collapsed to numerical noise, so
 * normalizing the cross product would amplify round-off into a
 * direction).
 *
 * `|cross| = 2·area`, so this is the square of {@link booleanZeroCross}
 * (`TOLERANCES.zeroVectorLength` scaled to the operands) and matches
 * `BspTree.isDegenerateTriangle` — the polygon-level degeneracy
 * authority for this subsystem — term for term, so a triangle the
 * gateway emits is exactly a triangle the BSP build will keep.
 * @internal
 */
export const degenerateCrossLengthSq = (): number => booleanZeroCross() ** 2;

/**
 * Visit order for "pick a representative cell of an `count`-cell strip
 * or grid row": the middle first, then outward in both directions.
 *
 * The middle is the most reliable probe — a ruled patch's degeneracies
 * (a collapsed ruling at a cone apex, a rail sample pinned at a shared
 * endpoint) live at the `u` extremes.
 * @internal
 */
export function midOutOrder(count: number): number[] {
    const order: number[] = [];
    const mid = Math.floor(count / 2);
    for (let d = 0; d < count; d++) {
        if (d === 0) {
            order.push(mid);
            continue;
        }
        if (mid - d >= 0) order.push(mid - d);
        if (mid + d < count) order.push(mid + d);
    }
    return order;
}

/**
 * The ruled strip's parametric winding, read off the face's own loop.
 *
 * The strip's cells all share one parametric handedness: each emits
 * `(a_i, a_{i+1}, b_{i+1})` and `(a_i, b_{i+1}, b_i)`, both CCW in
 * `(u, v)`, with `a` rail A's samples in its walk order and `b` rail B's
 * reversed. The face's loop runs rail A, the side from A's end to B's
 * start, rail B, the side back: the same boundary, CCW in `(u, v)` too.
 * So the cells wind as the loop does, and the loop's winding is the
 * face's outward side (the shell's neighbors agree on it): `1` for every
 * strip whose rails are both on its loop, as the grid kinds are wound
 * since ADR-108 K4.
 *
 * It used to be compared at one representative cell against
 * `RuledSurface.normalAt`, which orients itself by the corner loop's
 * Newell normal. That reference is wrong where the corners cross: a sweep
 * wall pinched where a sharp miter reaches back past a short segment's
 * start (its rulings turn round there, fuzz run 3) has a bow-tie
 * corner quad whose Newell normal can point inward, and the whole wall
 * came out inside out. No strip in the suite ever needed the flip.
 *
 * @returns `1`, or `null` when no cell of the strip spans a triangle (a
 *          fully collapsed patch the caller must skip).
 * @internal
 */
export function resolveRuledStripOrientation(
    aSamples: readonly Vector3[],
    bSamples: readonly Vector3[],
    N: number,
): Orientation | null {
    for (const i of midOutOrder(N - 1)) {
        const cross = new Vector3()
            .subVectors(aSamples[i + 1], aSamples[i])
            .cross(new Vector3().subVectors(bSamples[i + 1], aSamples[i]));
        if (cross.lengthSq() >= degenerateCrossLengthSq()) return 1;
    }
    return null;
}

/**
 * `(1 − v)·a + v·b`, written as the trimmed frame's `surfaceAt` writes it,
 * so a row point on a strip's side and the same point on its neighbor's
 * boundary (published by {@link RimSampler.publishTwistRows}) are
 * the same numbers.
 * @internal
 */
export function pointOnRuling(a: Vector3, b: Vector3, v: number): Vector3 {
    return new Vector3(
        a.x + (b.x - a.x) * v,
        a.y + (b.y - a.y) * v,
        a.z + (b.z - a.z) * v,
    );
}

/** ADR-108 K4 — the two `s`-boundary edges of a tangent-developable face
 * (its outer loop's two cubic Bézier edges), or `null`.
 * @internal */
export function tdRailEdges(mesh: HalfEdgeMesh, face: Face): [HalfEdge, HalfEdge] | null {
    if (!face.outerLoop) return null;
    const bez = mesh.getFaceEdges(face, 'outer').filter((he) => he.curve.type === 'bezier-cubic');
    return bez.length === 2 ? [bez[0], bez[1]] : null;
}

/** Cells per direction a grid-kind face is cut into for a Boolean.
 * @internal */
export const MIN_GRID_BOOLEAN_CELLS = 4;
/** @internal */
export const MAX_GRID_BOOLEAN_CELLS = 24;

/**
 * Of sorted cell `lines` (0 and 1 among them), the one nearest each line
 * of an even grid of `cells` cells: no more lines than that grid, and
 * every one of them one of `lines`. All of `lines` when there are no
 * more of them than that.
 * @internal
 */
export function linesNearestEven(lines: readonly number[], cells: number): number[] {
    if (lines.length <= cells + 1) return [...lines];
    const out: number[] = [];
    let k = 0;
    for (let i = 0; i <= cells; i++) {
        const x = i / cells;
        while (k + 1 < lines.length && Math.abs(lines[k + 1] - x) <= Math.abs(lines[k] - x)) k++;
        if (out[out.length - 1] !== lines[k]) out.push(lines[k]);
    }
    return out;
}
/** A grid-kind face's cells hold this fraction of its scale.
 * @internal */
export const GRID_BOOLEAN_DEVIATION_REL = TOLERANCES.gridBooleanDeviationRel;

/** Is `wall` the side wall of a bump standing on `host` — a `ruled` face
 * whose rails are `surface-trim`s hosted on it?
 * @internal */
export function isBumpWallOn(wall: Face, host: Face): boolean {
    if (!isTrimRailWall(wall) || !hasStripRails(wall)) return false;
    const c = wall.surface.railA.curve;
    return c.type === 'surface-trim' && c.hostFaceId === host.id;
}

/** A rail half-edge is a self-loop when its origin and destination are
 * the same vertex — the signature of a closed (full-circle) band, where
 * the `u` domain wraps at the seam.
 * @internal */
export function isSelfLoop(rail: HalfEdge): boolean {
    return rail.twin?.vertex === rail.vertex;
}

/** A CLOSED band (monogon / full-circle wall): BOTH rails are
 * self-loops, so the `u` domain wraps and any ruling can serve as the
 * seam. One self-loop rail against one open rail is not a closed band —
 * the open rail's endpoints pin the `u` origin.
 * @internal */
export function isClosedBand(face: Face): boolean {
    if (!hasStripRails(face)) return false;
    const { railA, railB } = face.surface;
    return isSelfLoop(railA) && isSelfLoop(railB);
}

/**
 * One rim edge's `(u, v)` on a rail host — see
 * {@link RimSampler.rimUVOf}.
 * @internal
 */
export interface RimUV {
    /** One `(u, v)` per sample of the edge's shared densification, same
     * order, in the host's OWN frame (not seam-shifted). A descriptor
     * ring's `u` is unwrapped about its center; an inverted one's is in
     * `[0, 1)`. Truncated at the first sample that failed to invert. */
    readonly uv: readonly UvPoint[];
    /** Worst on-surface residual over the inverted samples (0 for a
     * descriptor ring, which lies on the surface by construction). */
    readonly residual: number;
    /** A sample failed to invert (`uv` is truncated). Never true for a
     * descriptor ring. */
    readonly failed: boolean;
    /** Read off a `developed-arc` descriptor — no inversion (4c-4). */
    readonly fromDescriptor: boolean;
}

/** Is `he` a self-loop (origin = destination)?
 * @internal */
export function twinIsSelf(he: HalfEdge): boolean {
    return he.twin?.vertex === he.vertex;
}

/**
 * Which way a `developed-arc` half-edge walks its trim: the ADR-026
 * §4c.4.1 side rule for a self-loop (with the same id tiebreak
 * `EdgeTessellation` applies when the rule cannot decide, so the two
 * halves stay opposite), the endpoint test every curve uses otherwise.
 * It has to agree with `sampleHalfEdgeUniform`, whose polyline these
 * `(u, v)` samples pair with point for point.
 * @internal
 */
export function developedTrimWalksForward(he: HalfEdge, trim: IntrinsicCircleTrim, host: Face): boolean {
    const twin = he.twin;
    if (!twin) return true;
    if (twin.vertex === he.vertex) {
        const side = selfLoopTrimForward(he);
        return side ?? he.id < twin.id;
    }
    const [p0] = requireDevelopedArcImpl(trim).developedArcPoints(trim, host, [0]);
    return p0.distanceToSquared(twin.vertex.position) <= p0.distanceToSquared(he.vertex.position);
}

/**
 * A holed curved rail host's trimmed-strip frame (see
 * {@link RimSampler.trimFrameOf}). The triangulation runs in
 * `u' ∈ [0, 1]`, which on a closed band is the host's `u` rotated so the
 * seam misses every ring (`u' = 0` at the face's `u = seamShift/(N−1)`).
 * @internal
 */
export interface TrimFrame {
    readonly host: Face;
    /** Strip density: rail samples per rail. */
    readonly N: number;
    /** Seam rotation in whole grid columns (0 on an open band). */
    readonly seamShift: number;
    /** The host's parametric winding against its outward normal. */
    readonly orientation: Orientation;
    /** `u_i = i/(N−1)` — the untrimmed strip's rail abscissae. */
    readonly uGrid: readonly number[];
    /** "Does this rim sample lie on the surface?" budget, relative to the
     * host's extent (ADR-083's scale-relative discipline). */
    readonly maxResidual: number;
    /** Host-frame `u` (any real, on a closed band) → frame `u'`. */
    toDomain(u: number): number;
    /** Frame `u'` → the host's own `u` (ADR-026 4c-7: the lift normal). */
    toFace(u: number): number;
    /** `S(u', v) = (1 − v)·A(u') + v·B(1 − u')`, grid abscissae served
     * from the strip's own rail samples. */
    surfaceAt(uv: UvPoint): Vector3;
    /** Each column's top chord over its bottom one, or `null` when no
     * column tapers (a cylinder) — see `columnTaperOf`. */
    readonly taper: ColumnTaper | null;
    /** The rows a host that twists is cut into ({@link
     * RimSampler.rowsOf}), `null` for one row per column. */
    readonly vGrid: readonly number[] | null;
    /** Keep `uv` on the surface in {@link surfaceAt}: a rim corner, a mesh vertex. */
    pin(uv: UvPoint): void;
    /** Pin mesh vertex `v` at `uv` the first time, and return the `(u', v)`
     * it was first pinned at: every ring meeting `v` puts it at one point,
     * whichever of its edges' samples it was read from. */
    pinCorner(v: Vertex, uv: UvPoint): UvPoint;
}

/**
 * Build a holed rail host's {@link TrimFrame}. The checks, and the typed
 * rejection each raises, are the ones the holed strip always ran, in the
 * same order.
 * @internal
 */
export function buildTrimFrame(
    face: Face,
    sampler: RimSampler,
): TrimFrame {
    if (!hasStripRails(face)) {
        throw new BooleanTessellationRejection(face, 'inner-loop-uv-inverse-failed');
    }
    const { railA, railB } = face.surface;

    // A closed band (monogon / full-circle wall) has self-loop rails, so
    // its `u` domain WRAPS: `u = 0` and `u = 1` are the same ruling and
    // the seam is not a real boundary. A hole straddling it would have a
    // disconnected `(u, v)` pre-image, which the unit-square trimmer
    // cannot take. The close is to move the seam rather than the hole —
    // rotate the `u` origin to a ruling that misses every ring (see
    // {@link ../math/ClosedBandSeam.ts}). Only when the rings leave no usable
    // gap does the typed rejection survive. A closed band with ONE
    // self-loop rail is a different animal (an open rail cannot be
    // rotated with the closed one) and keeps rejecting.
    if (isSelfLoop(railA) !== isSelfLoop(railB)) {
        throw new BooleanTessellationRejection(face, 'closed-band-wall');
    }
    const closed = isClosedBand(face);
    let seamShift = 0;
    if (closed) {
        const resolved = sampler.seamShiftOf(face);
        if (resolved === null) {
            throw new BooleanTessellationRejection(face, 'closed-band-wall');
        }
        seamShift = resolved;
    }
    if (railA.face !== face || railB.face !== face) {
        throw new BooleanTessellationRejection(face, 'inner-loop-uv-inverse-failed');
    }
    const N = sampler.stripDensityOf(face);
    if (N < 2) {
        throw new BooleanTessellationRejection(face, 'inner-loop-uv-inverse-failed');
    }
    const aRaw = sampler.polylineOf(railA);
    const bRaw = sampler.polylineOf(railB).slice().reverse();
    if (aRaw.length !== N || bRaw.length !== N) {
        throw new BooleanTessellationRejection(face, 'inner-loop-uv-inverse-failed');
    }
    // Rotation is a relabeling that preserves the direction of
    // increasing `u`, so the winding carries over.
    const orientation = resolveRuledStripOrientation(aRaw, bRaw, N);
    if (orientation === null) {
        throw new BooleanTessellationRejection(face, 'inner-loop-uv-inverse-failed');
    }
    const aSamples = closed ? rotateClosedSamples(aRaw, seamShift) : aRaw;
    const bSamples = closed ? rotateClosedSamples(bRaw, seamShift) : bRaw;

    const uOrigin = seamShift / (N - 1);
    // A closed band always wraps: a descriptor ring's `u` is unwrapped
    // (ADR-026 4c-4); an inverted `u` is already in `[0, 1)`, where
    // `wrapU` is the identity — so the pre-4c-4 values pass unchanged.
    const toDomain = (u: number): number => (closed ? wrapU(u - uOrigin) : u);
    const toFace = (u: number): number =>
        seamShift === 0 ? u : wrapU(u + uOrigin);

    // ── Rail evaluation, cached per `u` ────────────────────────────
    // Grid abscissae are pre-seeded from the strip's own samples so the
    // trimmed path reuses the untrimmed path's exact rail points.
    const railCache = new Map<number, { a: Vector3; b: Vector3 }>();
    for (let i = 0; i < N; i++) {
        railCache.set(i / (N - 1), { a: aSamples[i], b: bSamples[i] });
    }
    const exactRailsAt = (u: number): { a: Vector3; b: Vector3 } => {
        const hit = railCache.get(u);
        if (hit) return hit;
        const uFace = toFace(u);
        const a = sampleHalfEdgeAtParameters(railA, [uFace])[0];
        const b = sampleHalfEdgeAtParameters(railB, [1 - uFace])[0];
        const pair = { a, b };
        railCache.set(u, pair);
        return pair;
    };
    // Between two columns, on their chords (the rule's `frameOnChords`):
    // the host's cells are the plain strip's, so a patch and the host
    // around it add up to the unholed wall. The rim the face across reads
    // is put there too (`RimSamplerSplits`), but for its corners: a mesh
    // vertex another edge meets stays where that edge meets it ({@link
    // frameRing} pins it).
    const onChords = sampler.rule.frameOnChords;
    const pinned = new Set<string>();
    const chordCache = new Map<number, { a: Vector3; b: Vector3 }>();
    const chordRailsAt = (u: number): { a: Vector3; b: Vector3 } => {
        const hit = railCache.get(u) ?? chordCache.get(u);
        if (hit) return hit;
        const x = Math.min(Math.max(u, 0), 1) * (N - 1);
        const i = Math.min(Math.floor(x), N - 2), t = x - i;
        const pair = { a: aSamples[i].clone().lerp(aSamples[i + 1], t), b: bSamples[i].clone().lerp(bSamples[i + 1], t) };
        chordCache.set(u, pair);
        return pair;
    };
    const surfaceAt = (uv: UvPoint): Vector3 => {
        const { a, b } = onChords && !pinned.has(`${uv[0]}|${uv[1]}`) ? chordRailsAt(uv[0]) : exactRailsAt(uv[0]);
        const v = uv[1];
        return new Vector3(
            a.x + (b.x - a.x) * v,
            a.y + (b.y - a.y) * v,
            a.z + (b.z - a.z) * v,
        );
    };

    const uGrid: number[] = [];
    for (let i = 0; i < N; i++) uGrid.push(i / (N - 1));
    // A hole authored on the face inverts with residual ~1e-15·extent;
    // 1e-3 relative catches an outline that is genuinely off-surface
    // without flagging honest inversion noise. No floor at 1: below unit
    // size it made the band absolute (plan 041 P3, class 7 D2).
    const maxResidual = estimateFaceDiameter(face) * HOLE_OUTLINE_RESIDUAL_REL;
    const taper = columnTaperOf(N - 1, (i, top) => (top ? bSamples[i] : aSamples[i]));
    const vGrid = sampler.rowsOf(face);
    const pin = (uv: UvPoint): void => { if (onChords) pinned.add(`${uv[0]}|${uv[1]}`); };
    const corners = new Map<Vertex, UvPoint>();
    const pinCorner = (v: Vertex, uv: UvPoint): UvPoint => {
        const at = corners.get(v) ?? uv;
        corners.set(v, at);
        pin(at);
        return at;
    };
    return { host: face, N, seamShift, orientation, uGrid, maxResidual, toDomain, toFace, surfaceAt, taper, vGrid, pin, pinCorner };
}

/**
 * Whether a third edge meets rim corner `v` (a cut's mouth face, a slit),
 * whose own samples put `v` where it is, not on a frame's chords
 * ({@link TrimFrame.pin}). A corner only the rim's two edges meet is the
 * rim's own, and goes on the chords with it.
 * @internal
 */
export function meetsMoreThanItsRim(v: Vertex | undefined): boolean {
    if (!v) return true;
    try {
        return collectVertexRing(v, 64, 'meetsMoreThanItsRim').length > 2;
    } catch {
        return true;
    }
}

/**
 * One loop of `face` (the host's inner loop, or a `host-patch`'s outer /
 * inner loop) as a ring in `frame`'s `(u', v)` domain.
 *
 * Each half-edge contributes its shared densification's `(u, v)`
 * ({@link RimSampler.rimUVOf} — the RAW densification, deliberately:
 * the tier-3 rim augmentation exists to tell a planar face ACROSS the rim
 * where the strip's column clipping will cut it, and feeding those
 * crossings back in as ring vertices would change the strip's own
 * `earcut` input — see {@link RimSampler.polylineOfRaw}). Because the
 * memo serves the face across the rim the reverse of the same array, the
 * host's hole ring and the patch's boundary ring are the same numbers.
 *
 * @throws {BooleanTessellationRejection} naming `face`:
 *   `inner-loop-off-surface` / `inner-loop-uv-inverse-failed` for an
 *   inverted rim (never for a `developed-arc` one).
 * @internal
 */
export function frameRing(
    mesh: HalfEdgeMesh,
    face: Face,
    loop: 'outer' | number,
    frame: TrimFrame,
    sampler: RimSampler,
): UvPoint[] {
    const ring: UvPoint[] = [];
    for (const he of mesh.getFaceEdges(face, loop)) {
        const rim = sampler.rimUVOf(he, frame.host);
        if (rim.residual > frame.maxResidual) {
            throw new BooleanTessellationRejection(face, 'inner-loop-off-surface');
        }
        if (rim.failed) {
            throw new BooleanTessellationRejection(face, 'inner-loop-uv-inverse-failed');
        }
        if (rim.uv.length === 0) continue;
        // Skip the leading sample for all but the first edge — it
        // duplicates the previous edge's trailing sample.
        const start = ring.length === 0 ? 0 : 1;
        for (let j = start; j < rim.uv.length; j++) {
            const [u, v] = rim.uv[j];
            const p: UvPoint = [frame.toDomain(u), v];
            const corner = j === 0 ? he.twin?.vertex : j === rim.uv.length - 1 ? he.vertex : undefined;
            ring.push(corner && meetsMoreThanItsRim(corner) ? frame.pinCorner(corner, p) : p);
        }
    }
    if (ring.length < 3) {
        throw new BooleanTessellationRejection(face, 'inner-loop-uv-inverse-failed');
    }
    return ring;
}

/**
 * ADR-026 4c-7 — `frame` with its evaluator lifted to the offset surface
 * `S + offset·N`, `N` the host's unit FRONT normal evaluated analytically
 * (the same normal the trim evaluator offsets a rim by). The identity at
 * `offset = 0`. The orientation carries over: a lifted patch faces the
 * way its host does.
 *
 * @throws {BooleanTessellationRejection} (`host-patch-unsupported`,
 *         naming `face`) when the host is neither developable nor a wall
 *         the geodesic integrator reads (ADR-108 D7).
 * @internal
 */
export function liftFrame(face: Face, frame: TrimFrame, offset: number): TrimFrame {
    if (offset === 0) return frame;
    const hd = developedArcImplOrNull()?.hostSurface(frame.host);
    if (!hd) throw new BooleanTessellationRejection(face, 'host-patch-unsupported');
    const base = frame.surfaceAt;
    const surfaceAt = (uv: UvPoint): Vector3 =>
        base(uv).addScaledVector(hd.frontNormal(frame.toFace(uv[0]), uv[1]), offset);
    // The lifted columns taper by their own chords (a cone's offset is a
    // cone with different radii), read off the lifted corners.
    const taper = columnTaperOf(frame.N - 1, (i, top) => surfaceAt([frame.uGrid[i], top ? 1 : 0]));
    return { ...frame, surfaceAt, taper };
}

// ─── Tangent-developable ────────────────────────────────────────────

// ─── Density / diameter ─────────────────────────────────────────────

/**
 * Estimate the boundary diameter of `face` as the maximum pairwise
 * distance between its outer-loop corner vertices: the scale the
 * gateway's inverse-residual checks are taken relative to.
 * @internal
 */
export function estimateFaceDiameter(face: Face): number {
    const positions: Vector3[] = [];
    let h: HalfEdge | null = face.outerLoop;
    if (!h) return 0;
    do {
        positions.push(h.vertex.position);
        h = h.next;
    } while (h && h !== face.outerLoop);
    let max = 0;
    for (let i = 0; i < positions.length; i++) {
        for (let j = i + 1; j < positions.length; j++) {
            const d = positions[i].distanceTo(positions[j]);
            if (d > max) max = d;
        }
    }
    return max;
}

/**
 * Minimum uniform density per parameter direction. Even for very
 * shallow chord budgets we want at least an 8-cell grid so a coarse
 * curved patch produces enough triangles for the BSP partition to
 * differentiate it from its planar neighbors. Matches the renderer's
 * `MIN_RULED_SUBDIVISIONS` in `MeshGLConverter`.
 * @internal
 */
export const MIN_TESSELLATION_DENSITY = 8;

/**
 * Maximum uniform density per parameter direction. Caps the worst-
 * case sample count so a tiny chord against a large model doesn't
 * generate a tessellation that exhausts memory: a curved edge or a
 * ruled strip's rails are sampled at most this many columns. (The grid
 * kinds have their own cap, {@link MAX_GRID_BOOLEAN_CELLS}.)
 * @internal
 */
export const MAX_TESSELLATION_DENSITY = 64;

/**
 * Add triangle `(a, b, c)` as wound, unless it is a sliver: its height
 * under the band (`booleanChord`), so its apex welds onto its base and
 * dropping it cannot open the soup. A `(u, v)` triangle can be sound
 * while its image collapses (a ruling of vanishing length at a cone
 * apex, a ring grazing a rail). With `drop` false (the MeshGL emitter,
 * whose soup nothing welds), every triangle is added.
 * @internal
 */
export function addUnlessSliver(out: SampledFaceBuilder, a: number, b: number, c: number, orientation: Orientation, drop: boolean): void {
    if (!drop) {
        out.triangle(a, b, c, orientation);
        return;
    }
    const pa = out.position(a), pb = out.position(b), pc = out.position(c);
    // `(pb − pa) × (pc − pa)`, as `Vector3.cross` computes it, without a
    // vector made per triangle.
    const ux = pb.x - pa.x, uy = pb.y - pa.y, uz = pb.z - pa.z;
    const wx = pc.x - pa.x, wy = pc.y - pa.y, wz = pc.z - pa.z;
    const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
    const cross = Math.sqrt(cx * cx + cy * cy + cz * cz);
    const longest = Math.max(pa.distanceTo(pb), pb.distanceTo(pc), pc.distanceTo(pa));
    if (cross < booleanChord() * longest) return;
    out.triangle(a, b, c, orientation);
}
