/**
 * What a selection is to Offset (ADR-095 D2/D3, the 2026-09-23 ladder
 * amendment and the 2026-09-26 (c) select-first amendment): the pure
 * resolver from selection ids to an Offset operand, and the predicates it
 * reads. Moved out of host code so the
 * Offset verb (`core/verbs/offsetVerb.ts`) and the selection fits
 * read the same policy without importing the tool.
 * Framework-free: no tool, no store.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { isUnitLengthNormal } from '../half-edge/FaceDetection';
import { sortInMeshOrder } from '../half-edge/LocalReach';
import { planarStraightNormal } from '../half-edge/PlaneResolve';
import { edgeOf, facesAroundEdge } from '../half-edge/RadialRingCore';
import { TOLERANCES } from '../math/KernelTolerances';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';

/**
 * The endpoints of `he`, origin then destination.
 * @internal
 */
export function edgeEndpoints(he: HalfEdge): { a: Vertex; b: Vertex } {
    return { a: he.twin!.vertex, b: he.vertex };
}

/**
 * Can `mesh.offsetFace` honestly frame-inset this face?
 *
 * The inset is computed in ONE plane, so the question is purely
 * geometric: does the face's boundary lie in a single plane? It is
 * deliberately NOT a question about the surface descriptor — per
 * ADR-003 every quad carries a `ruled` descriptor even when its four
 * corners are coplanar, so the descriptor is not a curvature signal.
 *
 * ## Why not `isEffectivelyPlanar`
 *
 * That predicate answers a narrower question — "is this *rail-bearing*
 * face degenerate-planar?" — and opens with `if (!hasRails(...)) return
 * false`. A `planar`-kind face has no rails, so it was refused: a
 * triangle or n-gon sketch face, the most natural thing to inset, could
 * not reach the operand at all, and the (then Shift-driven) frame-inset
 * request silently fell through to `'offset'` and raised a solid
 * instead. Measured against the kernel:
 *
 *     planar triangle / pentagon   isEffectivelyPlanar false   here true
 *     flat sketch quad (ruled)     isEffectivelyPlanar true    here true
 *     cuboid top / side quad       isEffectivelyPlanar true    here true
 *     twisted quad                 isEffectivelyPlanar false   here false
 *
 * So this strictly subsumes the old gate — nothing that used to be
 * insettable stops being so — and it keeps the one refusal that
 * matters: `offsetFace` does NOT guard a twisted quad itself, it insets
 * it into garbage, so this gate is load-bearing rather than advisory.
 *
 * `isFaceOuterLoopPlanar` is also what the kernel's own docstring says
 * the offset tool uses, and what the ADR-040 Phase 1 scenario pins as "the
 * gate the offset tool now uses" — the tool had drifted off it.
 * @internal
 */
export function canFrameInset(mesh: HalfEdgeMesh, face: Face): boolean {
    // `isFaceOuterLoopPlanar` answers true for an outline with no area
    // (no plane to be out of); a frame inset needs the plane.
    return mesh.isFaceOuterLoopPlanar(face, TOLERANCES.facePlanarity)
        && isUnitLengthNormal(mesh.computePathNormal(mesh.getFaceVertices(face, 'outer')).lengthSq());
}

/** One undirected edge, whichever of its half-edge ids was selected (`edgeOf`, ADR-110 phase 2). */
function undirectedEdgeKey(he: HalfEdge): string {
    return edgeOf(he).id;
}

/**
 * Why a selection resolved to no Offset operand: `'empty'` (nothing
 * selected — the tool waits for a selection) or `'not-on-mesh'` (nothing
 * in it is a face, edge or vertex of the active Context's mesh — an
 * instance, another Context's geometry).
 * @internal
 */
export type OffsetDeclineReason = 'empty' | 'not-on-mesh';

/**
 * What the ambient selection resolves to for Offset (ADR-095 D3, the
 * 2026-09-23 ladder amendment and the 2026-09-26 (c) select-first
 * amendment):
 *
 *  - `face` — ONE face (its own edges and corners ride with it);
 *  - `loop` — the closed, planar outer edge loop of one face, and nothing
 *    else: the frame inset;
 *  - `edge` — ONE edge (its endpoints ride with it);
 *  - `vertex` — ONE vertex;
 *  - `face-set` — two or more faces and nothing loose: the wall, or
 *    (`Tab`) the faces moved in place (ADR-101, decision 2026-10-24);
 *  - `edge-chain` — two or more straight edges or arcs forming ONE open
 *    chain in one plane (their host face's, else an arc's, else the
 *    chain's own): the offset curve;
 *  - `group` — several loose edges (not one closed planar loop or chain), or
 *    several loose vertices: every member moves by the same FROM → TO
 *    offset — edges sweep their faces, vertices draw their edges;
 *  - `mixed` — operands of more than one kind (faces with loose edges or
 *    vertices; loose edges with loose vertices): refused, with `offending`
 *    the selection ids to drop to make it one kind. An edge or vertex of a
 *    selected face (or an endpoint of a selected edge) rides with it and
 *    is never loose;
 *  - `none` — nothing of the active mesh is selected.
 *
 * `consumed` names the ids that make up the operand (on a commit they
 * stay selected, hand over to what was made, or leave the selection: see
 * the offset tool).
 * @internal
 */
