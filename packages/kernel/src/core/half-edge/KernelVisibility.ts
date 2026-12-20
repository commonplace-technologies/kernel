/**
 * Hide and Show: the kernel's half of the one visibility gate (ADR-128 D3).
 *
 * Hidden means not drawn, not picked, not snapped to and not reached by
 * bulk verbs (Select all, a marquee). It never changes the model: no
 * kernel operation reads it, a hidden face still bounds its solid, a
 * hidden void still cuts and Booleans read everything.
 *
 * Every draw, pick and snap path asks the predicates here (or, for a
 * Context placement, host code), never the flags
 * directly, so there is one rule. Today the only source is the per-entity
 * flag Hide selection writes (`hidden` on a face, on both halves of an
 * edge and on a plotted point). ADR-128 slice 2 adds tags through
 * {@link VisibilityContext.hides}: an entity is hidden when its own flag
 * or that hook says so.
 *
 * - A **face** is hidden by its own flag.
 * - An **edge** is hidden by its own flag, or when every face it bounds is
 *   hidden and it bounds at least one (hiding a box's faces hides its
 *   edges; an edge shared with a visible face stays drawn). A wire shows
 *   by its own flag only.
 * - A **vertex** is hidden when it is a hidden plotted point, or when it
 *   has edges and every one of them is hidden.
 *
 * A published seam module:
 * code outside the kernel asks by id ({@link meshVisibility},
 * {@link entityHiddenIn}); the entity predicates are for the kernel and
 * the verbs.
 * @internal
 */
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { edgeOf, halfEdgesOfEdge } from './RadialRingCore';
import { mayHide } from './MayHide';

// Out of this module so a load can mark its mesh without importing it
// (plan 132 W1: no runtime import cycles).
export { markMayHide } from './MayHide';

/**
 * What the predicates read beyond the entity itself: today nothing.
 * ADR-128 slice 2 sets `hides` from the document's tag table (an entity
 * whose tags hide it), so every predicate here answers for tags too.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface VisibilityContext {
    /** Whether something other than its own flag hides this face, edge half or point, named by its id, with the tags it carries. */
    readonly hides?: (entity: {
        /** The face's, half-edge's or vertex's id. */
        readonly id: string;
        /** The tags it carries; absent when it has none. */
        readonly tags?: readonly string[];
    }) => boolean;
}

/**
 * The context with no tag table: only the per-entity flags hide.
 * @internal
 */
export const NO_VISIBILITY_CONTEXT: VisibilityContext = Object.freeze({});

/**
 * Whether `face` is hidden.
 * @internal
 */
export function isFaceHidden(face: Face, vis: VisibilityContext = NO_VISIBILITY_CONTEXT): boolean {
    return face.hidden === true || (vis.hides?.(face) ?? false);
}

/** Whether one half of an edge is hidden by itself (its flag, or the context). */
function halfHidden(h: HalfEdge, vis: VisibilityContext): boolean {
    return h.hidden === true || (vis.hides?.(h) ?? false);
}

/** Whether the edge of `h` is hidden by itself, on any half. */
function edgeFlagged(h: HalfEdge, vis: VisibilityContext): boolean {
    if (halfHidden(h, vis) || (h.twin !== null && halfHidden(h.twin, vis))) return true;
    if (!h.radialNext && !h.twin?.radialNext) return false;
    for (const m of halfEdgesOfEdge(h)) if (halfHidden(m, vis)) return true;
    return false;
}

/**
 * Whether the edge of `h` (either half, any use) is hidden: by itself, or
 * because every face it bounds is hidden and it bounds one at least.
 * @internal
 */
export function isEdgeHidden(h: HalfEdge, vis: VisibilityContext = NO_VISIBILITY_CONTEXT): boolean {
    if (edgeFlagged(h, vis)) return true;
    const halves = h.radialNext || h.twin?.radialNext ? halfEdgesOfEdge(h) : h.twin ? [h, h.twin] : [h];
    let faces = 0;
    for (const m of halves) {
        if (!m.face) continue;
        faces++;
        if (!isFaceHidden(m.face, vis)) return false;
    }
    return faces > 0;
}

