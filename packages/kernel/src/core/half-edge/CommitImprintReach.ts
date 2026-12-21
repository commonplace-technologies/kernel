/**
 * The commit imprint's read of the half-edges and faces at a set of
 * vertices (`CommitImprint.resolve`), off the vertex rings and the index
 * (`LocalReach.halfEdgesAt`) instead of a walk of the whole mesh.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { loopEdges } from './FaceOutlineMeasure';
import { CHECK_LOCAL_READS, halfEdgesAt, inMeshOrder } from './LocalReach';
import { meshWires } from './WireSet';

/**
 * The half-edges at `ids` (every use of every edge out of or into each)
 * and the faces they bound, each in the mesh's order: a superset of what
 * a walk of the whole mesh testing the ends against `ids` would find, for
 * {@link resolve}. `null` when the rings or the order cannot say. Under
 * vitest each is checked against that walk.
 * @internal
 */
export function atVertices(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): { halfEdges: HalfEdge[]; faces: Face[] } | null {
    const vs: Vertex[] = [];
    for (const id of ids) { const v = mesh.vertices.get(id); if (v) vs.push(v); }
    const halfEdges = halfEdgesAt(mesh, vs);
    if (!halfEdges) return null;
    const fs = new Set<Face>();
    for (const h of halfEdges) if (h.face && mesh.faces.get(h.face.id) === h.face) fs.add(h.face);
    const faces = inMeshOrder(fs);
    if (!faces) return null;
    if (CHECK_LOCAL_READS) {
        const local = new Set(halfEdges);
        for (const h of mesh.halfEdges.values()) {
            if ((ids.has(h.vertex.id) || (h.twin && ids.has(h.twin.vertex.id))) && !local.has(h)) {
                throw new Error(`CommitImprint: half-edge ${h.id} at a subject vertex is not on its ring`);
            }
        }
        for (const f of mesh.faces.values()) {
            if (!fs.has(f) && loopEdges(mesh, f).some((h) => ids.has(h.vertex.id))) {
                throw new Error(`CommitImprint: face ${f.id} at a subject vertex is not beside its ring`);
            }
        }
    }
    return { halfEdges, faces };
}

/**
 * The half-edges the imprint's pass over other wires reads
 * (`CommitImprint.findPairs`): one half of each wire, in the mesh's order,
 * off the journal-kept set (`WireSet.ts`); every half-edge when that
 * cannot say. Under vitest checked against the walk.
 * @internal
 */
export function otherWires(mesh: HalfEdgeMesh): Iterable<HalfEdge> {
    const wires = meshWires(mesh);
    if (!wires) return mesh.halfEdges.values();
    if (CHECK_LOCAL_READS) {
        const walked: HalfEdge[] = [];
        const seen = new Set<HalfEdge>();
        for (const h of mesh.halfEdges.values()) {
            if (!h.twin || seen.has(h) || h.face || h.twin.face) continue;
            seen.add(h.twin);
            walked.push(h);
        }
        if (walked.length !== wires.length || walked.some((h, i) => h !== wires[i])) {
            throw new Error(`otherWires: the kept set gives ${wires.length} wires, a walk ${walked.length}`);
        }
    }
    return wires;
}
