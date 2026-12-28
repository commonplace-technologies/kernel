/**
 * ADR-026 §G slice 4 — what a Boolean sweep of a `trimmed-rail` wall
 * carries: the flat decals and the windows on it, drawn again on the moved
 * wall (`sweepTrimmedRailFace`).
 * @internal
 */
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import type { DevelopedArc } from './EdgeCurve';
import { collectVertexRing } from './VertexRingWalk';

/**
 * What a sweep of `face` carries: each decal (a disc lying on the face, a
 * `host-patch` at offset 0, bounded by one developed circle, holding
 * nothing) and each window (a pane lying on the face, bounded by `uv-line`
 * trims and rulings of the face, its corners meeting nothing else). The
 * sweep re-derives the wall without them and draws each again on the
 * offset surface at the same `(u, v)`: a decal at its center with its
 * radius on the surface kept, as the direct op does, a window through its
 * corners; a decal on a decal is drawn on its disc's copy. `null` when
 * the face hosts anything else (a raised decal, a pane touching the
 * outline).
 *
 * @internal
 */
export function sweepableHosted(mesh: HalfEdgeMesh, face: Face): {
    decals: Array<{ disc: Face; rim: HalfEdge; circle: DevelopedArc; on: Face }>;
    windows: Array<{ pane: Face; corners: Vertex[] }>;
} | null {
    const decals: Array<{ disc: Face; rim: HalfEdge; circle: DevelopedArc; on: Face }> = [];
    const windows: Array<{ pane: Face; corners: Vertex[] }> = [];
    const sides = new Set<HalfEdge>();
    for (const f of mesh.faces.values()) {
        if (f.surface.kind !== 'host-patch' || f.surface.hostFaceId !== face.id) continue;
        const rim = f.outerLoop;
        if (f.surface.offset !== 0 || !rim) return null;
        if (rim.next === rim) {
            const c = rim.curve;
            const on = rim.twin?.face;
            if (!on || c.type !== 'surface-trim' || c.uvCurve.type !== 'developed-arc' || (c.offset ?? 0) !== 0) return null;
            // On the wall, or on another decal on it (a decal on a decal).
            if (on !== face && (on.surface.kind !== 'host-patch' || on.surface.hostFaceId !== face.id || on.outerLoop?.next !== on.outerLoop)) return null;
            decals.push({ disc: f, rim, circle: c.uvCurve, on });
            sides.add(rim);
            continue;
        }
        const loop = mesh.getFaceEdges(f, 'outer');
        if (loop.length < 3 || f.innerLoops.length > 0) return null;
        for (const h of loop) {
            const c = h.curve;
            if (h.twin?.face !== face) return null;
            if (c.type !== 'line' && !(c.type === 'surface-trim' && c.uvCurve.type === 'uv-line' && c.hostFaceId === face.id && (c.offset ?? 0) === 0)) return null;
            let ring: HalfEdge[];
            try { ring = collectVertexRing(h.vertex, mesh.loopWalkBound(), 'sweepableHosted'); } catch { return null; }
            if (ring.length !== 2) return null;
            sides.add(h);
        }
        windows.push({ pane: f, corners: loop.map((h) => h.vertex) });
    }
    for (const h of mesh.halfEdges.values()) {
        if (h.curve.type !== 'surface-trim' || h.curve.hostFaceId !== face.id) continue;
        // (Between two pieces of the wall's surface: the sweep steps there.)
        if (h.face?.surface.kind === 'trimmed-rail' && h.twin?.face?.surface.kind === 'trimmed-rail') continue;
        if (!sides.has(h) && !(h.twin && sides.has(h.twin))) return null;
    }
    // Only decals in a disc's holes; the wall's own decals drawn first.
    for (const d of decals) for (const h of d.disc.innerLoops) if (!decals.some((e) => e.rim === h.twin)) return null;
    const depth = (d: { on: Face }): number => (d.on === face ? 0 : 1 + depth(decals.find((e) => e.disc === d.on)!));
    decals.sort((a, b) => depth(a) - depth(b));
    return { decals, windows };
}

/**
 * A copy of `mesh` with each patch in `patches` (a decal's disc, a
 * window's pane) gone: its outline, its corners, and the hole it left in
 * its host.
 * @internal
 */
export function withoutPatches(mesh: HalfEdgeMesh, patches: readonly Face[]): HalfEdgeMesh {
    type Rec = { id: string };
    const json = mesh.toJSON() as { vertices: Rec[]; halfEdges: Rec[]; faces: Array<Rec & { innerLoops: string[] }> };
    const faces = new Set(patches.map((f) => f.id));
    const loops = patches.map((f) => mesh.getFaceEdges(f, 'outer'));
    const edges = new Set(loops.flat().flatMap((h) => [h.id, h.twin!.id]));
    const vertices = new Set(loops.flat().map((h) => h.vertex.id));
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
 * swept with its decals and windows? Only when each is one the sweep
 * carries, and none is what stops the direct op short of `distance`: the
 * wall without them would still not take it there. A decal or window that
 * would reach the outline stops the push, as it does below the sweep.
 * @internal
 */
export function decalsLetSweep(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    limits: (mesh: HalfEdgeMesh, face: Face) => { ownFront: number; ownBack: number },
): boolean {
    const hosted = sweepableHosted(mesh, face);
    if (!hosted) return false;
    const patches = [...hosted.decals.map((d) => d.disc), ...hosted.windows.map((w) => w.pane)];
    if (patches.length === 0) return true;
    const bare = withoutPatches(mesh, patches);
    const free = limits(bare, bare.faces.get(face.id)!);
    return Math.abs(distance) >= (distance > 0 ? free.ownFront : free.ownBack);
}

