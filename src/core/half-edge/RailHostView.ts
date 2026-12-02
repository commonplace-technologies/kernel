/**
 * ADR-026 §G slice 3 — a `trimmed-rail` face as a rail HOST.
 *
 * Everything that hosts something on a curved wall — a `surface-trim`
 * edge, a `host-patch` face, the development a decal is a circle in —
 * reads the wall's surface off two rail half-edges of a `ruled` /
 * `developable-bezier` face. A `trimmed-rail` face carries the same kind
 * of surface, but by value: it has no rail edges of its own.
 *
 * {@link railHostOf} gives such a face a **rail view**: a detached
 * `ruled` face over the whole `[0, 1]²` domain, whose two rail half-edges
 * carry the by-value curves and whose loop is `rail A, ruling, rail B,
 * ruling`. It has the face's id (so a trim's `hostFaceId` and a patch's
 * `hostFaceId` name the real face) and no holes. The real face is then,
 * in effect, a patch on that virtual host — bounded by its own outer
 * loop — which is exactly how the hosting code already treats a pane.
 *
 * The view is not in any mesh: none of its half-edges or vertices is
 * registered, and it is never mutated. It is rebuilt when the face's
 * rails change (an Offset, a rigid move).
 *
 * **Self-loop rails.** On a closed band both rails are whole turns, and
 * which way a self-loop half-edge walks its arc is the kernel's own
 * reading of the faces beside it (`selfLoopArcForward`). The view gives
 * each rail a one-edge cap face and orients both arc normals from rail A
 * toward rail B, which makes that reading "rail A forward, rail B
 * backward" — the boundary-walk convention. The result is then CHECKED:
 * the kernel's samplers and its rail-pair inverse must reproduce the
 * by-value surface on the view, or there is no view (`null`) and the
 * face hosts nothing.
 *
 * The builder is lazy (`RailHostViewBuild.ts`, in the developed-arc
 * chunk); this module is the eager seam. Before the chunk loads a
 * `trimmed-rail` face has no view.
 * @internal
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { hasRails } from './FaceSurface';
import { trimmedRailImplOrNull } from './TrimmedRailCore';

/**
 * The face whose rails give `face`'s surface: `face` itself for a rail
 * pair, the rail view for a `trimmed-rail` face, `null` otherwise (or
 * when a view cannot be made to agree with the kernel's rail readers, or
 * its builder has not loaded yet).
 * @internal
 */
export function railHostOf(face: Face | null | undefined): Face | null {
    if (!face) return null;
    if (hasRails(face.surface)) return face;
    if (face.surface.kind !== 'trimmed-rail') return null;
    return trimmedRailImplOrNull()?.railView(face) ?? null;
}

/** Is `face` a rail view (not a face of any mesh)?
 * @internal */
export function isRailView(face: Face): boolean {
    return trimmedRailImplOrNull()?.isRailView(face) ?? false;
}

/**
 * The rail host a patch is measured on, and its offset: a `host-patch`
 * face's host (not itself), or, for a `trimmed-rail` face whose loops
 * carry a trim hosted on the face itself (a decal or window pane copied
 * without its wall, `DuplicateEntities.ts`), its own rail view at offset
 * 0. `null` for any other face, or a host with no rails.
 * @internal
 */
export function patchRailHost(mesh: HalfEdgeMesh, face: Face): { host: Face; offset: number } | null {
    const s = face.surface;
    let host: Face | null = null;
    if (s.kind === 'host-patch') {
        const real = mesh.faces.get(s.hostFaceId);
        host = real && real !== face ? railHostOf(real) : null;
    } else if (s.kind === 'trimmed-rail'
        && mesh.getFaceHalfEdges(face, 'all').some((h) => h.curve.type === 'surface-trim' && h.curve.hostFaceId === face.id)) {
        host = railHostOf(face);
    }
    return host && hasRails(host.surface) ? { host, offset: s.kind === 'host-patch' ? s.offset : 0 } : null;
}
