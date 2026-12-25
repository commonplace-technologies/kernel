/**
 * Turn over a sheet drawn on its own, or take out a provisional lid, when a
 * loop being closed needs the other side of their edges.
 *
 * A face that closes through fresh vertices takes its winding from the
 * direction it was drawn in. Two such faces drawn apart (a box's floor and
 * its top, both counter-clockwise about +Z) are wound opposite ways round
 * the solid they will bound, so every wall between them needs a half-edge
 * one of them already owns, and no wall closes. Nothing is corrupt: the
 * walls are simply missing. The same holds for any sheet (a set of faces
 * joined along edges) whose outline is all wires: the house's gables drawn
 * first, or its roof drawn before its outline.
 *
 * Two rules, both run by `makeFaceEdge` before face detection walks a new
 * edge:
 *
 * - {@link reorientSheetsToClose}: find the shortest flat loop through the
 *   new edge. If it is blocked only by free sheets' windings, turn them
 *   over (the side that leaves the faces involved facing away from the
 *   geometry around them); if by a provisional lid (`Face.lid`: the face
 *   `detectFace` closed across a flat outline whose neighbors all face
 *   away, such as the eaves of a hip roof drawn before its walls), take the
 *   lid out. Then detect; if nothing closes, put everything back.
 * - {@link orientSheetsAlongSkewLoop}: once a new edge's first side has
 *   closed a face, if the loop its second side would walk is skew and runs
 *   along two or more free sheets that do not face the same way round the
 *   geometry between them, turn over the ones facing the others (the face
 *   just closed may be a sheet wound against one it now touches).
 *
 * Scope: flat loops of at most {@link MAX_LOOP_EDGES} edges; free sheets
 * only (a face set with a face across any of its outline edges is never
 * turned over: that would turn part of a solid inside out). A sheet that
 * touches another face only at a corner is turned over by
 * {@link reorientSheetsToClose} (the corner's ring keeps its gaps), not by
 * {@link orientSheetsAlongSkewLoop}.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexFans, edgeStoresRadialRing } from './RadialRingCore';
import { tryOnMesh } from './LiveSpeculation';
import { candidateLoopIsPlanar, walkCandidateLoop } from './FaceDetection';
import { threadVertexFromRing } from './VertexRing';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { reverseFreeSheet } from './MeshReverse';

/** The longest loop looked for, in edges. A wall, a gable, a roof slope. */
const MAX_LOOP_EDGES = 12;
/** Vertices visited by the loop search before it gives up. */
const SEARCH_BUDGET = 4000;

interface Plan {
    readonly sheets: Face[];
    /** Provisional lids (`Face.lid`) the loop takes out. */
    readonly lids: Face[];
    readonly score: number;
    readonly flippedFaces: number;
    readonly length: number;
}

/**
 * After `h1` (a new edge, no face on either side) closed nothing: turn over
 * the free sheets that block a flat loop through it, and run `redetect`.
 * Returns `true` when a face now lies on either side of `h1`; otherwise the
 * sheets are turned back and it returns `false`.
 *
 * @internal
 */
export function reorientSheetsToClose(mesh: HalfEdgeMesh, h1: HalfEdge, redetect: () => void): boolean {
    const h2 = h1.twin;
    if (!h2 || h1.face !== null || h2.face !== null || mesh.faces.size === 0) return false;
    // A loop through the new edge needs another edge at each of its ends.
    if (h1.rotationNext === h1 || h2.rotationNext === h2) return false;
    const plan = planReorientation(mesh, h1);
    // No flat loop, or the shortest closes as things lie: face detection
    // as usual.
    if (!plan || (plan.sheets.length === 0 && plan.lids.length === 0)) return false;
    if (!plan.lids.some((f) => sharesAnEdge(mesh, f))) return turnAndDetect(mesh, h1, plan, redetect);
    return tryOnMesh(mesh, [], () => (turnAndDetect(mesh, h1, plan, redetect) ? true : null)) === true;
}

