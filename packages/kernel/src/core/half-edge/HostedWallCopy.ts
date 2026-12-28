/**
 * A circle or a window drawn on a curved wall, copied or moved along that
 * wall (decision, 2026-10-15).
 *
 * ## What lies on a wall moves in `(u, v)`
 *
 * A decal (a `developed-arc` or `geodesic-circle` self-loop trim and the
 * `host-patch` disc it bounds) and a window (a `host-patch` pane bounded
 * by `uv-line` trims and rulings) lie on their wall by its parameters,
 * not by a position. Copied without the wall, `duplicateEntities` makes
 * each the piece of the wall it covers, the wall's surface carried by
 * value (`DuplicateEntities.ts`), which is not on the wall. Moved, the
 * invariant gate refuses to pull a vertex off the wall.
 *
 * When the transform takes the item's center to a point still on the
 * same wall, the copy (or the moved item) is a new decal or window ON
 * that wall:
 *
 * - its center is the wall point under the moved center (the moved center
 *   projected onto the wall's rail pair, `projectPointToRuledUV`);
 * - a decal keeps its on-surface radius and the angle of its rim vertex;
 *   a window keeps its shape in `(u, v)` (each corner keeps its offset
 *   from the center);
 * - it is built by the authoring paths: `imprintDevelopedCircle` for a
 *   decal, the Line tool's window sequence (`makeFaceEdgeWithCrossings`,
 *   `retagEdgeAsSurfaceTrim`, `tagWindowPanesAsHostPatch`, the seam
 *   check) for a window.
 *
 * A rotation about a cylinder's own axis moves the center along the wall,
 * so it is a move in `u`.
 *
 * "Still on the wall" means the moved center is within the item's own
 * size of the wall: the decal's radius, or the distance from a window's
 * center to the middle of its nearest side. A grip anywhere on the item
 * dragged along a convex wall passes; a copy pulled off into the air does
 * not.
 *
 * ## When it does not apply
 *
 * The item is left to the caller's old behavior, and the outcome carries
 * a sentence saying why, when the moved center leaves the wall, or the
 * imprint refuses the new place (it crosses an edge or another decal, it
 * runs off the face, or a window would cross the wall's seam edge). A
 * window is built and then checked (one new pane, a `host-patch`, one new
 * hole in the wall, `n` new corners and sides); a build that does not
 * check is rolled back.
 *
 * ## Where it lives
 *
 * In the developed-arc chunk (`DEVELOPED_ARC_IMPL.hostedWall`), off the
 * first-paint path: it drives the curved imprint. A caller that finds the
 * chunk not loaded keeps its old behavior.
 */
import { say, sentences } from '../messages/say';
import { Matrix4, Vector3 } from '../math/linear';

import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { DuplicateEntitiesMap } from './DuplicateEntities';
import { isIntrinsicCircleTrim, isSurfaceTrim, type IntrinsicCircleTrim } from './EdgeCurve';
import { hasRails } from './FaceSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { projectPointToRuledUV } from './PointLocation';
import { railHostOf, isRailView } from './RailHostView';
import { DevelopedTrimRejection } from './DevelopedArcCore';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { tagWindowPanesAsHostPatch } from './WindowPaneHostPatch';
import { relocateSeamIfStraddled } from './ClosedBandSeamRelocation';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { drawFilledFromArrangement } from './FaceDetection';
import { coincidesWithEnd, crossingsOnSharedFace } from './CoincidentVertices';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';
import { withLinesOnSurface } from './LinesOnSurface';

/**
 * One decal or window the transform should place on its wall.
 * @internal
 */
