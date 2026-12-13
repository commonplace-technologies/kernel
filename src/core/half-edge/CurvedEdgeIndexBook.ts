/**
 * What the mesh keeps to bring its spatial index up to date with curved
 * edges whose SHAPE changed while nothing re-indexed them
 * (`HalfEdgeMesh.syncCurvedEdgeIndex`): the shape each curved half-edge
 * had when it was indexed, and which half-edges to look at next time.
 *
 * A curve record is never written in place (`EdgeCurveCopy.ts`), so a
 * curved edge's shape changes only with what the change journal sees
 * (ADR-120): its curve assigned, or an end moved. The exceptions are the
 * edges whose shape reads more than their own record and their ends (a
 * trim lies on its host's surface, which the journal does not cover yet)
 * and those that could not be read when indexed (an evaluator still
 * loading): those are looked at every time.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { isArc } from './EdgeCurve';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { JournaledHalfEdge, JournaledVertex, JournalMap, type JournalReader } from './KernelJournal';
import { collectVertexRing } from './VertexRingWalk';

/**
 * The shape of a curved half-edge as a short string: its kind, its two
 * ends and three points along it (and an arc's center, which has a cell
 * of its own). Two readings agree exactly when nothing that decides where
 * the edge runs has changed: its vertices, its curve's numbers, or, for a
 * trim, the wall it lies on. A trim that cannot be evaluated yet (its host
 * gone, its evaluator not loaded) reads `unresolved`, so it is re-indexed
 * once it can be.
 */
function curveShapeFingerprint(he: HalfEdge): string {
    const twin = he.twin as HalfEdge;
    const parts: Vector3[] = [twin.vertex.position, he.vertex.position];
    let resolved = true;
    try {
        parts.push(...sampleHalfEdgeAtParameters(he, [0.25, 0.5, 0.75]));
        if (isArc(he.curve)) parts.push(he.curve.center);
    } catch {
        resolved = false;
    }
    let out = resolved ? he.curve.type : `${he.curve.type}:unresolved`;
    for (const p of parts) out += `|${p.x},${p.y},${p.z}`;
    return out;
}

/** @internal */
export class CurvedEdgeIndexBook {
    /** The shape of each curved half-edge as last indexed. Not serialized:
     * the index is rebuilt, and this with it, on load. */
    private readonly shapes = new Map<string, string>();
    /** The indexed half-edges looked at whatever the journal says. */
    private readonly hosted = new Set<string>();
    /** The change journal as the last sync read it (opened on its first). */
    private reader: JournalReader | null = null;

    /** Note the shape `he` (curved, with a twin) is being indexed along. */
    noteIndexed(he: HalfEdge): void {
        const fingerprint = curveShapeFingerprint(he);
        this.shapes.set(he.id, fingerprint);
        if (he.curve.type === 'surface-trim' || he.paramTrim !== undefined || fingerprint.includes(':unresolved')) {
            this.hosted.add(he.id);
        } else {
            this.hosted.delete(he.id);
        }
    }

    /** `id` is indexed as a chord (straight, or gone). */
    noteStraight(id: string): void {
        this.shapes.delete(id);
        this.hosted.delete(id);
    }

    /** Whether `he`'s shape differs from the one it was indexed along. */
    changed(he: HalfEdge): boolean {
        const was = this.shapes.get(he.id);
        if (he.curve.type === 'line') return was !== undefined; // a curve demoted to a line
        return was !== curveShapeFingerprint(he);
    }

    /**
     * The half-edges to look at: with the journal on, those it saw written
     * (an edge assigned a curve, the edges at a moved vertex) and the
     * hosted ones; otherwise, on the first call, or when a ring cannot be
     * walked, every half-edge (`whole`). Forgets what the journal says is gone.
     */
    candidates(mesh: HalfEdgeMesh): { edges: Iterable<HalfEdge>; whole: boolean } {
        const all = { edges: mesh.halfEdges.values(), whole: true };
        if (!(mesh.halfEdges instanceof JournalMap)) return all;
        const read = (this.reader ??= mesh.journal.listen()).read();
        if (read.untracked) return all;
        const some = new Set<HalfEdge>();
        for (const id of this.hosted) {
            const he = mesh.halfEdges.get(id);
            if (he) some.add(he);
            else this.hosted.delete(id);
        }
        for (const e of read.entities) {
            if (e instanceof JournaledHalfEdge) {
                if (mesh.halfEdges.get(e.id) === e) some.add(e);
                else this.noteStraight(e.id);
            } else if (e instanceof JournaledVertex && mesh.vertices.get(e.id) === e && !this.addRing(mesh, e, some)) {
                return all;
            }
        }
        return { edges: some, whole: false };
    }

    /** Forget every half-edge no longer in `mesh` (after a whole sync). */
    forgetGone(mesh: HalfEdgeMesh): void {
        for (const id of this.shapes.keys()) if (!mesh.halfEdges.has(id)) this.noteStraight(id);
    }

    /**
     * Add the curved (or once curved) half-edges at `v`, both halves of
     * each edge in its ring, to `out`: an end of each moved with `v`.
     * `false` when the ring cannot be walked.
     */
    private addRing(mesh: HalfEdgeMesh, v: Vertex, out: Set<HalfEdge>): boolean {
        if (!v.halfEdge) return true;
        let ring: HalfEdge[];
        try {
            ring = collectVertexRing(v, mesh.loopWalkBound(), 'syncCurvedEdgeIndex');
        } catch {
            return false;
        }
        for (const h of ring) {
            for (const x of [h, h.twin]) if (x && (x.curve.type !== 'line' || this.shapes.has(x.id))) out.add(x);
        }
        return true;
    }
}
