/**
 * The wall of part of an open sheet (decision 2026-12-21, option A):
 * the selected faces become a slab, and the faces beside them stay
 * joined along the slab's edge.
 *
 * The selected faces keep their place and their ids, as every wall's do
 * (ADR-101 D4). Their copy is made at the distance, and the rim along an
 * edge a neighbor shares lies in the neighbor's surface, as the rim of a
 * whole sheet's mitered wall does there. Then each neighbor goes back on
 * the slab:
 *
 *  - **away from the slab** (the slab grows on the other side of the
 *    selection from the neighbor, or the neighbor lies in the selection's
 *    plane): the neighbor stays on the edge it shared, now an edge of the
 *    slab, as a fin stands on a box's edge (ADR-110);
 *  - **into the slab** (the slab grows into the fold the neighbor makes
 *    with the selection): the neighbor's strip between the shared edge
 *    and the copy's edge lies on the rim, so that strip is the slab's
 *    side. The neighbor is cut along the copy's edge, the strip goes, and
 *    the rest of the neighbor stands on the copy's edge.
 *
 * Built by detaching the selection (its own edges and corners, the rest
 * apart), giving it the wall a lone sheet gets with each rim held in the
 * plane of the neighbor it left, and joining each neighbor back with
 * `addEdgeUse`. A neighbor the slab runs into anywhere but along the rim
 * (one leaning over the selection, one too short for the slab, one whose
 * strip shares an edge with a face that is not cut) is refused with the
 * mesh unchanged.
 *
 * @module
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { splitFaceAlong } from './FlatFaceSplit';
import { meshUnionOfParts } from './DisjointShells';
import { PlaneResolveRejection, faceFrames, facesAroundVertex } from './PlaneResolve';
import type { FaceFrame } from './PlaneResolveFrames';
import { edgeStoresRadialRing } from './RadialRingCore';
import { addEdgeUse } from './RadialEdgeOps';
import { newellNormal } from './ShortCurvedLoop';
import { relativeCoincidenceTolerance } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import { isEffectivelyPlanar } from './RuledSurface';
import { say, sentences } from '../messages/say';

/** Two unit normals closer than this (`1 − |cos|`) are one plane. */
const SAME_PLANE = TOLERANCES.planeResolveAgreement;

/**
 * The rim planes a detached selection keeps: the frame of the neighbor each boundary half-edge left.
 * @internal
 */
export type BesideFrames = ReadonlyMap<string, FaceFrame>;

const originOf = (he: HalfEdge): Vertex => he.twin!.vertex;

/**
 * Whether `faces` are part of an open sheet: some face across an edge of
 * the selection is not selected, the surface they lie on has a free edge
 * somewhere, and no other face stands on an edge of the selection (a fin
 * is the plane solve's own refusal).
 * @internal
 */
export function isPartOfOpenSheet(mesh: HalfEdgeMesh, faces: readonly Face[]): boolean {
    const selected = new Set(faces);
    let neighbor = false;
    for (const f of faces) {
        if (mesh.faces.get(f.id) !== f) return false;
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            if (!h.twin || edgeStoresRadialRing(h)) return false;
            if (h.twin.face && !selected.has(h.twin.face)) neighbor = true;
        }
    }
    if (!neighbor) return false;
    const seen = new Set<Face>(faces);
    const stack = [...faces];
    while (stack.length > 0) {
        const f = stack.pop()!;
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            const other = h.twin?.face ?? null;
            if (!other) return true;
            if (!seen.has(other)) { seen.add(other); stack.push(other); }
        }
    }
    return false;
}

/** A copy of `mesh`, ids kept, with the entities `drop` names removed. */
function copyWithout(mesh: HalfEdgeMesh, drop: ReadonlySet<string>): HalfEdgeMesh {
    const copy = new (mesh.constructor as new () => HalfEdgeMesh)();
    copy.fromJSON(mesh.toJSON());
    if (drop.size > 0) copy.deleteEntities(new Set(drop));
    return copy;
}

/** An edge the selection shares with a neighbor, as it was before the detach. */
interface SharedEdge {
    /** The selected face's half-edge (its id survives the detach). */
    readonly own: string;
    /** The neighbor's half-edge (renamed by the detach; read through `renamed`). */
    readonly neighbor: string;
}

/** What {@link detachSelection} read before it changed the mesh. */
interface Detached {
    readonly shared: readonly SharedEdge[];
    readonly beside: BesideFrames;
    /** Ids the rest of the mesh was given where the selection kept the old one. */
    readonly renamed: ReadonlyMap<string, string>;
}