export interface HostedWallItem {
    kind: 'decal' | 'window';
    /** The source disc or pane. */
    faceId: string;
    /** The face the trims name (`hostFaceId`): the wall, or a `trimmed-rail` face. */
    hostId: string;
    /** The face the source is a hole in (a window's wall; a decal's wall or patch). */
    meshHostId: string;
    /** The source's center on the wall, in model coordinates. */
    center: Vector3;
    /** Within this distance of the wall the moved center still lies on it. */
    reach: number;
    /** Decal: on-surface radius and the angle of its rim vertex. */
    radius: number;
    startAngle: number;
    /** Window: each corner's `(u, v)` less the center's, in outline order. */
    offsets: Array<[number, number]>;
    /** The source's outline, in order: `halfEdges[i]` ends at `vertices[i]`. */
    vertices: string[];
    halfEdges: string[];
    /** The twin of each of `halfEdges`. */
    twins: string[];
    /** Copy: what `duplicateEntities` made of the source, to be replaced. */
    standIn: { faceId: string | null; halfEdges: string[]; vertices: string[] } | null;
}

/**
 * Every item one transform places.
 * @internal
 */
export interface HostedWallPlan {
    mode: 'copy' | 'move';
    items: HostedWallItem[];
    /** What the copy left out, and why (one sentence each): reported with the placement's notes. */
    unplaced?: Array<{ kind: 'decal' | 'window'; reason: string }>;
}

/**
 * The sentence for a raised circle on a wall that does not unroll, copied
 * without its wall: its lifted surface is no rail pair, and no face kind
 * carries it (by decision), so the copy is its point alone.
 * @internal
 */
export const RAISED_CIRCLE_NOT_COPIED = 'A raised circle on a wall that does not unroll is copied only with its wall.';

/**
 * What {@link placeHostedOnWall} did.
 * @internal
 */
export interface HostedWallOutcome {
    /** How many items were placed on their wall. */
    placed: number;
    /** Why each item left to the old behavior was not placed (one sentence each). */
    notes: Array<{ kind: 'decal' | 'window'; reason: string }>;
    /** Source id (vertex, half-edge, face) → the id of what replaced it. */
    ids: Map<string, string>;
    /** Vertex ids the placement removed (stand-ins, or the moved sources). */
    removedVertices: Set<string>;
    /** Vertex ids of what it built. */
    addedVertices: string[];
}

/**
 * The lazy implementation (`DEVELOPED_ARC_IMPL.hostedWall`).
 * @internal
 */
export interface HostedWallImpl {
    planCopy(mesh: HalfEdgeMesh, sourceVertexIds: ReadonlySet<string>, map: DuplicateEntitiesMap): HostedWallPlan | null;
    planMove(mesh: HalfEdgeMesh, vertexIds: ReadonlySet<string>): HostedWallPlan | null;
    place(mesh: HalfEdgeMesh, plan: HostedWallPlan, matrix: Matrix4): HostedWallOutcome;
}

// ─── The wall ───────────────────────────────────────────────────

/** `S(u, v) = (1 − v)·A(u) + v·B(1 − u)` on a rail host (`u` read modulo 1 on a full-circle wall). */
function surfaceAt(railHost: Face, u: number, v: number): Vector3 {
    if (!hasRails(railHost.surface)) return new Vector3(NaN, NaN, NaN);
    if (isClosedBand(railHost)) u -= Math.floor(u);
    const [a] = sampleHalfEdgeAtParameters(railHost.surface.railA, [u]);
    const [b] = sampleHalfEdgeAtParameters(railHost.surface.railB, [1 - u]);
    return a.multiplyScalar(1 - v).addScaledVector(b, v);
}

/** Both rails close on themselves: `u` wraps (a full-circle wall). */
function isClosedBand(railHost: Face): boolean {
    if (!hasRails(railHost.surface)) return false;
    const { railA, railB } = railHost.surface;
    return railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex;
}

/** The face whose rails a trim on `hostId` is read on (a rail view for a `trimmed-rail` face). */
function railHostById(mesh: HalfEdgeMesh, hostId: string): Face | null {
    const host = mesh.faces.get(hostId);
    const rails = railHostOf(host);
    return rails && hasRails(rails.surface) ? rails : null;
}

