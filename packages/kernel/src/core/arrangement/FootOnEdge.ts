/**
 * Feet in a plane's fill.
 *
 * A face standing on the plane (a wall on the ground) meets it along its
 * foot: plane edges whose every face lies off the plane, the constraints of
 * an entangled adoption. Where a drawn edge of the plane crosses a foot
 * lying on a face, the foot is split at the crossing and the drawn edge
 * passes that point (`makeArcEdgeWithCrossings`, as a straight draw does):
 * the point is a vertex of the foot alone, lying on the drawn edge. The
 * arrangement nodes every crossing, so it would split the drawn edge there
 * and refuse the plane (not noded), and no loop of the plane near it could
 * be filled again. The same holds where a foot was given a corner of its
 * own beside the plane's (below).
 *
 * Such a foot divides no face of the plane: the faces on either side of it
 * are the plane's own, and the foot lies on them as it lay on the face
 * before. A fill reads the plane's cells and changes no edge, so it may
 * leave out every foot edge at such a vertex
 * ({@link feetEndingOnEdges}); a draw may not (it would miss a
 * crossing the cutter splits).
 *
 * A foot that runs from a corner of the filled loop into the cell, while
 * the plane's face on the loop's other side holds the rest of it, sits
 * between the loop's two edges in that corner's ring, and no ring order
 * threads both faces and the face standing there. That face only touches
 * the plane's faces at the corner, so the fill gives the plane's edges a
 * vertex of their own there ({@link separateFeetAtCorners}).
 * @internal
 */
import { noteVertexSplit } from '../half-edge/FaceLineage';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { isDetachedWire, threadedSuccessor, writeFanOrder } from '../half-edge/VertexRing';
import { collectVertexFans, halfEdgesOfEdge } from '../half-edge/RadialRingCore';
import { retargetEnd, setOutgoing } from '../half-edge/LinkSplice';
import { resortFan } from '../half-edge/VertexFanSort';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { TOLERANCES } from '../math/KernelTolerances';
import { curveTo2D } from './CurveFrame';
import { projectToCurve } from './Curve2D';
import { planeDistance, projectToPlane, type PlaneFrame } from './PlanarClusters';
import { ptNear2, ptSegDistSq2D, type Adoption } from './ArrangementSync';

/**
 * Points of a plane where two vertices with lines of it stand (sheets that
 * only touch there). `found` is set when a read meets one; with `read` the
 * vertices are read as one point, and with `lines` two edges along one line
 * there as one line too ({@link readLinesAsOne}).
 * @internal
 */
export interface SplitPoints { read: boolean; found: boolean; lines?: boolean }

/**
 * The plane edges (of `planeEdges`, one half each) to leave out of a fill's
 * arrangement: the foot edges at a vertex that only feet meet and that lies
 * on another plane edge, inside it or at its end. `halvesRead(he)` gives the
 * uses of `he` the adoption reads; `planeFaceIds` the faces of the plane.
 * @internal
 */
