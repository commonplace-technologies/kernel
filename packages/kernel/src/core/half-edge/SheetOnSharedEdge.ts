/**
 * A loop closed on an edge that already has two faces becomes a face of
 * its own, joined to that edge as a new use (ADR-110 phase 4, 2026-10-15;
 * first built as a separate sheet by the decision of 2026-10-14,
 * option B, and the ADR-034 amendment of that date).
 *
 * A rectangle drawn with one side along a solid's edge and the rest
 * standing out of the solid (a fin), lying in the plane of one of its
 * faces beyond the edge (a flange), or reaching into the solid, closes a
 * loop through an edge that already bounds two faces. Since ADR-109
 * phase 4 such a gesture committed as loose lines. The loop now closes in
 * two steps:
 *
 *  1. As its own face, a SHEET: the loop's vertices that lie on faces are
 *     copied (each copy at the same position), the loop's wires are moved
 *     onto the copies, the shared stretch is drawn again between the
 *     copies, and the loop closes as any free loop does. The sheet's edge
 *     along the solid's edge is a distinct edge (the interim form).
 *  2. Joined: each sheet edge along a shared edge becomes a USE of that
 *     edge (`RadialEdgeOps.addEdgeUse`, ADR-110 D1/D3). Its ends merge
 *     into the solid's vertices (a second fan at each, D4), it takes the
 *     edge's curve (D6), and the edge stores its radial ring (D2). So the
 *     sheet moves with the solid's edge, and erasing that edge takes it
 *     (Q2).
 *
 * The sheet stays separate (step 1 only) when the radial-edge operations
 * have not loaded yet (a drawing tool starts the load when it activates),
 * when a join is refused (a face already on the
 * edge at the same angle: an overlap), and when the caller asks
 * (`join: false`: the Rectangle tool's trial on a copy of the mesh). Such
 * a sheet records the solid half-edge it stands on
 * (`HalfEdge.attachedToEdgeId`), and a document load joins it where the
 * record still holds (ADR-110 ruling 8; the scene graph).
 *
 * Where it runs: `sketchDrawSegment`, after every route, on the
 * half-edges the draw returned. So the Line tool closing the loop edge by
 * edge, the Rectangle tool's four sides, and every other caller of the
 * drawing path get the same result, in one command.
 *
 * What the loop may contain: WIRES (no face on either side; straight or
 * arc) and SHARED edges (a straight edge with a different face on each
 * side), all in one plane, at least one shared edge. A loop with no wire
 * at all (a wall drawn across a box on its faces: each line divides the
 * face it is drawn on, so every edge of the loop already has two faces)
 * is taken only when the line that closed it divides a flat face
 * (`dividesAFlatFace`); the ring of a solid's own edges that a
 * hand-drawn solid closes last is not filled. The shortest such loop
 * through a drawn half-edge is taken. It is refused (left as wires,
 * nothing changed) when a wire runs inside a face lying in the loop's
 * plane (that face hosts the loop, and the face split is the drawing
 * path's job), when the loop encloses a face lying in its plane next
 * to a shared edge or a free side (the loop goes round that face, not
 * beside it), and
 * when it closes an OPENING of such a face: the loop lies inside the
 * face's outline (in a hole), or is made only of the face's own points
 * (across a notch). ADR-108 K9 row 2 divides an opening with a line and
 * fills neither side.
 *
 * After the sheet closes:
 *  - its facing (see {@link orientSheet});
 *  - the joins (step 2 above);
 *  - a point the gesture split on the shared edge, left with nothing but
 *    the two halves of that edge (no join there), is healed
 *    (`killVertex`) and the faces beside it get back the descriptor the
 *    split took (`SplitDescriptorMemo`);
 *  - each sheet edge still along a shared edge (not joined) records that
 *    edge's half-edge running the same way (`HalfEdge.attachedToEdgeId`).
 *
 * A separate sheet and the solid have coincident vertices and edges. A
 * line drawn from a corner they share picks the vertex whose faces hold
 * it (`resolveCoincidentEndpoints`); a line from a point on the shared
 * edge picks the EDGE whose faces hold it
 * ({@link resolveCoincidentEdgeEndpoints}).
 * @internal
 */
import { arcBesideWire, makeArcEdge } from './MeshCurvedEdges';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexRing, isDetachedWire, removeFromRing, spliceRings } from './VertexRing';
import { activeWeldTolerance } from './Cutter';
import { TOLERANCES } from '../math/KernelTolerances';
import { flatFaceNormal } from './FaceRegion';
import { densifiedLoop, vectorArea2 } from './FaceRegionLoop';
import { editLane } from './EditLane';
import { restoreSplitDowngrade } from './SplitDescriptorMemo';
import { degenerateLoopAreaFloorSq } from './FaceDetection';
import { candidateLoopFoldsBack } from './FoldedBackLoop';
import { loopSelfCrossing } from './SelfCrossingLoop';
import { distanceToEdgeCurve } from './SplitPiece';
import { faceOnWireHalfEdges, faceOnWireLoop } from './WireLoopFace';
import { seatSheetSidesAtCorners } from './SheetCornerRing';
import type { ArcCurve } from './EdgeCurve';
import { apartFromLoop, faceMeetsSheetInside, loopPolygon } from './SheetCrossesFace';
import { verticesAt } from './CoincidentVertices';
import { collectVertexFans, edgeStoresRadialRing, facesAroundEdge, radialEdgeOpsOrNull } from './RadialRingCore';
import { calculateNewellVector } from './MeshNormals';
import { fuseOntoFreeSide, weldOpenCorners } from './FaceWeld';
import { newellVector as newellOf } from '../math/PlanarPolygon';
import { tryOnMesh } from './LiveSpeculation';
import { straightRunOfOutline } from './OutlineRun';
import { insideLoop, segmentDistance } from './FaceOutlineMeasure';

/**
 * What {@link closeSheetOnSharedEdges} made.
 * @internal
 */
export interface SheetOnSharedEdge {
    /** The sheet's face. */
    face: Face;
    /** Each loop vertex that lay on a face, and its copy on the sheet. */
    copies: Map<Vertex, Vertex>;
    /** Ids of the points the gesture had split on a shared edge, healed. */
    healed: string[];
    /**
     * ADR-110 phase 4 — each half-edge of a shared edge the sheet was
     * joined onto, and the sheet's half-edge running the same way (now a
     * use of that edge). Empty when the sheet stayed separate (the
     * radial-edge operations not loaded yet, a join refused, or `join:
     * false`).
     */
    uses: Map<HalfEdge, HalfEdge>;
}