/** Every vertex on every loop of `face`. */
function faceVertexIds(mesh: HalfEdgeMesh, face: Face): Set<string> {
    const out = new Set<string>();
    for (const v of mesh.getFaceVertices(face, 'outer')) out.add(v.id);
    for (let i = 0; i < face.innerLoops.length; i++) {
        for (const v of mesh.getFaceVertices(face, i)) out.add(v.id);
    }
    return out;
}

/** Does every half-edge at one of `vertices` belong to `allowed`? */
function onlyTheseEdges(mesh: HalfEdgeMesh, vertices: ReadonlySet<Vertex>, allowed: ReadonlySet<HalfEdge>): boolean {
    for (const h of mesh.halfEdges.values()) {
        if (vertices.has(h.vertex) && !allowed.has(h)) return false;
    }
    return true;
}

// ─── Planning ───────────────────────────────────────────────────

/** A decal disc: a `host-patch` (offset 0) bounded by one intrinsic-circle self-loop. */
function decalOf(face: Face): IntrinsicCircleTrim | null {
    const he = face.outerLoop;
    if (!he || he.next !== he || he.twin?.vertex !== he.vertex) return null;
    const s = face.surface;
    if (s.kind !== 'host-patch' || s.offset !== 0) return null;
    const c = he.curve;
    if (!isIntrinsicCircleTrim(c) || (c.offset ?? 0) !== 0 || c.hostFaceId !== s.hostFaceId) return null;
    return c;
}

/**
 * The item for `face` when it is a decal or a window lying on a wall, its
 * outline touches nothing else, and (for a window) every corner's `(u, v)`
 * is named by a trim. `null` otherwise.
 */
function itemOf(mesh: HalfEdgeMesh, face: Face): Omit<HostedWallItem, 'standIn'> | null {
    if (face.innerLoops.length > 0 || face.surface.kind !== 'host-patch' || face.surface.offset !== 0) return null;
    const hostId = face.surface.hostFaceId;
    const railHost = railHostById(mesh, hostId);
    if (!railHost) return null;
    const loop = mesh.getFaceEdges(face, 'outer');
    if (loop.length === 0 || loop.some((h) => !h.twin)) return null;
    const meshHost = loop[0].twin!.face;
    if (!meshHost || loop.some((h) => h.twin!.face !== meshHost)) return null;
    const ring = new Set<HalfEdge>();
    for (const h of loop) { ring.add(h); ring.add(h.twin!); }
    if (!onlyTheseEdges(mesh, new Set(loop.map((h) => h.vertex)), ring)) return null;
    const outline = {
        vertices: loop.map((h) => h.vertex.id),
        halfEdges: loop.map((h) => h.id),
        twins: loop.map((h) => h.twin!.id),
    };

    const trim = decalOf(face);
    if (trim) {
        const c = trim.uvCurve;
        return {
            kind: 'decal', faceId: face.id, hostId, meshHostId: meshHost.id,
            center: surfaceAt(railHost, c.center[0], c.center[1]),
            reach: c.radius, radius: c.radius, startAngle: c.startAngle, offsets: [],
            ...outline,
        };
    }

    // A window: the pane's twins are all on its host, every side a trim
    // on that host or a straight line (a ruling), every corner on a trim.
    if (loop.length < 3 || meshHost.id !== hostId) return null;
    const uvOf = new Map<Vertex, [number, number]>();
    for (const h of loop) {
        const c = h.curve;
        if (c.type === 'line') continue;
        if (!isSurfaceTrim(c) || c.uvCurve.type !== 'uv-line' || c.hostFaceId !== hostId || (c.offset ?? 0) !== 0) return null;
        const { start, end } = c.uvCurve;
        const ps = surfaceAt(railHost, start[0], start[1]);
        const pe = surfaceAt(railHost, end[0], end[1]);
        const o = h.twin!.vertex, d = h.vertex;
        const scale = Math.max(1, ps.length(), pe.length());
        const forward = ps.distanceTo(o.position) + pe.distanceTo(d.position);
        const backward = ps.distanceTo(d.position) + pe.distanceTo(o.position);
        if (Math.min(forward, backward) > APPROXIMATION_REL * scale) return null;
        const [uo, ud] = forward <= backward ? [start, end] : [end, start];
        uvOf.set(o, [uo[0], uo[1]]);
        uvOf.set(d, [ud[0], ud[1]]);
    }
    const corners = loop.map((h) => uvOf.get(h.vertex));
    if (corners.some((uv) => !uv)) return null;
    const uvs = corners as Array<[number, number]>;
    // On a full-circle wall, read every corner on the branch of the first.
    if (isClosedBand(railHost)) for (const uv of uvs) uv[0] += Math.round(uvs[0][0] - uv[0]);
    const cu = uvs.reduce((s, uv) => s + uv[0], 0) / uvs.length;
    const cv = uvs.reduce((s, uv) => s + uv[1], 0) / uvs.length;
    const center = surfaceAt(railHost, cu, cv);
    let reach = Infinity;
    for (let i = 0; i < uvs.length; i++) {
        const a = uvs[i], b = uvs[(i + 1) % uvs.length];
        reach = Math.min(reach, surfaceAt(railHost, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2).distanceTo(center));
    }
    return {
        kind: 'window', faceId: face.id, hostId, meshHostId: meshHost.id,
        center, reach, radius: 0, startAngle: 0,
        offsets: uvs.map(([u, v]) => [u - cu, v - cv] as [number, number]),
        ...outline,
    };
}

