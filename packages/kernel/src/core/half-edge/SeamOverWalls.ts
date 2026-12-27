/**
 * A seam over several narrow walls. A tolerant edge of one solid runs along
 * the other solid's boundary within its tolerance, over walls narrower than
 * the edge is long (ABC 0007 00072291: 9.8e-6 long, over three walls the
 * sweep raised on short edges of the outline). No one face holds it, so it
 * is not laid on any (`SeamAcrossFace.ts`). It is laid here as a chain of
 * chords, one across each wall, from the corner at one end to the corner at
 * the other through the edges between the walls, and split where it crosses
 * them.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { splitEdgeForImprint } from './Imprint';
import { nearestOnEdge, tubeOf } from './ImprintTubes';
import { collectVertexRing } from './VertexRingWalk';

/** Points of a seam a crossing is looked for from, and steps from one edge to the other and back. */
const STARTS = 5, STEPS = 12;

/** Surfaces that are the same on either side of a cut: they do not hold the face's own edges. */
const KEPT_KINDS: ReadonlySet<string> = new Set(['planar', 'trimmed-patch', 'trimmed-rail']);

/** The nearest points of `h` (in `other`) and `e` (in `mesh`), where they pass within `band` between the ends of `e`. */
function crossing(other: HalfEdgeMesh, h: HalfEdge, mesh: HalfEdgeMesh, e: HalfEdge, band: number): { onH: Vector3; onE: Vector3 } | null {
    for (const start of sampleHalfEdgeUniform(h, STARTS, other)) {
        let onH: Vector3 | null = start, onE: Vector3 | null = null;
        for (let i = 0; i < STEPS && onH; i++) {
            onE = nearestOnEdge(mesh, e, onH);
            onH = onE && nearestOnEdge(other, h, onE);
        }
        if (onH && onE && onH.distanceTo(onE) <= band && [e.vertex, e.twin!.vertex].every((v) => v.position.distanceTo(onE!) > band)) return { onH, onE };
    }
    return null;
}

/** Is there an edge of `mesh` between `u` and `v`? */
const joined = (mesh: HalfEdgeMesh, u: Vertex, v: Vertex): boolean =>
    collectVertexRing(u, mesh.loopWalkBound(), 'laySeamsOverWalls').some((o) => o.vertex === v);

/** The one face with both `u` and `v` on its outline, when a chord between them leaves both parts their surface. */
function faceBetween(mesh: HalfEdgeMesh, u: Vertex, v: Vertex): Face | null {
    const at = (x: Vertex): Set<Face> => new Set(collectVertexRing(x, mesh.loopWalkBound(), 'laySeamsOverWalls').flatMap((o) => (o.face ? [o.face] : [])));
    const ofV = at(v), both = [...at(u)].filter((f) => ofV.has(f));
    return both.length === 1 && KEPT_KINDS.has(both[0].surface.kind) ? both[0] : null;
}

/** A corner of `mesh` on the way of a seam, or an edge to be split there. */
interface Stop { along: number; onH: Vector3; at: Vertex | null; edge: HalfEdge | null; onE: Vector3 }

/**
 * Lay each tolerant edge of `lonely` (seams of `other` without a partner)
 * that crosses edges of `mesh` on the walls between them. Returns how many
 * were laid.
 * @internal
 */
export function laySeamsOverWalls(mesh: HalfEdgeMesh, other: HalfEdgeMesh, lonely: readonly HalfEdge[], tol: number): number {
    let n = 0;
    for (const h of lonely) {
        if (!(tubeOf(h) > 0) || !h.twin) continue;
        const from = h.twin.vertex.position, to = h.vertex.position, band = tol + tubeOf(h), length = from.distanceTo(to);
        const nearby = [...mesh.vertices.values()].filter((v) => v.position.distanceTo(from) <= length + band);
        const cornerAt = (p: Vector3): Vertex | null => nearby.reduce<Vertex | null>((b, v) => (v.position.distanceTo(p) <= (b ? b.position.distanceTo(p) : band) ? v : b), null);
        const first = cornerAt(from), last = cornerAt(to);
        if (!first || !last || first === last) continue;
        const stops: Stop[] = [];
        const stop = (onH: Vector3, onE: Vector3, at: Vertex | null, edge: HalfEdge | null) => stops.push({ along: onH.distanceTo(from), onH, onE, at, edge });
        for (const v of nearby) {
            const p = nearestOnEdge(other, h, v.position);
            if (p && v !== first && v !== last && p.distanceTo(v.position) <= band && [from, to].every((q) => v.position.distanceTo(q) > band)) stop(p, v.position, v, null);
        }
        for (const e of mesh.halfEdges.values()) {
            if (!e.twin || e.id > e.twin.id || [e.vertex, e.twin.vertex].some((v) => v === first || v === last || stops.some((s) => s.at === v))) continue;
            if ((nearestOnEdge(mesh, e, from)?.distanceTo(from) ?? Infinity) > length + band) continue;
            const x = crossing(other, h, mesh, e, band);
            if (x) stop(x.onH, x.onE, null, e);
        }
        if (!stops.some((s) => s.edge)) continue;
        stops.sort((x, y) => x.along - y.along);
        const chain = [first, ...stops.map((s) => s.at ?? splitEdgeForImprint(mesh, s.edge!, s.onE)), last];
        let laid = 0;
        for (let i = 1; i < chain.length; i++) {
            if (joined(mesh, chain[i - 1], chain[i])) continue;
            const face = faceBetween(mesh, chain[i - 1], chain[i]);
            if (!face) continue;
            const surface = face.surface, chord = mesh.splitFace(face, chain[i - 1], chain[i]);
            for (const f of [chord.face, chord.twin!.face]) if (f) f.surface = surface;
            laid++;
        }
        // The seam's own corners there; one within the band of an end is that end.
        let rest = h;
        for (const s of stops) {
            if ([from, to].some((q) => q.distanceTo(s.onH) <= band)) continue;
            const v = splitEdgeForImprint(other, rest, s.onH);
            const next = collectVertexRing(v, other.loopWalkBound(), 'laySeamsOverWalls').find((o) => o.vertex.position.distanceTo(to) < o.twin!.vertex.position.distanceTo(to));
            if (!next) break;
            rest = next;
        }
        if (laid > 0) n++;
    }
    return n;
}
