/**
 * A surface trim outlives its host (tool fuzzer, cause 11).
 *
 * A line drawn on a curved wall is stored as a {@link SurfaceTrim}: a
 * `(u, v)` curve on the wall's rail pair, naming the wall by
 * `hostFaceId` (validator rule 15). `deleteEntities` cascade-deletes
 * what lies on a host it deletes (ADR-026 Phase 3), but an operation that
 * takes a face apart by hand — the eraser, which kills the faces an
 * erased edge bounded and keeps their other edges as wires — left the
 * trims naming a face that is gone.
 *
 * {@link releaseOrphanedSurfaceTrims} puts that right once the operation
 * is done. What lies on a host that is gone, or that no longer exposes a
 * rail pair, is settled as the host's own edges are: a face on it (a
 * window pane or decal, `host-patch`, or an Offset bump's wall ruled on
 * its rims) goes, its edges kept as wires; a trim between two vertices
 * becomes the straight line between them, as the drawn line was before
 * it was carried on the wall; a trim that closes on one vertex (a circle
 * on the wall) has no straight form and goes.
 * @internal
 */
import { LINE_CURVE, isSurfaceTrim, unbindSurfaceTrimHost, type EdgeCurve } from './EdgeCurve';
import { hasRails } from './FaceSurface';
import { setEdgeCurve } from './RadialRingCore';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';

/** @internal */
export interface OrphanedTrimRelease {
    /** Trims between two vertices now carried as straight lines. */
    lines: number;
    /** Closed trims (one vertex) deleted. */
    loopsRemoved: number;
    /** Faces lying on a lost host deleted (their edges kept as wires). */
    facesRemoved: number;
}

/**
 * Whether `hostFaceId` no longer names a face a trim can lie on: no such
 * face, or one with no rail pair. A `trimmed-rail` face hosts through its
 * rail view, which is read lazily, so it counts as a host whether or not
 * the view has loaded.
 */
function hostLost(mesh: HalfEdgeMesh, hostFaceId: string): boolean {
    const host = mesh.faces.get(hostFaceId);
    if (!host) return true;
    return !hasRails(host.surface) && host.surface.kind !== 'trimmed-rail';
}

function lostTrim(mesh: HalfEdgeMesh, c: EdgeCurve): boolean {
    return isSurfaceTrim(c) && hostLost(mesh, c.hostFaceId);
}

/** A face whose surface is defined on a lost host. */
function liesOnLostHost(mesh: HalfEdgeMesh, f: Face): boolean {
    const s = f.surface;
    if (s.kind === 'host-patch') return hostLost(mesh, s.hostFaceId);
    if (hasRails(s)) return lostTrim(mesh, s.railA.curve) || lostTrim(mesh, s.railB.curve);
    return false;
}

/**
 * Settle every surface trim whose host is gone or has no rail pair, and
 * every face lying on such a host (see the module comment). A no-op on a
 * mesh with none. O(H + F).
 * @internal
 */
export function releaseOrphanedSurfaceTrims(mesh: HalfEdgeMesh): OrphanedTrimRelease {
    const out: OrphanedTrimRelease = { lines: 0, loopsRemoved: 0, facesRemoved: 0 };
    let any = false;
    for (const h of mesh.halfEdges.values()) {
        if (lostTrim(mesh, h.curve)) { any = true; break; }
    }
    if (!any) {
        for (const f of mesh.faces.values()) {
            if (f.surface.kind === 'host-patch' && hostLost(mesh, f.surface.hostFaceId)) { any = true; break; }
        }
    }
    if (!any) return out;

    // Faces on a lost host go first, so their boundary trims are wires
    // (or bound only faces that stay) when they are settled below.
    const deadFaces = new Set<string>();
    for (const f of mesh.faces.values()) {
        if (liesOnLostHost(mesh, f)) deadFaces.add(f.id);
    }
    if (deadFaces.size > 0) {
        mesh.deleteEntities(deadFaces);
        out.facesRemoved = deadFaces.size;
    }

    const loops = new Set<string>();
    const ends = new Set<HalfEdge['vertex']>();
    for (const h of mesh.halfEdges.values()) {
        const c = h.curve;
        if (!isSurfaceTrim(c) || !hostLost(mesh, c.hostFaceId) || !h.twin) continue;
        if (h.twin.vertex === h.vertex) {
            if (!loops.has(h.id)) {
                loops.add(h.id);
                loops.add(h.twin.id);
                ends.add(h.vertex);
                out.loopsRemoved++;
            }
            continue;
        }
        unbindSurfaceTrimHost(c);
        setEdgeCurve(h, LINE_CURVE);
        out.lines++;
    }
    if (loops.size > 0) {
        mesh.deleteEntities(loops);
        for (const v of ends) {
            if (mesh.vertices.get(v.id) === v && !v.halfEdge) {
                mesh.spatialIndex.remove(v.id);
                mesh.vertices.delete(v.id);
            }
        }
    }
    return out;
}