/** Largest first, so a decal is placed before one nested in it. */
function bySize(a: HostedWallItem, b: HostedWallItem): number {
    return b.reach - a.reach;
}

/**
 * The decals and windows a COPY of `sourceVertexIds` could not take
 * (their wall is not copied), with what `duplicateEntities` made of each
 * (`map`), to be replaced by {@link placeHostedOnWall}. `null` when there
 * are none.
 * @internal
 */
export function planHostedCopy(
    mesh: HalfEdgeMesh,
    sourceVertexIds: ReadonlySet<string>,
    map: DuplicateEntitiesMap,
): HostedWallPlan | null {
    const items: HostedWallItem[] = [];
    const unplaced: NonNullable<HostedWallPlan['unplaced']> = [];
    for (const face of mesh.faces.values()) {
        if (face.surface.kind !== 'host-patch' || map.faces.has(face.surface.hostFaceId)) continue;
        // Only sources (a copy is never in its own source set).
        if (!mesh.getFaceVertices(face, 'outer').every((v) => sourceVertexIds.has(v.id))) continue;
        // A raised cap the copy could not carry by value (`duplicateEntities`).
        if (face.surface.offset !== 0 && !map.faces.has(face.id)) {
            unplaced.push({ kind: 'decal', reason: RAISED_CIRCLE_NOT_COPIED });
            continue;
        }
        const item = itemOf(mesh, face);
        if (!item) continue;
        // What the duplicate made of it, which must touch nothing else.
        const vertices = item.vertices.map((id) => map.vertices.get(id));
        if (vertices.some((id) => !id || !mesh.vertices.has(id))) continue;
        const halfEdges: string[] = [];
        for (const id of [...item.halfEdges, ...item.twins]) {
            const copy = map.halfEdges.get(id);
            if (copy) halfEdges.push(copy);
        }
        const faceCopy = map.faces.get(face.id) ?? null;
        const standVertices = new Set(vertices.map((id) => mesh.vertices.get(id!)!));
        const standEdges = new Set(halfEdges.map((id) => mesh.halfEdges.get(id)).filter((h): h is HalfEdge => !!h));
        if (!onlyTheseEdges(mesh, standVertices, standEdges)) continue;
        items.push({ ...item, standIn: { faceId: faceCopy, halfEdges, vertices: vertices as string[] } });
    }
    if (items.length === 0 && unplaced.length === 0) return null;
    return { mode: 'copy', items: items.sort(bySize), ...(unplaced.length > 0 ? { unplaced } : {}) };
}