/**
 * Options of {@link closeSheetOnSharedEdges} and {@link drawSheetFromTemplate}.
 * @internal
 */
export interface SheetOptions {
    /**
     * Join the sheet onto the edges it closed along (ADR-110 phase 4):
     * each becomes a use of the solid's edge, its corners there the
     * solid's vertices. Default `true`. `false` keeps the interim
     * separate sheet (the Rectangle tool's trial on a copy of the mesh).
     */
    join?: boolean;
    /**
     * The second look after a sheet closed (`closingSheet`): a loop of
     * free sides and one shared edge, with no wire, may close too (the
     * segment closed a sheet on each side of it). Off, such a loop is not
     * a sheet: redrawing an edge of a solid left open would otherwise fill
     * the opening across it.
     * @internal
     */
    afterSheet?: boolean;
    /**
     * The last look, when nothing took the loop: it may also run along
     * edges with one face, on either side ({@link isOneFaced}).
     * @internal
     */
    oneFaced?: boolean;
    /** Another sheet may pass through the loop. @internal */
    crossed?: boolean;
}

const MAX_LOOP_EDGES = 64;
/** Two unit directions are parallel when `1 − |a · b|` is below this. */
const PAR = TOLERANCES.sheetParallel;
const MAX_EXPANSIONS = 4096;

const origin = (h: HalfEdge): Vertex => h.twin!.vertex;
const isWire = (h: HalfEdge): boolean => !!h.twin && h.face === null && h.twin.face === null;
const isShared = (h: HalfEdge): boolean =>
    !!h.twin && h.face !== null && h.twin.face !== null && h.face !== h.twin.face && h.curve.type === 'line';
/**
 * The free side of an edge of a sheet joined onto a shared edge (one
 * face, no stored ring there; the sheet stores one elsewhere): a loop
 * closing on a shared edge may run along it (the lower triangles of an
 * octahedron drawn middle square first, each joined to the last). A face
 * standing alone is not one: a loop along its side is drawn beside it.
 */
const isFreeSide = (h: HalfEdge): boolean =>
    !!h.twin && h.face === null && h.twin.face !== null && h.radialNext === null && h.twin.radialNext === null
    && h.curve.type === 'line' && joinedSheet(h.twin);

/** Does the face of `h` store a radial ring on any edge of its loop? */
function joinedSheet(h: HalfEdge): boolean {
    let x = h;
    for (let k = 0; k < MAX_LOOP_EDGES; k++) {
        if (edgeStoresRadialRing(x)) return true;
        if (!x.next || x.next === h) return false;
        x = x.next;
    }
    return false;
}
/** A straight edge or an arc with a face on one side, whichever side the loop runs along. */
const isOneFaced = (h: HalfEdge): boolean =>
    !!h.twin && (h.face === null) !== (h.twin.face === null) && (h.curve.type === 'line' || h.curve.type === 'arc');
const loopable = (h: HalfEdge, oneFaced: boolean): boolean =>
    isShared(h) || (oneFaced ? isOneFaced(h) : isFreeSide(h)) || (isWire(h) && (h.curve.type === 'line' || h.curve.type === 'arc'));

/** Does any edge at `v` have a face on either side? */
function onAFace(mesh: HalfEdgeMesh, v: Vertex): boolean {
    for (const h of collectVertexFans(v, mesh.loopWalkBound(), 'SheetOnSharedEdge').flat()) {
        if (h.face || h.twin?.face) return true;
    }
    return false;
}

/** The faces that have `v` on one of their edges. */
function facesAt(mesh: HalfEdgeMesh, v: Vertex): Set<Face> {
    const out = new Set<Face>();
    for (const h of collectVertexFans(v, mesh.loopWalkBound(), 'SheetOnSharedEdge').flat()) {
        if (h.face) out.add(h.face);
        if (h.twin?.face) out.add(h.twin.face);
    }
    return out;
}

/** A plane through `p` with unit normal `n`. */
interface Plane { p: Vector3; n: Vector3 }

