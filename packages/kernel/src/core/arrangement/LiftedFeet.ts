/**
 * A line that divides a flat face together with the foot of a sheet
 * standing in it.
 *
 * A wall drawn on a floor from its edge inward meets the floor along its
 * foot, an edge that has the wall's face on one half and nothing on the
 * other: it lies in the floor and does not divide it. A line running on
 * from the foot to the floor's far side does, and the foot is then part of
 * the cut: the floor needs a face on each side of it, beside the wall's.
 * One edge use holds two faces, so no plane's sync can write it.
 *
 * The sheet is lifted: its corners on the foot get vertices of their own,
 * the foot is drawn in the floor as a line, then the segment. If that
 * divides the floor the sheet is set back, its foot joined to the floor's
 * new edge as another use (`RadialEdgeOps.addEdgeUse`, ADR-110 D3). If it
 * does not, nothing has changed. Drawn the other way round (the cut first,
 * the wall on it after) the same edges and faces result.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { retargetEnd, setOutgoing } from '../half-edge/LinkSplice';
import { collectRadialRing, collectVertexFans, edgeStoresRadialRing, halfEdgesOfEdge, radialEdgeOpsOrNull, type RadialEdgeOpsImpl } from '../half-edge/RadialRingCore';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { isDetachedWire, threadedSuccessor, writeFanOrder } from '../half-edge/VertexRing';
import { resortFan } from '../half-edge/VertexFanSort';
import { tryOnMesh } from '../half-edge/LiveSpeculation';
import { faceMayContainPoint } from '../half-edge/FacePrefilter';
import { planeTolerance } from './ArrangementSync';
import { moveLines } from './FootOnEdge';
import type { Vector3 } from '../math/linear';

/** How far a sheet is lifted, as a part of its height over the plane: clear of it, and short of the sheet's far edges. */
const LIFT = 1 / 64;

/**
 * Draw `v1 → v2` where it divides a flat face together with the foot of a
 * sheet standing in the face. `draw` draws one segment. `null`, the mesh
 * as it was, where no foot runs on from the segment or nothing is divided.
 * @internal
 */
export function drawWithLiftedFeet(
    mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, draw: (mesh: HalfEdgeMesh, a: Vertex, b: Vertex) => HalfEdge[],
): HalfEdge[] | null {
    const ops = radialEdgeOpsOrNull();
    if (!ops || v1 === v2) return null;
    const mid = v1.position.clone().lerp(v2.position, 0.5);
    for (const face of mesh.faces.values()) {
        if (!face.outerLoop || !faceMayContainPoint(mid, face)) continue;
        const feet = feetFrom(mesh, face, v1, v2, mid);
        if (feet.length === 0) continue;
        const ids = feet.map((h) => h.id);
        const drawn = tryOnMesh(mesh, [v1, v2], (m, [a, b]) => {
            const feet = ids.map((id) => m.halfEdges.get(id)!);
            const ends = (h: HalfEdge): [Vertex, Vertex] => [h.twin!.vertex, h.vertex];
            let plan = planLift(m, m.faces.get(face.id)!, feet);
            while (plan && 'shared' in plan) {
                partUse(m, plan.shared, ops);
                plan = planLift(m, m.faces.get(face.id)!, feet);
            }
            if (!plan) return null;
            const seats = feet.map((h) => ({ h, ends: ends(h), was: ends(h) }));
            const { joined } = plan;
            const setDown = lift(m, plan, ops);
            // (A seat is read by the ends its line was drawn between: a corner
            // the sheet parted from the plane's is left empty by the lift, and
            // the line starts from the plane's corner there.)
            for (const seat of seats) {
                const drawn = draw(m, seat.ends[0], seat.ends[1]);
                if (drawn.length !== 1) return null;
                seat.ends = ends(drawn[0]);
            }
            const faces = m.faces.size;
            const out = draw(m, a, b);
            if (m.faces.size <= faces) return null;
            if (!setDown()) return null;
            for (const { h, ends: [p, q] } of seats) {
                const on = m.findHalfEdge(p, q);
                if (!on) return null;
                ops.addEdgeUse(m, on, h, true);
            }
            // (A sheet's corner the lift left with loose lines only goes into
            // the plane's corner the sheet was set down on: two vertices at a
            // point, one with lines alone, close no loop through it.)
            for (const { ends, was } of seats) was.forEach((v, i) => mergeLeftCorner(m, v, ends[i]));
            // (By its edge: plane faces only the sheet linked have corners of their own now.)
            for (const [h, on] of joined) ops.addEdgeUse(m, on, h, true);
            return out;
        });
        if (drawn) return drawn;
    }
    return null;
}

