/**
 * ADR-007 Phase 2 — disjoint-shell splitter.
 *
 * Bug-bash: when a user authors two or more solids that overlap
 * each other (e.g. drawing two cubes that interpenetrate via the Cuboid
 * tool), the host should show the intersection lines where their
 * surfaces meet. The polyhedral composer (`Manifold.union`) inserts
 * those edges automatically — but only if each input is supplied as
 * its own Manifold. A multi-shell `HalfEdgeMesh` passed as a single
 * Manifold throws "Not manifold" the moment shells intersect, because
 * `new Manifold(new Mesh(soup))` requires a closed self-non-
 * intersecting input.
 *
 * The fix in `getComposedAssembly` is to split the host primary mesh
 * (and any `+1` Context's primary mesh) into per-shell components,
 * passing each as a separate positive contributor to
 * `composeAssembly`. Manifold-3d's chained `Manifold.union(a, b)` then
 * does the boolean correctly with intersection edges baked into the
 * output topology.
 *
 * **Free vertices and free edges** (e.g. lines drawn via the line tool) are
 * already filtered out of the manifold conversion by `halfEdgeToMeshGL`. They don't form face-incident shells, so the
 * connected-components walk doesn't see them either.
 */

import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { halfEdgeToMeshGL, meshGLToHalfEdge } from './MeshGLConverter';
import { aabbOverlap, type AABB } from './VolumeClassifier';
import { growBoxByEdge } from './FaceBounds';
import { VertexRingCorruption } from './VertexRing';
import { FaceLoopCorruption } from './DegeneracyErrors';
import { newEntityId } from './EntityId';
import { meshToJSON } from './HalfEdgeMeshIO';
import { withCurveGridsInPlace } from './CurveGridShare';

/**
 * Find disjoint face shells in `mesh`. Returns one face-id set per
 * connected component reachable through `getConnectedComponent`'s
 * face-edge-vertex walk. Empty input returns `[]`; single-shell input
 * returns `[allFaceIds]`.
 *
 * Two faces belong to the same component iff a chain of
 * `face → halfEdge → twin.face` links them. Free vertices and free
 * edges (no face attachment) are not part of any face component and
 * are excluded from every returned set.
 * @internal
 */
export function findDisjointFaceShells(mesh: HalfEdgeMesh): Set<string>[] {
    const visitedFaces = new Set<string>();
    const components: Set<string>[] = [];

    for (const face of mesh.faces.values()) {
        if (visitedFaces.has(face.id)) continue;

        // `getConnectedComponent` returns vertex / edge / face ids
        // reachable from the start. We only care about face ids for
        // shell extraction; the others are along for the ride.
        const reachable = mesh.getConnectedComponent(face.id);
        const componentFaces = new Set<string>();
        for (const id of reachable) {
            if (mesh.faces.has(id)) {
                componentFaces.add(id);
                visitedFaces.add(id);
            }
        }
        if (componentFaces.size > 0) components.push(componentFaces);
    }

    return components;
}

/**
 * {@link findDisjointFaceShells}, or `null` when a vertex ring is corrupt.
 *
 * ADR-109 phase 3 — `getConnectedComponent` reports a ring that does not
 * close by throwing `VertexRingCorruption` instead of returning part of a
 * component. Both callers below run on the composed-assembly path, at
 * paint time, where a throw would take the renderer down, so
 * the corruption is reported through `onWarning` and each caller takes
 * its own conservative answer. A face loop that does not close
 * (`FaceLoopCorruption`) is reported the same way.
 */
function shellsOrReport(mesh: HalfEdgeMesh, site: string): Set<string>[] | null {
    try {
        return findDisjointFaceShells(mesh);
    } catch (e) {
        if (!(e instanceof VertexRingCorruption) && !(e instanceof FaceLoopCorruption)) throw e;
        const msg = `${site}: ${e.message}; the shells are not split.`;
        if (mesh.onWarning) mesh.onWarning(msg);
        else console.warn(msg);
        return null;
    }
}

