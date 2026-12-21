/**
 * Typed errors for the degeneracy sentinels: a helper that met input
 * it cannot answer for throws one of these instead of returning a value
 * that is type-identical to a real answer (a partial loop, a zero
 * bearing, a substituted axis).
 */
import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { coordinateFloor } from '../math/ScaleRelativeTolerance';
import { hypot2, hypot3 } from '../math/hypot';

/**
 * A walk along a face loop's `.next` chain that did not come back to its
 * start.
 *
 * A bounded walker that returns the half-edges collected so far when the
 * chain ends (`h.next === null`) or runs past the walk bound (a rho-shaped
 * chain) gives a truncated loop, type-identical to a whole one, whose
 * corners give a unit normal of the wrong plane. `walkLoopStrict` throws
 * this instead, as the vertex-ring walkers throw `VertexRingCorruption`
 * (ADR-109 D5); so does `HalfEdgeMesh.walkFaceLoop` since 2026-11-28
 * (retired limitation `a-face-loop-walk-that-does-not-close-returns-the-part-it-walked`).
 *
 * @internal
 */
export type FaceLoopCorruptionReason = 'no-successor' | 'does-not-close';

/** @internal */
export class FaceLoopCorruption extends Error {
    /** The accessor that walked the loop. */
    readonly site: string;
    /** The face whose loop is broken, when the walker knows it. */
    readonly faceId: string | null;
    /** What the walk found. */
    readonly reason: FaceLoopCorruptionReason;

    constructor(site: string, faceId: string | null, reason: FaceLoopCorruptionReason, detail = '') {
        super(
            /* internal */ `${site}: the loop of face ${faceId ?? '(unknown)'} is broken (${reason})${detail ? `: ${detail}` : ''}`,
        );
        this.name = 'FaceLoopCorruption';
        this.site = site;
        this.faceId = faceId;
        this.reason = reason;
    }
}

/**
 * The half-edges of the loop through `start`, in `.next` order, for code
 * that holds a face but not its mesh. Throws {@link FaceLoopCorruption}
 * when the chain ends or comes back to a half-edge other than `start` (a
 * rho-shaped chain): a well-formed loop visits each half-edge once, so
 * the visited set bounds the walk without a step cap, and never returns
 * part of a loop as if it were all of it.
 *
 * @internal
 */
export function walkLoopStrict<H extends { id: string; next: H | null; face?: { id: string } | null }>(
    start: H,
    site: string,
): H[] {
    const out: H[] = [];
    const seen = new Set<H>();
    let h: H = start;
    for (;;) {
        out.push(h);
        seen.add(h);
        const next = h.next;
        if (!next) throw new FaceLoopCorruption(site, start.face?.id ?? null, 'no-successor', `half-edge ${h.id} has no next`);
        if (next === start) return out;
        if (seen.has(next)) {
            throw new FaceLoopCorruption(site, start.face?.id ?? null, 'does-not-close', `the walk returned to ${next.id}, not ${start.id}`);
        }
        h = next;
    }
}

/**
 * {@link walkLoopStrict}, answering `null` for a loop that does not close:
 * for readers that may see a loop mid-splice and treat it as unknown.
 * @internal
 */
export function walkLoopOrNull<H extends { id: string; next: H | null; face?: { id: string } | null }>(start: H): H[] | null {
    try {
        return walkLoopStrict(start, 'walkLoopOrNull');
    } catch (e) {
        if (e instanceof FaceLoopCorruption) return null;
        throw e;
    }
}

/**
 * A rational curve or surface evaluated where its weight sum vanishes.
 * Positive weights cannot get here (the sum is a convex
 * combination of them); a zero or sign-mixed weight from a saved or
 * imported model can, and the evaluators used to answer the world origin,
 * a legal point that became a vertex of a containment polygon.
 *
 * @internal
 */
export class SingularRationalEvaluation extends Error {
    constructor(site: string, detail: string) {
        super(/* internal */ `${site}: the weight sum vanishes (${detail}); a rational curve needs positive weights`);
        this.name = 'SingularRationalEvaluation';
    }
}

/**
 * An arc whose `(normal, refAxis)` frame cannot be repaired: the normal
 * has no length, or `refAxis` is parallel to it.
 * `normalizeArcBasis` used to return such an arc unchanged, against its
 * own contract, and nine callers took the broken frame as repaired.
 *
 * @internal
 */
export class DegenerateArcBasis extends Error {
    constructor(detail: string) {
        super(/* internal */ `normalizeArcBasis: the arc's frame is degenerate (${detail}) and cannot be repaired`);
        this.name = 'DegenerateArcBasis';
    }
}