/** The feet in `face` that lines lying in it join to an end of the segment, one half each. */
function feetFrom(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex, mid: Vector3): HalfEdge[] {
    const n = flatFaceNormal(mesh, face);
    if (!n) return [];
    const tol = planeTolerance(mesh, [v1.position, v2.position]);
    const p0 = mesh.getFaceVertices(face)[0].position;
    const inPlane = (p: Vector3): boolean => Math.abs(p.clone().sub(p0).dot(n)) <= tol;
    if (!inPlane(v1.position) || !inPlane(v2.position) || !mesh.pointInFaceTrimmed(mid, face)) return [];
    const feet: HalfEdge[] = [];
    const seen = new Set<Vertex>([v1, v2]);
    const met = new Set<HalfEdge>();
    for (const v of seen) {
        for (const h of collectVertexFans(v, mesh.loopWalkBound(), 'feetFrom').flat()) {
            if (met.has(h) || h.curve.type !== 'line' || !inPlane(h.vertex.position)) continue;
            met.add(h);
            met.add(h.twin!);
            const on = h.face ?? h.twin!.face;
            const foot = !!on && !(h.face && h.twin!.face) && !edgeStoresRadialRing(h)
                && !mesh.getFaceVertices(on).every((x) => inPlane(x.position));
            if (!foot && !isDetachedWire(h)) continue;
            if (!mesh.pointInFaceTrimmed(v.position.clone().lerp(h.vertex.position, 0.5), face)) continue;
            if (foot) feet.push(h);
            seen.add(h.vertex);
        }
    }
    return feet;
}

/** What {@link lift} moves: at each corner the edges to lift, and the uses to take off an edge of the plane. */
interface LiftPlan {
    corners: Map<Vertex, Set<HalfEdge>>;
    /** The corners at an end of a foot, or of a use taken off. */
    ends: Set<Vertex>;
    /** The uses to take off, each with a half of the plane's own use of its edge. */
    joined: Array<[HalfEdge, HalfEdge]>;
    host: Face;
    n: Vector3;
}

/**
 * Plan the lift of the sheets standing on `feet` off the plane of `host`.
 * A sheet that has a use of an edge between two faces of the plane beside
 * the foot (the floor divided there before) is lifted off that edge too, so
 * at its other end as well. `shared`: an edge use holding a face of the plane
 * and one of a sheet, to be parted first (the plan starts again). `null` where
 * a face is shared between the plane and a sheet.
 */
function planLift(mesh: HalfEdgeMesh, host: Face, feet: readonly HalfEdge[]): LiftPlan | { shared: HalfEdge } | null {
    const n = flatFaceNormal(mesh, host)!;
    const p0 = mesh.getFaceVertices(host)[0].position;
    const tol = planeTolerance(mesh, feet.map((h) => h.vertex.position));
    const inPlane = (p: Vertex): boolean => Math.abs(p.position.clone().sub(p0).dot(n)) <= tol;
    const flat = (f: Face): boolean => mesh.getFaceVertices(f).every(inPlane);
    const stands = (x: HalfEdge): boolean => {
        const faces = [x.face, x.twin!.face].filter((f): f is Face => f !== null);
        return faces.length > 0 && !faces.some(flat);
    };
    const plan: LiftPlan = {
        corners: new Map(), ends: new Set(feet.flatMap((h) => [h.vertex, h.twin!.vertex])), joined: [], host, n,
    };
    const joined = new Set<HalfEdge>();
    const reached = new Set(plan.ends);
    for (const v of reached) {
        const all = collectVertexFans(v, mesh.loopWalkBound(), 'planLift').flat();
        const up = new Set(all.filter(stands));
        plan.corners.set(v, up);
        for (const x of all) {
            const next = threadedSuccessor(x);
            if (x.twin!.face === null || next === null || up.has(next) === up.has(x)) continue;
            const shared = [x, next].find((y) => y.face && y.twin!.face && flat(y.face) !== flat(y.twin!.face));
            return shared ? { shared } : null;
        }
        for (const x of up) {
            // (The whole foot: a sheet half lifted would cut the plane.)
            if (x.face) for (const p of mesh.getFaceVertices(x.face)) if (inPlane(p)) reached.add(p);
            const on = joined.has(x) ? undefined : halfEdgesOfEdge(x).find((y) => !stands(y));
            if (!on) continue;
            joined.add(x).add(x.twin!);
            plan.joined.push([x, on]);
            for (const p of [x.vertex, x.twin!.vertex]) {
                plan.ends.add(p);
                reached.add(p);
            }
        }
    }
    return plan;
}

