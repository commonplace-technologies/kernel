/**
 * ADR-026 §G slice 4 — what a Boolean sweep of a `trimmed-rail` wall
 * carries: the flat decals on it, drawn again on the moved wall
 * (`sweepTrimmedRailFace`).
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { DevelopedArc } from './EdgeCurve';

/**
 * The decals on `face` a sweep can carry: each a disc lying on the face
 * (a `host-patch` at offset 0) bounded by one developed circle, holding
 * nothing. The sweep re-derives the wall without them and draws each
 * again at its center moved to the offset surface, with its radius on
 * the surface kept, as the direct op does. `null` when the face hosts
 * anything else (a window, a raised decal, a decal on a decal).
 *
 * @internal
 */
export function sweepableDecals(mesh: HalfEdgeMesh, face: Face): Array<{ disc: Face; rim: HalfEdge; circle: DevelopedArc }> | null {
    const out: Array<{ disc: Face; rim: HalfEdge; circle: DevelopedArc }> = [];
    for (const f of mesh.faces.values()) {
        if (f.surface.kind !== 'host-patch' || f.surface.hostFaceId !== face.id) continue;
        const rim = f.outerLoop;
        if (f.surface.offset !== 0 || f.innerLoops.length > 0 || !rim || rim.next !== rim || rim.twin?.face !== face) return null;
        const c = rim.curve;
        if (c.type !== 'surface-trim' || c.uvCurve.type !== 'developed-arc' || (c.offset ?? 0) !== 0) return null;
        out.push({ disc: f, rim, circle: c.uvCurve });
    }
    for (const h of mesh.halfEdges.values()) {
        if (h.curve.type !== 'surface-trim' || h.curve.hostFaceId !== face.id) continue;
        if (!out.some((d) => d.rim === h || d.rim.twin === h)) return null;
    }
    return out;
}