export type OffsetResolution =
    | { kind: 'face'; face: Face; consumed: string[] }
    | { kind: 'loop'; face: Face; consumed: string[] }
    | { kind: 'edge'; he: HalfEdge; consumed: string[] }
    | { kind: 'vertex'; vertex: Vertex; consumed: string[] }
    | { kind: 'face-set'; faces: Face[]; consumed: string[] }
    | { kind: 'edge-chain'; vertices: Vertex[]; edges: HalfEdge[]; arcs: (ArcCurve | null)[]; normal: Vector3; consumed: string[] }
    | { kind: 'group'; edges: HalfEdge[]; vertices: Vertex[]; consumed: string[] }
    | { kind: 'mixed'; keeps: 'faces' | 'edges'; offending: string[] }
    | { kind: 'none'; reason: OffsetDeclineReason };

/**
 * ADR-095 D2 — the pure Offset resolver: `(mesh, selection) → operands |
 * none` (see {@link OffsetResolution}). Distinct undirected edges only
 * (either half-edge id, or both, names one edge); ids that are not
 * entities of the active mesh (an instance, another Context's geometry)
 * are ignored — a selection of nothing else is `not-on-mesh`. O(selection
 * + the selected faces' loops).
 *
 * Framework-free — no tool instance, no store, no launch profile — so a
 * later single Surface verb (ADR-089) can dispatch over it.
 * @internal
 */
export function resolveOffsetOperands(
    mesh: HalfEdgeMesh,
    selection: ReadonlySet<string>,
): OffsetResolution {
    if (selection.size === 0) return { kind: 'none', reason: 'empty' };

    const faces: Face[] = [];
    const edges = new Map<string, HalfEdge>();
    const vertices: Vertex[] = [];
    const consumed: string[] = [];
    for (const id of selection) {
        const face = mesh.faces.get(id);
        if (face) {
            faces.push(face);
            consumed.push(id);
            continue;
        }
        const he = mesh.halfEdges.get(id);
        if (he) {
            const key = undirectedEdgeKey(he);
            if (!edges.has(key)) edges.set(key, he);
            consumed.push(id);
            continue;
        }
        const vertex = mesh.vertices.get(id);
        if (vertex) {
            vertices.push(vertex);
            consumed.push(id);
        }
        // Anything else is not an operand here.
    }
    if (consumed.length === 0) return { kind: 'none', reason: 'not-on-mesh' };

    // What rides with a selected face: its edges and its corners.
    const faceSet = new Set(faces);
    const riding = new Set<Vertex>();
    for (const face of faces) for (const v of mesh.getFaceVertices(face)) riding.add(v);
    // An edge rides with a selected face on it (any face, ADR-110 phase 2).
    const looseEdges = [...edges.values()].filter((he) =>
        !facesAroundEdge(he).some((f) => faceSet.has(f)));
    for (const he of looseEdges) {
        const { a, b } = edgeEndpoints(he);
        riding.add(a);
        riding.add(b);
    }
    const looseVertices = vertices.filter((v) => !riding.has(v));

    if (faces.length === 1 && looseEdges.length === 0 && looseVertices.length === 0) {
        return { kind: 'face', face: faces[0], consumed };
    }
    if (faces.length === 0 && looseVertices.length === 0) {
        if (looseEdges.length === 1) return { kind: 'edge', he: looseEdges[0], consumed };
        const loop = closedLoopFace(mesh, looseEdges);
        if (loop && canFrameInset(mesh, loop)) return { kind: 'loop', face: loop, consumed };
    }
    if (faces.length === 0 && looseEdges.length === 0 && looseVertices.length === 1) {
        return { kind: 'vertex', vertex: looseVertices[0], consumed };
    }
    if (faces.length > 0 && looseEdges.length === 0 && looseVertices.length === 0) {
        return { kind: 'face-set', faces, consumed };
    }
    if (faces.length === 0 && looseVertices.length === 0 && looseEdges.length >= 2) {
        const chain = openPlanarChain(mesh, looseEdges);
        if (chain) return { kind: 'edge-chain', vertices: chain.vertices, edges: chain.edges, arcs: chain.arcs, normal: chain.normal, consumed };
    }
    if (faces.length === 0 && (looseEdges.length === 0 || looseVertices.length === 0)) {
        return { kind: 'group', edges: looseEdges, vertices: looseVertices, consumed };
    }
    // More than one kind of operand. The offending ids are the ones of
    // the lower kinds: with faces present, every loose edge and vertex;
    // otherwise the loose vertices.
    const looseEdgeKeys = new Set(looseEdges.map(undirectedEdgeKey));
    const looseVertexIds = new Set(looseVertices.map((v) => v.id));
    const offending: string[] = [];
    for (const id of selection) {
        if (looseVertexIds.has(id)) { offending.push(id); continue; }
        if (faces.length === 0) continue;
        const he = mesh.halfEdges.get(id);
        if (he && looseEdgeKeys.has(undirectedEdgeKey(he))) offending.push(id);
    }
    return { kind: 'mixed', keeps: faces.length > 0 ? 'faces' : 'edges', offending };
}