/** Carry out `plan` and run `redetect`; `false`, and everything put back, when no face came to lie beside `h1`. */
function turnAndDetect(mesh: HalfEdgeMesh, h1: HalfEdge, plan: Plan, redetect: () => void): boolean {
    // A lid comes out first: its loop is left as the outline of the faces
    // around it, which the loop being closed then shares.
    const taken: TakenLid[] = [];
    for (const lid of plan.lids) {
        if (!mesh.faces.has(lid.id) || !lid.outerLoop) continue;
        taken.push({ face: lid, loop: mesh.getFaceHalfEdges(lid) });
        mesh.deleteEntities(new Set([lid.id]));
    }
    const turned: Face[] = [];
    const putBack = (): void => {
        for (const g of turned.reverse()) reverseFreeSheet(mesh, g, true);
        for (const lid of taken) restoreLid(mesh, lid);
    };
    for (const f of plan.sheets) {
        if (!mesh.faces.has(f.id) || !reverseFreeSheet(mesh, f, true)) {
            putBack();
            return false;
        }
        turned.push(f);
    }
    redetect();
    if (h1.face !== null || h1.twin?.face) return true;
    putBack();
    return false;
}

/**
 * After a draw left `drawn` as lines (a wire each, no face either side):
 * when one of their corners is a corner of a provisional lid (`Face.lid`,
 * nothing drawn on it), take those lids out and run `fill`. The loop the
 * draw closed met a solid only at that corner, which a face may not do
 * (a sheet touching a closed solid at a point, ADR-034); with the lid out
 * the solid is an open cap there, as it was before the lid closed it, and
 * the loop closes beside it (an icosahedron drawn face by face: a
 * triangle drawn at a corner of the five-triangle cap the lid closed was
 * left as lines, and nothing filled it later). Returns `true` when a face
 * now lies beside a drawn edge; otherwise the lids are put back.
 * @internal
 */
export function closeBesideCornerLids(mesh: HalfEdgeMesh, drawn: readonly HalfEdge[], fill: () => void): boolean {
    const isLine = (h: HalfEdge): boolean => !!h.twin && h.face === null && h.twin.face === null;
    if (drawn.length === 0 || !drawn.every(isLine)) return false;
    const lids = new Set<Face>();
    for (const h of drawn) for (const v of [h.vertex, h.twin!.vertex]) for (const f of lidsAtCorner(v)) lids.add(f);
    if (lids.size === 0) return false;
    if (![...lids].some((f) => sharesAnEdge(mesh, f))) return closeWithoutLids(mesh, drawn, lids, fill);
    return tryOnMesh(mesh, [], () => (closeWithoutLids(mesh, drawn, lids, fill) ? true : null)) === true;
}

/**
 * Does `lid` lie on an edge three or more faces share? Such a lid cannot
 * be put back on its loop alone ({@link restoreLid}): the edge's ring closed
 * without it when it was taken out. The whole try is rolled back instead.
 */
function sharesAnEdge(mesh: HalfEdgeMesh, lid: Face): boolean {
    return lid.outerLoop !== null && mesh.getFaceHalfEdges(lid).some(edgeStoresRadialRing);
}

/** {@link closeBesideCornerLids} with the lids found: taken out, `fill` run, and put back when it closed nothing. */
function closeWithoutLids(mesh: HalfEdgeMesh, drawn: readonly HalfEdge[], lids: ReadonlySet<Face>, fill: () => void): boolean {
    const taken: TakenLid[] = [];
    for (const lid of lids) {
        if (!mesh.faces.has(lid.id) || !lid.outerLoop) continue;
        taken.push({ face: lid, loop: mesh.getFaceHalfEdges(lid) });
        mesh.deleteEntities(new Set([lid.id]));
    }
    fill();
    if (drawn.some((h) => mesh.halfEdges.get(h.id) === h && (h.face !== null || h.twin?.face))) return true;
    for (const lid of taken) restoreLid(mesh, lid);
    return false;
}

/** The provisional lids (nothing drawn on them) with a corner at `v`. */
function lidsAtCorner(v: Vertex): Face[] {
    const out = new Set<Face>();
    const start = v.halfEdge;
    let h: HalfEdge | null = start;
    for (let k = 0; h && k < MAX_RING; k++) {
        for (const f of [h.face, h.twin?.face]) if (f?.lid && f.innerLoops.length === 0) out.add(f);
        h = h.rotationNext;
        if (h === start) break;
    }
    return [...out];
}

/** The most edges read round one corner ({@link lidsAtCorner}). */
const MAX_RING = 256;

