/**
 * Validator rule 42 (ADR-308): glued seams.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { hypot3 } from '../math/hypot';
import { GLUED_GAP_CAP_REL } from '../math/tolerances/halfEdge';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { tessellateHalfEdge } from './EdgeTessellation';
import { rowEdgePointsAt } from './RowEdge';
import { wholeMeshOf } from './ValidatorRuleScope';
import { edgeGlueGap, vertexGlueGap } from './GluedSeam';

export { vertexGlueGap } from './GluedSeam';

/** The face kinds a glued seam may border. */
const GLUED_FACE_KINDS: ReadonlySet<string> = new Set(['planar', 'trimmed-rail']);

/** How finely each side is read, as a share of the gap. */
const SIDE_SAMPLES_PER_GAP = 8;

/**
 * One side of a glued seam, or an edge ending at a glued corner, as its own
 * face sees it (any other half-edge: `tessellateHalfEdge`'s points), from its origin to its
 * vertex: its curve's points, with its two ends where the curve itself
 * ends rather than snapped onto the shared vertices (a `trim-rim` ends on
 * its face's surface, which a glued corner may stand off by up to the
 * gap). A side whose curve has no ends of its own (a line) ends at the
 * vertices.
 * @internal
 */
export function gluedSidePoints(h: HalfEdge, deviation: number, mesh?: HalfEdgeMesh): Vector3[] {
    const pts = tessellateHalfEdge(h, deviation, mesh);
    const c = h.curve;
    if (c.type !== 'trim-rim' || pts.length < 2 || !h.twin) return pts;
    if (edgeGlueGap(h) === undefined && vertexGlueGap(h.vertex) === 0 && vertexGlueGap(h.twin.vertex) === 0) return pts;
    const ends = rowEdgePointsAt(c, [0, 1]);
    if (!ends) return pts;
    const origin = h.twin.vertex.position;
    const forward = ends[0].distanceToSquared(origin) <= ends[1].distanceToSquared(origin);
    pts[0] = forward ? ends[0] : ends[1];
    pts[pts.length - 1] = forward ? ends[1] : ends[0];
    return pts;
}

/**
 * The gap a chord `i → i + 1` of a face loop's points may stand off the
 * face by at a glued corner (ADR-308): the corner's glue gap when either
 * end is one of the loop's vertices (`starts[k]` is where `loop[k]`'s
 * points begin, at its origin), else 0. Read only for a chord that is
 * already off, so a loop with no glued corner pays nothing.
 * @internal
 */
export function chordCornerGlue(loop: readonly HalfEdge[], starts: readonly number[], i: number, n: number): number {
    let gap = 0;
    for (let k = 0; k < starts.length; k++) {
        if (starts[k] !== i && starts[k] !== (i + 1) % n) continue;
        const origin = loop[(k + loop.length - 1) % loop.length].vertex;
        gap = Math.max(gap, vertexGlueGap(origin));
    }
    return gap;
}

/** The distance from `p` to the polyline `line`. */
function distanceToPolyline(p: Vector3, line: readonly Vector3[]): number {
    if (line.length === 1) return p.distanceTo(line[0]);
    let best = Infinity;
    for (let i = 0; i + 1 < line.length; i++) {
        const a = line[i], b = line[i + 1];
        const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
        const len2 = abx * abx + aby * aby + abz * abz;
        let t = len2 > 0 ? ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const d = hypot3(p.x - (a.x + t * abx), p.y - (a.y + t * aby), p.z - (a.z + t * abz));
        if (d < best) best = d;
    }
    return best;
}

/** The largest distance from a point of `a` to the polyline `b`. */
function oneSidedDistance(a: readonly Vector3[], b: readonly Vector3[]): number {
    let worst = 0;
    for (const p of a) worst = Math.max(worst, distanceToPolyline(p, b));
    return worst;
}

/**
 * Rule 42 (ADR-308): every glued edge
 *
 *   (a) states a gap on both halves, the same number, finite, above zero
 *       and at most {@link GLUED_GAP_CAP_REL} of the model's diagonal;
 *   (b) has a face on each side, each `planar` or `trimmed-rail`;
 *   (c) has its two sides within the gap of each other: every point of
 *       each side's own curve (`gluedSidePoints`) lies within the gap of
 *       the other side, read both ways;
 *   (d) has each side's curve end within the gap of the shared vertices.
 *
 * Each side lying on its own face is the face's rule (21 for a
 * `trimmed-rail` face, 24 for a `planar` one), which widens a corner's
 * band by the gap of the glued edges at it (`GluedSeam.vertexGlueGap`). A
 * mesh with no glued edge costs one pass over its half-edges.
 * @internal
 */
export function checkGluedSeams(mesh: HalfEdgeMesh): string[] {
    let any = false;
    for (const h of mesh.halfEdges.values()) if (h.glued !== undefined) { any = true; break; }
    if (!any) return [];
    const errors: string[] = [];
    // The cap is of the model's size: on a scoped view, the whole mesh's.
    const { min, max } = wholeMeshOf(mesh).vertexBounds();
    const cap = min.x <= max.x ? GLUED_GAP_CAP_REL * min.distanceTo(max) : 0;
    const seen = new Set<HalfEdge>();
    for (const [id, h] of mesh.halfEdges) {
        const twin = h.twin;
        if (h.glued === undefined && twin?.glued === undefined) continue;
        if (seen.has(h)) continue;
        seen.add(h);
        if (twin) seen.add(twin);
        const where = `HalfEdge ${id}: [rule42] glued seam`;
        if (!twin) { errors.push(`${where} has no twin`); continue; }
        if (h.glued !== twin.glued) { errors.push(`${where}: its gap ${h.glued} differs from its twin's ${twin.glued}`); continue; }
        const gap = h.glued!;
        if (!(Number.isFinite(gap) && gap > 0)) { errors.push(`${where}: its gap is not a finite number above zero`); continue; }
        if (gap > cap) { errors.push(`${where}: its gap ${gap} is over the cap ${cap} (${GLUED_GAP_CAP_REL} of the model's diagonal)`); continue; }
        if (!h.face || !twin.face) { errors.push(`${where} has no face on one side (a glued seam joins two faces)`); continue; }
        const kinds = [h.face.surface.kind, twin.face.surface.kind].filter((k) => !GLUED_FACE_KINDS.has(k));
        if (kinds.length > 0) { errors.push(`${where} borders a '${kinds[0]}' face (planar and trimmed-rail faces only)`); continue; }
        const dev = gap / SIDE_SAMPLES_PER_GAP;
        const a = gluedSidePoints(h, dev, mesh);
        const b = gluedSidePoints(twin, dev, mesh).reverse();
        const apart = Math.max(oneSidedDistance(a, b), oneSidedDistance(b, a));
        // Each side's chords stand off its curve by up to `dev`.
        if (!(apart <= gap + 2 * dev)) {
            errors.push(`${where}: its two sides are ${apart.toExponential(2)} apart (gap ${gap.toExponential(2)})`);
            continue;
        }
        const from = twin.vertex.position, to = h.vertex.position;
        const endOff = Math.max(a[0].distanceTo(from), a[a.length - 1].distanceTo(to), b[0].distanceTo(from), b[b.length - 1].distanceTo(to));
        if (!(endOff <= gap)) errors.push(`${where}: a side ends ${endOff.toExponential(2)} from its vertex (gap ${gap.toExponential(2)})`);
    }
    return errors;
}