/**
 * `edges` as ONE open chain of straight edges and circular arcs lying in
 * one plane — its corners and its pieces in order, each piece's arc (`null` for a line),
 * and the plane's unit normal — or `null`. The plane is that of a flat
 * face every edge borders, else an arc's (2026-10-04: an arc offsets as a
 * polyline does, concentric), else the chain's own (a chain all in one
 * line has none of its own).
 * @internal
 */
export function openPlanarChain(
    mesh: HalfEdgeMesh,
    edges: readonly HalfEdge[],
): { vertices: Vertex[]; edges: HalfEdge[]; arcs: (ArcCurve | null)[]; normal: Vector3 } | null {
    const at = new Map<Vertex, HalfEdge[]>();
    for (const he of edges) {
        if ((he.curve.type !== 'line' && he.curve.type !== 'arc') || !he.twin) return null;
        const { a, b } = edgeEndpoints(he);
        if (a === b) return null;
        for (const v of [a, b]) {
            const list = at.get(v) ?? [];
            list.push(he);
            if (list.length > 2) return null;
            at.set(v, list);
        }
    }
    const ends = [...at.entries()].filter(([, list]) => list.length === 1).map(([v]) => v);
    if (ends.length !== 2) return null;
    // Walk from the end made first (the mesh's order), so the chain's
    // direction, and with it the side a signed distance offsets to, does
    // not depend on the order the edges were selected in, nor on how the
    // ids were drawn: id strings do not sort in the order they were made
    // (`_z` after `_10`; a loaded document's UUIDs in no order at all).
    const [start] = sortInMeshOrder(mesh.vertices, ends);
    const vertices: Vertex[] = [start];
    const arcs: (ArcCurve | null)[] = [];
    const used = new Set<HalfEdge>();
    let here = start;
    for (;;) {
        const next = at.get(here)!.find((he) => !used.has(he));
        if (!next) break;
        used.add(next);
        const { a, b } = edgeEndpoints(next);
        here = a === here ? b : a;
        vertices.push(here);
        arcs.push(next.curve.type === 'arc' ? (next.curve as ArcCurve) : null);
    }
    if (used.size !== edges.length) return null;

    // A flat face every edge borders gives the plane.
    let hosts: Face[] = [];
    edges.forEach((he, i) => {
        // Every face on the edge, each once (ADR-110 phase 2).
        const mine: Face[] = [];
        for (const f of facesAroundEdge(he)) if (!mine.includes(f)) mine.push(f);
        hosts = i === 0 ? mine : hosts.filter((f) => mine.includes(f));
    });
    for (const face of hosts) {
        const n = planarStraightNormal(mesh, face) ?? null;
        if (n) return { vertices, edges: [...used], arcs, normal: n };
    }
    // Otherwise an arc's plane, else the chain's own, when it has one.
    const origin = vertices[0].position;
    const arc = arcs.find((x) => x !== null);
    let normal: Vector3 | null = arc ? arc.normal.clone().normalize() : null;
    const first = vertices[1].position.clone().sub(origin);
    for (let i = 2; i < vertices.length && !normal; i++) {
        const c = new Vector3().crossVectors(first, vertices[i].position.clone().sub(origin));
        if (c.length() > TOLERANCES.facePlanarity * first.length()) normal = c.normalize();
    }
    if (!normal) return null;
    for (const v of vertices) {
        if (Math.abs(v.position.clone().sub(origin).dot(normal)) > TOLERANCES.facePlanarity) return null;
    }
    // Every arc lies in that plane (the planner checks it again, exactly).
    for (const a of arcs) if (a && 1 - Math.abs(a.normal.dot(normal)) > PARAM_RESOLUTION) return null;
    return { vertices, edges: [...used], arcs, normal };
}

/**
 * The one face whose outer loop is exactly `edges` (distinct undirected
 * edges), or `null`. Candidate faces are those the edges touch, so this
 * is O(selection).
 */
function closedLoopFace(mesh: HalfEdgeMesh, edges: readonly HalfEdge[]): Face | null {
    if (edges.length < 2) return null;
    const keys = new Set(edges.map(undirectedEdgeKey));
    const candidates = new Set<Face>();
    for (const he of edges) {
        for (const f of facesAroundEdge(he)) candidates.add(f); // every face on it (ADR-110 phase 2)
    }
    const matches: Face[] = [];
    for (const face of candidates) {
        const loop = mesh.getFaceEdges(face, 'outer');
        if (loop.length !== keys.size) continue;
        if (loop.every((he) => keys.has(undirectedEdgeKey(he)))) matches.push(face);
    }
    return matches.length === 1 ? matches[0] : null;
}
