/**
 * Edits inside one flat face through an arrangement of that face (plan
 * 080): the imprint's cuts (`half-edge/Imprint.ts`, P5), every curve it
 * planned on the face in one mutation, so curves that cross each other are
 * cut where they cross; and the split along one line or curve (P8,
 * `half-edge/FlatFaceSplit.ts`). The face's pieces derive from the cells
 * (`runSync`), with the cluster gates every other flat edit has
 * (`validateClusterSync`). The ends on the face's loops are vertices of
 * the mesh before this runs, so no edge the face shares with another is
 * split here, and the faces beside it in its plane are not read. `null`
 * leaves the mesh as it was: the imprint then cuts stretch by stretch,
 * and the split goes by region (`HalfEdgeMesh.splitFace`).
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { collectVertexRing, spliceRings } from '../half-edge/VertexRing';
import type { Vector3 } from '../math/linear';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { setOuterLoop, setOutgoing } from '../half-edge/LinkSplice';
import { registerFlatFaceSplit } from '../half-edge/FlatFaceSplit';
import { adoptFaceCluster } from './ClusterAdoption';
import { validateClusterSync } from './ClusterSync';
import { curvedStructureOk, planeTolerance, runSync } from './ArrangementSync';
import { collectCluster, planeDistance, projectToPlane } from './PlanarClusters';
import { curveTo2D } from './CurveFrame';
import { isClosedCurve, type Curve2D } from './Curve2D';
import { tallyEngine } from './EngineTally';
import { isClearChord } from './ClearChord';
import { ArrangementRejection } from './ArrangementRejection';
import { storeSelfLoopSense } from '../half-edge/SelfLoopSense';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import type { Pt } from './predicates';
import type { Arrangement2D, ArrangementStructure } from './Arrangement2D';

/**
 * One curve to cut into a flat face: a stretch between its ends, or a closed curve (`start` = `end`).
 * @internal
 */
export interface FlatImprintCurve {
    readonly curve: EdgeCurve;
    readonly start: Vector3;
    readonly end: Vector3;
}

/**
 * What the plane edit made: every edge of the curves, the face's pieces, and the edges left as wires.
 * @internal
 */
export interface FlatImprintResult {
    readonly edges: HalfEdge[];
    readonly pieces: Face[];
    readonly wires: HalfEdge[];
}

type Insert = { kind: 'segment'; a: Pt; b: Pt } | { kind: 'curve'; c: Curve2D; ends?: [Pt, Pt] };

let routed = true;

/**
 * @internal
 * Tests only: `false` sends flat faces back to the per-stretch cut, to
 * build the defects it left (a wire copy beside an edge) for the repairs
 * that still read them. Returns the previous setting.
 */
export function setFlatImprintRoute(on: boolean): boolean {
    const was = routed;
    routed = on;
    return was;
}

let clearChords = true;

/**
 * @internal Test switch (off: a clear chord goes through the arrangement
 * like any other line), so a test can compare the two. Returns the
 * previous setting.
 */
export function setClearChords(on: boolean): boolean {
    const was = clearChords;
    clearChords = on;
    return was;
}