/**
 * Split `mesh` into one standalone `HalfEdgeMesh` per disjoint face
 * shell. Single-shell input returns `[mesh]` unchanged (zero-allocation
 * fast path); multi-shell input returns N fresh meshes, each containing
 * exactly one shell.
 *
 * Each output mesh is constructed by round-tripping the source through
 * `halfEdgeToMeshGL` (with the per-component face filter) and back
 * through `meshGLToHalfEdge` with coplanar merge. The round-trip
 * normalizes ID schemes and produces a clean ADR-006 `outerLoop` /
 * `innerLoops` representation, which is what the composer expects on
 * input regardless of how the source mesh was authored.
 *
 * Used by the scene graph to feed each shell of the
 * host primary mesh (and each `+1` Context's primary mesh) as a
 * separate positive contributor to the assembly composer.
 * @internal
 */
export function splitDisjointShells(mesh: HalfEdgeMesh): HalfEdgeMesh[] {
    const components = shellsOrReport(mesh, 'splitDisjointShells');
    // A corrupt vertex ring: draw the mesh as it is, unsplit.
    if (components === null || components.length <= 1) return [mesh];

    return components.map((faceIds) => {
        const soup = halfEdgeToMeshGL(mesh, 1, faceIds);
        return meshGLToHalfEdge(soup, { mergeCoplanar: true });
    });
}

/**
 * AABB of the vertices reachable from a face-id set. Used by
 * {@link shellsHaveAnyOverlap} to short-circuit the manifold round-trip
 * when a host's disjoint shells are pairwise AABB-disjoint — they can't
 * intersect, so the composer would just hand back the same geometry
 * with fresh IDs and break selection (see the host's renderer for the rendering-side counterpart).
 *
 * Walks each face's outer-loop half-edges and bounds each EDGE, curve
 * included (`growBoxByEdge`: arc axis extrema, Bezier control hulls), not
 * only its vertices. A cylinder raised from a circle has two vertices,
 * both on its seam, so a vertex box is a vertical segment: two such
 * cylinders pushed into each other reported "no overlap", the composer
 * was skipped, and nothing was joined. A curve with no bound makes the
 * box infinite, the same conservative answer as a walk overrun.
 * Returns `null` for an empty face set.
 * @internal
 */
export function shellAabb(mesh: HalfEdgeMesh, faceIds: ReadonlySet<string>): AABB | null {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    const box = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    let found = false;
    // Bounded walk (see
    // HalfEdgeMesh.warnStepCapExceeded). On overrun the loop's vertex
    // set is unknowable, so the box may be under-sized — and an
    // under-sized box could wrongly report "no overlap" and skip the
    // composer. Bail to the conservative infinite box instead: the
    // shell then overlaps everything, which just re-runs the composer
    // (the pre-optimization behavior).
    const maxSteps = mesh.halfEdges.size + 1;
    for (const fid of faceIds) {
        const face = mesh.faces.get(fid);
        if (!face || !face.outerLoop) continue;
        let h = face.outerLoop;
        const start = h;
        let steps = 0;
        do {
            if (!growBoxByEdge(box, h)) {
                min.set(-Infinity, -Infinity, -Infinity);
                max.set(Infinity, Infinity, Infinity);
                return { min, max };
            }
            found = true;
            if (!h.next) break;
            h = h.next;
            if (++steps > maxSteps) {
                mesh.warnStepCapExceeded(
                    /* internal */ `shellAabb: face ${fid} outer loop`, maxSteps);
                min.set(-Infinity, -Infinity, -Infinity);
                max.set(Infinity, Infinity, Infinity);
                return { min, max };
            }
        } while (h !== start);
    }
    if (!found) return null;
    min.set(box[0], box[1], box[2]);
    max.set(box[3], box[4], box[5]);
    return { min, max };
}