/** The tolerance a loop is held to its plane by: the weld band, relative at large coordinates. */
function planeBand(points: readonly Vector3[]): number {
    let m = 1;
    for (const p of points) m = Math.max(m, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
    return Math.max(activeWeldTolerance(), PAR * m);
}

/** The plane through the first three non-collinear points, or `null`. */
function planeOf(points: readonly Vector3[], band: number): Plane | null {
    if (points.length < 3) return null;
    const a = points[0];
    let far: Vector3 | null = null;
    for (const q of points) if (q.distanceTo(a) > band && (!far || q.distanceTo(a) > far.distanceTo(a))) far = q;
    if (!far) return null;
    const u = far.clone().sub(a).normalize();
    let best: Vector3 | null = null;
    let bestD = band;
    for (const q of points) {
        const w = q.clone().sub(a);
        const d = w.clone().addScaledVector(u, -w.dot(u)).length();
        if (d > bestD) { bestD = d; best = q; }
    }
    if (!best) return null;
    const n = u.clone().cross(best.clone().sub(a)).normalize();
    return { p: a, n };
}

const inPlane = (pl: Plane, q: Vector3, band: number): boolean => Math.abs(q.clone().sub(pl.p).dot(pl.n)) <= band;

/** Does the arc on `h` lie in the plane (its normal along the plane's)? */
function curveInPlane(h: HalfEdge, pl: Plane): boolean {
    if (h.curve.type !== 'arc') return true;
    const arc = h.curve as ArcCurve;
    return Math.abs(Math.abs(arc.normal.clone().normalize().dot(pl.n)) - 1) < PAR;
}

/** Move each loose line from a copied corner (of `corners`, the loop's) that lies inside the loop `poly` onto that corner's copy. */
function carryLooseLinesInside(
    mesh: HalfEdgeMesh, corners: readonly Vertex[], poly: readonly Vector3[], n: Vector3, band: number,
    copies: ReadonlyMap<Vertex, Vertex>, stranded: Set<Vertex>,
): void {
    const plane = { p: poly[0], n };
    for (const o of new Set(corners)) {
        const c = copies.get(o);
        if (!c || c === o || mesh.vertices.get(o.id) !== o) continue;
        const inside = collectVertexFans(o, mesh.loopWalkBound(), 'SheetOnSharedEdge').flat().filter((w) => isDetachedWire(w)
            && inPlane(plane, w.vertex.position, band) && insideLoop(poly, n, wireMidpoint(mesh, w)));
        for (const w of inside) { moveWireOrigin(mesh, w, c); stranded.add(o); }
    }
}

/** The point halfway along a wire: on its curve, for an arc (whose chord can lie inside a loop the arc runs outside). */
function wireMidpoint(mesh: HalfEdgeMesh, w: HalfEdge): Vector3 {
    const along = densifiedLoop(mesh, [w]).slice(0, -1);
    return along.length ? along[Math.floor(along.length / 2)] : w.twin!.vertex.position.clone().lerp(w.vertex.position, 0.5);
}

/**
 * Does the straight shared edge `h` divide one flat face: the faces on
 * its two sides lie in one plane and face the same way (the two pieces of
 * a face a line was drawn across)? A loop made only of shared edges is a
 * new face (a wall inside a solid, ADR-110 phase 4) only when the edge
 * that closed it is such a line. The edge a hand-drawn solid closes last
 * has faces on two different planes, so a ring of a solid's own edges
 * that happens to lie in one plane (the eaves of a hipped roof, the
 * equator of an octahedron) is not filled when the solid is drawn.
 */
function dividesAFlatFace(mesh: HalfEdgeMesh, h: HalfEdge): boolean {
    return dividedPlaneNormal(mesh, h) !== null;
}

/** The normal of the flat face `h` divides ({@link dividesAFlatFace}), or `null`. */
function dividedPlaneNormal(mesh: HalfEdgeMesh, h: HalfEdge): Vector3 | null {
    if (!isShared(h)) return null;
    const a = flatFaceNormal(mesh, h.face!);
    const b = flatFaceNormal(mesh, h.twin!.face!);
    return a && b && a.dot(b) > 1 - PAR ? a : null;
}

/**
 * Does a face on `loop`'s first edge (any use) have exactly the loop's
 * corners as its outline? Only a face on every edge of the loop can, so
 * reading the first edge's faces is enough.
 */
function boundsAFace(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): boolean {
    const corners = new Set<Vertex>(loop.map(origin));
    for (const f of facesAroundEdge(loop[0])) {
        const vs = mesh.getFaceVertices(f, 'outer');
        if (f.innerLoops.length === 0 && vs.length === corners.size && vs.every((v) => corners.has(v))) return true;
    }
    return false;
}

/**
 * Is the loop acceptable as a sheet? See the module note: a wire inside a
 * face of the loop's plane, or a coplanar face beside a shared edge on
 * the loop's inside, refuses it.
 */
function acceptLoop(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], pl: Plane, band: number, opts: SheetOptions): boolean {
    const { afterSheet = false, oneFaced = false } = opts;
    if (oneFaced ? !loop.some(isWire) || !loop.some(isOneFaced) : !loop.some(isShared)) return false;
    // A loop of shared edges only (a wall drawn across a box on its
    // faces): only when the line that closed it was drawn ON a face,
    // dividing it (see {@link dividesAFlatFace}).
    // A loop closed by no wire, along free sides, only right after a
    // sheet closed and only on one shared edge (the second of the two
    // triangles the last edge of an octahedron drawn middle square first
    // closes); a flat cycle through two or more is a section through the
    // solid.
    const byFreeSides = afterSheet && !loop.some(isWire) && loop.some(isFreeSide) && loop.filter(isShared).length === 1;
    if (!loop.some(isWire) && !byFreeSides && !dividesAFlatFace(mesh, loop[0])) return false;
    const poly = loopPolygon(loop);
    // A loop that encloses no area (out and back along coincident edges,
    // as on a solid pushed flat into its own plane) is not a face.
    if (newellOf(poly).lengthSq() < degenerateLoopAreaFloorSq(poly)) return false;
    // A loop a face already bounds, on any use of its edges (a wall drawn
    // across a box, its line drawn again): the face is there. The checks
    // below read only each edge's first use.
    if (boundsAFace(mesh, loop)) return false;
    const scale = Math.max(...poly.map((p) => p.distanceTo(poly[0])));
    const coplanar = (f: Face): Vector3 | null => {
        const n = flatFaceNormal(mesh, f);
        if (!n || Math.abs(Math.abs(n.dot(pl.n)) - 1) > PAR) return null;
        const q = mesh.getFaceVertices(f)[0]?.position;
        return q && inPlane(pl, q, band) ? n : null;
    };
    const faces = new Set<Face>();
    for (const h of loop) for (const f of facesAt(mesh, origin(h))) faces.add(f);
    for (const f of faces) {
        if (!coplanar(f)) continue;
        for (const h of loop) {
            if (!isWire(h)) continue;
            // (An arc's own midpoint: its chord can run along an edge of the face.)
            if (mesh.pointInFaceTrimmed(wireMidpoint(mesh, h), f)) return false;
        }
    }
    // A loop made only of points of a face lying in its plane closes an
    // OPENING of that face (a hole, a notch): ADR-108 K9 row 2 divides an
    // opening with such a line and fills neither side.
    for (const h of loop) {
        if (!isShared(h) && !(oneFaced && isOneFaced(h))) continue;
        for (const f of [h.face, h.twin!.face]) {
            if (!f || !coplanar(f)) continue;
            // (Not an arc closing on one edge, or a straight run of edges,
            // of the face's outline: the region lies beside the face, no
            // opening of it.)
            const run = loop.filter((e) => !isWire(e));
            if (loop.length === run.length + 1 && loop.some((e) => isWire(e) && e.curve.type === 'arc') && straightRunOfOutline(mesh, f, run, pl.n, band)) continue;
            const on = new Set<Vertex>(mesh.getFaceVertices(f, 'all'));
            if (loop.every((e) => on.has(origin(e)))) return false;
        }
    }
    // (A free side counts as its face's side: a loop running round a
    // sheet in its own plane would lay a second face over it.)
    for (const h of loop) {
        if (isWire(h)) continue;
        for (const side of [h, h.twin!].filter((x) => x.face)) {
            const f = side.face!;
            const n = coplanar(f);
            if (!n) continue;
            // `side` runs along f's loop with f on its left (about n).
            const dir = side.vertex.position.clone().sub(origin(side).position).normalize();
            const into = n.clone().cross(dir);
            const mid = origin(side).position.clone().add(side.vertex.position).multiplyScalar(0.5);
            const step = TOLERANCES.sheetInsideProbeRel * scale;
            const probe = mid.clone().addScaledVector(into, step);
            if (insideLoop(poly, pl.n, probe)) return false;
            // The loop is on the other side of the edge. Inside f's outline
            // it is in one of f's holes: an opening, not filled (K9 row 2).
            const away = mid.clone().addScaledVector(into, -step);
            const outline = mesh.getFaceVertices(f, 'outer').map((v) => v.position);
            if (insideLoop(poly, pl.n, away) && insideLoop(outline, pl.n, away)) return false;
        }
    }
    // A face already running through the region the loop would fill (a wall
    // across a box an earlier wall crosses; `SheetCrossesFace`). Not a sheet
    // apart that passes through: it is cut there at commit (drawing 3680).
    return opts.crossed === true || !faceMeetsSheetInside(mesh, poly, pl.p, pl.n, band, TOLERANCES.sheetInsideProbeRel * scale, undefined, apartFromLoop(mesh, loop));
}

