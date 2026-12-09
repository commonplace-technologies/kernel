/**
 * ADR-100 Phase 3 (decision 2026-10-17, Q4) — the topology a re-solve
 * changes, made on the mesh at the gesture's start before any vertex
 * moves: a corner that splits into two joined by a new edge (MEV), and an
 * edge that welds, its two ends one corner (KEV). `BendResolve` decides
 * them; this module makes them. Both keep χ: a split adds a vertex and
 * an edge, a weld takes one of each away, and no face is made or lost.
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { splitCorner } from './PlaneResolve';
import type { BendSplit, BendWeld } from './BendResolve';
import { collectVertexFans } from './RadialRingCore';
import { writeVertexRingFromThreading } from './VertexRing';
import { makeQuadRuledSurface } from './FaceSurface';

/**
 * Make a re-solve's splits and welds on `mesh` (at the gesture's start).
 * A split's new corner is put at its place at once; the corner it came
 * from, and a weld's kept corner, go to theirs with the other vertices.
 * @internal
 */
export function applyBendEdits(
    mesh: HalfEdgeMesh,
    edits: { splits?: readonly BendSplit[]; welds?: readonly BendWeld[] },
): void {
    for (const split of edits.splits ?? []) {
        const v = mesh.vertices.get(split.vertexId);
        const a = mesh.faces.get(split.faceIds[0]);
        const b = mesh.faces.get(split.faceIds[1]);
        if (!v || !a || !b) continue;
        const fans = collectVertexFans(v, mesh.halfEdges.size + 1, 'applyBendEdits');
        if (fans.length !== 1) continue;
        const between = (h: HalfEdge): boolean => (split.goBetween ?? []).some(([x, y]) =>
            (h.face?.id === x && h.twin?.face?.id === y) || (h.face?.id === y && h.twin?.face?.id === x));
        const go = fans[0].filter((h) => split.goEdgeIds.includes(h.id) || between(h));
        const stay = fans[0].filter((h) => !go.includes(h));
        if (go.length === 0 || stay.length === 0) continue;
        const zero = new Vector3();
        const fresh = splitCorner(mesh, v, { stay: { edges: stay, rate: zero }, go: { edges: go, rate: zero }, faces: [a, b] });
        fresh.position.copy(split.position);
        reindexAround(mesh, fresh);
        reindexAround(mesh, v);
    }
    for (const weld of edits.welds ?? []) {
        const keep = mesh.vertices.get(weld.keepId);
        const drop = mesh.vertices.get(weld.dropId);
        if (keep && drop) weldEdge(mesh, keep, drop);
    }
}

/**
 * Contract the edge from `keep` to `drop`: every edge of `drop` now ends
 * at `keep`, the two half-edges of the edge leave their faces' loops, and
 * `drop` is removed. The faces on the edge each lose a corner (a quad
 * that became a triangle is `planar`; a face that became a quad takes
 * ADR-003's ruled descriptor, as a split does). `BendResolve` has checked
 * that the weld is valid (`weldOf`); returns `false`, changing nothing,
 * when the edge is not there.
 * @internal
 */
export function weldEdge(mesh: HalfEdgeMesh, keep: Vertex, drop: Vertex): boolean {
    const bound = mesh.halfEdges.size + 1;
    // The fan of `keep` the edge is in: a corner a fin stands on has more
    // than one (ADR-110 D4), and the weld changes only this one.
    const keepOut = collectVertexFans(keep, bound, 'weldEdge').find((fan) => fan.some((x) => x.vertex === drop)) ?? [];
    const dropOut = collectVertexFans(drop, bound, 'weldEdge')[0] ?? [];
    const h = keepOut.find((x) => x.vertex === drop);
    if (!h) return false;
    const faces = [h.face, h.twin?.face];
    const outgoing = spliceOutEdge(mesh, h, keepOut, dropOut);
    if (!outgoing) return false;
    for (const face of faces) {
        if (!face) continue;
        const loop = mesh.getFaceEdges(face, 'outer');
        face.surface = loop.length === 4 ? makeQuadRuledSurface(loop) : { kind: 'planar' };
    }
    for (const o of outgoing) if (o.face) o.face.isSimpleCache = null;
    for (const o of outgoing) if (o.twin?.face) o.twin.face.isSimpleCache = null;
    reindexAround(mesh, keep);
    return true;
}

/**
 * Take the edge of `h` (from `keep` to `drop`) out of the mesh: every edge
 * of `drop` now ends at `keep`, the edge's two halves leave their faces'
 * loops (each one's predecessor found by walking its loop), `drop` and the
 * two halves are deleted, and the ring at `keep` is written from the
 * threading. `keepOut` / `dropOut`: the outgoing half-edges of the fans at
 * `keep` and `drop` the edge is in. Returns the half-edges now leaving
 * `keep`, or `null`, changing nothing, when the edge is not threaded in
 * loops. The caller sets surfaces, curves and the spatial index.
 * @internal
 */
export function spliceOutEdge(
    mesh: HalfEdgeMesh, h: HalfEdge, keepOut: readonly HalfEdge[], dropOut: readonly HalfEdge[],
): HalfEdge[] | null {
    const t = h.twin;
    if (!t || !h.next || !t.next) return null;
    const keep = t.vertex, drop = h.vertex;
    const bound = mesh.halfEdges.size + 1;
    const preds = [h, t].map((x) => {
        let p = x.next!;
        for (let i = 0; p.next !== x && i < bound; i++) p = p.next!;
        return p.next === x ? p : null;
    });
    if (!preds[0] || !preds[1]) return null;
    for (const o of dropOut) if (o !== t && o.twin) o.twin.vertex = keep;
    [h, t].forEach((x, i) => { preds[i]!.next = x.next; x.next!.prev = preds[i]; });
    const gone = (l: HalfEdge | null) => l === h || l === t;
    for (const face of [h.face, t.face]) {
        if (!face) continue;
        if (gone(face.outerLoop)) face.outerLoop = face.outerLoop!.next;
        if (face.innerLoops.some(gone)) face.innerLoops = face.innerLoops.map((l) => (gone(l) ? l.next! : l));
    }
    const outgoing: HalfEdge[] = [...keepOut.filter((x) => x !== h), ...dropOut.filter((x) => x !== t)];
    if (keep.halfEdge === h || keep.halfEdge === t || !keep.halfEdge) keep.halfEdge = outgoing[0] ?? null;
    for (const x of [h, t]) {
        mesh.spatialIndex.remove(x.id);
        mesh.halfEdges.delete(x.id);
    }
    mesh.spatialIndex.remove(drop.id);
    mesh.vertices.delete(drop.id);
    writeVertexRingFromThreading(outgoing);
    return outgoing;
}

/** Refresh the spatial index at `v`: the vertex, its edges and their faces. */
function reindexAround(mesh: HalfEdgeMesh, v: Vertex): void {
    mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
    const faces = new Set<NonNullable<HalfEdge['face']>>();
    for (const fan of collectVertexFans(v, mesh.halfEdges.size + 1, 'BendEdits.reindex')) {
        for (const o of fan) {
            for (const x of [o, o.twin]) {
                if (!x?.twin) continue;
                const start = x.twin.vertex.position;
                mesh.spatialIndex.update({ id: x.id, position: start, type: 'edge', start, end: x.vertex.position });
                if (x.face) faces.add(x.face);
            }
        }
    }
    for (const face of faces) mesh.reindexFace(face);
}
