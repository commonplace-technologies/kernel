/**
 * Planning a sync on a plane whose vertices also carry geometry off it
 * (ADR-080 Phase 3, step 2): the ring each such vertex keeps, read so the
 * reconcile can thread the plane's edges into it.
 *
 * `planEntangledSync` is the entry; `planMixedRing`, `closedFanRing` and
 * `placeLoneMember` decide where the plane's darts sit in a ring that
 * holds off-plane edges too.
 *
 * Split out of `ArrangementFaceSync.ts` (plan 080 A4); the sync contract
 * is described there.
 * @internal
 */
import { collectVertexRing, isDetachedWire } from '../half-edge/VertexRing';
import { TOLERANCES } from '../math/KernelTolerances';
import { Vector3 } from '../math/linear';
import type { HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { cellContains, interiorPoint, type ArrangementStructure, type CellDiff, type DartRec, type FragmentRec } from './Arrangement2D';
import { planeRing } from './DartCycle';
import { type Pt } from './predicates';
import { SKETCH_FRAME } from './CurveFrame';
import { collectVertexFans, halfEdgesOfEdge } from '../half-edge/RadialRingCore';
import { type PlaneFrame } from './PlanarClusters';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';
import { FAN_DIRECTION_IN_PLANE, RING_DIRECTION_IN_PLANE_REL } from '../math/tolerances/other';
import {
    SKETCH_PLAN,
    dartHalfEdge,
    dartKeyOf,
    deriveConstraintSplit,
    ptNear2,
    type Adoption,
    type AnchorRing,
    type ConstraintSplit,
    type SyncPlan,
} from './ArrangementSync';
import { drawnInOpening } from './DrawnInOpening';
import { absorbOpenings, carriesLoops, coverOpenings, placeAcrossOpenings, type AbsorbedFace } from './OpeningsTakenIn';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * ADR-080 Phase 3, step 2 — the plan for a sync on a plane entangled with
 * geometry off it (`adoptSketchPlane(…, entangled)`), or `null` (legacy):
 *
 *  1. an edge the plane shares with a face off it (a constraint) is not
 *     split, and no face of the plane takes its half that the other face
 *     has; one lying in a face of the plane (the base of a wall standing
 *     in the face) is a free edge lying on it, out of the face's loop;
 *  2. a cell is void (no face) when it was void, or was made inside a
 *     void (a footprint under a solid on the plane);
 *  3. at every vertex the plane shares with geometry off it that the
 *     change reaches, the ring is written from both sides
 *     ({@link planMixedRing}); elsewhere the arrangement threads as in
 *     sketch mode.
 * @internal
 */
export function planEntangledSync(
    ctx: Adoption,
    after: ArrangementStructure,
    diff: CellDiff,
    ends: ReadonlyArray<readonly [Vertex, Pt]>,
): SyncPlan | null {
    const plan = planCells(ctx, after, diff, ends);
    if (plan || !ctx.undivided) return plan;
    // A part of a face that loose lines close (`Adoption.undivided`) cannot
    // be made a face where a wall's foot bounds it and the wall has the half
    // it would take: read as a void then, like any cell with no face. Not
    // where a face of the plane has the cell's side of an edge with more than
    // two uses: that side would be left with no face.
    for (const rec of ctx.beforeStructure.cells) {
        if (!ctx.undivided.has(rec.cell.id)) continue;
        for (const d of [rec.outerCycle, ...rec.holeCycles].flatMap((c) => ctx.beforeStructure.cycles[c])) {
            const he = dartHalfEdge(ctx.fragToHe, d);
            if (he.face !== null && !ctx.foreignHalfIds.has(he.id) && halfEdgesOfEdge(he).length > 2) return null;
        }
        ctx.voidCellIds.add(rec.cell.id);
    }
    ctx.undivided = undefined;
    return planCells(ctx, after, diff, ends);
}

function planCells(
    ctx: Adoption,
    after: ArrangementStructure,
    diff: CellDiff,
    ends: ReadonlyArray<readonly [Vertex, Pt]>,
): SyncPlan | null {
    const tol = Math.max(ctx.planeTol, ctx.arr.weldTolerance());
    const liveFrags = ctx.arr.allFragments();
    const frags = new Map(liveFrags.map((f) => [f.id, f]));
    // An edge that a face off the plane uses too (a wall standing on it,
    // ADR-110) is not cut here: a plane edge cut is made again, and the
    // wall would lose its use of it. The draw goes through a split of
    // every use of it instead (`edgeCrossingSegment`).
    for (const [fid, he] of ctx.fragToHe) if (!frags.has(fid) && halfEdgesOfEdge(he).length > 2) return null;
    // A constraint the draw crosses is split, the face off the plane with
    // it (`applyConstraintSplit`, when the plan runs). Until then each
    // child stands in for its piece of the parent: its half running the
    // same way, which has the same faces and, at the parent's ends, the
    // same face corners.
    const constraintSplits: ConstraintSplit[] = [];
    const splitVids = new Set<number>();
    const view: Adoption = {
        ...ctx,
        fragToHe: new Map(ctx.fragToHe),
        heToFrag: new Map(ctx.heToFrag),
        constraintFragIds: new Set(ctx.constraintFragIds),
    };
    for (const fid of ctx.constraintFragIds) {
        if (frags.has(fid)) continue;
        const heP = ctx.fragToHe.get(fid)!;
        if (ctx.foreignHalfIds.has(heP.id) && ctx.foreignHalfIds.has(heP.twin!.id)) return null; // a solid's edge crossed
        const split = deriveConstraintSplit(ctx, fid, liveFrags);
        if (!split) return null;
        const [va, vb] = ctx.constraintEndpoints.get(fid)!;
        const near = frags.get(split.childNear)!;
        const far = frags.get(split.childFar)!;
        view.fragToHe.delete(fid);
        view.fragToHe.set(near.id, near.a === va ? heP : heP.twin!);
        view.fragToHe.set(far.id, far.b === vb ? heP : heP.twin!);
        view.heToFrag.set(heP.id, near.id);
        view.heToFrag.set(heP.twin!.id, far.id);
        view.constraintFragIds.delete(fid);
        view.constraintFragIds.add(near.id);
        view.constraintFragIds.add(far.id);
        constraintSplits.push(split);
        splitVids.add(split.splitVid);
    }
    // Decision (ADR-034 property 4), refused here since 2026-10-21
    // (decision "Refuse explicitly"): a new face of the plane whose
    // only contact with a solid is a corner of it would make a second
    // fan at the vertex. The cell is left void, its edges wires, as the
    // legacy route leaves them, and the draw is not handed on.
    const refused = new Set<string>();
    for (let tries = 0; tries < 4; tries++) {
        const cornered = new Set<number>();
        const plan = planEntangledSyncOn(view, after, diff, ends, tol, frags, constraintSplits, splitVids, refused, cornered);
        if (plan || cornered.size === 0) return plan;
        const created = new Set(diff.created.map((c) => c.id));
        let grew = false;
        for (const rec of after.cells) {
            if (![rec.outerCycle, ...rec.holeCycles].some((c) => cornered.has(c))) continue;
            if (!created.has(rec.cell.id)) return null;
            if (!refused.has(rec.cell.id)) grew = true;
            refused.add(rec.cell.id);
        }
        if (!grew) return null;
    }
    return null;
}

function planEntangledSyncOn(
    ctx: Adoption,
    after: ArrangementStructure,
    diff: CellDiff,
    ends: ReadonlyArray<readonly [Vertex, Pt]>,
    tol: number,
    frags: ReadonlyMap<number, FragmentRec>,
    constraintSplits: ConstraintSplit[],
    splitVids: ReadonlySet<number>,
    refused: ReadonlySet<string> = new Set(),
    cornered?: Set<number>,
): SyncPlan | null {

    const voidAfter = new Set<string>(refused);
    const partsOfFaces = new Set<string>();
    for (const s of diff.survived) if (ctx.voidCellIds.has(s.before.id)) voidAfter.add(s.after.id);
    for (const c of diff.created) {
        const rep = interiorPoint(c);
        if (!rep) return null;
        const container = ctx.beforeStructure.cells.find((r) => cellContains(r.cell, rep));
        if (container && ctx.voidCellIds.has(container.cell.id)) { if (!drawnInOpening(ctx, after, c, container)) voidAfter.add(c.id); }
        else if (container && ctx.cellFace.get(container.cell.id)) partsOfFaces.add(c.id);
    }

    const dartCycle = new Map<string, number>();
    after.cycles.forEach((cyc, c) => cyc.forEach((d) => dartCycle.set(dartKeyOf(d.frag, d.forward), c)));
    // On the last try (`voidForeignCells`), a new cell bounded by the half
    // of a constraint that a face off the plane has, where a face of the
    // plane has the other half (ground beside the edge of a box sunk to
    // its top), has no face of the plane: the edge would need another
    // use. Its edges stay wires, and a loop they close through an edge
    // with two faces is made a face of its own, joined to it
    // (`closingSheet`, ADR-110 phase 4).
    const created = new Set(ctx.voidForeignCells ? diff.created.map((c) => c.id) : []);
    const cellOfCycle = new Map<number, string>();
    for (const rec of after.cells) for (const c of [rec.outerCycle, ...rec.holeCycles]) cellOfCycle.set(c, rec.cell.id);
    for (const fid of ctx.constraintFragIds) {
        const he = ctx.fragToHe.get(fid)!;
        const fwdForeign = ctx.foreignHalfIds.has(he.id);
        // A solid's edge lying in the plane (both halves on faces off it,
        // a fin drawn on a box's vertical edge): a new cell on either side
        // has no face of the plane either, for the same reason. The loop
        // it closes is joined to the edge as a sheet. Not beside a
        // provisional lid (`Face.lid`, the eaves of a hip roof drawn
        // before its walls) where a new cell lies: turning a sheet over is
        // tried first (`routeAfterReorienting`), and this next (`besideLids`).
        if (fwdForeign && ctx.foreignHalfIds.has(he.twin!.id)) {
            const besideNew = [true, false].some((fwd) => {
                const cy = dartCycle.get(dartKeyOf(fid, fwd));
                const cell = cy === undefined ? undefined : cellOfCycle.get(cy);
                return cell !== undefined && diff.created.some((c) => c.id === cell);
            });
            if (ctx.voidForeignCells !== 'besideLids' && (he.face!.lid || he.twin!.face!.lid) && besideNew) return null;
            for (const fwd of [true, false]) {
                const cy = dartCycle.get(dartKeyOf(fid, fwd));
                const cell = cy === undefined ? undefined : cellOfCycle.get(cy);
                if (cell !== undefined && created.has(cell)) voidAfter.add(cell);
            }
            continue;
        }
        // The other half bounds a face of the plane (the box's top).
        const own = fwdForeign ? he.twin! : he;
        if (ctx.foreignHalfIds.has(own.id) || !own.face || !ctx.planeFaceIds.has(own.face.id)) continue;
        const taken = dartCycle.get(dartKeyOf(fid, fwdForeign));
        const cell = taken === undefined ? undefined : cellOfCycle.get(taken);
        if (cell !== undefined && created.has(cell)) voidAfter.add(cell);
    }

    // A part of a face the draw divides is a face: were it left empty, the
    // face would lose it.
    if (diff.created.some((c) => voidAfter.has(c.id) && partsOfFaces.has(c.id))) return null;

    const cycleClass = new Map<number, 'face' | 'void'>();
    for (const rec of after.cells) {
        const cls = voidAfter.has(rec.cell.id) ? 'void' : 'face';
        cycleClass.set(rec.outerCycle, cls);
        for (const h of rec.holeCycles) cycleClass.set(h, cls);
    }
    const foreignDart = new Set<string>();
    const boundary = new Set<number>();
    const splitChildren = new Set(constraintSplits.flatMap((s) => [s.childNear, s.childFar]));
    for (const fid of ctx.constraintFragIds) {
        const he = ctx.fragToHe.get(fid)!;
        const fwdForeign = ctx.foreignHalfIds.has(he.id);
        foreignDart.add(dartKeyOf(fid, fwdForeign));
        const free = dartCycle.get(dartKeyOf(fid, !fwdForeign));
        const taken = dartCycle.get(dartKeyOf(fid, fwdForeign));
        if (free === undefined || taken === undefined) return null;
        // A solid's edge in the plane: both halves are the solid's.
        if (ctx.foreignHalfIds.has(he.twin!.id) && ctx.foreignHalfIds.has(he.id)) {
            foreignDart.add(dartKeyOf(fid, !fwdForeign));
            if (cycleClass.get(free) === 'face' || cycleClass.get(taken) === 'face') return null;
            continue;
        }
        const slit = free === taken;
        if (cycleClass.get(taken) === 'face' && !slit) return null; // a face here would take the other face's half
        // A piece of a split constraint lying in a face of the plane: the
        // split point would thread the face along the other face's edge.
        if (slit && cycleClass.get(free) === 'face' && splitChildren.has(fid)) return null;
        if (cycleClass.get(free) === 'face' && !slit) boundary.add(fid);
    }
    const skipDarts = new Set<string>(foreignDart);
    for (const fid of ctx.constraintFragIds) {
        if (boundary.has(fid)) continue;
        skipDarts.add(dartKeyOf(fid, true));
        skipDarts.add(dartKeyOf(fid, false));
    }

    // The vertices the plane shares: anchors (found by their point when
    // the draw just reached them) and the constraints' ends.
    const mixed = new Map<number, Vertex>();
    for (const w of ctx.anchors ?? []) {
        let vid = ctx.vertexToVid.get(w.id);
        const end = vid === undefined ? ends.find(([v]) => v === w) : undefined;
        if (end) {
            for (const f of frags.values()) {
                for (const x of [f.a, f.b]) {
                    const pos = ctx.arr.vertexPosition(x);
                    if (pos && ptNear2(pos, end[1], tol)) vid = x;
                }
            }
        }
        // (Not at a constraint's split point: the split makes its vertex; `w`'s sheet keeps its own.)
        if (vid !== undefined && !(end && splitVids.has(vid))) mixed.set(vid, w);
    }
    for (const fid of ctx.constraintFragIds) {
        const f = frags.get(fid)!;
        for (const x of [f.a, f.b]) if (!mixed.has(x) && !splitVids.has(x)) mixed.set(x, ctx.vidToVertex.get(x)!);
    }

    // A new line, or one already across an opening (both halves on the
    // face that took the opening in).
    const isBridge = (fid: number) => {
        const he = ctx.fragToHe.get(fid);
        return !!he && he.face !== null && he.face === he.twin!.face && ctx.planeFaceIds.has(he.face.id);
    };
    // Or a loose line, which divides an opening inside a face once a new line
    // closes a part of it with the loose one.
    const isLoose = (fid: number) => {
        const he = ctx.fragToHe.get(fid);
        return !!he && isDetachedWire(he);
    };
    const lineOrBridge = (fid: number) => !ctx.fragToHe.has(fid) || isBridge(fid) || isLoose(fid);
    const takenIn: AbsorbedFace[] = absorbOpenings(after, voidAfter, cycleClass, cellOfCycle, foreignDart, lineOrBridge, isBridge, isLoose, frags, new Set([...mixed.keys(), ...splitVids]));
    // The vertices the change reaches: ends of new fragments, and every
    // vertex on a cycle that holds one or bounds a new or changed cell.
    const touched = new Set<number>();
    for (const f of frags.values()) {
        if (ctx.fragToHe.has(f.id)) continue;
        touched.add(f.a);
        touched.add(f.b);
    }
    const changed = new Set([...diff.created.map((c) => c.id), ...diff.survived.filter((s) => s.changed).map((s) => s.after.id)]);
    const reach = new Set<number>();
    for (const rec of after.cells) {
        if (!changed.has(rec.cell.id)) continue;
        reach.add(rec.outerCycle);
        for (const h of rec.holeCycles) reach.add(h);
    }
    after.cycles.forEach((cyc, c) => {
        if (reach.has(c) || cyc.some((d) => !ctx.fragToHe.has(d.frag))) for (const d of cyc) touched.add(d.from);
    });
    // A face's cycle that the mesh threads otherwise at a vertex the plane
    // shares, though its cell is unchanged: a wire the face's loop stepped
    // over as detached (drawn from a point of an edge off the plane) now
    // bounds it, so the ring there is written as well. Read past the darts
    // the face's loop does not hold (a constraint's, and a slit, which is
    // detached).
    after.cycles.forEach((cyc, c) => {
        if (cycleClass.get(c) !== 'face') return;
        const inCycle = new Set(cyc.map((d) => dartKeyOf(d.frag, d.forward)));
        const held = (d: DartRec) => !skipDarts.has(dartKeyOf(d.frag, d.forward))
            && !inCycle.has(dartKeyOf(d.frag, !d.forward)) && ctx.fragToHe.has(d.frag);
        const n = cyc.length;
        for (let i = 0; i < n; i++) {
            const d = cyc[i];
            if (!held(d)) continue;
            // (Past a constraint that runs out to another loop of the cell
            // and back: the face's loop goes on where the cycle is back.)
            const at = cyc[(i + 1) % n].from;
            if (touched.has(at) || !mixed.has(at)) continue;
            let j = 1;
            while (j < n && !(cyc[(i + j) % n].from === at && held(cyc[(i + j) % n]))) j++;
            if (j >= n) continue;
            const dn = cyc[(i + j) % n];
            // (Wound against the plane so far: the loose lines there turn with it.)
            const h = dartHalfEdge(ctx.fragToHe, d);
            if (h.face === null || h.next !== dartHalfEdge(ctx.fragToHe, dn)) touched.add(at);
        }
    });

    const planRings = (taken: readonly AbsorbedFace[]): AnchorRing[] | null => {
        const rings: AnchorRing[] = [];
        // A split point carries the plane's darts only (the face off the
        // plane meets the plane along the constraint): its ring is the
        // plane's.
        for (const vid of splitVids) {
            const order = coverOpenings(planeRing(after, vid), taken, after, foreignDart, lineOrBridge);
            if (!order) return null;
            rings.push({ order });
        }
        for (const [vid, w] of mixed) {
            if (!touched.has(vid)) continue;
            const ring = planMixedRing(ctx, after, w, vid, boundary, cycleClass, taken, cornered);
            if (!ring) return null;
            if (ring.order.length > 0) rings.push(ring);
        }
        return rings;
    };
    // A face that takes openings in needs its loops carried by the rings
    // written where the plane meets faces off it; else the openings stay
    // as they are.
    let absorbed = takenIn;
    const corneredBefore = cornered ? new Set(cornered) : undefined;
    let rings = planRings(absorbed);
    if (absorbed.length > 0 && !(rings && carriesLoops(absorbed, rings))) {
        if (cornered) {
            cornered.clear();
            for (const c of corneredBefore!) cornered.add(c);
        }
        absorbed = [];
        rings = planRings(absorbed);
    }
    if (!rings) return null;
    return {
        ...SKETCH_PLAN,
        voidAfter,
        constraintSplits,
        anchorRings: rings,
        skipDarts,
        mixedVids: new Set([...mixed.keys(), ...splitVids]),
        ...(absorbed.length ? { absorbed } : {}),
    };
}

/**
 * ADR-080 Phase 3, step 2 — the ring of one vertex the plane shares with
 * geometry off it, from both sides: the plane's darts in the
 * arrangement's order (`rotationNext` runs clockwise in the frame), the
 * rest (edges off the plane, and constraints that bound no face of the
 * plane) in the order the vertex's ring has them. A face's corner at the
 * vertex is two members next to each other in the ring, so the members
 * off the plane fall into BLOCKS, joined by the corners of faces off the
 * plane, and each block goes into an opening of the plane (a corner with
 * no face of the plane): the opening next to the constraint whose face
 * joins it, or the one it points into (its constraint's direction, or its
 * edges' directions projected). Declines (`null`) on anything it cannot
 * decide: no opening, a closed fan off the plane, two free blocks in one
 * opening, a direction on a plane edge. The ring is one fan's: another fan
 * at the vertex, joined through an edge with more uses (a wall's corner,
 * ADR-110 D4), keeps its own.
 */
function planMixedRing(
    ctx: Adoption,
    after: ArrangementStructure,
    w: Vertex,
    vid: number,
    boundary: ReadonlySet<number>,
    cycleClass: ReadonlyMap<number, 'face' | 'void'>,
    absorbed: readonly AbsorbedFace[],
    cornered?: Set<number>,
): AnchorRing | null {
    const frame = ctx.frame ?? SKETCH_FRAME;
    const hanging = (frag: number) => ctx.constraintFragIds.has(frag) && !boundary.has(frag);

    // The plane's side, clockwise: next(rev(dᵢ)) = dᵢ₊₁.
    const rotI = new Map<string, DartRec>();
    const stepCycle = new Map<string, number>();
    const outgoing: DartRec[] = [];
    after.cycles.forEach((cyc, c) => {
        for (let i = 0; i < cyc.length; i++) {
            const nxt = cyc[(i + 1) % cyc.length];
            if (nxt.from !== vid) continue;
            outgoing.push(nxt);
            const k = dartKeyOf(cyc[i].frag, !cyc[i].forward);
            rotI.set(k, nxt);
            stepCycle.set(k, c);
        }
    });
    const all: DartRec[] = [];
    for (let cur: DartRec | undefined = outgoing[0]; cur && all.length < outgoing.length;) {
        all.push(cur);
        cur = rotI.get(dartKeyOf(cur.frag, cur.forward));
        if (cur && cur.frag === all[0].frag && cur.forward === all[0].forward) break;
    }
    if (all.length !== outgoing.length) return null;
    let iRing = all.filter((d) => !hanging(d.frag));
    if (iRing.length === 0) return { vertex: w, order: [] };
    let faced = iRing.map((d) => cycleClass.get(stepCycle.get(dartKeyOf(d.frag, d.forward))!) === 'face');
    const oldHalf = (d: DartRec): HalfEdge | null => (ctx.fragToHe.has(d.frag) ? dartHalfEdge(ctx.fragToHe, d) : null);
    const cellOfCycle = new Map<number, string>();
    for (const rec of after.cells) for (const c of [rec.outerCycle, ...rec.holeCycles]) cellOfCycle.set(c, rec.cell.id);
    // A line already across an opening: both halves on the face that took it
    // in, or a loose line lying in it.
    const onOneFace = (h: HalfEdge) => h.face !== null && h.face === h.twin!.face && ctx.planeFaceIds.has(h.face.id);
    const across = (corners: ReadonlyArray<readonly [number, number]>) => {
        const perm = placeAcrossOpenings(iRing.length, corners, (k) => cellOfCycle.get(stepCycle.get(dartKeyOf(iRing[k].frag, iRing[k].forward))!), (k) => { const h = oldHalf(iRing[k]); return h === null || onOneFace(h) || isDetachedWire(h); }, absorbed);
        if (!perm) return;
        const covered = new Set(perm.covered);
        faced = perm.order.map((k) => (covered.has(k) ? false : perm.moved.includes(k) ? true : faced[k]));
        iRing = perm.order.map((k) => iRing[k]);
    };

    // The other side, in the order of the fan that holds the plane's members (ADR-110 D4: one of several on an edge with more uses).
    const before = ctx.beforeStructure.cycles.flat().filter((d) => d.from === vid).length;
    let ring: HalfEdge[] | undefined;
    try {
        ring = collectVertexFans(w, 4 * ctx.arr.fragmentCount + 4096, 'arrangementFaceSync/mixed-ring').find((fan) => fan.filter((h) => ctx.heToFrag.has(h.id)).length === before);
    } catch {
        return null;
    }
    if (!ring) return null; // the plane's members in more than one fan
    const offPlane = ring.filter((h) => {
        const f = ctx.heToFrag.get(h.id);
        return f === undefined || hanging(f);
    });
    const joined = (x: HalfEdge, y: HalfEdge) => y.face !== null && x.twin!.next === y;
    if (offPlane.length === 0) {
        // Every edge at `w` lies in the plane, but a face off the plane may
        // still have a corner here, between two of them (the wall under a
        // box's top, at a point of the top's edge). A face of the plane in
        // that corner meets the face off it only at `w`: it would split the
        // corner, threading the face off the plane through it (refused, as
        // at a solid's corner).
        // A wall's corner between two edges of the plane, with new lines
        // across the opening under it (from a point of a tunnel's rim).
        const corners: Array<[number, number]> = [];
        iRing.forEach((dx, x) => {
            const hx = oldHalf(dx);
            const y = hx ? iRing.findIndex((d) => { const h = oldHalf(d); return h !== null && joined(hx, h) && !ctx.planeFaceIds.has(h.face!.id); }) : -1;
            if (y >= 0) corners.push([x, y]);
        });
        across(corners);
        const split = splitOffPlaneCorners(ctx, ring, iRing, faced, oldHalf, joined);
        if (split.length === 0) return { vertex: w, order: iRing };
        if (cornered) for (const k of split) cornered.add(stepCycle.get(dartKeyOf(iRing[k].frag, iRing[k].forward))!);
        return null;
    }

    // A solid's corner whose fan has a face in the plane (a wire drawn in
    // the plane of a box's side, out from its corner): the fan is closed,
    // so the new members, all dangling wires, go where the vertex sort
    // places them once they are detached, as at a corner with no face in
    // the plane.
    const angleOf = (d: Pick<DartRec, 'frag' | 'forward'>): number | null => {
        const f = ctx.arr.allFragments().find((x) => x.id === d.frag);
        if (!f || f.curve) return null;
        const p0 = ctx.arr.vertexPosition(d.forward ? f.a : f.b);
        const p1 = ctx.arr.vertexPosition(d.forward ? f.b : f.a);
        return p0 && p1 ? libm.atan2(p1.y - p0.y, p1.x - p0.x) : null;
    };
    // A face's corner holds the wires lying in it: they do not open it.
    const threadedAfter = (k: number, dir: 1 | -1): HalfEdge | undefined => {
        for (let j = 1; j < offPlane.length; j++) {
            const h = offPlane[(k + dir * j + offPlane.length) % offPlane.length];
            if (!isDetachedWire(h)) return h;
        }
        return undefined;
    };
    const open = offPlane.map((h, k) => {
        const next = threadedAfter(k, 1);
        if (!isDetachedWire(h)) return !next || !joined(h, next);
        const prev = threadedAfter(k, -1);
        return !prev || !next || !joined(prev, next);
    });
    const blocks: HalfEdge[][] = [];
    let blk: HalfEdge[] = [];
    const first = open.indexOf(true);
    for (let k = 1; first >= 0 && k <= offPlane.length; k++) {
        const at = (first + k) % offPlane.length;
        blk.push(offPlane[at]);
        if (open[at]) {
            blocks.push(blk);
            blk = [];
        }
    }

    {
        const fans: Array<[number, number]> = blocks.map((b) => [
            iRing.findIndex((d) => { const h = oldHalf(d); return h !== null && joined(h, b[0]); }),
            iRing.findIndex((d) => { const h = oldHalf(d); return h !== null && joined(b[b.length - 1], h); }),
        ]);
        across(fans);
    }
    const fresh = iRing.map((d) => oldHalf(d) === null);
    const n = iRing.length;
    // Each new member a dangling wire off every face: one cycle, bounding
    // no face of the plane, runs along both its sides (a line across an
    // opening divides it, and is left to the bridge).
    const cycleOf = new Map<string, number>();
    after.cycles.forEach((cyc, c) => cyc.forEach((d) => cycleOf.set(dartKeyOf(d.frag, d.forward), c)));
    const dangling = (d: DartRec) => {
        const c = cycleOf.get(dartKeyOf(d.frag, d.forward));
        return c !== undefined && c === cycleOf.get(dartKeyOf(d.frag, !d.forward)) && cycleClass.get(c) !== 'face';
    };
    if (fresh.some((x) => x) && !fresh.some((x, k) => x && (faced[k] || faced[(k - 1 + n) % n] || !dangling(iRing[k])))
        && ring.every((h, k) => joined(h, ring[(k + 1) % ring.length]))) {
        // A new wire lying in the plane of a face off the plane here is
        // placed only past a convex corner of the face, outside it (beyond
        // a box's corner); in the face, or in an opening of it, it is not
        // this plane's to place.
        const out = (h: HalfEdge) => h.vertex.position.clone().sub(w.position).normalize();
        for (let k = 0; k < n; k++) {
            if (!fresh[k]) continue;
            const theta = angleOf(iRing[k]);
            if (theta === null) return null;
            const t = frame.u.clone().multiplyScalar(libm.cos(theta)).addScaledVector(frame.v, libm.sin(theta));
            for (let j = 0; j < ring.length; j++) {
                const y = ring[(j + 1) % ring.length];
                if (!y.face) continue;
                const a = out(ring[j]);
                const b = out(y);
                const m = a.clone().cross(b);
                if (m.length() <= TOLERANCES.sinThetaDegeneracy || Math.abs(m.clone().normalize().dot(t)) > TOLERANCES.tangentParallelism) continue;
                const normal = y.face.outerLoop ? loopNormal(y.face.outerLoop) : null; // the face's own sense, not a hole's
                const convex = normal !== null && m.dot(normal) < 0;
                const inside = a.clone().cross(t).dot(m) >= 0 && t.clone().cross(b).dot(m) >= 0;
                if (!convex || inside) return null;
            }
        }
        // Until the sort, the ring keeps its face corners: the wires wait
        // in the corner after the first member off the plane.
        const dartOf = new Map<HalfEdge, DartRec>();
        iRing.forEach((d) => {
            const h = oldHalf(d);
            if (h) dartOf.set(h, d);
        });
        const order: Array<DartRec | HalfEdge> = [];
        for (const h of ring) {
            const d = dartOf.get(h);
            if (d) order.push(d);
            else if (offPlane.includes(h)) {
                order.push(h);
                if (h === offPlane[0]) order.push(...iRing.filter((_, k) => fresh[k]));
            }
        }
        if (order.length !== iRing.length + offPlane.length) return null;
        return { vertex: w, order, resort: true };
    }
    if (first < 0) {
        // A face of the plane cornered on a closed fan: the cycles it
        // would bound are reported, to be refused (decision).
        if (cornered && faced.some((f) => f)) {
            iRing.forEach((d, k) => { if (faced[k]) cornered.add(stepCycle.get(dartKeyOf(d.frag, d.forward))!); });
        }
        return closedFanRing(ctx, w, frame, iRing, faced, ring, offPlane, angleOf);
    }
    const cw = (from: number, to: number) => {
        const t = (from - to) % (2 * Math.PI);
        return t < 0 ? t + 2 * Math.PI : t;
    };
    // Faces of the plane all round the vertex (a point inside a floor
    // that wires leave): detached wires lie in a face's corner, the one
    // their direction in the plane falls in. Anything else off the plane
    // there would be a second fan.
    const inFaces = iRing.length > 0 && iRing.every((_, k) => faced[k]);
    if (inFaces && !blocks.every((blk) => blk.every(isDetachedWire))) return null;
    const openings = iRing.map((_, k) => k).filter((k) => inFaces || !faced[k]);

    const inGap: Array<{ start: HalfEdge[] | null; free: HalfEdge[][]; end: HalfEdge[] | null }> = iRing.map(() => ({ start: null, free: [], end: null }));
    // The sectors, first to last, one block's faces close from edge to edge.
    const closedUnder: Array<readonly [number, number]> = [];
    for (const b of blocks) {
        const s = b[0];
        const e = b[b.length - 1];
        // A face off the plane joining the block to a plane member.
        const from = iRing.findIndex((d) => {
            const h = oldHalf(d);
            return h !== null && joined(h, s);
        });
        const to = iRing.findIndex((d) => {
            const h = oldHalf(d);
            return h !== null && joined(e, h);
        });
        let gap: number | null = null;
        if (from >= 0) gap = from;
        if (to >= 0) {
            const g = (to - 1 + iRing.length) % iRing.length;
            if (gap !== null && gap !== g) {
                // A line in the opening the walls close under (an L's notch),
                // new, loose or across it, lies in their corner and does not open it.
                for (let k = gap; k !== g; k = (k + 1) % iRing.length) {
                    const h = oldHalf(iRing[(k + 1) % iRing.length]);
                    if (faced[k] || (h && !isDetachedWire(h) && !onOneFace(h))) return null;
                }
            } else {
                gap = g;
            }
        }
        if (gap === null) {
            if (openings.length === 1) {
                gap = openings[0];
            } else {
                // The block's direction in the plane: a constraint's own, or
                // its edges' directions projected.
                let theta: number | null = null;
                const own = b.filter((h) => ctx.heToFrag.has(h.id));
                if (own.length > 0) {
                    const f = ctx.heToFrag.get(own[0].id)!;
                    theta = angleOf({ frag: f, forward: ctx.fragToHe.get(f) === own[0] });
                } else {
                    const dir = new Vector3();
                    for (const h of b) dir.add(h.vertex.position.clone().sub(w.position).normalize());
                    const pd = { x: dir.dot(frame.u), y: dir.dot(frame.v) };
                    if (hypot2(pd.x, pd.y) > RING_DIRECTION_IN_PLANE_REL * Math.max(1, dir.length())) theta = libm.atan2(pd.y, pd.x);
                }
                if (theta === null) {
                    // Wires square to the plane lie in no opening of it
                    // more than another: the first takes them.
                    if (!b.every((h) => !h.face && !h.twin!.face)) return null;
                    gap = openings[0];
                } else {
                    const hits: number[] = [];
                    // A sheet standing on a plane edge's line touches the
                    // plane only here: either opening beside the edge takes it.
                    const beside: number[] = [];
                    const sheet = b.some((h) => h.face || h.twin!.face);
                    for (const k of openings) {
                        const last = angleOf(iRing[k]);
                        const next = angleOf(iRing[(k + 1) % iRing.length]);
                        if (last === null || next === null) return null;
                        const span = iRing.length === 1 ? 2 * Math.PI : cw(last, next);
                        const t = cw(last, theta);
                        if (t <= PARAM_RESOLUTION || Math.abs(t - span) <= PARAM_RESOLUTION) {
                            if (!sheet) return null; // a wire on a plane edge
                            beside.push(k);
                        } else if (t < span) {
                            hits.push(k);
                        }
                    }
                    if (hits.length !== 1 && beside.length === 0) return null;
                    gap = hits.length === 1 ? hits[0] : beside[0];
                }
            }
        }
        if (faced[gap] && !inFaces) return null;
        const slot = inGap[gap];
        if (from >= 0 && to >= 0) {
            if (slot.start || slot.end || slot.free.length) return null;
            slot.start = b;
            slot.end = [];
            closedUnder.push([gap, (to - 1 + iRing.length) % iRing.length]);
        } else if (from >= 0) {
            if (slot.start) return null;
            slot.start = b;
        } else if (to >= 0) {
            if (slot.end) return null;
            slot.end = b;
        } else {
            slot.free.push(b);
        }
    }
    // No sheet stands inside one block whose faces join both edges, in any
    // sector of the opening they close (loose lines can divide it).
    for (const [at, last] of closedUnder) {
        for (let k = at, done = false; !done; done = k === last, k = (k + 1) % iRing.length) {
            if (inGap[k].free.some((b) => b.some((h) => h.face || h.twin!.face))) return null;
        }
    }
    // More than one free block in one sector: they keep the order they
    // have in the vertex's ring, counted from the plane member before the
    // sector that the ring already holds (none: not decided).
    const ringIndex = new Map<HalfEdge, number>(ring.map((h, i) => [h, i]));
    for (let k = 0; k < iRing.length; k++) {
        const free = inGap[k].free;
        if (free.length < 2) continue;
        let anchor: number | undefined;
        for (let j = 0; j < iRing.length && anchor === undefined; j++) {
            const h = oldHalf(iRing[(k - j + iRing.length) % iRing.length]);
            if (h) anchor = ringIndex.get(h);
        }
        if (anchor === undefined) {
            // Every plane member here is new: the ring has nothing to count
            // the blocks from. When the vertex holds only wires (no face of
            // the plane, none off it), the vertex sort places the plane's
            // among the rest once they are detached, as on the legacy route
            // (with a face off the plane there it threaded the face's loop
            // through a wire).
            // One new line from a point of a face off the plane (the middle
            // of its edge, its corner) where wires also leave: the faces
            // there place it.
            if (faced.some((f) => f) || offPlane.some((h) => h.face || h.twin!.face)) {
                if (iRing.length !== 1 || faced[0]) return null;
                // (Among the edges that stay: a plane edge the line cut
                // leaves the ring with the pieces' parent.)
                return placeLoneMember(w, frame, offPlane, iRing[0], angleOf(iRing[0]), joined);
            }
            return { vertex: w, order: [...iRing, ...ring.filter((h) => offPlane.includes(h))], resort: true };
        }
        const at = (b: readonly HalfEdge[]) => (ringIndex.get(b[0])! - anchor! + ring.length) % ring.length;
        free.sort((x, y) => at(x) - at(y));
    }
    const order: Array<DartRec | HalfEdge> = [];
    for (let k = 0; k < iRing.length; k++) {
        order.push(iRing[k]);
        const slot = inGap[k];
        if (slot.start) order.push(...slot.start);
        for (const b of slot.free) order.push(...b);
        if (slot.end) order.push(...slot.end);
    }
    // Two plane members a face off the plane joins (two edges of it in
    // the plane) stay next to each other.
    for (let k = 0; k < iRing.length; k++) {
        const h = oldHalf(iRing[k]);
        const n = oldHalf(iRing[(k + 1) % iRing.length]);
        const slot = inGap[k];
        if (h && n && joined(h, n) && (slot.start || slot.end || slot.free.length)) return null;
    }
    // Nor does a sheet stand between two of them with only loose lines of
    // the plane there: it only touches the face off the plane, which would
    // thread through it.
    for (let k = 0; k < iRing.length; k++) {
        const h = oldHalf(iRing[k]);
        if (!h || !h.twin!.face) continue;
        let sheet = false;
        for (let j = k; j < k + iRing.length && !faced[j % iRing.length]; j++) {
            sheet ||= inGap[j % iRing.length].free.some((b) => b.some((x) => x.face || x.twin!.face));
            const n = oldHalf(iRing[(j + 1) % iRing.length]);
            // (A face of the plane there is what the change makes of it.)
            if (n && joined(h, n)) {
                if (sheet && !ctx.planeFaceIds.has(n.face!.id)) return null;
                break;
            }
            if (n && !isDetachedWire(n)) break;
        }
    }
    // Nor does a face of the plane.
    const split = splitOffPlaneCorners(ctx, ring, iRing, faced, oldHalf, joined);
    if (split.length === 0) return { vertex: w, order };
    for (const k of split) cornered?.add(stepCycle.get(dartKeyOf(iRing[k].frag, iRing[k].forward))!);
    return null;
}

/**
 * The sectors of the plane (indices into `iRing`, sector `k` lying between
 * `iRing[k]` and `iRing[k + 1]`) that carry a face of the plane inside the
 * corner of a face off the plane: two plane members `x`, `y` that a face
 * off the plane joins at the vertex (`joined(x, y)`) with a faced sector
 * of the plane between them.
 */
function splitOffPlaneCorners(
    ctx: Adoption,
    ring: readonly HalfEdge[],
    iRing: readonly DartRec[],
    faced: readonly boolean[],
    oldHalf: (d: DartRec) => HalfEdge | null,
    joined: (x: HalfEdge, y: HalfEdge) => boolean,
): number[] {
    const n = iRing.length;
    const at = new Map<HalfEdge, number>();
    iRing.forEach((d, k) => {
        const h = oldHalf(d);
        if (h) at.set(h, k);
    });
    const out = new Set<number>();
    const threaded = ring.filter((h) => !isDetachedWire(h));
    for (let i = 0; i < threaded.length; i++) {
        const x = threaded[i];
        const y = threaded[(i + 1) % threaded.length];
        if (!joined(x, y) || ctx.planeFaceIds.has(y.face!.id)) continue;
        const ix = at.get(x);
        const iy = at.get(y);
        if (ix === undefined || iy === undefined) continue;
        for (let k = ix; k !== iy; k = (k + 1) % n) {
            if (faced[k]) out.add(k);
        }
    }
    return [...out];
}

/**
 * The ring at `w` with the one new plane member `d` placed by the faces
 * round `w`: in the corner of the face it stands over (its foot on the
 * face's plane inside the corner, as the kernel's sorts place it), else in
 * the only opening between them; among the wires already there, in the
 * ring's turn. `null` when that is not decided: over two corners, on a
 * corner's edge, square to a face, in a face's plane inside it, or with
 * no single opening.
 */
function placeLoneMember(
    w: Vertex, frame: PlaneFrame, ring: readonly HalfEdge[], d: DartRec, theta: number | null,
    joined: (x: HalfEdge, y: HalfEdge) => boolean,
): AnchorRing | null {
    if (theta === null) return null;
    const n = ring.length;
    const nextThreaded = (i: number): number => {
        for (let k = 1; k <= n; k++) { const j = (i + k) % n; if (!isDetachedWire(ring[j])) return j; }
        return i;
    };
    const t = frame.u.clone().multiplyScalar(libm.cos(theta)).addScaledVector(frame.v, libm.sin(theta));
    const out = (h: HalfEdge) => h.vertex.position.clone().sub(w.position).normalize();
    const ccwAbout = (from: Vector3, to: Vector3, nn: Vector3): number => {
        const u = from.clone().addScaledVector(nn, -from.dot(nn)).normalize();
        const a = libm.atan2(to.dot(new Vector3().crossVectors(nn, u)), to.dot(u));
        return a < 0 ? a + 2 * Math.PI : a;
    };
    const eps = TOLERANCES.sinThetaDegeneracy;
    const openings: number[] = [];
    // The face corners the line stands over: its foot on the face's plane
    // inside the corner (the kernel's sorts put such a line there).
    const over: Array<{ at: number; normal: Vector3 }> = [];
    for (let i = 0; i < n; i++) {
        const x = ring[i];
        if (isDetachedWire(x)) continue;
        const y = ring[nextThreaded(i)];
        if (!joined(x, y) || !y.face) {
            openings.push(i);
            continue;
        }
        const normal = y.face.outerLoop ? loopNormal(y.face.outerLoop) : null;
        if (!normal) return null;
        // Inside the face: counter-clockwise about its normal from the
        // edge it leaves by to the edge it arrives by.
        const nn = normal.clone().normalize();
        const inPlane = Math.abs(nn.dot(t)) <= TOLERANCES.tangentParallelism;
        if (t.clone().addScaledVector(nn, -t.dot(nn)).length() < eps) return null;
        const span = ccwAbout(out(y), out(x), nn);
        const ang = ccwAbout(out(y), t, nn);
        // On the corner's edge: not decided.
        if (Math.abs(ang) < eps || Math.abs(ang - span) < eps || Math.abs(ang - 2 * Math.PI) < eps) return null;
        if (ang < span) {
            // A line in the face's plane, inside it, is the face's.
            if (inPlane) return null;
            over.push({ at: i, normal: nn });
        }
    }
    let at: number;
    let sideNormal: Vector3 | null;
    if (over.length > 1) return null;
    if (over.length === 1) {
        at = over[0].at;
        sideNormal = over[0].normal.clone();
    } else {
        if (openings.length !== 1) return null;
        at = openings[0];
        const side = ring[at].face ?? ring[nextThreaded(at)].twin!.face;
        sideNormal = side?.outerLoop ? loopNormal(side.outerLoop) : null;
    }
    const x = ring[at];
    const end = nextThreaded(at);
    // The wires already in the gap, and the new line among them, in the
    // ring's turn: clockwise about the normal of a face on either side
    // (inside that face the turn is counter-clockwise).
    if (!sideNormal) return null;
    const nn = sideNormal.normalize().negate();
    const turn = (dir: Vector3): number | null =>
        dir.clone().addScaledVector(nn, -dir.dot(nn)).length() < eps ? null : ccwAbout(out(x), dir, nn);
    const mine = turn(t);
    if (mine === null || mine < eps) return null;
    let k = (at + 1) % n;
    for (; k !== end; k = (k + 1) % n) {
        const a = turn(out(ring[k]));
        if (a === null || Math.abs(a - mine) < eps) return null;
        if (a > mine) break;
    }
    const order: Array<DartRec | HalfEdge> = [...ring.slice(at + 1), ...ring.slice(0, at + 1)];
    const pos = (k - at - 1 + n) % n;
    order.splice(pos, 0, d);
    return { vertex: w, order };
}

/** The Newell normal of the loop `h` runs on, or `null` (degenerate, or no loop). */
function loopNormal(h: HalfEdge): Vector3 | null {
    const nrm = new Vector3();
    let g = h;
    for (let i = 0; i < 100_000; i++) {
        const p = g.twin!.vertex.position;
        const q = g.vertex.position;
        nrm.x += (p.y - q.y) * (p.z + q.z);
        nrm.y += (p.z - q.z) * (p.x + q.x);
        nrm.z += (p.x - q.x) * (p.y + q.y);
        if (!g.next) return null;
        g = g.next;
        if (g === h) return nrm.length() > 0 ? nrm.normalize() : null;
    }
    return null;
}

/**
 * Whether `d` may lie in the face off the plane it runs along (`m` the
 * face's normal): a wire already there, or a new line that meets nothing
 * else in the face at its far end, so that it closes no loop there.
 */
function isWireInFace(ctx: Adoption, d: DartRec, m: Vector3): boolean {
    const old = ctx.fragToHe.get(d.frag);
    if (old) return old.face === null && old.twin!.face === null;
    const far = ctx.vidToVertex.get(d.to);
    if (!far?.halfEdge) return true;
    let ring: HalfEdge[];
    try {
        ring = collectVertexRing(far, 4 * ctx.arr.fragmentCount + 4096, 'arrangementFaceSync/wire-in-face');
    } catch {
        return false;
    }
    return ring.every((h) => Math.abs(m.dot(h.vertex.position.clone().sub(far.position).normalize())) > FAN_DIRECTION_IN_PLANE);
}

/**
 * The ring at `w` where the fan off the plane is closed (a solid's corner,
 * every face around it off the plane): the plane's members there must all
 * be wires, since a face of the plane with a corner at `w` would be a
 * second fan at the vertex (ADR-034 property 4). They go in one block;
 * once they are detached the vertex sort places them in the fan, as on
 * the legacy route. `null` when a member has a face corner at `w`, is
 * curved, or divides a sector's face: in its plane and inside its corner,
 * or in its plane at a corner that is not convex, and not a wire in it
 * (`isWireInFace`: a fin's top edge run from a box's corner into its top). A member in the plane of
 * a face but outside its convex corner (a sheet hinged on a box's edge,
 * its top edge running out past the box's corner in the plane of the
 * top) lies in no face.
 */
function closedFanRing(
    ctx: Adoption,
    w: Vertex,
    frame: PlaneFrame,
    iRing: readonly DartRec[],
    faced: readonly boolean[],
    ring: readonly HalfEdge[],
    offPlane: readonly HalfEdge[],
    angleOf: (d: DartRec) => number | null,
): AnchorRing | null {
    if (faced.some((f) => f)) return null;
    const dirs: Vector3[] = [];
    for (const d of iRing) {
        const theta = angleOf(d);
        if (theta === null) return null;
        dirs.push(frame.u.clone().multiplyScalar(libm.cos(theta)).addScaledVector(frame.v, libm.sin(theta)));
    }
    const out = (h: HalfEdge) => h.vertex.position.clone().sub(w.position).normalize();
    // Each face's corner at `w`: its edge in, turned out (`a`), and its
    // edge out (`b`).
    for (const b of ring) {
        if (!b.face || !b.prev?.twin) continue;
        const a = out(b.prev.twin);
        const m = a.clone().cross(out(b));
        if (m.length() <= PARAM_RESOLUTION) continue;
        m.normalize();
        const normal = b.face.outerLoop ? loopNormal(b.face.outerLoop) : null; // the face's own sense, not a hole's
        const convex = normal !== null && m.dot(normal) < 0;
        for (const [k, t] of dirs.entries()) {
            // Angular: a tilted frame at building scale leaves ~1e-9 of noise.
            if (Math.abs(m.dot(t)) > FAN_DIRECTION_IN_PLANE) continue;
            const inside = a.clone().cross(t).dot(m) >= 0 && t.clone().cross(out(b)).dot(m) >= 0;
            if ((!convex || inside) && !isWireInFace(ctx, iRing[k], m)) return null;
        }
    }
    return { vertex: w, order: [...iRing, ...offPlane], resort: true };
}