/** Give the two faces on the use of `h` a use of the edge each. */
function partUse(mesh: HalfEdgeMesh, h: HalfEdge, ops: RadialEdgeOpsImpl): void {
    const t = h.twin!;
    const members = edgeStoresRadialRing(h) ? collectRadialRing(h, mesh.loopWalkBound(), 'partUse') : [h, t];
    const ends = [t.vertex, h.vertex];
    const { h1, h2 } = mesh.createHalfEdgePair(t.vertex, h.vertex, h.curve);
    ops.pairAs(mesh, members, { pairs: [], alone: [[h, h2], [t, h1]], drop: [] }, ends);
}

/**
 * Give the edges of each corner of `plan` a vertex of their own, a little
 * off the plane on the side their sheet is, so nothing drawn in the plane
 * meets them. Returns what sets the new vertices down at the corners again:
 * `false`, nothing moved, where what was drawn cut the sheet (one that runs
 * through the plane, lifted to one side, meets it with its part on the other).
 */
function lift(mesh: HalfEdgeMesh, plan: LiftPlan, ops: RadialEdgeOpsImpl): () => boolean {
    // (Read before the uses go: a joined edge may be all that links two fans.)
    const fansAt = new Map([...plan.corners.keys()].map((v) => [v, collectVertexFans(v, mesh.loopWalkBound(), 'lift')]));
    const off = new Set(plan.joined.flatMap(([x]) => [x, x.twin!]));
    for (const [x] of plan.joined) {
        const ring = collectRadialRing(x, mesh.loopWalkBound(), 'lift');
        ops.linkRing([x]);
        ops.linkRing(ring.filter((y) => !off.has(y)));
    }
    const raised: Array<[Vertex, Vector3]> = [];
    for (const [v, up] of plan.corners) {
        if (up.size === 0) continue;
        const fans = fansAt.get(v)!;
        // (A corner of the sheet alone moves as it is.)
        if (!plan.ends.has(v) && fans.flat().every((x) => up.has(x))) {
            raised.push([v, v.position.clone()]);
            continue;
        }
        const was = v.halfEdge;
        for (const sheet of sheetsOf(up)) {
            const w = mesh.addVertex(v.position);
            if (v.tol !== undefined) w.tol = v.tol;
            for (const x of sheet) retargetEnd(x.twin!, w);
            for (const fan of fans) {
                const lifted = fan.filter((x) => sheet.has(x));
                if (lifted.length > 0) writeRing(lifted);
            }
            setOutgoing(w, [...sheet][0]);
            raised.push([w, v.position.clone()]);
        }
        // (Loose lines that stood in the sheet's ring go in with the plane's;
        // faces only the sheet linked to those get a corner of their own.)
        const stays = ops.partUnlinkedGroups(mesh, v, fans.map((fan) => fan.filter((x) => !up.has(x))).filter((fan) => fan.length > 0),
            (fan) => fan.some((x) => x.face === plan.host || x.twin!.face === plan.host));
        const loose = stays.filter((fan) => fan.every(isDetachedWire));
        const home = stays.find((fan) => !loose.includes(fan)) ?? loose[0];
        for (const fan of loose) if (fan !== home) home.push(...fan);
        for (const left of stays) {
            if (fans.some((fan) => fan.length === left.length && fan.every((x) => left.includes(x))) || (left !== home && loose.includes(left))) continue;
            writeRing(left);
            resortFan(mesh, v, left);
        }
        if (was && up.has(was)) setOutgoing(v, fans.flat().find((x) => !up.has(x)) ?? null);
    }
    const heights = raised.map(([w, at]) => {
        let far = 0;
        for (const x of collectVertexFans(w, mesh.loopWalkBound(), 'lift').flat()) {
            for (const p of x.face ? mesh.getFaceVertices(x.face) : []) {
                const d = p.position.clone().sub(at).dot(plan.n);
                if (Math.abs(d) > Math.abs(far)) far = d;
            }
        }
        return far * LIFT;
    });
    raised.forEach(([w, at], i) => moveTo(mesh, w, at.clone().addScaledVector(plan.n, heights[i])));
    const cornersOf = (f: Face): string => mesh.getFaceVertices(f).map((p) => p.id).join();
    const sheets = new Map<Face, string>();
    for (const [w] of raised) {
        for (const x of collectVertexFans(w, mesh.loopWalkBound(), 'lift').flat()) if (x.face) sheets.set(x.face, cornersOf(x.face));
    }
    return () => {
        for (const [f, was] of sheets) if (mesh.faces.get(f.id) !== f || cornersOf(f) !== was) return false;
        for (const [w, at] of raised) moveTo(mesh, w, at);
        return true;
    };
}