/**
 * Returns true iff at least one pair of disjoint face shells in `mesh`
 * has overlapping AABBs. When false, the shells can't possibly intersect
 * each other, so composing them through `Manifold.union` is wasted work
 * — the resulting topology is the same as the input shells laid side
 * by side, but with fresh face IDs that break upstream consumers
 * (selection, snapping) keyed off the primary mesh's IDs.
 *
 * Single-shell input always returns false. Each shell's AABB is computed
 * once and cached for the pairwise comparison; for the typical multi-
 * shell-positive case (~2–4 shells) this is essentially free.
 *
 * `mesh` must not have been split yet — pass the original primary mesh
 * and the implementation will find the components itself.
 * @internal
 */
export function shellsHaveAnyOverlap(mesh: HalfEdgeMesh): boolean {
    const components = shellsOrReport(mesh, 'shellsHaveAnyOverlap');
    // A corrupt vertex ring: the shells are unknowable, so report overlap
    // (conservative: the composer runs, as it did before the shortcut).
    if (components === null) return true;
    if (components.length < 2) return false;
    const boxes: (AABB | null)[] = components.map((c) => shellAabb(mesh, c));
    for (let i = 0; i < boxes.length; i++) {
        const a = boxes[i];
        if (!a) continue;
        for (let j = i + 1; j < boxes.length; j++) {
            const b = boxes[j];
            if (!b) continue;
            if (aabbOverlap(a, b)) return true;
        }
    }
    return false;
}

/**
 * A mesh split into what is a solid and what is not.
 * @internal
 */
export interface SolidShells {
    /** One face-id set per CLOSED shell: every edge of it has a face on both sides. */
    solids: Set<string>[];
    /**
     * Whether the mesh holds anything that is not part of a closed shell:
     * an open face shell (a drawn rectangle, a lone face) or a wire.
     */
    hasSketch: boolean;
}

/**
 * Find the closed shells of `mesh`, by FACE adjacency.
 *
 * `findDisjointFaceShells` walks vertex connectivity, so a wire or a loose
 * face that shares a corner with a box is the same "component" as the box
 * and makes it read as open. A solid is a property of faces: two faces are
 * in one shell when they share an edge, and the shell is closed when every
 * one of its edges has a face on both sides. A model normally holds solids
 * and sketch geometry together, and only the solids composite
 * (in the host's scene graph).
 *
 * One pass over the half-edges; a face's wires embedded in it (slits,
 * whose two halves both carry that face) are part of its shell.
 * @internal
 */
export function findSolidShells(mesh: HalfEdgeMesh): SolidShells {
    // Union-find over faces, joined across every twin pair.
    const parent = new Map<string, string>();
    for (const id of mesh.faces.keys()) parent.set(id, id);
    const find = (id: string): string => {
        let root = id;
        while (parent.get(root)! !== root) root = parent.get(root)!;
        while (parent.get(id)! !== root) {
            const next = parent.get(id)!;
            parent.set(id, root);
            id = next;
        }
        return root;
    };
    const open = new Set<string>();
    let hasSketch = false;
    for (const h of mesh.halfEdges.values()) {
        const face = h.face && mesh.faces.has(h.face.id) ? h.face.id : null;
        const across = h.twin?.face && mesh.faces.has(h.twin.face.id) ? h.twin.face.id : null;
        if (face === null) {
            // A wire, or the outside of an open shell's boundary.
            hasSketch = true;
            continue;
        }
        if (across === null) continue; // judged below, once the unions are done
        const a = find(face);
        const b = find(across);
        if (a !== b) parent.set(a, b);
    }
    for (const h of mesh.halfEdges.values()) {
        if (!h.face || !mesh.faces.has(h.face.id)) continue;
        if (!(h.twin?.face && mesh.faces.has(h.twin.face.id))) open.add(find(h.face.id));
    }
    const byRoot = new Map<string, Set<string>>();
    for (const id of mesh.faces.keys()) {
        const root = find(id);
        if (open.has(root)) continue;
        let set = byRoot.get(root);
        if (!set) byRoot.set(root, (set = new Set()));
        set.add(id);
    }
    if (open.size > 0) hasSketch = true;
    return { solids: [...byRoot.values()], hasSketch };
}