/**
 * The decals and windows a MOVE of `vertexIds` takes along their wall:
 * every corner moves, and the wall does not move with them. `null` when
 * there are none.
 * @internal
 */
export function planHostedMove(mesh: HalfEdgeMesh, vertexIds: ReadonlySet<string>): HostedWallPlan | null {
    const items: HostedWallItem[] = [];
    for (const face of mesh.faces.values()) {
        if (face.surface.kind !== 'host-patch') continue;
        if (!mesh.getFaceVertices(face, 'outer').every((v) => vertexIds.has(v.id))) continue;
        const host = mesh.faces.get(face.surface.hostFaceId);
        if (!host || [...faceVertexIds(mesh, host)].every((id) => vertexIds.has(id))) continue;
        const item = itemOf(mesh, face);
        if (item) items.push({ ...item, standIn: null });
    }
    return items.length > 0 ? { mode: 'move', items: items.sort(bySize) } : null;
}

// ─── Placing ────────────────────────────────────────────────────

function removeVertexIds(mesh: HalfEdgeMesh, ids: Iterable<string>, removed: Set<string>): void {
    for (const id of ids) {
        if (!mesh.vertices.delete(id)) continue;
        mesh.spatialIndex.remove(id);
        removed.add(id);
    }
}

/** Remove a copy's stand-in: its face, its half-edges and its vertices (nothing else touches them). */
function removeStandIn(mesh: HalfEdgeMesh, standIn: NonNullable<HostedWallItem['standIn']>, removed: Set<string>): void {
    if (standIn.faceId && mesh.faces.delete(standIn.faceId)) mesh.spatialIndex.remove(standIn.faceId);
    for (const id of standIn.halfEdges) {
        if (mesh.halfEdges.delete(id)) mesh.spatialIndex.remove(id);
    }
    removeVertexIds(mesh, standIn.vertices, removed);
}

/**
 * Take a decal or window out of its wall: fill the hole it sits in and
 * delete it, its outline and its corners (the inverse of drawing it).
 * `false`, with the mesh untouched, when it is not a simple hole in one
 * face.
 */
function healOut(mesh: HalfEdgeMesh, face: Face, removed: Set<string>): boolean {
    const loop = mesh.getFaceEdges(face, 'outer');
    if (face.innerLoops.length > 0 || loop.length === 0 || loop.some((h) => !h.twin)) return false;
    const meshHost = loop[0].twin!.face;
    if (!meshHost) return false;
    let holeIndex = -1;
    for (let li = 0; li < meshHost.innerLoops.length && holeIndex < 0; li++) {
        if (mesh.getFaceHalfEdges(meshHost, li).includes(loop[0].twin!)) holeIndex = li;
    }
    if (holeIndex < 0) return false;
    mesh.fillHole(meshHost, holeIndex);
    if (mesh.faces.delete(face.id)) mesh.spatialIndex.remove(face.id);
    for (const h of loop) {
        for (const x of [h, h.twin!]) if (mesh.halfEdges.delete(x.id)) mesh.spatialIndex.remove(x.id);
    }
    removeVertexIds(mesh, loop.map((h) => h.vertex.id), removed);
    return true;
}

/** Where the moved center lands on the wall, or why it does not. */
function target(
    mesh: HalfEdgeMesh,
    item: HostedWallItem,
    matrix: Matrix4,
): { railHost: Face; u: number; v: number } | { note: string } {
    const what = item.kind === 'decal' ? 'circle' : 'window';
    const railHost = railHostById(mesh, item.hostId);
    if (!railHost) return { note: `The wall the ${what} is drawn on could not be read.` };
    const moved = item.center.clone().applyMatrix4(matrix);
    const uv = projectPointToRuledUV(moved, railHost);
    if (!uv || !(Math.sqrt(uv.distSq) <= item.reach)) {
        return { note: `That place is off the wall the ${what} is drawn on.` };
    }
    return { railHost, u: uv.u, v: uv.v };
}

