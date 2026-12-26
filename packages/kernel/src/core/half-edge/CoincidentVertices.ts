/**
 * ADR-108 K9 row 4 — two shells may hold vertices at one position.
 *
 * The shell builders add fresh vertices, so a box placed exactly on
 * another box's top face, or exactly over it, is a second closed shell
 * whose corners lie on the first one's corners (the live compositor shows
 * the two welded: ADR-090, the solids of a Context are shown as their
 * union). A drawing tool resolves a clicked corner to ONE vertex there,
 * and which one it gets is the order of a spatial query, not the face the
 * line is drawn on. A line from a corner of one shell to a point on the
 * other is a bridge between two closed shells, which the non-manifold
 * sanitizer refuses (ADR-034 `manifold-vertex-fan`).
 *
 * {@link resolveCoincidentEndpoints} picks, among the vertices at each
 * end's position, the pair the line can be drawn between: two that share a
 * face, else the end whose faces hold the line. It changes nothing when
 * neither end has another vertex at its position (within
 * `TOLERANCES.coincidentVertexRel` of the coordinate scale, far inside the
 * weld band), so a mesh without coincident vertices draws exactly as
 * before.
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { TOLERANCES } from '../math/KernelTolerances';
import { editLane } from './EditLane';
import { isFlatFace } from './FlatFace';
import { pointInFaceTrimmedTriState } from './PointLocation';
import { collectVertexFans, facesAroundEdge, isRingCorruption } from './RadialRingCore';

/** How close two vertices must be to be at one position (`coincidentVertexRel` of the coordinate scale). */
function coincidenceTolerance(p: Vector3): number {
    return TOLERANCES.coincidentVertexRel * Math.max(1, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
}

/**
 * The vertices at the position `p` (`v` first when given).
 * @internal
 */
export function verticesAt(mesh: HalfEdgeMesh, p: Vector3, v?: Vertex): Vertex[] {
    const tol = coincidenceTolerance(p);
    const out: Vertex[] = v ? [v] : [];
    for (const c of mesh.spatialIndex.query(p, tol)) {
        if (c.type !== 'vertex') continue;
        const w = mesh.vertices.get(c.id);
        if (!w || w === v || w.position.distanceToSquared(p) > tol * tol) continue;
        out.push(w);
    }
    return out;
}

/**
 * The faces around `v` (bounded walk of the stored ring, ADR-109): every
 * fan at `v` and every face on each of its edges (ADR-110 phase 2); none
 * when a ring does not close.
 */
function facesAround(mesh: HalfEdgeMesh, v: Vertex): Set<Face> {
    const faces = new Set<Face>();
    if (!v.halfEdge) return faces;
    let fans: HalfEdge[][];
    try {
        fans = collectVertexFans(v, mesh.loopWalkBound(), 'CoincidentVertices.facesAround');
    } catch (e) {
        if (isRingCorruption(e)) return faces;
        throw e;
    }
    for (const fan of fans) for (const h of fan) for (const f of facesAroundEdge(h)) faces.add(f);
    return faces;
}

/**
 * The two vertices a straight line from `v1` to `v2` is drawn between when
 * either position holds more than one vertex: a pair sharing a face if any
 * (one that holds the line first, then the given vertex kept where it can
 * be), else at each end the vertex one
 * of whose faces holds the line's midpoint. `[v1, v2]` unchanged when
 * neither end has a coincident vertex or nothing better is found.
 * @internal
 */
export function resolveCoincidentEndpoints(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): [Vertex, Vertex] {
    const at1 = verticesAt(mesh, v1.position, v1);
    const at2 = verticesAt(mesh, v2.position, v2);
    if (at1.length === 1 && at2.length === 1) return [v1, v2];
    const faces = new Map<Vertex, Set<Face>>();
    for (const v of [...at1, ...at2]) faces.set(v, facesAround(mesh, v));
    const mid = v1.position.clone().add(v2.position).multiplyScalar(0.5);
    let best: [Vertex, Vertex] | null = null;
    let bestScore = -1;
    for (const a of at1) {
        for (const b of at2) {
            const shared = a === b ? [] : [...faces.get(a)!].filter((f) => faces.get(b)!.has(f));
            if (shared.length === 0) continue;
            // (A face the line lies in, before one it runs outside of: the
            // notch of a face, filled by a sheet with corners of its own.)
            const holds = shared.some((f) => pointInFaceTrimmedTriState(mesh, mid, f) === 'inside');
            const score = (holds ? 4 : 0) + (a === v1 ? 1 : 0) + (b === v2 ? 1 : 0);
            if (score > bestScore) {
                best = [a, b];
                bestScore = score;
            }
        }
    }
    if (best) return best;
    const holdsLine = (v: Vertex) => [...faces.get(v)!].some((f) => pointInFaceTrimmedTriState(mesh, mid, f) === 'inside');
    const pick = (at: Vertex[], given: Vertex) => (holdsLine(given) ? given : at.find(holdsLine) ?? given);
    const a = pick(at1, v1);
    const b = pick(at2, v2);
    return a === b ? [v1, v2] : [a, b];
}

/**
 * The vertex at `corner`'s position that the `drawn` half-edges end at:
 * `corner` itself, or another shell's vertex there that
 * {@link resolveCoincidentEndpoints} drew to instead. `corner` when the
 * drawn edges touch neither. A polygon drawn side by side reads its next
 * side's corner from here, so the corner where two shells coincide is one
 * vertex of the polygon's loop: a loop that reached one shell's vertex
 * and left from the other's bridged the two shells, and their coincident
 * faces became one shell's (validator rule 36).
 * @internal
 */
export function drawnVertexAt(drawn: readonly HalfEdge[], corner: Vertex): Vertex {
    const tol = coincidenceTolerance(corner.position);
    let other: Vertex | null = null;
    for (const h of drawn) {
        for (const v of [h.vertex, h.twin?.vertex]) {
            if (!v) continue;
            if (v === corner) return corner;
            if (!other && v.position.distanceToSquared(corner.position) <= tol * tol) other = v;
        }
    }
    return other ?? corner;
}

/**
 * An end of the line from `v1` to `v2` that is a corner of another sheet,
 * touching the inside of a flat face the line lies in, that face being
 * around the other end: the line starts on that face, and the corner only
 * touches it, so the line takes a point of its own there (a point touch is
 * kept as two points, ADR-034 property 5). `null` when neither end is one.
 * @internal
 */
export function endTouchingFace(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): Vertex | null {
    const mid = v1.position.clone().add(v2.position).multiplyScalar(0.5);
    const inside = (p: Vector3, f: Face) => pointInFaceTrimmedTriState(mesh, p, f) === 'inside';
    for (const [touching, other] of [[v1, v2], [v2, v1]]) {
        const own = facesAround(mesh, touching);
        if ([...facesAround(mesh, other)].some((f) => !own.has(f) && isFlatFace(mesh, f) && inside(touching.position, f) && inside(mid, f))) return touching;
    }
    return null;
}

/**
 * Is `v` at the position of `a` or `b` without being either (a vertex of
 * another shell at one of a line's ends)?
 * @internal
 */
export function coincidesWithEnd(v: Vertex, a: Vertex, b: Vertex): boolean {
    if (v === a || v === b) return false;
    const ta = coincidenceTolerance(a.position);
    const tb = coincidenceTolerance(b.position);
    return v.position.distanceToSquared(a.position) <= ta * ta
        || v.position.distanceToSquared(b.position) <= tb * tb;
}

/**
 * The faces around both `v1` and `v2`.
 * @internal
 */
export function facesAroundBoth(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): Set<Face> {
    const shared = new Set<Face>();
    const around1 = facesAround(mesh, v1);
    if (around1.size === 0) return shared;
    for (const f of facesAround(mesh, v2)) if (around1.has(f)) shared.add(f);
    return shared;
}

/**
 * The crossings a line from `v1` to `v2` is chained through, when the two
 * ends share a face: those on that face's boundary (and wires with no
 * face). A crossing with ANOTHER shell's edge (a box standing on, or
 * overlapping, the one drawn on, whose edge the line passes over in the
 * same plane) is not a vertex of the line: chaining through it bridged
 * the two shells with a wire, which threaded into the wrong face's loop
 * (found by the coincident-shell fuzz property, ADR-108 K9 row 4). The
 * shells stay separate, as they are wherever else they touch, and the
 * live compositor shows them welded. Ends that share no face keep every
 * crossing, as before; so do ends that share only flat faces the line runs
 * outside of (two corners of a face that bends round the ones between).
 * @internal
 */
export function crossingsOnSharedFace(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, crossings: Vertex[]): Vertex[] {
    const shared = facesAroundBoth(mesh, v1, v2);
    if ([...shared].every((f) => editLane().segmentLeavesFlatFace(mesh, f, v1, v2))) return crossings;
    return crossings.filter((x) => {
        const faces = facesAround(mesh, x);
        if (faces.size === 0) return true;
        for (const f of faces) if (shared.has(f)) return true;
        return false;
    });
}