export function feetEndingOnEdges(
    planeEdges: readonly HalfEdge[],
    planeFaceIds: ReadonlySet<string>,
    halvesRead: (he: HalfEdge) => HalfEdge[],
    frame: PlaneFrame,
    planeTol: number,
    bound: number,
    split?: SplitPoints,
): Set<HalfEdge> {
    const out = new Set<HalfEdge>();
    // The feet: plane edges with a face on some use and none of the plane.
    const footHalf = new Map<string, HalfEdge>();
    for (const he of planeEdges) {
        const halves = halvesRead(he);
        if (!halves.some((x) => x.face !== null)) continue;
        if (halves.some((x) => x.face !== null && planeFaceIds.has(x.face.id))) continue;
        for (const x of halves) footHalf.set(x.id, he);
    }
    if (footHalf.size === 0) return out;
    const others = planeEdges.filter((he) => !footHalf.has(he.id));
    const tol = Math.max(planeTol, activeWeldTolerance());
    const seen = new Set<Vertex>();
    const only: { v: Vertex; feet: HalfEdge[] }[] = [];
    for (const he of new Set(footHalf.values())) {
        for (const v of [he.vertex, he.twin!.vertex]) {
            if (seen.has(v)) continue;
            seen.add(v);
            let ring: HalfEdge[];
            try {
                ring = collectVertexFans(v, bound, 'feetEndingOnEdges').flat();
            } catch {
                continue;
            }
            // Only feet, and edges that leave the plane, meet the vertex.
            const feet = ring.filter((x) => footHalf.has(x.id));
            if (feet.length === 0 || !ring.every((x) => footHalf.has(x.id) || Math.abs(planeDistance(frame, x.vertex.position)) > planeTol)) continue;
            const at = others.filter((e) => liesOn(e, v, frame, planeTol, tol));
            if (split && at.some((e) => endsAt(e, v, tol))) {
                split.found = true;
                if (split.read) continue;
            }
            if (at.length === 0) {
                only.push({ v, feet });
                continue;
            }
            for (const x of feet) out.add(footHalf.get(x.id)!);
        }
    }
    // Sheets standing at one point, each on a vertex of its own: the plane
    // reads the one with the most feet there.
    only.sort((a, b) => b.feet.length - a.feet.length);
    only.forEach(({ v, feet }, i) => {
        if (!only.slice(0, i).some((o) => o.v.position.distanceTo(v.position) <= tol)) return;
        if (split) split.found = true;
        if (split?.read) return;
        for (const x of feet) out.add(footHalf.get(x.id)!);
    });
    return out;
}

function endsAt(e: HalfEdge, v: Vertex, tol: number): boolean {
    return e.vertex.position.distanceTo(v.position) <= tol || e.twin!.vertex.position.distanceTo(v.position) <= tol;
}

/** Whether `v`, not a vertex of the plane edge `e`, lies on it (within `tol`, in the plane), at an end or between. */
function liesOn(e: HalfEdge, v: Vertex, frame: PlaneFrame, planeTol: number, tol: number): boolean {
    const o = e.twin!.vertex;
    const d = e.vertex;
    if (o === v || d === v) return false;
    const p = projectToPlane(frame, v.position);
    const a = projectToPlane(frame, o.position);
    const b = projectToPlane(frame, d.position);
    // (At an end: a vertex of the plane's own the foot was parted from.)
    if (ptNear2(p, a, tol) || ptNear2(p, b, tol)) return true;
    if (e.curve.type === 'line') return ptSegDistSq2D(p, a, b) <= tol * tol;
    const c2 = curveTo2D(e.curve, o.position, d.position, frame, planeTol);
    return c2 !== null && projectToCurve(c2, p).dist <= tol;
}

/**
 * Part the feet from each corner of a loop about to be filled where they
 * come between two of the loop's edges in the corner's ring:
 * the corner's other edges move to a new vertex at the same point. Such a
 * foot runs from the corner into the faces on both sides of the loop's
 * edge there (the wall's foot from the floor's edge across the floor and
 * across the new face): no ring order at one vertex threads the floor,
 * the new face and the face standing on the foot. The face standing there only touches the plane's
 * faces at that point, and a point touch is kept as two points, never
 * shared (ADR-034 property 5). Changes nothing at a corner where any face
 * passes from a foot to another edge. With `through`, a sheet that passes
 * through the plane at the corner counts as a foot too, with the loose line
 * where it crosses the plane. Returns what puts every corner back.
 * @internal
 */