/**
 * Whether a face passes through the loop's plane along a line from one of
 * its corners to another it has no edge to: a second section through a solid
 * (the pentagons round two corners of an icosahedron) would cross the first.
 */
function crossesFromCornerToCorner(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], pl: Plane, band: number): boolean {
    const poly = loopPolygon(loop), corners = new Map<Face, number[]>();
    loop.forEach((h, i) => {
        const v = origin(h);
        for (const f of new Set(verticesAt(mesh, v.position, v).flatMap((w) => [...facesAt(mesh, w)]))) corners.set(f, [...corners.get(f) ?? [], i]);
    });
    for (const [f, at] of corners) {
        // (The line between the two runs inside the loop and the face: not along a side of the loop.)
        const between = (i: number, j: number): boolean => {
            const mid = origin(loop[i]).position.clone().lerp(origin(loop[j]).position, 0.5);
            return insideLoop(poly, pl.n, mid) && poly.every((q, k) => segmentDistance(mid, q, poly[(k + 1) % poly.length]) > band) && mesh.pointInFaceTrimmed(mid, f);
        };
        if (!at.some((i) => at.some((j) => j - i > 1 && j - i < loop.length - 1 && between(i, j)))) continue;
        // (A sheet of its own may pass through: neither is a section.)
        if (mesh.getFaceHalfEdges(f).every((h) => isOneFaced(h) && !edgeStoresRadialRing(h))) continue;
        const off = mesh.getFaceVertices(f).map((v) => v.position.clone().sub(pl.p).dot(pl.n));
        if (Math.min(...off) < -band && Math.max(...off) > band) return true;
    }
    return false;
}

/**
 * Whether a flat loop of loose lines and edges with faces may be a sheet of
 * its own, by {@link acceptLoop}'s rules when all its faced edges have two
 * faces; any other loop may.
 * @internal
 */
export function takesSheet(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): boolean {
    // (A line across an opening, the same face on both its sides, stays the opening's.)
    if (loop.some((h) => h.face !== null && h.face === h.twin!.face)) return false;
    if (loop.every(isWire)) return true;
    // (The arcs too: one over a drawn edge has two corners and no plane by them.)
    const pts = loopPolygon(loop);
    const band = planeBand(pts);
    const plane = planeOf(pts, band);
    if (!plane || crossesFromCornerToCorner(mesh, loop, plane, band)) return false;
    return loop.some(isOneFaced) || acceptLoop(mesh, loop, plane, band, { crossed: true });
}

/**
 * The shortest loop through `seed` of wires and shared edges in one plane
 * that {@link acceptLoop} accepts, as half-edges in order starting with
 * `seed` (each one's origin the previous one's end). `null` when none.
 */
function findLoop(mesh: HalfEdgeMesh, seed: HalfEdge, opts: SheetOptions): HalfEdge[] | null {
    const start = seed.vertex;
    const goal = origin(seed);
    if (start === goal) return null;
    const bound = mesh.loopWalkBound();
    interface Path { at: Vertex; edges: HalfEdge[]; seen: Set<Vertex> }
    let frontier: Path[] = [{ at: start, edges: [seed], seen: new Set([goal, start]) }];
    let expansions = 0;
    // An edge with a face of the loop's plane on both sides is on no loop
    // {@link acceptLoop} takes (one of the two is inside it): the search
    // stops there, and does not walk a floor divided into many faces.
    const divided = new Map<HalfEdge, Vector3 | null>();
    const divides = (h: HalfEdge, plane: Plane): boolean => {
        let n = divided.get(h);
        if (n === undefined) divided.set(h, n = dividedPlaneNormal(mesh, h));
        return n !== null && Math.abs(n.dot(plane.n)) > 1 - PAR;
    };
    while (frontier.length > 0) {
        const next: Path[] = [];
        for (const path of frontier) {
            if (path.edges.length >= MAX_LOOP_EDGES) continue;
            const pts = [goal.position, ...path.edges.map((h) => h.vertex.position)];
            const band = planeBand(pts);
            const pl = planeOf(pts, band);
            // (Every fan at a corner with a stored ring, ADR-110 D4.)
            for (const h of collectVertexFans(path.at, bound, 'SheetOnSharedEdge').flat()) {
                if (h === seed.twin || !loopable(h, opts.oneFaced === true)) continue;
                if (++expansions > MAX_EXPANSIONS) return null;
                const to = h.vertex;
                if (to !== goal && path.seen.has(to)) continue;
                const edges = [...path.edges, h];
                const all = [...pts, to.position];
                const b = planeBand(all);
                const plane = pl ?? planeOf(all, b);
                if (plane && (!all.every((q) => inPlane(plane, q, b)) || !edges.every((e) => curveInPlane(e, plane)))) continue;
                if (plane && (pl ? [h] : edges).some((e) => divides(e, plane))) continue;
                if (to === goal) {
                    if (plane && edges.length >= 3 && acceptLoop(mesh, edges, plane, b, opts)) return edges;
                    continue;
                }
                next.push({ at: to, edges, seen: new Set([...path.seen, to]) });
            }
        }
        frontier = next;
    }
    return null;
}

/**
 * Move the origin of the detached wire `h` from its vertex to `to`.
 * @internal
 */