/** @internal */
export function imprintFlatFace(mesh: HalfEdgeMesh, face: Face, curves: readonly FlatImprintCurve[], split?: readonly [Vertex, Vertex]): FlatImprintResult | null {
    if (!routed) return null;
    if (curves.length === 0) return null;
    const pts = curves.flatMap((c) => [c.start, c.end]);
    const planeTol = planeTolerance(mesh, pts);
    if (!(planeTol > 0)) return null;
    const cluster = collectCluster(mesh, face, planeTol, true);
    const normal = flatFaceNormal(mesh, face);
    if (!cluster || !cluster.faceIds.has(face.id) || !normal) return null;
    // An edge where three or more faces meet (a fin on a wall, ADR-110)
    // stores a radial ring the plane's reconcile does not keep.
    for (const id of cluster.faceIds) {
        const f = mesh.faces.get(id);
        if (f && mesh.getFaceHalfEdges(f).some((h) => h.radialNext || h.twin?.radialNext)) return null;
    }
    for (const p of pts) if (Math.abs(planeDistance(cluster.frame, p)) > planeTol) return null;
    const inserts: Insert[] = [];
    for (const c of curves) {
        const a = projectToPlane(cluster.frame, c.start);
        const b = projectToPlane(cluster.frame, c.end);
        if (c.curve.type === 'line') {
            inserts.push({ kind: 'segment', a, b });
            continue;
        }
        if (c.curve.type !== 'arc' && c.curve.type !== 'bezier-cubic') return null; // ellipses: P6
        const c2 = curveTo2D(c.curve, c.start, c.end, cluster.frame, planeTol);
        if (!c2) return null;
        inserts.push(isClosedCurve(c2) ? { kind: 'curve', c: c2 } : { kind: 'curve', c: c2, ends: [a, b] });
    }
    const ctx = orRefused(() => adoptFaceCluster(mesh, cluster));
    if (!ctx) return null;
    // An end on loose lines the plane did not take in: the reconcile writes
    // the end's ring from the plane's threading alone, so they go back into
    // it after. The tip of one line drawn into the face is left to the split
    // by region, which reads the line (fuzz hunt bucket 5b0101e8c1).
    const loose = (split ?? []).filter((v) => v.halfEdge && !ctx.vertexToVid.has(v.id)).map((v) => [v, v.halfEdge!] as const);
    if (loose.some(([, h]) => h.rotationNext === h)) return null;
    ctx.adoptVertex = faceless;
    ctx.splitEnds = split;
    ctx.keepLargestPiece = true;
    const starts = split && [...new Set([...ctx.vidToVertex.values(), ...split])].map((v) => [v, v.halfEdge] as const);
    const segIds: number[] = [];
    if (split) {
        const a = projectToPlane(cluster.frame, curves[0].start);
        const b = projectToPlane(cluster.frame, curves[0].end);
        ctx.keepPiece = (after) => cellAlong(ctx.arr, after, segIds[0], { x: a.x - b.x, y: a.y - b.y });
    }
    let planned = false;
    const result = orRefused(() => runSync(
        mesh,
        ctx,
        'arrangementFaceSync/imprint-flat',
        (arr) => {
            for (const ins of inserts) segIds.push(ins.kind === 'segment' ? arr.insertSegment(ins.a, ins.b) : arr.insertCurve(ins.c, ins.ends));
        },
        (after, d) => {
            const plan = curvedStructureOk(ctx.arr, after) ? validateClusterSync(ctx, after, d) : null;
            planned = plan !== null;
            return plan;
        },
    ), () => !planned);
    if (!result) {
        tallyEngine('imprint:declined');
        return null;
    }
    tallyEngine('imprint:arrangement');
    // Each vertex starts its ring where it did, as the split by region
    // leaves it: later cuts read a ring from its start.
    for (const [v, h] of starts ?? []) if (h && mesh.halfEdges.get(h.id) === h && h.twin?.vertex === v) setOutgoing(v, h);
    for (const [v, line] of loose) rejoinRing(mesh, v, line);
    const edges: HalfEdge[] = [];
    const seen = new Set<string>();
    for (const [k, id] of segIds.entries()) {
        const frags = inserts[k].kind === 'segment' ? ctx.arr.fragmentsOwnedBy(id).map((f) => f.id) : ctx.arr.curveChain(id).map((s) => s.frag);
        for (const fid of frags) {
            const he = ctx.fragToHe.get(fid);
            if (!he || seen.has(he.id) || !mesh.halfEdges.has(he.id)) continue;
            seen.add(he.id);
            if (he.twin) seen.add(he.twin.id);
            edges.push(he);
        }
    }
    // A whole circle is one edge from a vertex back to itself; its halves
    // store which way each walks it (rule 41): the disc's half runs
    // counterclockwise about the face's normal, and the curve runs
    // counterclockwise about its own normal when its sweep is positive.
    for (const he of edges) {
        const c = he.curve;
        if (c.type !== 'arc' || !he.twin || he.twin.vertex !== he.vertex) continue;
        const disc = he.face && he.face.outerLoop && mesh.getFaceHalfEdges(he.face).length === 1 && he.face.innerLoops.every((l) => l !== he) ? he : he.twin;
        const ccw = (c.normal.dot(normal) > 0) === (c.sweepAngle > 0);
        storeSelfLoopSense(ccw ? disc : disc.twin!, ccw ? disc.twin! : disc);
    }
    const pieces: Face[] = [];
    const keep = (f: Face | null | undefined): void => {
        if (f && mesh.faces.get(f.id) === f && !pieces.includes(f)) pieces.push(f);
    };
    keep(face);
    for (const he of edges) {
        keep(he.face);
        keep(he.twin?.face);
    }
    const wires = edges.filter((he) => !he.face && !he.twin?.face);
    return { edges, pieces, wires };
}