export function separateFeetAtCorners(
    mesh: HalfEdgeMesh, loop: readonly HalfEdge[], frame: PlaneFrame, planeTol: number, bound: number, through = false,
): () => void {
    const undo: Array<() => void> = [];
    const onLoop = new Set<HalfEdge>();
    for (const h of loop) { onLoop.add(h); onLoop.add(h.twin!); }
    const inPlane = (p: Vertex): boolean => Math.abs(planeDistance(frame, p.position)) <= planeTol;
    const facesInPlane = new Map<Face, boolean>();
    const faceInPlane = (f: Face): boolean => {
        let r = facesInPlane.get(f);
        if (r === undefined) { r = mesh.getFaceVertices(f).every(inPlane); facesInPlane.set(f, r); }
        return r;
    };
    const footEdge = (x: HalfEdge): boolean => {
        const faces = [x.face, x.twin!.face].filter((f): f is Face => f !== null);
        return faces.length > 0 && !faces.some(faceInPlane) && inPlane(x.vertex) && inPlane(x.twin!.vertex);
    };
    // (`through`: an edge out of the plane, and a loose line, as well.)
    const leaves = (x: HalfEdge): boolean => {
        const faces = [x.face, x.twin!.face].filter((f): f is Face => f !== null);
        return faces.length === 0 ? isDetachedWire(x) : !faces.some(faceInPlane) && !(inPlane(x.vertex) && inPlane(x.twin!.vertex));
    };
    const isFoot = (x: HalfEdge): boolean => !onLoop.has(x) && (footEdge(x) || (through && leaves(x)));
    // (A loop running along a foot would divide a face of the plane by
    // something that only touches it.)
    if (loop.some(footEdge)) return () => {};
    for (let i = 0; i < loop.length; i++) {
        const into = loop[i];
        const out = loop[(i + 1) % loop.length];
        const v = into.vertex;
        if (out.twin!.vertex !== v) continue;
        let fans: HalfEdge[][];
        try {
            fans = collectVertexFans(v, bound, 'separateFeetAtCorners');
        } catch {
            continue;
        }
        const ring = fans.find((fan) => fan.includes(into.twin!)) ?? [];
        const a = ring.indexOf(into.twin!);
        const b = ring.indexOf(out);
        if (a < 0 || b < 0 || (a + 1) % ring.length === b) continue;
        const feet = new Set(ring.filter(isFoot));
        // (Only loose lines there: nothing stands at the corner.)
        if (![...feet].some((x) => x.face !== null || x.twin!.face !== null)) continue;
        const between: HalfEdge[] = [];
        for (let k = (a + 1) % ring.length; k !== b; k = (k + 1) % ring.length) between.push(ring[k]);
        if (!between.every((x) => feet.has(x))) continue;
        // (Every face through the corner stays among the feet or off them.)
        if (ring.some((x) => {
            const n = threadedSuccessor(x);
            return x.twin!.face !== null && n !== null && feet.has(n) !== feet.has(x);
        })) continue;
        // (The corner's other fans share edges with this one: a sheet on an
        // edge between two faces of the plane. Each use of an edge ends at
        // one vertex, so they go with the plane's edges, never with a foot.)
        const others = fans.filter((fan) => fan !== ring).flat();
        if ([...feet].some((x) => halfEdgesOfEdge(x).some((y) => !feet.has(y.twin!.vertex === v ? y : y.twin!)))) continue;
        // (The plane's edges move to the new vertex: the face standing on
        // the foot keeps its corner, so a commit's imprint, which reads the
        // faces at new vertices, does not take it for something drawn.)
        const feetHere = ring.filter((x) => feet.has(x));
        const moved = ring.filter((x) => !feet.has(x));
        const was = v.halfEdge;
        const w = mesh.addVertex(v.position);
        noteVertexSplit(w, v);
        if (v.tol !== undefined) w.tol = v.tol;
        for (const x of [...moved, ...others]) retargetEnd(x.twin!, w);
        writeRing(feetHere);
        writeRing(moved);
        if (was && !feet.has(was)) setOutgoing(v, feetHere[0]);
        setOutgoing(w, moved[0]);
        undo.push(() => {
            for (const x of [...moved, ...others]) retargetEnd(x.twin!, v);
            writeRing(ring);
            setOutgoing(v, was);
            setOutgoing(w, null);
            mesh.spatialIndex.remove(w.id);
            mesh.vertices.delete(w.id);
        });
    }
    return () => { for (const u of undo.reverse()) u(); };
}

/**
 * Whether an edge of a face lies in the plane at `v`: the foot of a sheet standing there.
 * @internal
 */
export function endsFoot(mesh: HalfEdgeMesh, v: Vertex, frame: PlaneFrame, planeTol: number): boolean {
    return collectVertexFans(v, mesh.loopWalkBound(), 'endsFoot').flat().some((x) =>
        (x.face !== null || x.twin!.face !== null) && Math.abs(planeDistance(frame, x.vertex.position)) <= planeTol);
}

/**
 * Whether `v` is a solid's corner: every edge there that has a face has
 * one on each side, and they lie in no one plane.
 * @internal
 */