/**
 * The edges `faces` share with their neighbors and the frame of each
 * neighbor, read from the mesh as it is. Refuses `open-neighbor` where an
 * unselected face meets the selection only at a corner (the detach would
 * part them there, with nothing to join them back).
 */
function readShared(mesh: HalfEdgeMesh, faces: readonly Face[]): { shared: SharedEdge[]; beside: Map<string, FaceFrame> } {
    const selected = new Set(faces);
    const frameOf = faceFrames(mesh);
    const shared: SharedEdge[] = [];
    const beside = new Map<string, FaceFrame>();
    const onShared = new Set<Vertex>();
    for (const f of faces) {
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            const other = h.twin?.face ?? null;
            if (!other || selected.has(other)) continue;
            shared.push({ own: h.id, neighbor: h.twin!.id });
            const frame = frameOf(other);
            if (frame) beside.set(h.id, frame);
            onShared.add(h.vertex);
            onShared.add(originOf(h));
        }
    }
    const bound = mesh.loopWalkBound();
    for (const f of faces) {
        for (const v of mesh.getFaceVertices(f, 'all')) {
            if (onShared.has(v)) continue;
            for (const g of facesAroundVertex(v, bound)) {
                if (!selected.has(g)) {
                    throw new PlaneResolveRejection(
                        'open-neighbor',
                        sentences(say('wall.open-neighbor')), // meets the selection only at a corner
                        [g.id],
                        [v.id],
                    );
                }
            }
        }
    }
    return { shared, beside };
}

/**
 * Give `faces` edges and corners of their own, apart from the rest of
 * the mesh; nothing moves. The selection keeps every id it had (faces,
 * half-edges, corners); where the rest held one of them too (an edge or
 * corner it shared), the rest's is drawn afresh (`renamed`).
 */
function detachSelection(mesh: HalfEdgeMesh, faces: readonly Face[]): Detached {
    const { shared, beside } = readShared(mesh, faces);
    const selected = new Set(faces);
    const ownHalves = new Set<string>();
    const ownCorners = new Set<string>();
    for (const f of faces) {
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            ownHalves.add(h.id); ownHalves.add(h.twin!.id);
            ownCorners.add(h.vertex.id); ownCorners.add(h.twin!.vertex.id);
        }
    }
    const unselected = (f: Face | null): boolean => !!f && !selected.has(f);
    // The rest: everything but the selected faces, their edges no other
    // face uses, and the corners only those edges reach.
    const restDrop = new Set<string>(faces.map((f) => f.id));
    const restCorners = new Set<string>();
    for (const h of mesh.halfEdges.values()) {
        if (ownHalves.has(h.id) && !unselected(h.face) && !unselected(h.twin?.face ?? null)) { restDrop.add(h.id); continue; }
        restCorners.add(h.vertex.id);
        if (h.twin) restCorners.add(h.twin.vertex.id);
    }
    for (const id of ownCorners) if (!restCorners.has(id)) restDrop.add(id);
    // The selection: its faces, edges and corners only.
    const ownDrop = new Set<string>();
    for (const id of mesh.faces.keys()) if (!selected.has(mesh.faces.get(id)!)) ownDrop.add(id);
    for (const id of mesh.halfEdges.keys()) if (!ownHalves.has(id)) ownDrop.add(id);
    for (const id of mesh.vertices.keys()) if (!ownCorners.has(id)) ownDrop.add(id);
    const renamed = new Map<string, string>();
    mesh.fromJSON(meshUnionOfParts(copyWithout(mesh, ownDrop), [copyWithout(mesh, restDrop)], renamed).toJSON());
    return { shared, beside, renamed };
}

/**
 * Plan the wall of part of an open sheet on a copy of `mesh` (the mesh is
 * not changed): the selection detached, its rims held in its neighbors'
 * planes. Its range is the copy's; its `faces` are `faces` themselves, so
 * a build finds them in `mesh`; `part` is the copy and its own plan (a
 * preview draws that).
 * @internal
 */
export function planPartSheetWall<P extends { faces: readonly Face[] }>(
    mesh: HalfEdgeMesh,
    faces: readonly Face[],
    plan: (mesh: HalfEdgeMesh, faces: readonly Face[], beside: BesideFrames) => P,
): P & { part: { mesh: HalfEdgeMesh; plan: P } } {
    const copy = new (mesh.constructor as new () => HalfEdgeMesh)();
    copy.fromJSON(mesh.toJSON());
    const { beside } = detachSelection(copy, faces.map((f) => copy.faces.get(f.id)!));
    const planned = plan(copy, faces.map((f) => copy.faces.get(f.id)!), beside);
    return { ...planned, faces: [...faces], part: { mesh: copy, plan: planned } };
}