/** A provisional lid taken out, with its loop in order. */
interface TakenLid {
    readonly face: Face;
    readonly loop: readonly HalfEdge[];
}

/**
 * Put a lid taken out back on its own loop, the same face. While the lid
 * was out its edges were wires, and the vertex rings may have taken its
 * loop apart, so a ring walk from one of its half-edges need not come back
 * round it: face detection from there lost the lid. Its halves are labeled
 * again and the loop re-threaded from the rings. A loop a face took a half
 * of meanwhile (the sheets turned back over made it) is left as it is.
 */
function restoreLid(mesh: HalfEdgeMesh, lid: TakenLid): void {
    if (mesh.faces.has(lid.face.id)) return;
    if (lid.loop.some((h) => mesh.halfEdges.get(h.id) !== h || h.face !== null)) return;
    for (const h of lid.loop) h.face = lid.face;
    lid.face.outerLoop = lid.loop[0];
    lid.face.innerLoops = [];
    mesh.faces.set(lid.face.id, lid.face);
    const bound = mesh.loopWalkBound();
    for (const v of new Set(lid.loop.map((h) => h.vertex))) threadVertexFromRing(v, bound, 'reorientSheetsToClose');
    mesh.indexFace(lid.face);
}

/** The best plan for `h1`, or `null`. Exported for the tests.
 * @internal */
export function planReorientation(mesh: HalfEdgeMesh, h1: HalfEdge): Plan | null {
    const v1 = h1.twin!.vertex;
    const v2 = h1.vertex;
    const bound = mesh.loopWalkBound();
    const neighbors = new Map<Vertex, Vertex[]>();
    const neighborsOf = (v: Vertex): Vertex[] => {
        let out = neighbors.get(v);
        if (!out) {
            out = [];
            for (const fan of collectVertexFans(v, bound, 'reorientSheetsToClose')) {
                for (const h of fan) {
                    if (h === h1.twin || h === h1) continue;
                    if (!out.includes(h.vertex)) out.push(h.vertex);
                }
            }
            neighbors.set(v, out);
        }
        return out;
    };

    const sheetOf = sheetCache();
    const centroid = componentCentroid(v1, neighborsOf);
    let best: Plan | null = null;
    let budget = SEARCH_BUDGET;

    // Depth-first over simple paths v2 → … → v1 that stay in one plane
    // with the new edge; each closes a flat loop through it.
    const path: Vertex[] = [v2];
    const onPath = new Set<Vertex>([v1, v2]);
    let plane: { origin: Vector3; normal: Vector3 } | null = null;
    const loopScale = (extra: Vertex): number => scaleFor([...path, extra, v1].map((v) => v.position));

    const visit = (): void => {
        if (--budget < 0) return;
        if (best && path.length + 1 > best.length) return;
        const tip = path[path.length - 1];
        for (const n of neighborsOf(tip)) {
            if (n === v1 && path.length >= 2) {
                if (plane === null) continue;
                const loop = [v1, ...path];
                const plan = assess(mesh, loop, sheetOf, centroid);
                if (plan && (best === null || better(plan, best))) best = plan;
                continue;
            }
            if (onPath.has(n) || path.length + 1 >= MAX_LOOP_EDGES) continue;
            const saved = plane;
            if (plane) {
                const band = planarityBand(loopScale(n), getPlanarityRel());
                if (Math.abs(n.position.clone().sub(plane.origin).dot(plane.normal)) > band) continue;
            } else {
                const a = v1.position;
                const normal = v2.position.clone().sub(a).cross(n.position.clone().sub(a));
                const span = scaleFor([v1, v2, n].map((v) => v.position));
                // Collinear so far: keep going until a corner sets the plane.
                if (normal.length() > planarityBand(span, getPlanarityRel()) * span) {
                    plane = { origin: a.clone(), normal: normal.normalize() };
                }
            }
            path.push(n);
            onPath.add(n);
            visit();
            path.pop();
            onPath.delete(n);
            plane = saved;
        }
    };
    visit();
    return best;
}

/**
 * Whether {@link planReorientation}, for a new edge `v1 v2` not yet in the
 * mesh, could ask for anything: a loop it reads has at most
 * {@link MAX_LOOP_EDGES} edges, from `v2` back to `v1`, and its plan turns
 * a sheet over or takes a lid out only where an edge of the loop has a
 * face. So when no edge that near `v2` has one (a rectangle drawn as wires
 * inside a face), it cannot. `true` (read the plan) when the walk passes
 * {@link SEARCH_BUDGET} vertices, as the plan's own search would.
 * @internal
 */