export function isSolidCorner(mesh: HalfEdgeMesh, v: Vertex): boolean {
    const bound = collectVertexFans(v, mesh.loopWalkBound(), 'isSolidCorner').flat().filter((h) => h.face || h.twin!.face);
    if (bound.length < 3 || !bound.every((h) => h.face && h.twin!.face)) return false;
    const dirs = bound.map((h) => h.vertex.position.clone().sub(v.position).normalize());
    return dirs.some((a, i) => dirs.some((b, j) => j > i && dirs.some((c) => Math.abs(a.clone().cross(b).dot(c)) > TOLERANCES.sinThetaDegeneracy)));
}

/**
 * Called once the fill is done. `filled`: every line stays where it was
 * gathered. `open`, not filled: two vertices made one are parted again,
 * loose lines stay together. `undo`: every line goes back.
 * @internal
 */
export type Settle = (how: 'filled' | 'open' | 'undo') => void;

/**
 * Gather the loose lines of a plane at each point two vertices stand at
 * (`ctx`, read with {@link SplitPoints} as one point) on one of them: a
 * line drawn from the point may have started from the corner of a sheet
 * standing on the plane, and a loop through the point is closed only when
 * its lines meet at one vertex. Two sheets whose edges the loop runs along
 * become one vertex there: the new face joins them. The lines go to the
 * vertex an edge of `loop` that has a face ends at, else to the one with
 * the most faces of the plane, else the fewest off it. `null` if none moved.
 * @internal
 */
export function gatherLines(mesh: HalfEdgeMesh, ctx: Adoption, loop: readonly HalfEdge[], frame: PlaneFrame): Settle | null {
    const bound = mesh.loopWalkBound();
    const inPlane = (p: Vertex): boolean => Math.abs(planeDistance(frame, p.position)) <= ctx.planeTol;
    const held = new Set(loop.filter((h) => h.twin!.face !== null).flatMap((h) => [h.vertex, h.twin!.vertex]));
    const at = new Map<number, Vertex[]>();
    for (const [id, vid] of ctx.vertexToVid) at.set(vid, [...(at.get(vid) ?? []), mesh.vertices.get(id)!]);
    const onLoop = new Set(loop.flatMap((h) => [h.vertex, h.twin!.vertex]));
    const settle: Settle[] = [];
    for (const all of at.values()) {
        // (Not a solid's corner the loop only stands beside.)
        const vs = all.filter((v) => onLoop.has(v) || !isSolidCorner(mesh, v));
        if (vs.length < 2) continue;
        const ranked = vs.map((v) => {
            const faces = [...new Set(collectVertexFans(v, bound, 'gatherLines').flat().flatMap((x) => (x.face ? [x.face] : [])))];
            const own = faces.filter((f) => ctx.planeFaceIds.has(f.id)).length;
            return { v, held: Number(held.has(v)), own, off: faces.length - own };
        }).sort((a, b) => b.held - a.held || b.own - a.own || a.off - b.off);
        const to = ranked[0].v;
        // (The new face runs along an edge of each: it joins the sheets there.
        // Then no line of the point stays moved if the fill is refused.)
        const joins = ranked[1].held === 1;
        for (const { v: from, held: runs } of ranked.slice(1)) {
            const one = moveLines(mesh, from, to, runs ? null : inPlane, bound);
            if (one) settle.push((how) => one(how === 'filled' || (how === 'open' && !joins)));
        }
    }
    return settle.length > 0 ? (how) => { for (const one of settle.reverse()) one(how); } : null;
}

/**
 * Move the loose lines `inPlane` at `from` to `to`, a vertex at the same point; `null` moves every edge, the two made one.
 * @internal
 */