/** The edges `up` at one corner, by the sheets they belong to: those of one face, or uses of one edge, together. */
function sheetsOf(up: ReadonlySet<HalfEdge>): Array<Set<HalfEdge>> {
    const out: Array<{ edges: Set<HalfEdge>; of: Set<Face | HalfEdge> }> = [];
    for (const x of up) {
        const mine = { edges: new Set([x]), of: new Set<Face | HalfEdge>(halfEdgesOfEdge(x).flatMap((y) => (y.face ? [y, y.face] : [y]))) };
        for (const other of out.filter((o) => [...mine.of].some((k) => o.of.has(k)))) {
            for (const y of other.edges) mine.edges.add(y);
            for (const k of other.of) mine.of.add(k);
            out.splice(out.indexOf(other), 1);
        }
        out.push(mine);
    }
    return out.map((o) => o.edges);
}

/** Make `v` one with `into`, at its point, where `v` holds loose lines alone (or nothing). */
function mergeLeftCorner(mesh: HalfEdgeMesh, v: Vertex, into: Vertex): void {
    if (v === into || mesh.vertices.get(v.id) !== v || v.position.distanceTo(into.position) > 0) return;
    const fans = collectVertexFans(v, mesh.loopWalkBound(), 'mergeLeftCorner');
    if (!fans.flat().every(isDetachedWire)) return;
    if (fans.length > 0) {
        moveLines(mesh, v, into, null, mesh.loopWalkBound())?.(true);
        return;
    }
    mesh.spatialIndex.remove(v.id);
    mesh.vertices.delete(v.id);
}

/** Put `w` at `at`, the spatial index with it. */
function moveTo(mesh: HalfEdgeMesh, w: Vertex, at: Vector3): void {
    w.position.copy(at);
    mesh.spatialIndex.update({ id: w.id, position: w.position, type: 'vertex' });
    for (const h of collectVertexFans(w, mesh.loopWalkBound(), 'moveTo').flat()) {
        for (const x of [h, h.twin!]) {
            const start = x.twin!.vertex.position;
            mesh.spatialIndex.update({ id: x.id, position: start, type: 'edge', start, end: x.vertex.position });
        }
    }
}

/** Write `ring` (outgoing half-edges in ring order) as one ring cycle, and the threading from it. */
function writeRing(ring: readonly HalfEdge[]): void {
    writeFanOrder(ring.slice().reverse(), new Set(ring.filter(isDetachedWire)));
}