/**
 * The closed shell of `mesh` that holds `face`, as {@link findSolidShells}
 * gives it (the same face ids, in the mesh's order), or `null` when the
 * face's shell is open. Read from the face outward across twins, not from
 * every half-edge of the model, so it costs the shell's size
 * (https://github.com/commonplace-technologies/kernel/issues/1175). A face loop that does not close falls back to the whole
 * read.
 * @internal
 */
export function closedShellOf(mesh: HalfEdgeMesh, face: Face): Set<string> | null {
    if (!mesh.faces.has(face.id)) return null;
    const seen = new Set<string>([face.id]);
    const todo: Face[] = [face];
    let open = false;
    try {
        while (todo.length > 0) {
            const f = todo.pop()!;
            const loops = [mesh.getFaceHalfEdges(f, 'outer')];
            for (let i = 0; i < f.innerLoops.length; i++) loops.push(mesh.getFaceHalfEdges(f, i));
            for (const loop of loops) {
                for (const h of loop) {
                    const across = h.twin?.face && mesh.faces.has(h.twin.face.id) ? h.twin.face : null;
                    if (!across) { open = true; continue; }
                    if (seen.has(across.id)) continue;
                    seen.add(across.id);
                    todo.push(across);
                }
            }
        }
    } catch {
        return findSolidShells(mesh).solids.find((s) => s.has(face.id)) ?? null;
    }
    if (open) return null;
    // The mesh's order, as the whole read gives it (a walk of the face ids alone).
    const out = new Set<string>();
    for (const id of mesh.faces.keys()) if (seen.has(id)) out.add(id);
    return out;
}

/**
 * Whether any two of `solids` have overlapping bounds. The same test as
 * {@link shellsHaveAnyOverlap}, over closed shells only: a sketch face
 * lying across a box is not a second solid for the composer to join.
 * @internal
 */
export function solidShellsOverlap(mesh: HalfEdgeMesh, solids: readonly Set<string>[]): boolean {
    if (solids.length < 2) return false;
    const boxes = solids.map((faces) => shellAabb(mesh, faces));
    for (let i = 0; i < boxes.length; i++) {
        const a = boxes[i];
        if (!a) continue;
        for (let j = i + 1; j < boxes.length; j++) {
            const b = boxes[j];
            if (b && aabbOverlap(a, b)) return true;
        }
    }
    return false;
}

/** A copy of `mesh`, ids kept, with every entity `drop` names removed. */
function copyWithout(mesh: HalfEdgeMesh, drop: (copy: HalfEdgeMesh) => Set<string>): HalfEdgeMesh {
    const copy = new (mesh.constructor as new () => HalfEdgeMesh)();
    copy.fromJSON(meshToJSON(mesh));
    const ids = drop(copy);
    if (ids.size > 0) copy.deleteEntities(ids);
    return copy;
}

/**
 * The faces of the closed shells of `mesh` (`findSolidShells`), in the
 * mesh's order: the faces {@link solidPartOf} keeps, for a read of the
 * shells that leaves the mesh as it is (a signed volume summed over their
 * corners) instead of copying them.
 * @internal
 */
export function closedShellFaceList(mesh: HalfEdgeMesh): Face[] {
    const ids = new Set<string>();
    for (const shell of findSolidShells(mesh).solids) for (const id of shell) ids.add(id);
    const out: Face[] = [];
    for (const [id, face] of mesh.faces) if (ids.has(id)) out.push(face);
    return out;
}

/**
 * The solids of `mesh` alone: a copy with every open shell, wire and free
 * vertex removed. Ids are KEPT, so the composer's primary → composed maps
 * still name the mesh's own faces, edges and vertices.
 * @internal
 */