export function moveWireOrigin(mesh: HalfEdgeMesh, h: HalfEdge, to: Vertex): void {
    const from = origin(h);
    if (from.halfEdge === h) {
        // (Alone in its ring, it may stand beside other fans of the corner.)
        from.halfEdge = h.rotationNext && h.rotationNext !== h ? h.rotationNext
            : collectVertexFans(from, mesh.loopWalkBound(), 'SheetOnSharedEdge').flat().find((x) => x !== h) ?? null;
    }
    removeFromRing(h);
    h.twin!.vertex = to;
    h.rotationNext = h;
    if (to.halfEdge) spliceRings(h, to.halfEdge);
    else to.halfEdge = h;
}

/**
 * Face the sheet: on the z = 0 sketch plane up (+Z, as every face drawn
 * on the ground); in the plane of a face beside a shared edge the way
 * that face does (the two read as one surface with no fold across the
 * edge); otherwise away from the solid, along the sum of the normals of
 * the faces on the shared edges. A sheet exactly across that sum keeps
 * the facing it closed with.
 */
function orientSheet(mesh: HalfEdgeMesh, face: Face, shared: readonly HalfEdge[], band: number): void {
    const verts = mesh.getFaceVertices(face);
    const n = vectorArea2(densifiedLoop(mesh, mesh.getFaceHalfEdges(face)));
    if (n.lengthSq() === 0) return;
    n.normalize();
    let want: Vector3 | null = null;
    if (verts.every((v) => Math.abs(v.position.z) <= band) && Math.abs(n.z) > 1 - PAR) {
        want = new Vector3(0, 0, 1);
    }
    if (!want) {
        for (const e of shared) {
            for (const f of [e.face!, e.twin!.face!]) {
                const fn = flatFaceNormal(mesh, f);
                if (fn && Math.abs(Math.abs(fn.dot(n)) - 1) < PAR) { want = fn; break; }
            }
            if (want) break;
        }
    }
    if (!want) {
        const o = new Vector3();
        for (const e of shared) {
            for (const f of [e.face!, e.twin!.face!]) {
                const fn = flatFaceNormal(mesh, f) ?? calculateNewellVector(mesh, mesh.getFaceVertices(f)).normalize();
                o.add(fn);
            }
        }
        if (Math.abs(o.dot(n)) > PAR * Math.max(1, o.length())) want = o;
    }
    if (want && want.dot(n) < 0) mesh.reverseFaceWinding(face);
}

/**
 * Heal `v` when it is a point splitting one straight edge and nothing
 * else: exactly two edges, straight, running on in a line, with the same
 * face on each side of both (the two halves of what was one edge). The
 * edge is made whole again (`killVertex` keeps the original two
 * half-edges) and all faces on it get back the descriptor the split
 * took (`SplitDescriptorMemo`). Returns whether it did.
 * @internal
 */
export function healPassThrough(mesh: HalfEdgeMesh, v: Vertex): boolean {
    const ring = collectVertexRing(v, mesh.loopWalkBound(), 'SheetOnSharedEdge');
    if (ring.length !== 2) return false;
    const [a, b] = ring;
    if (!a.twin || !b.twin || a.curve.type !== 'line' || b.curve.type !== 'line') return false;
    if (isWire(a) || isWire(b)) return false;
    if (a.face !== b.twin.face || a.twin.face !== b.face) return false;
    const da = a.vertex.position.clone().sub(v.position).normalize();
    const db = b.vertex.position.clone().sub(v.position).normalize();
    if (da.dot(db) > -1 + PAR) return false;
    const faces = facesAroundEdge(a);
    if (!mesh.killVertex(v)) return false;
    for (const f of faces) {
        if (!mesh.faces.has(f.id)) continue;
        const loop = mesh.getFaceHalfEdges(f);
        if (restoreSplitDowngrade(f, loop)) continue;
        if (f.surface.kind === 'ruled-chain') editLane().reconcileRuledChain(mesh, f);
        // (A triangle with the point on one side has four edges and was
        // described as a quad: it is a flat triangle again.)
        if (loop.length < 4 && f.surface.kind === 'ruled') f.surface = { kind: 'planar' };
    }
    return true;
}

/**
 * Record, on each edge of the sheet `face` that lies along an edge with a
 * face on each side, that edge's half-edge running the same way
 * (`HalfEdge.attachedToEdgeId`; ADR-110's migration reads it). The solid
 * edge must contain the sheet edge.
 * @internal
 */
export function recordSheetAttachments(mesh: HalfEdgeMesh, face: Face): void {
    const tol = activeWeldTolerance();
    for (const c of mesh.getFaceHalfEdges(face)) {
        if (c.curve.type !== 'line' || !c.twin || edgeStoresRadialRing(c)) continue;
        const p = origin(c).position;
        const q = c.vertex.position;
        const dir = q.clone().sub(p);
        const len = dir.length();
        if (len <= tol) continue;
        dir.divideScalar(len);
        const mid = p.clone().add(q).multiplyScalar(0.5);
        for (const item of mesh.spatialIndex.query(mid, tol)) {
            if (item.type !== 'edge') continue;
            const s = mesh.halfEdges.get(item.id);
            if (!s || !s.twin || !isShared(s) || s.face === face || s.twin.face === face) continue;
            const a = origin(s).position;
            const b = s.vertex.position;
            const sd = b.clone().sub(a);
            const sl = sd.length();
            if (sl <= tol) continue;
            sd.divideScalar(sl);
            if (Math.abs(Math.abs(sd.dot(dir)) - 1) > PAR) continue;
            const on = (x: Vector3) => {
                const t = x.clone().sub(a).dot(sd);
                return t >= -tol && t <= sl + tol && x.clone().sub(a).addScaledVector(sd, -t).length() <= tol;
            };
            if (!on(p) || !on(q)) continue;
            const same = sd.dot(dir) > 0 ? s : s.twin;
            c.attachedToEdgeId = same.id;
            c.twin.attachedToEdgeId = same.twin!.id;
            break;
        }
    }
}

/**
 * If one of the `drawn` half-edges closed a loop of wires and shared
 * edges (see the module note), make that loop a separate sheet and
 * return what was made; otherwise change nothing and return `null`.
 * @internal
 */