export function moveLines(mesh: HalfEdgeMesh, from: Vertex, to: Vertex, inPlane: ((p: Vertex) => boolean) | null, bound: number): ((keep: boolean) => void) | null {
    const fans = collectVertexFans(from, bound, 'moveLines');
    const there = collectVertexFans(to, bound, 'moveLines');
    const has = new Set(there.flat().map((x) => x.vertex));
    const moved = new Set(fans.flat().filter((x) => (!inPlane || (isDetachedWire(x) && inPlane(x.vertex))) && !has.has(x.vertex) && x.vertex !== to));
    if (moved.size === 0 || (!inPlane && moved.size < fans.flat().length)) return null;
    const was = [from.halfEdge, to.halfEdge];
    for (const x of moved) retargetEnd(x.twin!, to);
    const left = fans.map((fan) => fan.filter((x) => !moved.has(x))).filter((fan) => fan.length > 0);
    for (const fan of left) writeRing(fan);
    if (from.halfEdge && moved.has(from.halfEdge)) setOutgoing(from, left[0]?.[0] ?? null);
    const fan = [...(there[0] ?? []), ...moved];
    writeRing(fan);
    if (!to.halfEdge) setOutgoing(to, fan[0]);
    resortFan(mesh, to, fan);
    return (keep) => {
        if (keep) {
            if (left.length === 0) {
                mesh.spatialIndex.remove(from.id);
                mesh.vertices.delete(from.id);
            }
            return;
        }
        for (const x of moved) retargetEnd(x.twin!, from);
        for (const ring of [...fans, ...there]) writeRing(ring);
        setOutgoing(from, was[0]);
        setOutgoing(to, was[1]);
    };
}

/**
 * Part the sheets off the plane from every corner of `loop`, a loop about
 * to be filled, where they share the corner with lines of the plane: those
 * lines move to a new vertex at the same point, in the order they have in
 * the plane. A sheet only touches the new face there (ADR-034 property 5).
 * Leaves a corner alone where a face or an edge is shared across the cut.
 * Returns what puts every corner back, or `null` if none was parted.
 * @internal
 */
export function partSheetsAtCorners(
    mesh: HalfEdgeMesh, loop: readonly HalfEdge[], frame: PlaneFrame, planeTol: number, bound: number,
): (() => void) | null {
    const undo: Array<() => void> = [];
    const onLoop = new Set(loop.flatMap((h) => [h, h.twin!]));
    const inPlane = (p: Vertex): boolean => Math.abs(planeDistance(frame, p.position)) <= planeTol;
    const faceInPlane = (f: Face): boolean => mesh.getFaceVertices(f).every(inPlane);
    for (const v of new Set(loop.map((h) => h.vertex))) {
        const fans = collectVertexFans(v, bound, 'partSheetsAtCorners');
        const ring = fans.find((fan) => fan.some((x) => onLoop.has(x))) ?? [];
        const stays = new Set(ring.filter((x) => {
            const faces = [x.face, x.twin!.face].filter((f): f is Face => f !== null);
            return !onLoop.has(x) && (faces.length > 0 ? !faces.some(faceInPlane) : !inPlane(x.vertex));
        }));
        if (![...stays].some((x) => x.face !== null || x.twin!.face !== null)) continue;
        if (ring.some((x) => {
            const n = threadedSuccessor(x);
            return x.twin!.face !== null && n !== null && stays.has(n) !== stays.has(x);
        })) continue;
        if ([...stays].some((x) => halfEdgesOfEdge(x).some((y) => !stays.has(y.twin!.vertex === v ? y : y.twin!)))) continue;
        const moved = ring.filter((x) => !stays.has(x));
        const others = fans.filter((fan) => fan !== ring).flat();
        const was = v.halfEdge;
        const w = mesh.addVertex(v.position);
        noteVertexSplit(w, v);
        if (v.tol !== undefined) w.tol = v.tol;
        for (const x of [...moved, ...others]) retargetEnd(x.twin!, w);
        writeRing(ring.filter((x) => stays.has(x)));
        writeRing(moved);
        if (was && !stays.has(was)) setOutgoing(v, ring.find((x) => stays.has(x))!);
        setOutgoing(w, moved[0]);
        resortFan(mesh, w, moved);
        undo.push(() => {
            for (const x of [...moved, ...others]) retargetEnd(x.twin!, v);
            writeRing(ring);
            setOutgoing(v, was);
            setOutgoing(w, null);
            mesh.spatialIndex.remove(w.id);
            mesh.vertices.delete(w.id);
        });
    }
    return undo.length > 0 ? () => { for (const u of undo.reverse()) u(); } : null;
}

/** Write `ring` (outgoing half-edges in ring order) as one ring cycle, and the threading from it. */
function writeRing(ring: readonly HalfEdge[]): void {
    writeFanOrder(ring.slice().reverse(), new Set(ring.filter(isDetachedWire)));
}