export function solidPartOf(mesh: HalfEdgeMesh, solids: readonly Set<string>[]): HalfEdgeMesh {
    const solidFaces = new Set<string>();
    for (const shell of solids) for (const id of shell) solidFaces.add(id);
    return copyWithout(mesh, (copy) => {
        const keepVertices = new Set<string>();
        const drop = new Set<string>();
        for (const h of copy.halfEdges.values()) {
            if (h.face && solidFaces.has(h.face.id)) keepVertices.add(h.vertex.id);
            else drop.add(h.id);
        }
        for (const id of copy.faces.keys()) if (!solidFaces.has(id)) drop.add(id);
        for (const id of copy.vertices.keys()) if (!keepVertices.has(id)) drop.add(id);
        return drop;
    });
}

/**
 * One mesh per closed shell in `solids`, ids KEPT: the per-shell
 * counterpart of {@link solidPartOf}, for two or more shells.
 *
 * {@link splitDisjointShells} round-trips each shell through the soup
 * converter, which mints fresh ids. That is right for a copy no one picks
 * on (a placed child), but not for the active Context's own solids: the
 * composer keys `primaryToComposed` by its inputs' ids, and selection maps
 * a pick on the composite back through it to the editable mesh. With fresh
 * ids nothing mapped back, so two overlapping solids of the model's own
 * geometry, cut by a void, could not be picked, moved or rotated.
 *
 * One serialization of `mesh`, partitioned by shell, so the cost is linear
 * in the mesh, not in the mesh times the shell count. A shell's vertex
 * ring is re-derived from its own face loops (a closed shell's ring is
 * `twin.next`), since a ring stored in `mesh` can run through another
 * shell or a wire at a shared vertex.
 * @internal
 */
export function solidShellsKeepingIds(mesh: HalfEdgeMesh, solids: readonly Set<string>[]): HalfEdgeMesh[] {
    const data = withCurveGridsInPlace(meshToJSON(mesh)); // split by shell: each part's surfaces its own
    const shellOfFace = new Map<string, number>();
    solids.forEach((faces, i) => { for (const id of faces) shellOfFace.set(id, i); });
    type Part = { vertices: unknown[]; halfEdges: Record<string, unknown>[]; faces: unknown[] };
    const parts: Part[] = solids.map(() => ({ vertices: [], halfEdges: [], faces: [] }));
    for (const f of data.faces as Array<{ id: string }>) {
        const i = shellOfFace.get(f.id);
        if (i !== undefined) parts[i].faces.push(f);
    }
    // Vertex → shell → an outgoing half-edge of that shell.
    const outgoing = new Map<string, Map<number, string>>();
    for (const h of data.halfEdges as Array<Record<string, unknown>>) {
        const i = typeof h.face === 'string' ? shellOfFace.get(h.face) : undefined;
        if (i === undefined) continue;
        // A shell is split off alone: its ring entries are re-derived at load,
        // and its edges have one use each (ADR-110: an attached sheet's use
        // stays behind with the rest of the mesh).
        const { rotationNext: _ring, radialNext: _radial, ...rest } = h;
        parts[i].halfEdges.push(rest);
        const origin = mesh.halfEdges.get(h.id as string)?.twin?.vertex.id;
        if (!origin) continue;
        let byShell = outgoing.get(origin);
        if (!byShell) outgoing.set(origin, (byShell = new Map()));
        if (!byShell.has(i)) byShell.set(i, h.id as string);
    }
    for (const v of data.vertices as Array<{ id: string; halfEdge?: string }>) {
        for (const [i, he] of outgoing.get(v.id) ?? []) parts[i].vertices.push({ ...v, halfEdge: he });
    }
    return parts.map((part) => {
        const out = new (mesh.constructor as new () => HalfEdgeMesh)();
        out.fromJSON(part);
        return out;
    });
}

/**
 * Everything in `mesh` that is NOT one of `solids`: its open shells, wires
 * and free vertices, ids kept. `null` when there is nothing.
 * @internal
 */