/**
 * Whether `v` is hidden: a hidden plotted point, or a vertex with edges
 * every one of which is hidden.
 * @internal
 */
export function isVertexHidden(v: Vertex, vis: VisibilityContext = NO_VISIBILITY_CONTEXT, bound = 1 << 16): boolean {
    if (v.isPoint && (v.hidden === true || (vis.hides?.(v) ?? false))) return true;
    const start = v.halfEdge;
    if (!start) return false;
    let h: HalfEdge | null = start;
    for (let k = 0; h && k < bound; k++) {
        if (!isEdgeHidden(h, vis)) return false;
        h = h.rotationNext;
        if (h === start) return true;
    }
    // A ring that does not close: read as shown (never hide on a guess).
    return false;
}

/**
 * The hidden entities of one mesh, worked out once for a frame or a
 * query. `null` from {@link meshVisibility} when nothing is hidden, so the
 * common case pays one lookup.
 * @internal
 */
export interface MeshVisibility {
    /** Hidden face ids. */
    readonly faces: ReadonlySet<string>;
    /** Whether the edge of this half-edge id (any half) is hidden. */
    edgeHidden(id: string): boolean;
    /** Whether this vertex id is hidden. */
    vertexHidden(id: string): boolean;
}

/**
 * The hidden entities of `geometry` (a Context's mesh), or `null` when
 * none is or it is not this kernel's.
 * @internal
 */
export function meshVisibility(geometry: unknown, vis: VisibilityContext = NO_VISIBILITY_CONTEXT): MeshVisibility | null {
    if (!(geometry instanceof HalfEdgeMesh)) return null;
    const mesh = geometry;
    if (!vis.hides && !mayHide.has(mesh)) return null;
    const faces = new Set<string>();
    for (const f of mesh.faces.values()) if (isFaceHidden(f, vis)) faces.add(f.id);
    if (faces.size === 0 && !vis.hides) {
        let flagged = false;
        for (const h of mesh.halfEdges.values()) if (h.hidden) { flagged = true; break; }
        if (!flagged) for (const v of mesh.vertices.values()) if (v.hidden) { flagged = true; break; }
        if (!flagged) {
            mayHide.delete(mesh);
            return null;
        }
    }
    const edges = new Map<HalfEdge, boolean>();
    const verts = new Map<string, boolean>();
    return {
        faces,
        edgeHidden: (id) => {
            const h = mesh.halfEdges.get(id);
            if (!h) return false;
            const key = edgeOf(h);
            let hidden = edges.get(key);
            if (hidden === undefined) edges.set(key, hidden = isEdgeHidden(h, vis));
            return hidden;
        },
        vertexHidden: (id) => {
            let hidden = verts.get(id);
            if (hidden === undefined) {
                const v = mesh.vertices.get(id);
                hidden = v ? isVertexHidden(v, vis) : false;
                verts.set(id, hidden);
            }
            return hidden;
        },
    };
}

/**
 * Whether the face, edge (either half) or vertex `id` of `geometry` is
 * hidden: what a pick or snap of that entity asks. `false` for an id the
 * mesh does not hold (a composed face, another kernel's entity).
 * @internal
 */
export function entityHiddenIn(geometry: unknown, id: string, vis: VisibilityContext = NO_VISIBILITY_CONTEXT): boolean {
    if (!(geometry instanceof HalfEdgeMesh)) return false;
    const face = geometry.faces.get(id);
    if (face) return isFaceHidden(face, vis);
    const h = geometry.halfEdges.get(id);
    if (h) return isEdgeHidden(h, vis);
    const v = geometry.vertices.get(id);
    return v ? isVertexHidden(v, vis) : false;
}

/**
 * The tags of the face, edge (both halves) or plotted point `id` of
 * `geometry`, for the lock gate (ADR-128 D3), or `undefined` when it
 * carries none or the mesh does not hold it.
 * @internal
 */