/** What a built wall reports back to {@link buildPartSheetWall}. */
interface BuiltWall {
    copies: Face[];
    halves: Face[];
    rims: Face[];
}

/**
 * Build the wall of part of an open sheet in `mesh`: detach the
 * selection, plan and build its wall (`plan` and `build`, the lone
 * sheet's), and join each neighbor back on the slab. Changes the mesh;
 * the caller restores it on a throw.
 * @throws {PlaneResolveRejection}
 * @internal
 */
export function buildPartSheetWall<P, R extends BuiltWall>(
    mesh: HalfEdgeMesh,
    faces: readonly Face[],
    distance: number,
    plan: (mesh: HalfEdgeMesh, faces: readonly Face[], beside: BesideFrames) => P,
    build: (mesh: HalfEdgeMesh, plan: P, distance: number) => R,
): R {
    const ids = faces.map((f) => f.id);
    const { shared, renamed, beside } = detachSelection(mesh, faces);
    const lone = ids.map((id) => mesh.faces.get(id)!);
    const result = build(mesh, plan(mesh, lone, beside), distance);
    const slab = new Set<Face>([...lone, ...result.copies, ...result.halves, ...result.rims]);
    joinNeighbors(mesh, shared.map((s) => ({ own: s.own, neighbor: renamed.get(s.neighbor) ?? s.neighbor })), slab);
    return result;
}

/** The unit normal of `face`'s outline (Newell), oriented by its loop. */
function loopNormal(mesh: HalfEdgeMesh, face: Face): Vector3 {
    return newellNormal(mesh.getFaceVertices(face).map((v) => v.position)).normalize();
}

/**
 * Into `face`, square to `he` (a half-edge of its loop): in the plane of
 * the corner at `he`'s end (its next edge with it), so a twisted face is
 * read where it meets the edge; the outline's plane where that corner is
 * straight.
 */
function inward(mesh: HalfEdgeMesh, face: Face, he: HalfEdge): Vector3 {
    const along = he.vertex.position.clone().sub(originOf(he).position);
    const turn = he.next ? he.next.vertex.position.clone().sub(he.vertex.position) : new Vector3();
    const corner = along.clone().cross(turn);
    const normal = corner.lengthSq() > SAME_PLANE * along.lengthSq() * turn.lengthSq() ? corner.normalize() : loopNormal(mesh, face);
    return normal.cross(along).normalize();
}

/** Every distance at `mesh`'s scale closer than this is one point. */
function coincidence(mesh: HalfEdgeMesh): number {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of mesh.vertices.values()) { min.min(v.position); max.max(v.position); }
    const magnitude = Math.max(Math.abs(min.x), Math.abs(min.y), Math.abs(min.z), Math.abs(max.x), Math.abs(max.y), Math.abs(max.z));
    return relativeCoincidenceTolerance(min.distanceTo(max), magnitude);
}

const overlap = (faceIds: string[]): PlaneResolveRejection => new PlaneResolveRejection(
    'neighbor-overlap',
    sentences(say('wall.neighbor-overlap')),
    faceIds,
);

/**
 * One shared edge after the build: the selected face's half-edge `own`
 * (A → B, an edge of the slab now), the neighbor's `neighbor` (B → A, its
 * other side free), the rim's corners over A and B on the copy.
 */
interface Seam {
    readonly own: HalfEdge;
    readonly neighbor: HalfEdge;
    /** The copy's corner over A (`own`'s origin) and over B (its end). */
    readonly overA: Vector3;
    readonly overB: Vector3;
    /** The rim's half-edge along the copy's edge (A' → B'). */
    readonly copyEdge: HalfEdge;
}

function seamOf(mesh: HalfEdgeMesh, own: HalfEdge, neighbor: HalfEdge): Seam | null {
    const rimSide = own.twin!; // B → A on the rim
    const rim = rimSide.face;
    if (!rim || mesh.getFaceHalfEdges(rim, 'outer').length !== 4) return null;
    const up = rimSide.next!; // A → A'
    const copyEdge = up.next!; // A' → B'
    return { own, neighbor, overA: up.vertex.position.clone(), overB: copyEdge.vertex.position.clone(), copyEdge };
}

/**
 * Join each neighbor back on the slab: on its old edge where it lies away
 * from the slab, cut along the copy's edge where the slab grew into it.
 */