export function closeSheetOnSharedEdges(
    mesh: HalfEdgeMesh,
    drawn: readonly HalfEdge[],
    opts: SheetOptions = {},
): SheetOnSharedEdge | null {
    // A loop needs an edge with two faces: none without faces.
    if (mesh.faces.size < 2) return null;
    let loop: HalfEdge[] | null = null;
    const tried = new Set<HalfEdge>();
    for (const d of drawn) {
        if (!mesh.halfEdges.has(d.id) || !d.twin || tried.has(d) || tried.has(d.twin)) continue;
        tried.add(d);
        // Either way round, the shorter: a free side the loop runs along
        // has one direction only (the sheet's face is on its other half).
        for (const h of [d, d.twin]) {
            if (!loopable(h, opts.oneFaced === true)) continue;
            const found = findLoop(mesh, h, opts);
            // (A loop that runs out along an edge and back bounds no sheet.)
            // (Nor one that comes back to a point it passed, at another
            // corner there: two loops pinched at a parted corner.)
            if (found && !candidateLoopFoldsBack(found) && !revisitsPoint(found) && (!loop || found.length < loop.length)) loop = found;
        }
        if (loop) break;
    }
    return loop && sheetOnLoop(mesh, loop, opts);
}

/** Whether `loop` leaves one point twice (from two corners there). */
function revisitsPoint(loop: readonly HalfEdge[]): boolean {
    const tol = activeWeldTolerance();
    const at = loop.map(origin);
    return at.some((p, i) => at.some((q, j) => j > i && p !== q && p.position.distanceTo(q.position) <= tol));
}

/**
 * Whether an edge of `loop` runs through a corner of it other than its
 * ends: an arc, or a straight side through a corner where another sheet's
 * edge was parted from it (two sheets crossing at a point keep a vertex
 * each, ADR-110), which no split marks on the side (fuzz hunt bucket
 * fb386ba876).
 */
function edgeMeetsCorner(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): boolean {
    const tol = activeWeldTolerance();
    return loop.some((h) => loop.some((o) => {
        const p = o.vertex.position;
        return origin(h).position.distanceTo(p) > tol && h.vertex.position.distanceTo(p) > tol && distanceToEdgeCurve(mesh, h, p) <= tol;
    }));
}

/**
 * Put a sheet on the flat loop `loop` of wires, shared edges and free
 * sides (each one's origin the previous one's end): steps 1 and 2 of the
 * module note, with the loop known. `null` when a wire of it is threaded.
 * @internal
 */
export function sheetOnLoop(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], opts: SheetOptions = {}): SheetOnSharedEdge | null {
    // (A loop that comes back to a corner, round an island meeting its
    // outline there, is tried: its sides along the island are fixed, so a
    // sheet that would have to turn over to face the right way is not one.)
    if (new Set(loop.map(origin)).size < loop.length) {
        return tryOnMesh(mesh, [], (m) => sheetOnLoopOnce(m, loop.map((h) => m.halfEdges.get(h.id)!), opts));
    }
    return sheetOnLoopOnce(mesh, loop, opts);
}