/**
 * Has the straight chord from `a` to `b` no bearing? Its length is within
 * {@link coordinateFloor} of the larger of the two points' coordinates:
 * the two ends are the same point to the coordinates' own resolution, and
 * the direction `b − a` is rounding noise or the zero vector. `outgoingEdgeDirection` answers the zero vector for such an edge,
 * and the fan sorts read `atan2(0, 0) = 0` from it: the edge is placed on
 * the `+U` axis of its vertex's tangent plane, wherever the fan is.
 *
 * @internal
 */
export function chordHasNoBearing(
    a: { readonly x: number; readonly y: number; readonly z: number },
    b: { readonly x: number; readonly y: number; readonly z: number },
): boolean {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const magnitude = Math.max(Math.abs(a.x), Math.abs(a.y), Math.abs(a.z), Math.abs(b.x), Math.abs(b.y), Math.abs(b.z));
    return hypot3(dx, dy, dz) <= coordinateFloor(magnitude);
}

/**
 * A straight edge asked for between two points with no bearing between
 * them ({@link chordHasNoBearing}): `makeEdgeVertex` to its own vertex's
 * position. Validator rule 40 reports one already in a
 * mesh.
 *
 * @internal
 */
export class ZeroLengthEdge extends Error {
    constructor(site: string, vertexId: string) {
        super(/* internal */ `${site}: a straight edge from vertex ${vertexId} to its own position has no length and no direction`);
        this.name = 'ZeroLengthEdge';
    }
}

/**
 * Throws {@link ZeroLengthEdge} when a straight edge from `from` to `to`
 * would have no bearing ({@link chordHasNoBearing}).
 * @internal
 */
export function refuseZeroLengthEdge(
    site: string,
    from: { readonly id: string; readonly position: { readonly x: number; readonly y: number; readonly z: number } },
    to: { readonly x: number; readonly y: number; readonly z: number },
): void {
    if (chordHasNoBearing(from.position, to)) throw new ZeroLengthEdge(site, from.id);
}

/**
 * A BSP polygon or plane with a zero normal reached a step that needs a
 * direction: grouping coplanar polygons, or classifying a vertex
 * against the plane. A zero normal used to key as `0,0,0` (every such
 * polygon "coplanar" with every other) or classify every vertex 'on'.
 *
 * @internal
 */
export class DegenerateBspPlane extends Error {
    constructor(site: string) {
        super(/* internal */ `${site}: the plane's normal has zero length`);
        this.name = 'DegenerateBspPlane';
    }
}

/**
 * A face asked for its plane's normal where it has none: its corners are
 * collinear or coincident and no curved edge names a plane.
 * Read as the zero vector, the normal gave a zero extrude offset or an
 * apex on the base centroid, and every guard downstream passed.
 *
 * @internal
 */
export class DegenerateFaceNormal extends Error {
    readonly faceId: string;

    constructor(site: string, faceId: string) {
        super(/* internal */ `${site}: face ${faceId} has no plane (its corners are collinear or coincident)`);
        this.name = 'DegenerateFaceNormal';
        this.faceId = faceId;
    }
}

/**
 * Has `tri` (three 2D points) no area? Its doubled area against its
 * longest edge is its height there, and a height within the
 * separating-axis test's own `zeroVectorLength` is one it cannot tell
 * from zero. A collapsed triangle tested fewer axes (none, for a point)
 * and "found no separating axis" by not looking, so it overlapped
 * everything.
 * @internal
 */
export function isDegenerateTriangle2D(tri: readonly { x: number; y: number }[]): boolean {
    const [a, b, c] = tri;
    const area2 = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
    const longest = Math.max(
        hypot2(b.x - a.x, b.y - a.y),
        hypot2(c.x - b.x, c.y - b.y),
        hypot2(a.x - c.x, a.y - c.y),
    );
    return !(longest > TOLERANCES.zeroVectorLength) || area2 / longest <= TOLERANCES.zeroVectorLength;
}

/**
 * The normal for a fan whose edges all lie on one line: a
 * unit vector perpendicular to the first edge direction with length (that
 * direction crossed with the world axis it has least of, so the cross is
 * never small); `+Z` when no edge has length yet (a builder's transient).
 * A fixed `+Z` did not order edges running along Z: every bearing read
 * `atan2(0, 0)`.
 * @internal
 */
export function lineFanNormal(directions: readonly Vector3[]): Vector3 {
    const d = directions.find((x) => x.lengthSq() > 0);
    if (!d) return new Vector3(0, 0, 1);
    const ax = Math.abs(d.x), ay = Math.abs(d.y), az = Math.abs(d.z);
    const axis = ax <= ay && ax <= az
        ? new Vector3(1, 0, 0)
        : ay <= az ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1);
    return new Vector3().crossVectors(d, axis).normalize();
}