function joinNeighbors(mesh: HalfEdgeMesh, shared: readonly { own: string; neighbor: string }[], slab: ReadonlySet<Face>): void {
    const tol = coincidence(mesh);
    const onEdge: Seam[] = [];
    const into = new Map<Face, Seam[]>();
    for (const s of shared) {
        const own = mesh.halfEdges.get(s.own);
        const neighbor = mesh.halfEdges.get(s.neighbor);
        const face = neighbor?.face ?? null;
        if (!own?.face || !slab.has(own.face) || !face) throw overlap([]);
        const seam = seamOf(mesh, own, neighbor!);
        const rim = own.twin?.face ?? null;
        // Square to the edge, in each face: the selection, the rim, the neighbor.
        const intoOwn = inward(mesh, own.face, own);
        const intoRim = rim ? inward(mesh, rim, own.twin!) : null;
        const intoNeighbor = inward(mesh, face, neighbor!);
        if (!intoRim || !seam) {
            onEdge.push({ own, neighbor: neighbor!, overA: new Vector3(), overB: new Vector3(), copyEdge: own });
            continue;
        }
        const along = own.vertex.position.clone().sub(originOf(own).position).normalize();
        const side = (a: Vector3, b: Vector3): number => a.clone().cross(b).dot(along);
        const wedge = side(intoOwn, intoRim);
        const onRim = 1 - intoNeighbor.dot(intoRim) <= SAME_PLANE
            && 1 - Math.abs(loopNormal(mesh, face).dot(loopNormal(mesh, rim!))) <= SAME_PLANE;
        if (onRim) {
            const list = into.get(face) ?? [];
            list.push(seam);
            into.set(face, list);
            continue;
        }
        // Strictly inside the slab's wedge at the edge: it runs through the slab.
        const inside = intoNeighbor.dot(intoOwn) < 1 - SAME_PLANE
            && Math.sign(side(intoOwn, intoNeighbor)) === Math.sign(wedge)
            && Math.sign(side(intoNeighbor, intoRim)) === Math.sign(wedge);
        if (inside) throw overlap([face.id]);
        onEdge.push(seam);
    }
    const uses: [HalfEdge, HalfEdge][] = [];
    const strips: Face[] = [];
    const rests = new Set<Face>();
    for (const [face, seams] of into) strips.push(...cutStrips(mesh, face, seams, tol, uses, rests));
    dropStrips(mesh, strips, rests);
    for (const s of onEdge) addEdgeUse(mesh, s.own, s.neighbor);
    for (const [target, use] of uses) addEdgeUse(mesh, target, use);
}

/** Whether `p` lies on the segment `a`–`b`, and where (0 at `a`, 1 at `b`), or `null`. */
function onSegment(a: Vector3, b: Vector3, p: Vector3, tol: number): number | null {
    const ab = b.clone().sub(a);
    const len2 = ab.lengthSq();
    if (!(len2 > 0)) return null;
    const t = p.clone().sub(a).dot(ab) / len2;
    const foot = a.clone().addScaledVector(ab, t);
    if (foot.distanceTo(p) > tol) return null;
    const slack = tol / Math.sqrt(len2);
    return t >= -slack && t <= 1 + slack ? Math.min(1, Math.max(0, t)) : null;
}

/**
 * The corner at `p` on the straight edge `he`: one of its ends where `p`
 * is there, else a new corner splitting it. Refuses when `p` is off it.
 */
function cornerOn(mesh: HalfEdgeMesh, he: HalfEdge, p: Vector3, tol: number, face: Face): Vertex {
    const a = originOf(he);
    const b = he.vertex;
    if (a.position.distanceTo(p) <= tol) return a;
    if (b.position.distanceTo(p) <= tol) return b;
    if (he.curve.type !== 'line' || onSegment(a.position, b.position, p, tol) === null) throw overlap([face.id]);
    return mesh.splitEdge(he, p);
}

/** The half-edge of a loop of `face` from `a` to `b`, or `null`. */
function loopHalf(mesh: HalfEdgeMesh, face: Face, a: Vector3, b: Vector3, tol: number): HalfEdge | null {
    for (const h of mesh.getFaceHalfEdges(face, 'all')) {
        if (originOf(h).position.distanceTo(a) <= tol && h.vertex.position.distanceTo(b) <= tol) return h;
    }
    return null;
}

/**
 * Cut `face` (a neighbor the slab grew into) along the copy's edge over
 * each run of edges it shares with the selection. Returns the strips cut
 * off (the parts on the rims); records in `uses` each copy edge and the
 * cut edge that stands on it.
 */