export function reorientingMayApply(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): boolean {
    if (!v1.halfEdge || !v2.halfEdge) return false;
    const bound = mesh.loopWalkBound();
    const depth = new Map<Vertex, number>([[v2, 0]]);
    const queue: Vertex[] = [v2];
    for (let i = 0; i < queue.length; i++) {
        if (i > SEARCH_BUDGET) return true;
        const v = queue[i];
        const d = depth.get(v)!;
        for (const fan of collectVertexFans(v, bound, 'reorientingMayApply')) {
            for (const h of fan) {
                if (h.face || h.twin?.face) return true;
                if (d + 1 >= MAX_LOOP_EDGES || depth.has(h.vertex)) continue;
                depth.set(h.vertex, d + 1);
                queue.push(h.vertex);
            }
        }
    }
    return false;
}

function better(a: Plan, b: Plan): boolean {
    if (a.length !== b.length) return a.length < b.length;
    // A loop that closes as things lie wins; then one that takes out no lid.
    const still = (p: Plan): boolean => p.sheets.length === 0 && p.lids.length === 0;
    if (still(a) !== still(b)) return still(a);
    if ((a.lids.length === 0) !== (b.lids.length === 0)) return a.lids.length === 0;
    if (a.score !== b.score) return a.score > b.score;
    return a.flippedFaces < b.flippedFaces;
}

/**
 * Can the loop `loop[0] → loop[1] → … → loop[0]` (its first edge the new
 * one) be closed, in either direction, by turning over free sheets? The
 * better direction's plan, or `null`.
 */
function assess(
    mesh: HalfEdgeMesh,
    loop: readonly Vertex[],
    sheetOf: (f: Face) => Set<Face>,
    centroid: Vector3,
): Plan | null {
    let best: Plan | null = null;
    for (const order of [loop, [loop[0], ...loop.slice(1).reverse()]]) {
        const needed: HalfEdge[] = [];
        for (let i = 0; i < order.length; i++) {
            const h = mesh.findHalfEdge(order[i], order[(i + 1) % order.length]);
            if (!h || !h.twin) return null;
            needed.push(h);
        }
        const flip = new Set<Set<Face>>();
        const lids = new Set<Face>();
        let ok = true;
        for (const h of needed) {
            if (h.face === null) continue;
            // Owned by a face: a sheet's outline edge can be freed by
            // turning the sheet over, and a provisional lid's by taking the
            // lid out (one with something drawn on it stays).
            if (h.twin!.face === null) flip.add(sheetOf(h.face));
            else if (h.face.lid && h.face.innerLoops.length === 0) lids.add(h.face);
            else { ok = false; break; }
        }
        if (!ok) continue;
        // Turning a sheet over must not take a half-edge the loop needs
        // that is free now.
        for (const h of needed) {
            if (h.face === null && h.twin!.face !== null) {
                for (const s of flip) if (s.has(h.twin!.face)) ok = false;
            }
        }
        if (!ok) continue;

        // Score: how far the faces involved face away from the geometry
        // around them, once turned (area-weighted). A closed convex solid
        // scores highest right side out.
        let score = 0;
        const counted = new Set<Face>();
        const add = (f: Face, sign: number): void => {
            if (counted.has(f)) return;
            counted.add(f);
            const vs = mesh.getFaceVertices(f, 'outer').map((v) => v.position);
            score += sign * facing(vs, centroid);
        };
        for (const s of flip) for (const f of s) add(f, -1);
        for (const h of needed) {
            const across = h.twin!.face;
            if (across) add(across, 1);
        }
        score += facing(order.map((v) => v.position), centroid);
        let flippedFaces = 0;
        for (const s of flip) flippedFaces += s.size;
        const plan: Plan = {
            sheets: [...flip].map((s) => s.values().next().value as Face),
            lids: [...lids],
            score,
            flippedFaces,
            length: order.length,
        };
        if (best === null || better(plan, best)) best = plan;
    }
    return best;
}