/**
 * `edit`, or `null` where the arrangement refuses the plane before the
 * mesh is touched (`untouched`): it is left to the per-stretch cut, which
 * may still make it.
 */
function orRefused<T>(edit: () => T, untouched: () => boolean = () => true): T | null {
    try {
        return edit();
    } catch (e) {
        if (e instanceof ArrangementRejection && untouched()) return null;
        throw e;
    }
}

/** The cell whose boundary runs along segment `segId` in direction `dir`. */
function cellAlong(arr: Arrangement2D, after: ArrangementStructure, segId: number, dir: Pt): string | undefined {
    const [f] = arr.fragmentsOwnedBy(segId);
    if (!f) {
        const [span] = arr.curveChain(segId);
        return after.cells.find((r) => after.cycles[r.outerCycle].some((d) => span && d.frag === span.frag && d.forward !== span.forward))?.cell.id;
    }
    const p = f && arr.vertexPosition(f.a);
    const q = f && arr.vertexPosition(f.b);
    if (!p || !q) return undefined;
    const forward = (q.x - p.x) * dir.x + (q.y - p.y) * dir.y > 0;
    return after.cells.find((r) => after.cycles[r.outerCycle].some((d) => d.frag === f.id && d.forward === forward))?.cell.id;
}

/**
 * {@link imprintFlatFace} for one curve between two of the face's
 * vertices. The face stays with the piece on the line's right (its twin's
 * side), as `HalfEdgeMesh.splitFace` leaves it.
 */
function splitAlong(mesh: HalfEdgeMesh, face: Face, a: Vertex, b: Vertex, curve: EdgeCurve): HalfEdge | null {
    if (clearChords && curve.type === 'line' && isClearChord(mesh, face, a, b)) {
        tallyEngine('split:clear');
        return null;
    }
    const root = face.outerLoop;
    const made = imprintFlatFace(mesh, face, [{ curve, start: a.position, end: b.position }], [a, b]);
    tallyEngine(made ? 'split:arrangement' : 'split:region');
    if (!made) return null;
    const one = made.edges.length === 1 ? made.edges[0] : null;
    const h = one ? (one.vertex === b ? one : one.twin!) : made.edges.find((x) => x.twin?.vertex === a) ?? made.edges.map((x) => x.twin!).find((x) => x.twin?.vertex === a) ?? null;
    if (!h) throw new Error(`splitAlong: no edge leaves ${a.id}`);
    // Outlines start where the split by region leaves them: where they did,
    // or at the curve for a piece that lost its start to the other.
    const startAt = (f: Face, he: HalfEdge | null) => {
        if (he && he.face === f && f.outerLoop !== he && mesh.getFaceHalfEdges(f, 'outer').includes(he)) setOuterLoop(f, he);
    };
    if (h.face && h.twin?.face && h.face !== h.twin.face) {
        startAt(h.face, h);
        startAt(h.twin.face, h.twin);
    }
    if (mesh.faces.get(face.id) === face) startAt(face, root);
    return h;
}
registerFlatFaceSplit(splitAlong);

/**
 * Put the ring of loose lines at `v` that `line` is in back into `v`'s
 * ring, where the reconcile left them out: the edges the split added at `v`
 * are a ring of their own, which does not hold them.
 */
function rejoinRing(mesh: HalfEdgeMesh, v: Vertex, line: HalfEdge): void {
    const now = v.halfEdge;
    if (!now || now === line || mesh.halfEdges.get(line.id) !== line || line.twin?.vertex !== v) return;
    const bound = mesh.loopWalkBound();
    if (collectVertexRing(v, bound, 'imprintFlatFace').includes(line)) return;
    spliceRings(line, now);
}

/** A vertex no face uses: the only kind a free end of a curve is welded to. */
function faceless(v: Vertex): boolean {
    const start = v.halfEdge;
    if (!start) return true;
    let h: HalfEdge | null = start;
    for (let n = 0; h && n < 1024; n++) {
        if (h.face || h.twin?.face) return false;
        h = h.rotationNext ?? null;
        if (h === start) return true;
    }
    return false;
}