function cutStrips(
    mesh: HalfEdgeMesh,
    face: Face,
    seams: readonly Seam[],
    tol: number,
    uses: [HalfEdge, HalfEdge][],
    rests: Set<Face>,
): Face[] {
    if (face.surface.kind !== 'planar' && !isEffectivelyPlanar(mesh, face)) throw overlap([face.id]);
    const bySide = new Map<HalfEdge, Seam>(seams.map((s) => [s.neighbor, s]));
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    if (seams.some((s) => !loop.includes(s.neighbor)) || loop.every((h) => bySide.has(h))) throw overlap([face.id]);
    // Runs of shared edges, in loop order, each starting after an edge that is not shared.
    const start = loop.findIndex((h, i) => bySide.has(h) && !bySide.has(loop[(i + loop.length - 1) % loop.length]));
    const runs: Seam[][] = [];
    for (let k = 0; k < loop.length; k++) {
        const h = loop[(start + k) % loop.length];
        const s = bySide.get(h);
        if (!s) continue;
        const prev = loop[(start + k + loop.length - 1) % loop.length];
        if (bySide.has(prev) && runs.length > 0) runs[runs.length - 1].push(s);
        else runs.push([s]);
    }
    // Each run's ends and the edges beyond them, read before any cut.
    const plans = runs.map((run) => {
        const first = run[0].neighbor; // runs B → A of its seam
        const last = run[run.length - 1].neighbor;
        return {
            run,
            before: first.prev!,
            after: last.next!,
            // The copy's corners along the run, in the neighbor's order: over B of the first, then over A of each.
            corners: [run[0].overB, ...run.map((s) => s.overA)],
        };
    });
    const strips = new Set<Face>();
    const neighborId = face.id;
    for (const p of plans) {
        const n = p.corners.length;
        const from = cornerOn(mesh, p.before, p.corners[0], tol, face);
        const to = cornerOn(mesh, p.after, p.corners[n - 1], tol, face);
        const host = p.run[0].neighbor.face;
        if (!host) throw overlap([neighborId]);
        const chord = splitFaceAlong(mesh, host, to, from); // the side its twin bounds keeps the id: the rest
        const strip = p.run[0].neighbor.face;
        if (!strip || !chord.face || !chord.twin?.face || p.run.some((s) => s.neighbor.face !== strip)) throw overlap([neighborId]);
        strips.add(strip);
        // The copy's corners between the run's ends cut the chord too.
        const rest = chord.face === strip ? chord.twin.face : chord.face;
        rests.add(rest);
        for (let i = 1; i < n - 1; i++) {
            const c = p.corners[i];
            const on = mesh.getFaceHalfEdges(rest, 'all').find((h) => onSegment(originOf(h).position, h.vertex.position, c, tol) !== null);
            if (!on) throw overlap([neighborId]);
            cornerOn(mesh, on, c, tol, rest);
        }
        for (const s of p.run) {
            const use = loopHalf(mesh, rest, s.overB, s.overA, tol);
            if (!use) throw overlap([neighborId]);
            uses.push([s.copyEdge, use]);
        }
    }
    return [...strips];
}

/**
 * Remove the strips cut off the neighbors (the rims are the slab's side
 * there), with the edges and corners only they used. An edge of a strip
 * that a face other than a cut neighbor's rest still uses would be left
 * standing on nothing: refused.
 */
function dropStrips(mesh: HalfEdgeMesh, strips: readonly Face[], rests: ReadonlySet<Face>): void {
    if (strips.length === 0) return;
    const gone = new Set(strips);
    const halves = new Set<HalfEdge>();
    for (const f of strips) for (const h of mesh.getFaceHalfEdges(f, 'all')) halves.add(h);
    const drop = new Set<string>(strips.map((f) => f.id));
    const corners = new Set<Vertex>();
    for (const h of halves) {
        const other = h.twin?.face ?? null;
        if (other && !gone.has(other)) {
            if (!rests.has(other)) throw overlap([other.id]);
            continue; // the cut
        }
        drop.add(h.id);
        if (h.twin) drop.add(h.twin.id);
        corners.add(h.vertex);
        if (h.twin) corners.add(h.twin.vertex);
    }
    const used = new Set<Vertex>();
    for (const h of mesh.halfEdges.values()) {
        if (drop.has(h.id)) continue;
        used.add(h.vertex);
        if (h.twin) used.add(h.twin.vertex);
    }
    for (const v of corners) if (!used.has(v)) drop.add(v.id);
    mesh.deleteEntities(drop);
}