/** Area-weighted: the loop's vector area dotted with the way out from `centroid`. */
function facing(points: readonly Vector3[], centroid: Vector3): number {
    const n = new Vector3();
    const c = new Vector3();
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
        c.add(a);
    }
    c.multiplyScalar(1 / Math.max(points.length, 1));
    return n.dot(c.sub(centroid));
}

/** The sheet of each face (the faces joined to it along edges), memoized. */
function sheetCache(): (f: Face) => Set<Face> {
    const of = new Map<Face, Set<Face>>();
    return (face: Face): Set<Face> => {
        const known = of.get(face);
        if (known) return known;
        const sheet = new Set<Face>();
        const queue: Face[] = [face];
        while (queue.length > 0) {
            const f = queue.pop()!;
            if (sheet.has(f)) continue;
            sheet.add(f);
            for (const start of [f.outerLoop, ...f.innerLoops]) {
                if (!start) continue;
                let h: HalfEdge = start;
                let steps = 0;
                do {
                    const across = h.twin?.face;
                    if (across && !sheet.has(across)) queue.push(across);
                    if (!h.next || ++steps > 100000) break;
                    h = h.next;
                } while (h !== start);
            }
        }
        for (const f of sheet) of.set(f, sheet);
        return sheet;
    };
}

/** The centroid of the vertices joined to `start` by edges. */
function componentCentroid(start: Vertex, neighborsOf: (v: Vertex) => Vertex[]): Vector3 {
    const seen = new Set<Vertex>([start]);
    const queue: Vertex[] = [start];
    const sum = new Vector3();
    while (queue.length > 0) {
        const v = queue.pop()!;
        sum.add(v.position);
        for (const n of neighborsOf(v)) {
            if (!seen.has(n)) { seen.add(n); queue.push(n); }
        }
    }
    return sum.multiplyScalar(1 / seen.size);
}

/**
 * Before face detection walks a side of a new edge that has no face yet
 * (`HalfEdgeMesh.detectFacePair` calls it for the second side, once the
 * first has closed a face): when the loop on that side is skew (more than
 * four corners not in one plane) and runs along the outlines of two or more
 * free sheets that do not face the same way round the geometry between
 * them (one faces the others, another faces away), turn over the ones that
 * face the others.
 *
 * Such a loop exists only because the sheets are wound against each other:
 * the face the first side just closed is a sheet, and the second side's
 * loop runs along it and an older sheet wound the other way. Wound
 * consistently, that loop does not close and the faces that belong there
 * do as they are drawn. Returns whether a sheet was turned over.
 *
 * @internal
 */
export function orientSheetsAlongSkewLoop(mesh: HalfEdgeMesh, sides: readonly HalfEdge[]): boolean {
    if (mesh.faces.size < 2) return false;
    const sheetOf = sheetCache();
    for (const side of sides) {
        const twin = side.twin;
        if (!twin || side.face !== null || side.rotationNext === side || twin.rotationNext === twin) continue;
        const loop = walkCandidateLoop(mesh, side);
        if (!loop || loop.length <= 4 || loop.some((e) => e.face !== null)) continue;
        if (candidateLoopIsPlanar(mesh, loop)) continue;
        const sheets: Set<Face>[] = [];
        for (const e of loop) {
            const across = e.twin?.face;
            if (!across) continue;
            const s = sheetOf(across);
            if (!sheets.includes(s)) sheets.push(s);
        }
        if (sheets.length < 2) continue;
        const towards = sheets.map((s, i) => {
            const others = new Vector3();
            let n = 0;
            sheets.forEach((t, j) => {
                if (j === i) return;
                for (const f of t) for (const v of mesh.getFaceVertices(f, 'outer')) { others.add(v.position); n++; }
            });
            others.multiplyScalar(1 / Math.max(n, 1));
            let score = 0;
            for (const f of s) score -= facing(mesh.getFaceVertices(f, 'outer').map((v) => v.position), others);
            return score; // > 0: the sheet faces the others.
        });
        if (!towards.some((x) => x < 0) || !towards.some((x) => x > 0)) continue;
        const turned: Face[] = [];
        sheets.forEach((s, i) => {
            if (towards[i] > 0) {
                const f = s.values().next().value as Face;
                if (reverseFreeSheet(mesh, f)) turned.push(f);
            }
        });
        return turned.length > 0;
    }
    return false;
}
