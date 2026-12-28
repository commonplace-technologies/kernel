/**
 * ADR-026 §G slice 4 — what a Boolean sweep of a `trimmed-rail` wall
 * carries: the flat decals on it, drawn again on the moved wall
 * (`sweepTrimmedRailFace`).
 * @internal
 */
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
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

/**
 * A copy of `mesh` with each decal disc in `discs` gone: its rim, its one
 * vertex, and the hole it left in its host.
 * @internal
 */
export function withoutDecals(mesh: HalfEdgeMesh, discs: readonly Face[]): HalfEdgeMesh {
    type Rec = { id: string };
    const json = mesh.toJSON() as { vertices: Rec[]; halfEdges: Rec[]; faces: Array<Rec & { innerLoops: string[] }> };
    const faces = new Set(discs.map((f) => f.id));
    const edges = new Set(discs.flatMap((f) => [f.outerLoop!.id, f.outerLoop!.twin!.id]));
    const vertices = new Set(discs.map((f) => f.outerLoop!.vertex.id));
    const out = new HalfEdgeMesh();
    out.fromJSON({
        ...json,
        vertices: json.vertices.filter((v) => !vertices.has(v.id)),
        halfEdges: json.halfEdges.filter((h) => !edges.has(h.id)),
        faces: json.faces.filter((f) => !faces.has(f.id)).map((f) => ({ ...f, innerLoops: f.innerLoops.filter((id) => !edges.has(id)) })),
    });
    return out;
}

/**
 * May a push of `face` by `distance`, past what the direct op takes, be
 * swept with its decals? Only when every decal is one the sweep carries,
 * and a decal is not what stops the direct op short of `distance`: the
 * wall without its decals would still not take it there. A decal that
 * would reach the outline stops the push, as it does below the sweep.
 * @internal
 */
export function decalsLetSweep(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    limits: (mesh: HalfEdgeMesh, face: Face) => { ownFront: number; ownBack: number },
): boolean {
    const decals = sweepableDecals(mesh, face);
    if (!decals) return false;
    if (decals.length === 0) return true;
    const bare = withoutDecals(mesh, decals.map((d) => d.disc));
    const free = limits(bare, bare.faces.get(face.id)!);
    return Math.abs(distance) >= (distance > 0 ? free.ownFront : free.ownBack);
}

