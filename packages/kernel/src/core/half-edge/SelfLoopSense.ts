/**
 * Curve-sense plan (plan 202): a whole conic's walking sense, stored where the operation
 * that made the loop knows it (`HalfEdge.curveForward`) and read
 * (`selfLoopArcForward`) wherever it is stored. A self-loop without it (a
 * mesh built by a writer that does not store it yet) derives it from the
 * faces beside it; a document saved without it derives it once, on load
 * ({@link storeMissingSenses}).
 * @internal
 */
import type { HalfEdge } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import { ellipseNormal } from '../math/EllipseMath';


/**
 * Store a new self-loop pair's senses: `forward` walks its curve forward,
 * its twin backward.
 * @internal
 */
export function storeSelfLoopSense(forward: HalfEdge, backward: HalfEdge): void {
    forward.curveForward = true;
    backward.curveForward = false;
}

/**
 * Keep a whole conic's walk in space when its curve is re-expressed as the
 * same circle (`OffsetWall`'s ring holes): where the new curve turns the
 * other way about the old one's normal, the stored sense turns over with
 * it. Not for a carry (a transform's image walks as the image of the
 * walk, whichever way its normal comes out). A rewrite between other
 * kinds leaves the bit as it is.
 * @internal
 */
export function keepWalkThroughCurve(he: HalfEdge, was: EdgeCurve, now: EdgeCurve): void {
    if (he.twin && he.twin !== he) keepHalfWalkThroughCurve(he.twin, was, now);
    keepHalfWalkThroughCurve(he, was, now);
}

/**
 * {@link keepWalkThroughCurve} for `he` alone (a seam half taking the
 * other operand's curve, `ExactBoolean.sew`).
 * @internal
 */
export function keepHalfWalkThroughCurve(he: HalfEdge, was: EdgeCurve, now: EdgeCurve): void {
    if (he.curveForward === undefined || was === now) return;
    const a = conicTurn(was), b = conicTurn(now);
    if (!a || !b) return;
    if (a.x * b.x + a.y * b.y + a.z * b.z < 0) he.curveForward = !he.curveForward;
}

/** The axis a conic turns counterclockwise about (its normal, against a negative sweep), or `null`. */
function conicTurn(c: EdgeCurve): { x: number; y: number; z: number } | null {
    if (c.type !== 'arc' && c.type !== 'ellipse') return null;
    const n = c.type === 'arc' ? c.normal : ellipseNormal(c);
    if (!n) return null;
    const s = c.sweepAngle < 0 ? -1 : 1;
    return { x: n.x * s, y: n.y * s, z: n.z * s };
}

/**
 * Store the senses of a new self-loop pair whose half `he` walks its curve
 * the way `like` walks its own (a copy of `like`'s conic: an extrusion's
 * top rim, a wall's other rail), read through `like`'s sense.
 * @internal
 */
export function storeSenseLike(he: HalfEdge, like: HalfEdge, likeForward: boolean): void {
    if (he.curve.type !== 'arc' && he.curve.type !== 'ellipse') return;
    if (!he.twin || he.twin.vertex !== he.vertex || !like.twin || like.twin.vertex !== like.vertex) return;
    storeSelfLoopSense(likeForward ? he : he.twin, likeForward ? he.twin : he);
}

/**
 * Validator rule 41 (curve-sense plan C5): every whole circle or ellipse
 * (a self-loop arc or ellipse) stores its walk, and its two halves store
 * opposite walks. Readers take the stored bit (C2), so a missing one would
 * fall back to the derivation the bit replaced, and equal ones would walk
 * both faces beside the circle the same way round.
 * @internal
 */
export function checkStoredSenses(halfEdges: Iterable<[string, HalfEdge]>): string[] {
    const errors: string[] = [];
    const seen = new Set<HalfEdge>();
    for (const [id, he] of halfEdges) {
        const c = he.curve;
        if ((c.type !== 'arc' && c.type !== 'ellipse') || !he.twin || he.twin === he || he.twin.vertex !== he.vertex || seen.has(he.twin)) continue;
        seen.add(he);
        if (he.curveForward === undefined || he.twin.curveForward === undefined) errors.push(`HalfEdge ${id}: whole ${c.type} does not store its walk on both halves (rule 41)`);
        else if (he.curveForward === he.twin.curveForward) errors.push(`HalfEdge ${id}: whole ${c.type} stores the walk its twin stores (rule 41)`);
    }
    return errors;
}

/**
 * Store the senses of a new whole conic pair whose half `he` walks round
 * the way `like` does in space (the same way about their common axis),
 * whichever way each curve's own parameter turns: a band split's ring
 * taking the place of the rail it parallels on its piece.
 * @internal
 */
export function storeWalkLike(he: HalfEdge, like: HalfEdge, likeForward: boolean): void {
    const a = conicTurn(he.curve), b = conicTurn(like.curve);
    if (!a || !b || !he.twin || he.twin.vertex !== he.vertex) return;
    const forward = (a.x * b.x + a.y * b.y + a.z * b.z >= 0) === likeForward;
    storeSelfLoopSense(forward ? he : he.twin, forward ? he.twin : he);
}

/**
 * Store a whole conic's sense as the rules read it now: for a writer that
 * settles the walk through the reading (a sweep chosen or turned until the
 * rules read the walk it wants: `BrepShellBuilder`, `TrimmedRailRefit`, a
 * band split's ring). The readers' switch to the stored bit (plan slice
 * C3) lets such a writer store its walk directly instead.
 * @internal
 */
export function storeSenseAsRead(he: HalfEdge): void {
    if (he.curve.type !== 'arc' && he.curve.type !== 'ellipse') return;
    if (!he.twin || he.twin.vertex !== he.vertex) return;
    let forward = he.curveForward ?? (he.twin.curveForward === undefined ? undefined : !he.twin.curveForward);
    if (forward === undefined) {
        // Where `he`'s own rules tie (a loose rim), its twin's decide.
        const own = derivation ? derivation(he) : null;
        const other = own === null && derivation ? derivation(he.twin) : null;
        forward = own ?? (other === null ? true : !other);
    }
    storeSelfLoopSense(forward ? he : he.twin, forward ? he.twin : he);
}

/**
 * The load migration (plan slice C2): a document saved without senses, or
 * a mesh built before a writer stored one, has each whole conic's sense
 * derived once and stored, so later edits read it rather than re-derive.
 * @internal
 */
export function storeMissingSenses(halfEdges: Iterable<HalfEdge>): void {
    for (const he of halfEdges) {
        // A pair with one half stored (a document edited by hand, or a
        // writer that set one half) has the other half stored from it.
        if (he.curveForward === undefined || he.twin?.curveForward === undefined) storeSenseAsRead(he);
    }
}

/**
 * The sense `he` walks its whole conic: the stored bit (plan slice C2:
 * readers use it), else `derived`, else, where the rules cannot decide (a
 * loose disc's rim, a tie of the centroids), the fixed default, forward.
 * @internal
 */
export function checkedSense(he: HalfEdge, derived: boolean | null): boolean {
    return he.curveForward ?? derived ?? true;
}

/**
 * The derivation {@link storeSenseAsRead} and {@link storeMissingSenses} store from
 * (`EdgeTessellation` registers it; this module cannot import it).
 * @internal
 */
export function registerSenseDerivation(derive: (he: HalfEdge) => boolean | null): void {
    derivation = derive;
}

let derivation: ((he: HalfEdge) => boolean | null) | null = null;
