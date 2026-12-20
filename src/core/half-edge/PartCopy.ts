/**
 * A copy of part of a mesh: the entities named, and nothing else, built
 * from their records alone.
 *
 * Make Context (and the loose cutter a live or baked Subtract wraps as a
 * void) used to take its new mesh as `mesh.clone()` cut down by
 * `deleteEntities` of everything outside the selection's closure: a load
 * of the whole model and a delete of nearly all of it, to keep one shell.
 * On a façade of 10,000 faces that was 1.4 s of a 2 s Boolean on a
 * 70-face panel (scale bench, 2026-11-25).
 *
 * {@link copyPart} writes only the kept records and loads them. It equals
 * the clone-and-delete exactly when deleting the rest would change no kept
 * record, which holds when nothing kept refers to anything that is not
 * kept: no pointer (vertex anchor, twin, next, prev, face, vertex ring,
 * radial ring, loop roots) and no host a delete cascades from (a
 * surface-trim edge's host face, a face's trim host, ADR-026 4c-3a /
 * 4c-7), and no other fan of a kept vertex holds an edge that is not
 * kept. It declines (`null`) otherwise, and when the mesh carries feature
 * records (revolve, loft, sweep, patch fill), whose pruning it does not
 * repeat; the caller then clones and deletes as before. Under vitest every
 * copy is compared with the clone-and-delete and a difference throws.
 *
 * Both carry the carriers of the part alone (`carriersOfPart`).
 *
 * The records are written in the mesh's map order, so the copy iterates
 * as the clone-and-delete would. What differs is only what is not saved
 * state: the copy's spatial index is sized to the part, not to the model.
 * @internal
 */
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { faceToRecord, halfEdgeToRecord, vertexToRecord } from './HalfEdgeMeshIO';
import { isSurfaceTrim } from './EdgeCurve';
import { trimHostOf } from './DeleteBookkeeping';
import { collectVertexFans, isRingCorruption } from './RadialRingCore';
import { jsonEqual } from './RestoreInPlace';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { carriersOfPart } from './CarrierTable';

const CHECK: boolean = KERNEL_SELF_CHECKS;

function hasRecords(mesh: HalfEdgeMesh): boolean {
    const r = mesh.records;
    return r.revolutions.size > 0 || r.loftResamples.size > 0 || r.loftRails.size > 0 || r.sweeps.size > 0 || r.patchFills.size > 0;
}

/** Whether no kept entity refers to one outside `keep`. */
function selfContained(mesh: HalfEdgeMesh, keep: ReadonlySet<string>): boolean {
    const kept = (x: { id: string } | null | undefined): boolean => !x || keep.has(x.id);
    const bound = mesh.loopWalkBound();
    for (const id of keep) {
        const v: Vertex | undefined = mesh.vertices.get(id);
        if (v) {
            if (!kept(v.halfEdge)) return false;
            let fans: HalfEdge[][];
            try {
                fans = collectVertexFans(v, bound, 'copyPart');
            } catch (e) {
                if (isRingCorruption(e)) return false;
                throw e;
            }
            for (const fan of fans) for (const h of fan) if (!keep.has(h.id)) return false;
            continue;
        }
        const h: HalfEdge | undefined = mesh.halfEdges.get(id);
        if (h) {
            if (!kept(h.vertex) || !kept(h.twin) || !kept(h.next) || !kept(h.prev) || !kept(h.face)
                || !kept(h.rotationNext) || !kept(h.radialNext)) return false;
            if (isSurfaceTrim(h.curve) && !keep.has(h.curve.hostFaceId)) return false;
            continue;
        }
        const f: Face | undefined = mesh.faces.get(id);
        if (f) {
            if (!kept(f.outerLoop)) return false;
            for (const r of f.innerLoops) if (!kept(r)) return false;
            const host = trimHostOf(f);
            if (host !== null && !keep.has(host)) return false;
        }
    }
    return true;
}

/** `mesh.clone()` with every entity outside `keep` deleted: the reference {@link copyPart} must equal. */
function cloneAndDelete(mesh: HalfEdgeMesh, keep: ReadonlySet<string>): HalfEdgeMesh {
    const copy = mesh.clone();
    const outside = new Set<string>();
    for (const id of copy.faces.keys()) if (!keep.has(id)) outside.add(id);
    for (const id of copy.halfEdges.keys()) if (!keep.has(id)) outside.add(id);
    for (const id of copy.vertices.keys()) if (!keep.has(id)) outside.add(id);
    if (outside.size > 0) copy.deleteEntities(outside);
    copy.records.carriers = carriersOfPart(mesh.records.carriers, keep);
    return copy;
}

/**
 * A new mesh holding the entities of `mesh` named in `keep`, as
 * `mesh.clone()` with everything else deleted would hold them; `null`
 * when that cannot be built from the kept records alone (see the module
 * note). `mesh` is not changed.
 * @internal
 */
export function copyPart(mesh: HalfEdgeMesh, keep: ReadonlySet<string>): HalfEdgeMesh | null {
    if (hasRecords(mesh) || !selfContained(mesh, keep)) return null;
    const vertices: unknown[] = [];
    const halfEdges: unknown[] = [];
    const faces: unknown[] = [];
    for (const [id, v] of mesh.vertices) if (keep.has(id)) vertices.push(vertexToRecord(v));
    for (const [id, h] of mesh.halfEdges) if (keep.has(id)) halfEdges.push(halfEdgeToRecord(h));
    for (const [id, f] of mesh.faces) if (keep.has(id)) faces.push(faceToRecord(f));
    const copy = new HalfEdgeMesh();
    copy.fromJSON({ vertices, halfEdges, faces });
    copy.records.carriers = carriersOfPart(mesh.records.carriers, keep);
    if (CHECK) {
        const want = cloneAndDelete(mesh, keep).toJSON();
        if (!jsonEqual(copy.toJSON(), want)) throw new Error('copyPart: the copy differs from the clone with the rest deleted');
    }
    return copy;
}

/**
 * {@link copyPart}, or the clone-and-delete when it declines.
 * @internal
 */
export function copyPartOrClone(mesh: HalfEdgeMesh, keep: ReadonlySet<string>): HalfEdgeMesh {
    return copyPart(mesh, keep) ?? cloneAndDelete(mesh, keep);
}