function placeDecal(
    mesh: HalfEdgeMesh,
    item: HostedWallItem,
    at: { u: number; v: number },
    out: HostedWallOutcome,
): string | null {
    // The faces the circle may land in: a patch on the same wall (a decal
    // or a pane: the circle is nested in it), else the wall itself.
    const candidates: Face[] = [];
    for (const f of mesh.faces.values()) {
        if (f.surface.kind === 'host-patch' && f.surface.offset === 0 && f.surface.hostFaceId === item.hostId) candidates.push(f);
    }
    const wall = mesh.faces.get(item.hostId);
    if (wall) candidates.push(wall);
    let refusal: DevelopedTrimRejection | null = null;
    for (const face of candidates) {
        try {
            const res = imprintDevelopedCircle(mesh, face, [at.u, at.v], item.radius, { startAngle: item.startAngle });
            const discSide = res.disc.outerLoop!;
            out.ids.set(item.faceId, res.disc.id);
            out.ids.set(item.vertices[0], discSide.vertex.id);
            out.ids.set(item.halfEdges[0], discSide.id);
            if (discSide.twin) out.ids.set(item.twins[0], discSide.twin.id);
            out.addedVertices.push(discSide.vertex.id);
            return null;
        } catch (e) {
            if (!(e instanceof DevelopedTrimRejection)) throw e;
            // The face the center is in says why; "outside this face" is
            // every other candidate's answer.
            if (!refusal || refusal.reason === 'exits-host-face') refusal = e;
        }
    }
    return refusal ? refusal.message : 'The circle could not be drawn there.';
}

/**
 * Draw a window on `host` through `points` (on its surface, in outline
 * order) as the Line tool does: each side drawn on the surface and
 * re-tagged a trim, the pane tagged a `host-patch`, the seam moved if the
 * window straddles it. Checked after (one new pane, one new hole in the
 * wall, `n` new corners and sides); the sentence saying why when the
 * check fails, the caller rolling the mesh back.
 * @internal
 */
export function drawWindow(mesh: HalfEdgeMesh, host: Face, points: readonly Vector3[]): { pane: Face; vertices: Vertex[] } | string {
    const faceIds = new Set(mesh.faces.keys());
    const [v0, e0, h0] = [mesh.vertices.size, mesh.halfEdges.size, host.innerLoops.length];
    const vertices = points.map((p) => mesh.addVertex(p));
    for (let i = 0; i < vertices.length; i++) {
        const [a, b] = [vertices[i], vertices[(i + 1) % vertices.length]];
        // A side that crosses an edge of the wall is refused, not split at
        // the crossing: the pane must be one loop inside the wall.
        const crossed = crossingsOnSharedFace(mesh, a, b,
            mesh.splitEdgesBySegment(a.position, b.position).filter((v) => !coincidesWithEnd(v, a, b)),
        ).filter((v) => v !== a && v !== b);
        if (crossed.length > 0) {
            return 'The window would cross an edge of the wall there.';
        }
        for (const seg of withLinesOnSurface(() => drawFilledFromArrangement(mesh, () => [mesh.makeFaceEdge(a, b, false, true)], false))) {
            retagEdgeAsSurfaceTrim(mesh, seg, host);
        }
    }
    const fresh = [...mesh.faces.values()].filter((f) => !faceIds.has(f.id));
    if (fresh.length === 1) tagWindowPanesAsHostPatch(mesh, host, fresh);
    const n = vertices.length;
    const pane = fresh[0];
    const built = fresh.length === 1 && pane.surface.kind === 'host-patch'
        && mesh.faces.get(host.id) === host && host.innerLoops.length === h0 + 1
        && mesh.vertices.size === v0 + n && mesh.halfEdges.size === e0 + 2 * n
        && mesh.getFaceEdges(pane, 'outer').length === n;
    if (!built) return 'The window would cross an edge of the wall there.';
    relocateSeamIfStraddled(mesh, host);
    return { pane, vertices };
}