export function entityTagsIn(geometry: unknown, id: string): readonly string[] | undefined {
    if (!(geometry instanceof HalfEdgeMesh)) return undefined;
    const face = geometry.faces.get(id);
    if (face) return face.tags;
    const h = geometry.halfEdges.get(id);
    if (h) {
        if (!h.twin?.tags) return h.tags;
        if (!h.tags) return h.twin.tags;
        return [...new Set([...h.tags, ...h.twin.tags])];
    }
    const v = geometry.vertices.get(id);
    return v?.isPoint ? v.tags : undefined;
}

/**
 * The selection ids of the faces, edges (one half each) and plotted
 * points of `geometry` whose tags `match` (ADR-128: Select by Tag, the
 * Tags panel's counts). Empty when it is not this kernel's mesh.
 * @internal
 */
export function entityIdsTaggedIn(geometry: unknown, match: (tags: readonly string[]) => boolean): string[] {
    if (!(geometry instanceof HalfEdgeMesh)) return [];
    const out: string[] = [];
    for (const f of geometry.faces.values()) if (f.tags && match(f.tags)) out.push(f.id);
    const seen = new Set<string>();
    for (const h of geometry.halfEdges.values()) {
        if (seen.has(h.id)) continue;
        seen.add(h.id);
        if (h.twin) seen.add(h.twin.id);
        if ((h.tags && match(h.tags)) || (h.twin?.tags && match(h.twin.tags))) out.push(h.id);
    }
    for (const v of geometry.vertices.values()) if (v.isPoint && v.tags && match(v.tags)) out.push(v.id);
    return out;
}

/** Re-exported for the scene's copy and array paths (ADR-128 D4), which sit outside the kernel. */
export { markCarried } from './CreationTags';

const vec3 = (p: { x: number; y: number; z: number }) => `${p.x},${p.y},${p.z}`;

/** The signature of a face, an edge (either half) or a plotted point: what an edit to it changes. */
function signatureOf(mesh: HalfEdgeMesh, id: string): string | undefined {
    const face = mesh.faces.get(id);
    if (face) return mesh.getFaceVertices(face).map((v) => vec3(v.position)).join(';');
    const h = mesh.halfEdges.get(id);
    if (h) return [vec3(h.vertex.position), vec3(h.twin?.vertex.position ?? h.vertex.position)].sort().join(';');
    const v = mesh.vertices.get(id);
    return v?.isPoint ? vec3(v.position) : undefined;
}

/**
 * ADR-128 D3 — the faces, edges (one half each) and plotted points of
 * `geometry` that `lockedBy` names a locking tag for, each with its
 * signature (its corners' or ends' positions) and that tag. Empty when it
 * is not this kernel's mesh.
 * @internal
 */
export function lockedEntitySignatures(
    geometry: unknown,
    lockedBy: (tags: readonly string[] | undefined) => string | null,
): Map<string, { sig: string; tag: string }> {
    const out = new Map<string, { sig: string; tag: string }>();
    if (!(geometry instanceof HalfEdgeMesh)) return out;
    for (const f of geometry.faces.values()) {
        const tag = lockedBy(f.tags);
        if (tag) out.set(f.id, { sig: signatureOf(geometry, f.id)!, tag });
    }
    const seen = new Set<string>();
    for (const h of geometry.halfEdges.values()) {
        if (seen.has(h.id)) continue;
        seen.add(h.id);
        if (h.twin) seen.add(h.twin.id);
        const tag = lockedBy(h.tags) ?? lockedBy(h.twin?.tags);
        if (tag) out.set(h.id, { sig: signatureOf(geometry, h.id)!, tag });
    }
    for (const v of geometry.vertices.values()) {
        const tag = v.isPoint ? lockedBy(v.tags) : null;
        if (tag) out.set(v.id, { sig: signatureOf(geometry, v.id)!, tag });
    }
    return out;
}

/**
 * The signature now of the entity `id` of `geometry` (see
 * {@link lockedEntitySignatures}); undefined when it is gone. An edge
 * counts as itself while either half survives with the same twin.
 * @internal
 */
export function entitySignatureIn(geometry: unknown, id: string): string | undefined {
    return geometry instanceof HalfEdgeMesh ? signatureOf(geometry, id) : undefined;
}