function sheetOnLoopOnce(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], opts: SheetOptions): SheetOnSharedEdge | null {
    // (An arc of the loop can swing across one of its straight sides: that bounds no face.)
    if (loopSelfCrossing(mesh, loop) || loop.some((h) => isWire(h) && !isDetachedWire(h))) return null;
    // (Nor one that comes back to a point it passed, at a corner or along a side: two loops that touch there.)
    if (revisitsPoint(loop) || edgeMeetsCorner(mesh, loop)) return null;
    // (Nor an arc with a face across beside another edge of the loop between
    // its two corners: a digon, which no copy of the arc drawn again bounds.
    // A loop that comes back round such a digon island is not one.)
    if (new Set(loop.map(origin)).size === loop.length && loop.some((h) => h.curve.type === 'arc' && isOneFaced(h) && loop.some((o) => o !== h && origin(o) === h.vertex && o.vertex === origin(h)))) return null;
    const verts = loop.map(origin);
    const normal = newellOf(loopPolygon(loop)).normalize();
    const band = planeBand(verts.map((v) => v.position));
    const copies = new Map<Vertex, Vertex>();
    loop.forEach((h, i) => {
        // (Two vertices at one point, the loop running in to one and out of the other: one copy.)
        const v = origin(h), into = loop[(i + loop.length - 1) % loop.length].vertex;
        if (v === into && !onAFace(mesh, v)) return;
        // (A corner the loop comes back to, round an island that meets its outline there: one copy.)
        if (copies.has(v)) return;
        const c = mesh.addVertex(v.position.clone());
        if (v.tol !== undefined) c.tol = v.tol; // (A curve of the loop can end within it.)
        copies.set(into, c).set(v, c);
    });
    // The shared stretch drawn again between the copies, as wires, and the
    // face put on the loop directly (ADR-080 W19a): the loop is known, and
    // a face detection at a corner where other wires meet (a polyline the
    // loop crosses, in another plane) could trace another cycle.
    // (An arc with faces on both sides too: drawn again, the new face is one more use of it.)
    const shared = loop.filter((h) => isShared(h) || (h.curve.type === 'arc' && !!h.face && !!h.twin!.face && h.face !== h.twin!.face));
    // (A part of a divided opening may run along the open side of a face that is no joined sheet: read as the last look reads it.)
    const readOneFaced = opts.oneFaced === true || loop.some((h) => isOneFaced(h) && !isFreeSide(h));
    const oneFaced = readOneFaced ? loop.filter(isOneFaced) : [];
    const freeSides = readOneFaced ? [] : loop.filter(isFreeSide);
    // (Drawn before the loose lines come: an arc of the loop may join the same two corners.)
    const again = new Map<HalfEdge, HalfEdge>();
    // (Round a digon island the loop comes back round, or a digon loop of a line and an arc: its straight
    // side first, else drawn after the arc it would be the arc; then the arc beside it as a wire.)
    const pinched = new Set(verts).size < loop.length || (loop.length === 2 && loop.some((h) => h.curve.type === 'line')), all = [...shared, ...freeSides, ...oneFaced];
    for (const e of pinched ? [...all.filter((h) => h.curve.type === 'line'), ...all.filter((h) => h.curve.type !== 'line')] : all) {
        const from = copies.get(origin(e))!, to = copies.get(e.vertex)!;
        const beside = pinched && e.curve.type === 'arc' && mesh.findHalfEdge(from, to);
        again.set(e, e.curve.type !== 'arc' ? mesh.makeFaceEdge(from, to, true)
            : beside ? arcBesideWire(mesh, from, to, e.curve) : makeArcEdge(mesh, from, to, e.curve, true, true));
    }
    const stranded = new Set<Vertex>();
    for (const h of loop) {
        if (!isWire(h)) continue;
        const o = origin(h);
        const d = h.vertex;
        if (copies.has(o)) { moveWireOrigin(mesh, h, copies.get(o)!); stranded.add(o); }
        if (copies.has(d)) { moveWireOrigin(mesh, h.twin!, copies.get(d)!); stranded.add(d); }
    }
    // A loose line lying in the loop, from a corner given a copy (another
    // sheet's corner the loop runs through), goes with the copy: the face
    // holds it in its region, as it holds a line drawn into it. Left at the
    // corner, the face would lie over the line, and a line or arc drawn on
    // it later would lay faces over the face (fuzz hunt bucket 8c3d4ee269).
    carryLooseLinesInside(mesh, verts, loopPolygon(loop), normal, band, copies, stranded);
    const face = faceOnWireHalfEdges(mesh, loop.map((h) => again.get(h) ?? h), 'closeSheetOnSharedEdges');
    orientSheet(mesh, face, shared, band);
    // (Along edges with one face, it faces the way that takes the most free
    // sides: those of faces in its own plane, when there are any. Two faces
    // of one plane wound against each other cannot be read as one plane.)
    const own = flatFaceNormal(mesh, face);
    const beside = oneFaced.map((e) => (e.face ? e.twin! : e));
    const level = beside.filter((e) => {
        const n = own && flatFaceNormal(mesh, e.twin!.face!);
        return !!n && Math.abs(n.dot(own)) > 1 - PAR;
    });
    const free = level.length > 0 ? level : beside;
    // (Beside a face of its own plane, where it runs both ways between two
    // corners, a digon, by the edge drawn again: both of its edges join the
    // same two corners.)
    const halves = new Set(mesh.getFaceHalfEdges(face));
    const runs = new Set([...halves].map((h) => `${origin(h).id}>${h.vertex.id}`));
    const runsAlong = (e: HalfEdge): boolean => {
        const [a, b] = [copies.get(origin(e))!.id, copies.get(e.vertex)!.id];
        const c = level.length > 0 && runs.has(`${b}>${a}`) ? again.get(e) ?? again.get(e.twin!)?.twin : undefined;
        return c ? halves.has(c) : runs.has(`${a}>${b}`);
    };
    if (free.filter(runsAlong).length * 2 < free.length) mesh.reverseFaceWinding(face);
    // ADR-110 phase 4 — each sheet edge along a shared edge becomes a use
    // of that edge: its ends merge into the solid's (`addEdgeUse`), so the
    // sheet is attached there. The sheet halves are found before any join
    // merges a copy away.
    const uses = new Map<HalfEdge, HalfEdge>();
    const ops = opts.join === false ? null : radialEdgeOpsOrNull();
    if (ops) {
        const pairs = [...shared, ...oneFaced].map((e) => ({ e, c: again.get(e) }));
        for (const { e, c } of pairs) {
            if (!c || !c.twin) continue;
            try {
                ops.addEdgeUse(mesh, e, c.face ? c : c.twin, readOneFaced);
            } catch (err) {
                if (!(err instanceof ops.EdgeUseRejection)) throw err;
                continue;
            }
            uses.set(e, c);
            uses.set(e.twin!, c.twin);
        }
    }
    // A free side the loop ran along: the sheet's edge there is welded
    // onto it (`fuseOntoFreeSide`), the copies at its ends into the
    // vertices they copied.
    for (const e of freeSides) {
        const ends = [origin(e), e.vertex];
        for (const v of [...ends]) {
            const c = copies.get(v);
            if (c && c !== v && mesh.vertices.get(c.id) === c && !weldOpenCorners(mesh, c, v)) ends.push(c);
        }
        // (Read off the face's loop: at a corner with a stored ring, the
        // vertex ring is one fan of several.)
        const c = mesh.getFaceHalfEdges(face).find((h) => ends.includes(origin(h)) && ends.includes(h.vertex));
        if (!c || fuseOntoFreeSide(mesh, c, e) || !ops) continue;
        // (The two faces turned opposite ways, or lie apart in a corner's
        // ring: two uses of one edge.)
        try {
            ops.addEdgeUse(mesh, e, c, true);
        } catch (err) {
            if (!(err instanceof ops.EdgeUseRejection)) throw err;
        }
    }
    // A point the gesture split on a shared edge is healed when nothing
    // was joined there (a joined corner holds the sheet's fan).
    const joinedEnds = new Set<Vertex>();
    for (const e of uses.keys()) { joinedEnds.add(e.vertex); joinedEnds.add(origin(e)); }
    // (Kept where the edge crosses the loop in the loop's plane: healed, two
    // edges of the plane would cross with no point there.)
    const edgeCrossesLoop = (v: Vertex): boolean => {
        const at = copies.get(v);
        const runsAlong = (p: Vector3, q: Vector3): boolean => Math.abs(p.dot(q)) > 1 - PAR;
        const from = (x: HalfEdge): Vector3 => x.vertex.position.clone().sub(origin(x).position).normalize();
        const d = v.halfEdge && from(v.halfEdge);
        return !!d && Math.abs(d.dot(normal)) < PAR
            && !mesh.getFaceHalfEdges(face).some((h) => (origin(h) === at || h.vertex === at) && runsAlong(d, from(h)));
    };
    const healed: string[] = [];
    for (const v of stranded) {
        if (joinedEnds.has(v) || !mesh.vertices.has(v.id) || edgeCrossesLoop(v)) continue;
        if (healPassThrough(mesh, v)) healed.push(v.id);
    }
    recordSheetAttachments(mesh, face);
    return { face, copies, healed, uses };
}

// ---------------------------------------------------------------------------
// A closed polygon drawn whole (the Rectangle tool)
// ---------------------------------------------------------------------------

/**
 * Does a side of the closed polygon `corners` lie along an edge that has
 * a face on each side? The cheap test a whole-polygon tool runs before it
 * looks further (see {@link sheetTemplateOf}).
 * @internal
 */
export function polygonTouchesSharedEdge(mesh: HalfEdgeMesh, corners: readonly Vector3[]): boolean {
    const tol = activeWeldTolerance();
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % corners.length];
        if (a.distanceTo(b) <= tol) continue;
        const e = mesh.findEdgeAtPoint(a.clone().add(b).multiplyScalar(0.5), tol);
        if (!e || !isShared(e)) continue;
        const d = e.vertex.position.clone().sub(origin(e).position).normalize();
        const s = b.clone().sub(a).normalize();
        if (Math.abs(Math.abs(d.dot(s)) - 1) < PAR) return true;
    }
    return false;
}