function placeWindow(
    mesh: HalfEdgeMesh,
    item: HostedWallItem,
    at: { railHost: Face; u: number; v: number },
    out: HostedWallOutcome,
): string | null {
    const host = mesh.faces.get(item.meshHostId);
    if (!host) return 'The wall the window is drawn on could not be read.';
    const view = isRailView(at.railHost);
    const closed = !view && isClosedBand(at.railHost);
    const corners = item.offsets.map(([du, dv]) => [at.u + du, at.v + dv] as [number, number]);
    for (const [u, v] of corners) {
        if (v < 0 || v > 1 || (!closed && (u < 0 || u > 1))) return 'That place runs off the wall the window is drawn on.';
    }
    const points = corners.map(([u, v]) => surfaceAt(at.railHost, u, v));

    const drawn = drawWindow(mesh, host, points);
    if (typeof drawn === 'string') return drawn;
    const { pane, vertices } = drawn;
    const n = vertices.length;

    // Source outline → the new pane's, side by side.
    out.ids.set(item.faceId, pane.id);
    const loop = mesh.getFaceEdges(pane, 'outer');
    for (let i = 0; i < n; i++) {
        out.ids.set(item.vertices[i], vertices[i].id);
        const from = vertices[(i + n - 1) % n], to = vertices[i];
        const side = loop.find((h) => (h.vertex === to && h.twin?.vertex === from) || (h.vertex === from && h.twin?.vertex === to));
        if (!side) continue;
        const forward = side.vertex === to ? side : side.twin!;
        out.ids.set(item.halfEdges[i], forward.id);
        if (forward.twin) out.ids.set(item.twins[i], forward.twin.id);
    }
    out.addedVertices.push(...vertices.map((v) => v.id));
    return null;
}

/**
 * Place every item of `plan` where `matrix` takes it on its wall (see the
 * module note). Copy: each placed item replaces its stand-in. Move: each
 * placed item replaces the source. An item that cannot be placed is left
 * as the caller had it, and its sentence is in `notes`.
 * @internal
 */
export function placeHostedOnWall(mesh: HalfEdgeMesh, plan: HostedWallPlan, matrix: Matrix4): HostedWallOutcome {
    const out: HostedWallOutcome = { placed: 0, notes: [...(plan.unplaced ?? [])], ids: new Map(), removedVertices: new Set(), addedVertices: [] };
    for (const item of plan.items) {
        const at = target(mesh, item, matrix);
        if ('note' in at) { out.notes.push({ kind: item.kind, reason: at.note }); continue; }
        const before = mesh.toJSON();
        const removed = new Set<string>();
        // Clear the place first: the stand-in (copy), or the source (move).
        if (item.standIn) {
            removeStandIn(mesh, item.standIn, removed);
        } else {
            const source = mesh.faces.get(item.faceId);
            if (!source || !healOut(mesh, source, removed)) {
                out.notes.push({ kind: item.kind, reason: sentences(say('hosted-copy.joined')) });
                continue;
            }
        }
        let note: string | null;
        try {
            note = item.kind === 'decal' ? placeDecal(mesh, item, at, out) : placeWindow(mesh, item, at, out);
        } catch (e) {
            mesh.fromJSON(before);
            throw e;
        }
        if (note) {
            mesh.fromJSON(before);
            out.notes.push({ kind: item.kind, reason: note });
            continue;
        }
        for (const id of removed) out.removedVertices.add(id);
        out.placed++;
    }
    return out;
}

/**
 * The implementation registered with the developed-arc chunk.
 * @internal
 */
export const HOSTED_WALL_IMPL: HostedWallImpl = {
    planCopy: planHostedCopy,
    planMove: planHostedMove,
    place: placeHostedOnWall,
};