export function sketchPartOf(mesh: HalfEdgeMesh, solids: readonly Set<string>[]): HalfEdgeMesh | null {
    const solidFaces = new Set<string>();
    for (const shell of solids) for (const id of shell) solidFaces.add(id);
    const sketch = copyWithout(mesh, (copy) => {
        const keepVertices = new Set<string>();
        const drop = new Set<string>();
        for (const h of copy.halfEdges.values()) {
            if (h.face && solidFaces.has(h.face.id)) drop.add(h.id);
            else keepVertices.add(h.vertex.id);
        }
        for (const id of copy.faces.keys()) if (solidFaces.has(id)) drop.add(id);
        // A free vertex (a plotted point) has no half-edge: it is sketch.
        for (const v of copy.vertices.values()) {
            if (v.halfEdge && !keepVertices.has(v.id)) drop.add(v.id);
        }
        return drop;
    });
    return sketch.vertices.size === 0 ? null : sketch;
}

/**
 * One mesh holding `base` and every mesh in `extras`, ids kept where they
 * are free. A part may share ids with another (an operand read back from
 * a copy of the other's file, then moved, cut cluster by cluster and
 * joined again here): each id a part holds that an earlier part already
 * holds is drawn afresh in that part, wherever the part names it, so no
 * entity overwrites another. `renamed`, when given, receives each id
 * drawn afresh (the part's id → its new one).
 * @internal
 */
export function meshUnionOfParts(base: HalfEdgeMesh, extras: readonly HalfEdgeMesh[], renamed?: Map<string, string>): HalfEdgeMesh {
    if (extras.length === 0) return base;
    const data = withCurveGridsInPlace(meshToJSON(base)); // joined with others' records: each surface its own
    const taken = new Set<string>();
    const own = (d: MeshParts) => [...d.vertices, ...d.halfEdges, ...d.faces].map((e) => e.id);
    for (const id of own(data)) taken.add(id);
    for (const extra of extras) {
        const part = rekeyTaken(withCurveGridsInPlace(meshToJSON(extra)), taken, own, renamed);
        for (const id of own(part)) taken.add(id);
        // Element by element: a spread push of a large mesh passes the
        // engine's argument limit.
        for (const v of part.vertices) data.vertices.push(v);
        for (const h of part.halfEdges) data.halfEdges.push(h);
        for (const f of part.faces) data.faces.push(f);
    }
    const out = new (base.constructor as new () => HalfEdgeMesh)();
    out.fromJSON(data);
    return out;
}

/** The entity lists of a mesh's JSON (`meshToJSON`). */
interface MeshParts {
    vertices: { id: string }[];
    halfEdges: { id: string }[];
    faces: { id: string }[];
}

/**
 * `part` (a mesh's JSON, its own copy) with each of its entity ids that is
 * in `taken` drawn afresh, at every place the part names it: an entity's
 * id, a reference to it, a key keyed by it. Unchanged when none is taken.
 */
function rekeyTaken(part: MeshParts, taken: ReadonlySet<string>, own: (d: MeshParts) => string[], renamed?: Map<string, string>): MeshParts {
    const fresh = new Map<string, string>();
    for (const id of own(part)) if (taken.has(id) && !fresh.has(id)) fresh.set(id, newEntityId());
    if (renamed) for (const [from, to] of fresh) renamed.set(from, to);
    if (fresh.size === 0) return part;
    // Copy on change: the JSON may share nested data with the mesh it came from.
    const walk = (v: unknown): unknown => {
        if (typeof v === 'string') return fresh.get(v) ?? v;
        if (v === null || typeof v !== 'object' || ArrayBuffer.isView(v)) return v;
        if (Array.isArray(v)) {
            let out: unknown[] | null = null;
            for (let i = 0; i < v.length; i++) {
                const w = walk(v[i]);
                if (w !== v[i]) (out ??= v.slice())[i] = w;
            }
            return out ?? v;
        }
        const o = v as Record<string, unknown>;
        let out: Record<string, unknown> | null = null;
        for (const k of Object.keys(o)) {
            const w = walk(o[k]);
            const key = fresh.get(k) ?? k;
            if (w === o[k] && key === k) continue;
            out ??= { ...o };
            if (key !== k) delete out[k];
            out[key] = w;
        }
        return out ?? o;
    };
    return walk(part) as MeshParts;
}