/**
 * One corner of a sheet to draw again in another mesh.
 * @internal
 */
export interface SheetCorner {
    position: Vector3;
    /** A copy of a point on a face: drawn as a new vertex. */
    copy: boolean;
    /** The vertex's id, when it is not a copy. */
    id: string | null;
}

/**
 * A sheet as positions, to be drawn again ({@link drawSheetFromTemplate}).
 * @internal
 */
export interface SheetTemplate {
    corners: SheetCorner[];
    normal: Vector3;
}

/**
 * The sheet `sheet` made in `mesh`, as a template: its corners in loop
 * order, which were copies, and its facing.
 * @internal
 */
export function sheetTemplateOf(mesh: HalfEdgeMesh, sheet: SheetOnSharedEdge): SheetTemplate {
    const copies = new Set(sheet.copies.values());
    const verts = mesh.getFaceVertices(sheet.face);
    return {
        corners: verts.map((v) => ({ position: v.position.clone(), copy: copies.has(v), id: copies.has(v) ? null : v.id })),
        normal: calculateNewellVector(mesh, verts).normalize(),
    };
}

/**
 * Draw the sheet `template` into `mesh` without touching anything that
 * has a face: copies are new vertices, every other corner is the vertex
 * of that id when `mesh` has it, else `resolve(position)`. The sides are
 * plain edges (no crossings: the template was made by the drawing path,
 * which already split at them), and the face is put on them directly
 * (`faceOnWireLoop`), then turned to face the template's way. Returns the
 * sheet's face. Throws when a side is not a wire (it already bounds a
 * face).
 * @internal
 */
export function drawSheetFromTemplate(
    mesh: HalfEdgeMesh,
    template: SheetTemplate,
    resolve: (p: Vector3) => Vertex,
    opts: SheetOptions = {},
): Face {
    const verts = template.corners.map((c) => {
        if (c.copy) return mesh.addVertex(c.position.clone());
        return (c.id ? mesh.vertices.get(c.id) : undefined) ?? resolve(c.position.clone());
    });
    for (let i = 0; i < verts.length; i++) mesh.makeFaceEdge(verts[i], verts[(i + 1) % verts.length], true);
    // A side along an edge already there, from the same corner, is seated
    // beside the sheet's other side in that corner's ring.
    seatSheetSidesAtCorners(mesh, verts);
    const face = faceOnWireLoop(mesh, verts, 'drawSheetFromTemplate');
    if (calculateNewellVector(mesh, mesh.getFaceVertices(face)).dot(template.normal) < 0) mesh.reverseFaceWinding(face);
    recordSheetAttachments(mesh, face);
    // ADR-110 phase 4 — joined onto the edges it stands on, through the
    // records just written (a side along part of an edge splits it).
    const ops = opts.join === false ? null : radialEdgeOpsOrNull();
    if (ops) ops.joinRecordedSheets(mesh, mesh.getFaceHalfEdges(face));
    return face;
}

// ---------------------------------------------------------------------------
// Drawing from a point on an edge a sheet shares with a solid
// ---------------------------------------------------------------------------

/**
 * A sheet's edge along a solid's edge lies on it, so a click on either
 * finds the edge that was there first (`findEdgeAtPoint` keeps the first
 * of equally near edges: the solid's) and splits it. A line from there to
 * a point of the sheet would then run from the solid to the sheet, a
 * wire joining two things that only touch, instead of dividing the
 * sheet. The coincident VERTICES of the two are sorted out by
 * `resolveCoincidentEndpoints`; this does the same for a point split on a
 * coincident EDGE.
 *
 * When the line's ends share no face, and an end is a point splitting one
 * straight edge (it has nothing else), and another edge runs through the
 * same point along the same line whose faces include one at the other
 * end, that other edge is split there instead and the first point is
 * healed (`healPassThrough`). Returns the ends to draw between; `[v1, v2]`
 * unchanged otherwise (always, in a mesh with no coincident edges).
 * @internal
 */
export function resolveCoincidentEdgeEndpoints(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): [Vertex, Vertex] {
    if (v1 === v2) return [v1, v2];
    const f1 = facesAt(mesh, v1);
    const f2 = facesAt(mesh, v2);
    for (const f of f1) if (f2.has(f)) return [v1, v2];
    const a = rehome(mesh, v1, f2) ?? v1;
    const b = rehome(mesh, v2, a === v1 ? f1 : facesAt(mesh, a)) ?? v2;
    return [a, b];
}

function rehome(mesh: HalfEdgeMesh, v: Vertex, wanted: Set<Face>): Vertex | null {
    if (wanted.size === 0) return null;
    const ring = collectVertexRing(v, mesh.loopWalkBound(), 'SheetOnSharedEdge');
    if (ring.length !== 2 || ring.some((h) => h.curve.type !== 'line' || isWire(h))) return null;
    const dir = ring[0].vertex.position.clone().sub(v.position).normalize();
    if (dir.dot(ring[1].vertex.position.clone().sub(v.position).normalize()) > -1 + PAR) return null;
    const tol = activeWeldTolerance();
    const p = v.position;
    for (const item of mesh.spatialIndex.query(p, tol)) {
        if (item.type !== 'edge') continue;
        const e = mesh.halfEdges.get(item.id);
        if (!e || !e.twin || e.curve.type !== 'line') continue;
        if (e.vertex === v || origin(e) === v) continue;
        const faces = [e.face, e.twin.face].filter((f): f is Face => !!f);
        if (!faces.some((f) => wanted.has(f))) continue;
        const a = origin(e).position;
        const d = e.vertex.position.clone().sub(a);
        const len = d.length();
        if (len <= 2 * tol) continue;
        d.divideScalar(len);
        if (Math.abs(Math.abs(d.dot(dir)) - 1) > PAR) continue;
        const t = p.clone().sub(a).dot(d);
        if (t <= tol || t >= len - tol) continue;
        if (p.clone().sub(a).addScaledVector(d, -t).length() > tol) continue;
        const w = mesh.splitEdge(e, p.clone());
        healPassThrough(mesh, v);
        return w;
    }
    return null;
}
