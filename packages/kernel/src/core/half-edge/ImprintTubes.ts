/**
 * ADR-118 slice 2 — the solid imprint's curves near an imported edge's
 * trim tube (ADR-041 2026-10-20): an edge of an imported trimmed face
 * holds its faces only to its trim tolerance, wider than the weld band,
 * so two faces' curves with a cutter can meet it apart, or one can run on
 * along it inside the tube. Before the cuts (`imprintSolids` step 2b) a
 * run along the edge is cut back (`trimTubeRuns`), ends the tube cannot
 * tell apart are made one point (`weldEndsInTubes`), and pieces too short
 * for any on-edge test are dropped (`dropPointPieces`).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { onImprintEdgeInterior, sliceImprintCurve, type ImprintCurve } from './Imprint';
import { imprintCurvePoint, imprintCurveSamples } from './ImprintCurvePoint';
import { joinCollinearLines } from './ImprintCollinearLines';
import { nearestPointOnArc } from '../math/ArcMath';
import { nearestPointOnEllipse } from '../math/EllipseMath';
import { pointOnFreeformEdgeInterior } from './CurvedEdgeOps';
import { LINE_CURVE } from './EdgeCurve';
import { FLATNESS_CAP_WELDS, outlineFlatness } from './FaceFlatness';
import { flatFacePlane } from './ToleranceTighten';
import { isEffectivelyPlanar } from './RuledSurface';
import { gridSurfaceOfFace } from './TrimmedPatch';
import { projectToGrid } from '../math/GridSurface';
import { distanceToRailSurface } from './RailSurfaceDistance';
import { APPROXIMATION_REL, FLOAT64_EPSILON } from '../math/tolerances/basis';
import { edgeTube } from './TouchBand';
import { hypot3 } from '../math/hypot';

/**
 * One half-edge per edge of the mesh.
 * @internal
 */
export function edgesOf(mesh: HalfEdgeMesh): HalfEdge[] {
    const seen = new Set<string>();
    const out: HalfEdge[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (seen.has(h.id)) continue;
        seen.add(h.id);
        if (h.twin) seen.add(h.twin.id);
        out.push(h);
    }
    return out;
}

const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;

/**
 * The tube about an edge (`TouchBand.edgeTube`): its tolerance, or the
 * wider trim tube of its two halves. The on-edge tests widen by it; it never grows.
 * @internal
 */
export const tubeOf = edgeTube;

/**
 * Does the edge of `h` (in `mesh`) hold `p` within `r`, at an end or on its interior?
 * @internal
 */
export function edgeHolds(mesh: HalfEdgeMesh, h: HalfEdge, p: Vector3, r: number): boolean {
    return originOf(h).position.distanceTo(p) <= r || h.vertex.position.distanceTo(p) <= r || onImprintEdgeInterior(mesh, h, p, r);
}

/**
 * The point of the edge of `h` nearest `p` (its ends included), or `null` where its curve cannot be evaluated.
 * @internal
 */
export function nearestOnEdge(mesh: HalfEdgeMesh, h: HalfEdge, p: Vector3): Vector3 | null {
    const a = originOf(h).position, b = h.vertex.position;
    let best = a.distanceTo(p) <= b.distanceTo(p) ? a : b;
    const take = (q: Vector3) => { if (q.distanceTo(p) < best.distanceTo(p)) best = q; };
    const c = h.curve;
    if (c.type === 'line') {
        const ab = b.clone().sub(a);
        const t = ab.lengthSq() > 0 ? p.clone().sub(a).dot(ab) / ab.lengthSq() : 0;
        if (t > 0 && t < 1) take(ab.multiplyScalar(t).add(a));
    } else if (c.type === 'arc') take(nearestPointOnArc(c, p).point);
    else if (c.type === 'ellipse') take(nearestPointOnEllipse(c, p).point);
    else {
        const hit = pointOnFreeformEdgeInterior(h, p, Infinity, mesh);
        if (hit === null) return null;
        if (hit) take(hit.point);
    }
    return best;
}

/** How far `p` is from the edge of `h`. */
function distanceToEdge(mesh: HalfEdgeMesh, h: HalfEdge, p: Vector3): number {
    return nearestOnEdge(mesh, h, p)?.distanceTo(p) ?? Math.min(originOf(h).position.distanceTo(p), h.vertex.position.distanceTo(p));
}

/** An edge with a trim tube, its reach (band plus tube) and its box padded by the reach. */
type Tubed = { mesh: HalfEdgeMesh; h: HalfEdge; reach: number; lo: Vector3; hi: Vector3; unflat: number };

/** The edges of `meshes` with a tube (`tubeOf`), one half-edge each, and the widest reach. */
function tubedEdges(meshes: readonly HalfEdgeMesh[], tol: number): { tubed: Tubed[]; widest: number } {
    const tubed: Tubed[] = [];
    let widest = 0;
    for (const mesh of meshes) {
        const flat = new Map<Face, number>();
        const flatnessOf = (f: Face | null): number => {
            if (f && !flat.has(f)) flat.set(f, outlineFlatness(mesh, f, tol));
            return f ? flat.get(f)! : 0;
        };
        for (const h of edgesOf(mesh)) {
            // An imported flat face no flatter than this (ABC 0007 00070288: a
            // floor with a corner 1e-7 off its plane) is met by a cut whose end
            // lies as far off its edges: the edge holds a tube that wide.
            // Each end of a cut is solved on one face's plane, so two ends
            // meeting at the edge between two such faces (a floor and a
            // chamfer) stand apart by up to both faces' unflatness, twice
            // over where the cut crosses the edge at a slant.
            const unflat = flatnessOf(h.face) + flatnessOf(h.twin?.face ?? null);
            const tube = Math.max(tubeOf(h), unflat > tol ? Math.min(FLATNESS_CAP_WELDS * tol, 2 * unflat) : 0);
            if (!(tube > 0) || !h.twin) continue;
            const reach = tol + tube;
            const pts = sampleHalfEdgeUniform(h, 9, mesh);
            const lo = pts[0].clone(), hi = pts[0].clone();
            for (const q of pts) { lo.min(q); hi.max(q); }
            // The samples' box, padded by the reach and the chords' sag.
            const pad = reach + 0.25 * lo.distanceTo(hi) / 8;
            lo.subScalar(pad); hi.addScalar(pad);
            tubed.push({ mesh, h, reach, lo, hi, unflat: unflat > tol ? Math.min(FLATNESS_CAP_WELDS * tol, unflat) : 0 });
            widest = Math.max(widest, reach);
        }
    }
    return { tubed, widest };
}

const inBox = (e: Tubed, p: Vector3): boolean =>
    p.x >= e.lo.x && p.x <= e.hi.x && p.y >= e.lo.y && p.y <= e.hi.y && p.z >= e.lo.z && p.z <= e.hi.z;

/** Samples of a run tested against a tube. */
/** Curves charted on two surfaces, whose ends are re-solved onto the vertices they join. */
const CHARTED: ReadonlySet<string> = new Set(['patch-intersection', 'surface-intersection']);
/** Conic pieces: dropped under a cover only when the cover is the other operand's own edge ({@link dropCoveredPieces}). */
const CONIC: ReadonlySet<string> = new Set(['arc', 'ellipse']);
const TUBE_RUN_SAMPLES = 9;

/** Halvings that place a point on a piece by its distance from the piece's end. */
const TUBE_RUN_HALVINGS = 60;

/**
 * Cut off a piece's run past another curve's end, along a tolerant edge
 * inside its tube. Two faces' curves with a cutter end on the imported
 * edge between the faces, each solved on its own surface; where the
 * cutter meets the edge at a glancing angle, one curve's end lies on the
 * other curve short of that curve's own end, which runs on along the edge
 * inside its tube (NIST FTC 10 AP242-e2: 5.3e-7 on, in tubes of 3.3e-7 and
 * 4.8e-7 at a band of 1.9e-7, the cutter's plane 18 degrees off the
 * edge). Cut in as they were, the run was a second edge beside the
 * imported edge's piece between the two ends, with a sliver between them,
 * and that piece, lying on the cutter within its tube, was a seam with no
 * partner (`unpartnered`).
 *
 * Where a piece's end is free (no other piece ends there) and lies in the
 * tube of an edge of a face the piece is listed on, and another piece's
 * end, also in that tube, lies on the piece within the band with every
 * point of the run from there to the free end in the tube, the piece is
 * cut back to that end, as long as what is kept leaves the tube. The
 * piece is changed in place, so both operands' lists see it. Returns how
 * many runs went.
 * @internal
 */
export function trimTubeRuns(
    a: HalfEdgeMesh, b: HalfEdgeMesh, lists: ReadonlyArray<Map<Face, ImprintCurve[]>>, tol: number,
): number {
    const { tubed } = tubedEdges([a, b], tol);
    if (tubed.length === 0) return 0;
    const facesOf = new Map<ImprintCurve, Set<Face>>();
    for (const m of lists) {
        for (const [f, list] of m) {
            for (const ic of list) {
                const fs = facesOf.get(ic);
                if (fs) fs.add(f); else facesOf.set(ic, new Set([f]));
            }
        }
    }
    const open = [...facesOf.keys()].filter((ic) => !ic.reseat && !(ic.curve.type !== 'line' && ic.start.distanceTo(ic.end) <= tol));
    const free = (ic: ImprintCurve, p: Vector3): boolean =>
        !open.some((o) => o !== ic && (o.start.distanceTo(p) <= tol || o.end.distanceTo(p) <= tol));
    const holds = (e: Tubed, p: Vector3): boolean => inBox(e, p) && edgeHolds(e.mesh, e.h, p, e.reach);
    let trimmed = 0;
    for (const ic of open) {
        const own = facesOf.get(ic)!;
        for (const atStart of [true, false]) {
            const end = atStart ? ic.start : ic.end;
            if (!free(ic, end)) continue;
            const held = tubed.filter((e) => (own.has(e.h.face!) || own.has(e.h.twin!.face!)) && holds(e, end));
            if (held.length === 0) continue;
            const others = open.flatMap((o) => (o === ic ? [] : [o.start, o.end]))
                .filter((p) => p.distanceTo(end) > tol && held.some((e) => holds(e, p)));
            const at = imprintCurvePoint(ic, held[0].mesh);
            if (!at) continue;
            const point = (t: number): Vector3 => (t === 0 ? ic.start : t === 1 ? ic.end : at(t));
            let cut: { t: number; p: Vector3 } | null = null;
            for (const p of others) {
                const d = p.distanceTo(end);
                // The parameter `d` from the free end, by halving (the run
                // leaves its end steadily: it is a few bands long).
                let lo = atStart ? 0 : 1, hi = atStart ? 1 : 0;
                if (point(hi).distanceTo(end) <= d) continue;
                for (let k = 0; k < TUBE_RUN_HALVINGS; k++) {
                    const mid = 0.5 * (lo + hi);
                    if (point(mid).distanceTo(end) < d) lo = mid; else hi = mid;
                }
                const t = 0.5 * (lo + hi);
                if (point(t).distanceTo(p) > tol || !(t > 0 && t < 1)) continue;
                if (cut && (atStart ? t >= cut.t : t <= cut.t)) continue;
                const run = imprintCurveSamples(ic, held[0].mesh, TUBE_RUN_SAMPLES, atStart ? 0 : t, atStart ? t : 1);
                if (run && held.some((e) => run.every((r) => edgeHolds(e.mesh, e.h, r, e.reach)))) cut = { t, p };
            }
            if (!cut) continue;
            const [t0, t1] = atStart ? [cut.t, 1] : [0, cut.t];
            // What is kept must leave the tube: a curve lying along the edge
            // the whole way (a cutter's face through the edge, NIST FTC 08
            // RC push) has no run off it to cut back, and would be cut to
            // a point.
            const kept = imprintCurveSamples(ic, held[0].mesh, TUBE_RUN_SAMPLES, t0, t1);
            if (!kept || held.some((e) => kept.every((r) => edgeHolds(e.mesh, e.h, r, e.reach)))) continue;
            const [p0, p1] = atStart ? [cut.p, ic.end] : [ic.start, cut.p];
            const piece = sliceImprintCurve(ic, t0, t1, p0, p1, held[0].mesh);
            if (!piece) continue;
            ic.curve = piece.curve;
            ic.start = piece.start;
            ic.end = piece.end;
            trimmed++;
        }
    }
    return trimmed;
}

/**
 * Make one point of the ends of curves that a tolerant edge cannot tell
 * apart. Where two curves end on the same edge of an imported trimmed face
 * (its trim tolerance, `tubeOf`, wider than the weld band), each was
 * solved on its own surface: a plane's line meets the edge's curve, and a
 * patch's intersection curve meets the patch's own trim, up to the tube
 * apart (NIST CTC 02: 1.4e-6 apart in a tube of 1.8e-6, at a band of
 * 1.2e-6). Cut as they are, the edge is split twice and a piece shorter
 * than two bands lies between the splits, a seam on one operand and a
 * wire on the other: the seams cannot be paired (`unpartnered`).
 *
 * Ends within the band of each other are welded too: the imprint would
 * end both at the first vertex it made, and a curved curve then misses
 * its vertex by up to the band (CTC 02: a patch-intersection 2.9e-7 off,
 * validator rule 28).
 *
 * The ends within `tol + tube` of each other, both held by that edge, are
 * grouped (transitively, in the order the pieces were found: mesh order).
 * A group's lines take its first curved end (a curved curve's end is fixed
 * by its chart, a line's moves exactly), or, among lines alone, the end
 * nearest the edge; only where that end lies on the edge within the band,
 * so the operand that has the edge can end the lines on it. Pieces are
 * shared between `onA` and `onB`, so both operands see the same ends.
 * Returns the pieces whose ends moved.
 * @internal
 */
export function weldEndsInTubes(
    a: HalfEdgeMesh, b: HalfEdgeMesh, lists: ReadonlyArray<Map<Face, ImprintCurve[]>>, tol: number,
): Set<ImprintCurve> {
    const pieces: ImprintCurve[] = [];
    const seen = new Set<ImprintCurve>();
    for (const m of lists) for (const list of m.values()) for (const ic of list) if (!seen.has(ic)) { seen.add(ic); pieces.push(ic); }
    const snapped = linesOntoCurvedEnds(pieces, tol, a);
    const { tubed, widest } = tubedEdges([a, b], tol);
    if (tubed.length === 0) return snapped;
    type End = { ic: ImprintCurve; at: 'start' | 'end' };
    const ends: End[] = [];
    for (const ic of pieces) {
        if (ic.reseat || (ic.curve.type !== 'line' && ic.start.distanceTo(ic.end) <= tol)) continue;
        ends.push({ ic, at: 'start' }, { ic, at: 'end' });
    }
    const parent = ends.map((_, i) => i);
    const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const holders = (p: Vector3): Tubed[] => tubed.filter((e) => inBox(e, p) && edgeHolds(e.mesh, e.h, p, e.reach));
    const held = new Map<number, Tubed[]>();
    const holdersOf = (i: number): Tubed[] => {
        let hs = held.get(i);
        if (!hs) { hs = holders(ends[i].ic[ends[i].at]); held.set(i, hs); }
        return hs;
    };
    let joined = false;
    const near = endsWithin(ends.map((e) => e.ic[e.at]), widest);
    for (let i = 0; i < ends.length; i++) {
        const p = ends[i].ic[ends[i].at];
        for (const j of near(i)) {
            const d = p.distanceTo(ends[j].ic[ends[j].at]);
            if (d === 0 || d > widest) continue;
            const hj = holdersOf(j);
            if (hj.length === 0) continue;
            if (!holdersOf(i).some((e) => hj.includes(e) && d <= e.reach)) continue;
            parent[find(j)] = find(i);
            joined = true;
        }
    }
    if (!joined) return snapped;
    const groups = new Map<number, number[]>();
    for (let i = 0; i < ends.length; i++) {
        const r = find(i);
        const g = groups.get(r);
        if (g) g.push(i); else groups.set(r, [i]);
    }
    const touched = new Set<ImprintCurve>();
    for (const g of groups.values()) {
        if (g.length < 2) continue;
        // Charted ends only (no line, no conic): each was solved on one face's surface at an
        // unflat edge (ABC 0007 00070288: a floor's cut 4e-8 below the wall's); the one nearest
        // the edge stays and the others come to it, the miss their vertex's tolerance.
        const charted = g.every((i) => CHARTED.has(ends[i].ic.curve.type));
        let keep = g.find((i) => ends[i].ic.curve.type !== 'line') ?? g[0];
        if (ends[keep].ic.curve.type === 'line' || charted) {
            let best = Infinity;
            for (const i of g) {
                const p = ends[i].ic[ends[i].at];
                const d = Math.min(...holdersOf(i).map((e) => distanceToEdge(e.mesh, e.h, p)));
                if (d < best) { best = d; keep = i; }
            }
        }
        const p0 = ends[keep].ic[ends[keep].at];
        // An end solved on an unflat face's plane stands off the edge by up to its unflatness.
        if (Math.min(...holdersOf(keep).map((e) => distanceToEdge(e.mesh, e.h, p0) - e.unflat)) > tol) continue;
        const to = ends[keep].ic[ends[keep].at].clone();
        for (const i of g) {
            const e = ends[i];
            if (e.ic[e.at].distanceTo(to) === 0) continue;
            // A charted end comes only as far as the faces' unflatness: a recorded tube's wider gap is bridged (`bridgeTubeGaps`).
            if (e.ic.curve.type !== 'line' && !(charted && e.ic[e.at].distanceTo(to) <= tol + Math.max(0, ...holdersOf(i).map((x) => x.unflat)))) continue;
            e.ic[e.at] = to.clone();
            touched.add(e.ic);
        }
    }
    for (const ic of snapped) touched.add(ic);
    return touched;
}

/**
 * A conic piece's end brought back along it to a line's end that lies on
 * it. The loose clip (`clipToFacesOf`) stops a piece a band past where it
 * leaves a face, and a line meeting it there ends at the face's own corner:
 * the two ends are a band apart, give or take how far the corner lies off
 * the conic, so whether the line was moved onto the conic's end turned on
 * rounding. A cylinder's end circle meeting a box corner 1e-7 inside it
 * ended a band past the corner, at 1.00001 bands from the lines in one
 * frame and 0.99999 in another, and the box's edge along the wall then
 * ended at the corner on one operand and a band off it on the other (fuzz
 * hunt fb9ff3ce53). A line's end within two bands of a conic's end and
 * within one band of the conic itself, inside the piece, is where the
 * conic ends, however near the two ends already are: the piece is cut back
 * to the line end's foot (an arc or an ellipse is cut exactly), and the
 * line then meets it within the band. Returns the pieces cut.
 */
function conicsBackToLines(pieces: readonly ImprintCurve[], tol: number, mesh: HalfEdgeMesh): Set<ImprintCurve> {
    const cut = new Set<ImprintCurve>();
    const lineEnds: Vector3[] = [];
    for (const ic of pieces) if (ic.curve.type === 'line' && !ic.reseat) lineEnds.push(ic.start, ic.end);
    if (lineEnds.length === 0) return cut;
    for (const ic of pieces) {
        const c = ic.curve;
        if ((c.type !== 'arc' && c.type !== 'ellipse') || ic.reseat || ic.start.distanceTo(ic.end) <= 2 * tol) continue;
        for (const at of ['start', 'end'] as const) {
            const q = ic[at];
            let best: { t: number; point: Vector3 } | null = null, bestD = 2 * tol;
            for (const p of lineEnds) {
                const d = p.distanceTo(q);
                if (d > bestD) continue;
                const foot = c.type === 'arc' ? nearestPointOnArc(c, p) : nearestPointOnEllipse(c, p);
                if (foot.distance > tol || !(foot.t > 0 && foot.t < 1) || foot.point.distanceTo(q) <= APPROXIMATION_REL * tol) continue;
                best = { t: foot.t, point: foot.point }; bestD = d;
            }
            if (!best) continue;
            const piece = at === 'end'
                ? sliceImprintCurve(ic, 0, best.t, ic.start, best.point, mesh)
                : sliceImprintCurve(ic, best.t, 1, best.point, ic.end, mesh);
            if (!piece) continue;
            ic.curve = piece.curve;
            ic.start = piece.start;
            ic.end = piece.end;
            cut.add(ic);
        }
    }
    return cut;
}

/**
 * A line's end within the weld band of a curved piece's end, made that
 * end (ABC 00064735: a host's notch face 4e-8 off flat met the cutter's top
 * along a line whose end the solve put 6e-9 off the corner, where an arc
 * from the host's round ends exactly; welded at the line's end, the arc
 * missed its vertex by 6e-9, past its own band of 1e-11). A curved
 * curve's end is fixed by its chart, a line's moves exactly. Returns the
 * lines moved.
 *
 * Line ends at one point (within `APPROXIMATION_REL` of the band) get one
 * answer, the first one's. A contact line is often found twice, once from
 * each face beside it, and its two copies end at one crossing up to
 * rounding; the loose clip ends a curved piece exactly a band from that
 * crossing. Read end by end, rounding put one copy's end inside the band
 * and the other's outside, so one copy moved and the other did not, and
 * the face was cut by both: a seam and a sliver of its rim with no
 * partner (ABC 00066670 push, `imprint:unpartnered`).
 */
function linesOntoCurvedEnds(pieces: readonly ImprintCurve[], tol: number, mesh: HalfEdgeMesh): Set<ImprintCurve> {
    const moved = conicsBackToLines(pieces, tol, mesh);
    const curvedEnds: Vector3[] = [];
    for (const ic of pieces) if (ic.curve.type !== 'line' && !ic.reseat) curvedEnds.push(ic.start, ic.end);
    if (curvedEnds.length === 0) return moved;
    const onePoint = APPROXIMATION_REL * tol;
    const decided: Array<{ p: Vector3; to: Vector3 | null }> = [];
    for (const ic of pieces) {
        if (ic.curve.type !== 'line' || ic.reseat) continue;
        for (const at of ['start', 'end'] as const) {
            const p = ic[at];
            let to = decided.find((x) => x.p.distanceTo(p) <= onePoint)?.to;
            if (to === undefined) {
                to = null;
                for (const q of curvedEnds) {
                    const d = q.distanceTo(p);
                    if (d <= tol && (!to || d < to.distanceTo(p))) to = q;
                }
                decided.push({ p: p.clone(), to: to?.clone() ?? null });
            }
            if (to && to.distanceTo(p) > 0) { ic[at] = to.clone(); moved.add(ic); }
        }
    }
    return moved;
}

/**
 * Drop the pieces that are points: a curve `weldEndsInTubes` closed up
 * (`moved`), and a straight piece no longer than two bands that links
 * nothing. Every on-edge test leaves out a band about each end, so such a
 * piece could be neither found along a boundary nor paired with its seam
 * (NIST CTC 02: a cutter's edge clipped to the corner of a coplanar face,
 * 1.2e-6 long at a band of 1.2e-6, became a wire on the cutter alone).
 * A short line is kept where it is a link of a cut ({@link linksCut}):
 * each end meets another piece's end or the face's own loop, and it does
 * not lie along another piece. Dropped, it would leave the cut open (a
 * box whose foot is two bands under a cube's top: the foot's corner seam
 * on the cube's side, 1.5 bands long, joins the cube's top edge to the
 * foot's edge, and without it the box keeps a loose wire).
 * `meshes[i]` is the mesh of `lists[i]`'s faces, for reading their loops.
 * Returns how many went.
 * @internal
 */
export function dropPointPieces(
    lists: ReadonlyArray<Map<Face, ImprintCurve[]>>, moved: ReadonlySet<ImprintCurve>, tol: number, meshes?: readonly HalfEdgeMesh[],
): number {
    const gone = new Set<ImprintCurve>();
    lists.forEach((m, side) => {
        for (const [face, list] of m) {
            for (const ic of list) {
                if (ic.reseat) continue;
                const chord = ic.start.distanceTo(ic.end);
                if (ic.curve.type === 'line' && chord <= tol && !roundsToPoint(ic) && linksChain(ic, list, tol)) { ic.link = true; continue; }
                if (moved.has(ic) && chord <= tol) gone.add(ic);
                else if (ic.curve.type === 'line' && chord <= 2 * tol && !linksCut(ic, list, face, meshes?.[side], tol)) gone.add(ic);
                else if (ic.curve.type !== 'line' && chord <= tol && meshes && staysAtPoint(ic, meshes[side], tol)) gone.add(ic);
            }
        }
    });
    if (gone.size === 0) return 0;
    for (const m of lists) {
        for (const [f, list] of m) {
            const kept = list.filter((ic) => !gone.has(ic));
            if (kept.length === 0) m.delete(f); else m.set(f, kept);
        }
    }
    return gone.size;
}

/**
 * Does the curved piece `ic` stay within `tol` of its start all along: a
 * point, not a stretch of curve? A closed curve whose ends meet runs away
 * from them and is kept. (ABC 00066670: a thread flank's crossing with a
 * pushed slab's wall clipped to 7e-16 at a wall's corner, one copy on each
 * solid, which the sew could not pair.)
 */
function staysAtPoint(ic: ImprintCurve, mesh: HalfEdgeMesh, tol: number): boolean {
    const pts = imprintCurveSamples(ic, mesh, POINT_PIECE_SAMPLES);
    return !!pts && pts.every((p) => p.distanceTo(ic.start) <= tol);
}

/** Samples along a curved piece read as a point by {@link staysAtPoint}. */
const POINT_PIECE_SAMPLES = 5;

/**
 * Is the short line `ic` a link of a cut on `face`: each end within `tol`
 * of another piece's end or of the face's own loop (`mesh` given), and
 * not lying along another piece (both ends within `tol` of one straight
 * piece: a stretch of that piece, which cuts it)?
 */
/**
 * Is the short line `ic` a link of a longer cut: at each end another
 * straight piece ends and leads away from it by more than the band? A
 * cut across a fan of sliver faces narrower than the band (an STL soup's
 * triangles at an apex, Thingi10K 61201) is one piece per sliver, some
 * shorter than the band; dropped as points, the slivers they cross stay
 * uncut and joined across the other solid's boundary.
 */
/**
 * Whether the ends of `ic` are one point to the last bits of their
 * coordinates: a chord no longer than the rounding of a difference of
 * them. Such a piece leads nowhere, so it links nothing (fuzz hunt
 * fb9ff3ce53, a wedge's wall touching a flat face at a point: a line of
 * 8.9e-16 between the ends of the cuts that meet there was made an edge
 * between two vertices at one point).
 */
function roundsToPoint(ic: ImprintCurve): boolean {
    const size = Math.max(...ic.start.toArray().map(Math.abs), ...ic.end.toArray().map(Math.abs));
    return ic.start.distanceTo(ic.end) <= 2 * FLOAT64_EPSILON * size;
}

function linksChain(ic: ImprintCurve, list: readonly ImprintCurve[], tol: number): boolean {
    // Another straight piece ending at `p` whose other end is farther from `q` than its end at `p` is: it leads away.
    const away = (p: Vector3, q: Vector3): boolean => list.some((x) => x !== ic && x.curve.type === 'line' && [[x.start, x.end], [x.end, x.start]].some(([e, o]) =>
        e.distanceTo(p) <= tol && o.distanceTo(q) > e.distanceTo(q) + tol));
    return away(ic.end, ic.start) && away(ic.start, ic.end);
}

function linksCut(ic: ImprintCurve, list: readonly ImprintCurve[], face: Face, mesh: HalfEdgeMesh | undefined, tol: number): boolean {
    const others = list.filter((x) => x !== ic);
    if (others.some((x) => x.curve.type === 'line' && [ic.start, ic.end].every((p) => offSegment(p, x.start, x.end) <= tol))) return false;
    const loop = mesh && face.outerLoop ? loopHalfEdges(mesh, face) : [];
    const joined = (p: Vector3, q: Vector3): boolean =>
        // Another piece's end at `p`, not one that is at the other end `q` as well.
        others.some((x) => [x.start, x.end].some((e) => e.distanceTo(p) <= tol && e.distanceTo(q) > tol))
        || (!!mesh && loop.some((h) => edgeHolds(mesh, h, p, tol)));
    return joined(ic.start, ic.end) && joined(ic.end, ic.start);
}

/** Every loop of `face`, as its half-edges. */
function loopHalfEdges(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    const out = mesh.getFaceHalfEdges(face, 'outer');
    for (const l of face.innerLoops ?? []) {
        for (let h: HalfEdge | null = l; h; h = h.next === l ? null : h.next) out.push(h);
    }
    return out;
}

/** Distance from `p` to the segment `a`–`b`. */
function offSegment(p: Vector3, a: Vector3, b: Vector3): number {
    const ab = b.clone().sub(a), len2 = ab.lengthSq();
    const t = len2 > 0 ? Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / len2)) : 0;
    return a.clone().addScaledVector(ab, t).distanceTo(p);
}

/** Points along a bridge tested against the edge's tube and the face's plane. */
/** Samples of a piece read against another that may cover it, ends included. */
const COVER_SAMPLES = 9;
/** Samples of the covering piece's polyline: its chords' sag under a band at these sizes. */
const COVERING_SAMPLES = 257;

/**
 * Pieces on one face that another piece of that face runs along end to
 * end, each sample within `tol` of it: one stretch of the face solved
 * twice, by two face pairs (ABC 0007 00079447: a ruled wall's section by
 * a flat face at y = 0.0036, and again by the patch beside it along the
 * part of their edge the wall crosses). The covered one is dropped; the
 * covering one cuts the face once. Only a charted piece (a crossing
 * solved on two surfaces) shorter than its cover: collinear straight
 * pieces overlapping are a different case, left as they are; a charted
 * cover only when it is one of `overlapEdges`, the other operand's own edge laid
 * on the face by an overlap (ABC 0007 00078866: two patches' sections of
 * a wall lying on a third patch's edges, their charts stopping 1.2e-5
 * short of the corner the edges meet at, kept beside those edges as wires).
 * A conic piece likewise, under such an edge only (verb fuzz, 2026-11-30:
 * a box side's section of a cylinder wall from a corner of the box to the
 * point where its edge touches the wall, under the arc of the box ∩
 * cylinder's wall the overlap laid there whole).
 * Straight pieces on a face lying along one line and overlapping are
 * joined first (`ImprintCollinearLines.ts`).
 * Read after pieces along a face's own edges are dropped. Returns how
 * many were dropped, a piece once for each face it left.
 * @internal
 */
export function dropCoveredPieces(
    lists: ReadonlyArray<Map<Face, ImprintCurve[]>>, meshes: readonly HalfEdgeMesh[], tol: number, overlapEdges: ReadonlySet<ImprintCurve> = new Set(),
): number {
    // Straight pieces along one line that overlap: one cut (`ImprintCollinearLines.ts`).
    const edges = new Set(overlapEdges);
    joinCollinearLines(lists, tol, edges);
    // A piece goes from each face where it has its cover, and only there:
    // on the other operand it may be that face's only cut there. (Kept on
    // every face until all had a cover, a piece along a wall of one operand
    // that runs along a crease of the other, the edge two of its faces meet,
    // was laid beside the cover as a second edge on the wall: fuzz hunt
    // fb9ff3ce53.)
    const covered = new Map<Face, Set<ImprintCurve>>();
    lists.forEach((m, side) => {
        const mesh = meshes[side];
        for (const [face, list] of m) {
            if (list.length < 2) continue;
            // Over a charted piece, the face is boxed by its curved edges'
            // samples too: a closed band's corners are the two ends of its
            // seam, which box a line, and a cover along the wall read as
            // running past it. A conic piece keeps the corners' box: on a
            // curved wall it is the plane section the wall takes, which a
            // cover beside it must not replace (fuzz hunt 2af00a2824).
            const corners = withinReachOf(mesh, face, false);
            let sampled: ((p: Vector3) => boolean) | null = null;
            const reachesFor = (x: ImprintCurve) => (CHARTED.has(x.curve.type) ? (sampled ??= withinReachOf(mesh, face, true)) : corners);
            const lines = new Map<ImprintCurve, Vector3[] | null>();
            const polyline = (ic: ImprintCurve) => {
                if (!lines.has(ic)) lines.set(ic, imprintCurveSamples(ic, mesh, ic.curve.type === 'line' ? 2 : COVERING_SAMPLES));
                return lines.get(ic)!;
            };
            for (const x of list) {
                const conic = CONIC.has(x.curve.type);
                if (x.reseat || (!CHARTED.has(x.curve.type) && !conic)) continue;
                const chord = x.start.distanceTo(x.end);
                const reaches = reachesFor(x);
                for (const y of list) {
                    // An edge of the other operand laid on the face holds a piece within its own tube too (ADR-309 D2: the sum),
                    // and covers one as long as itself, its ends within that band (the face's crossing along the edge, solved again).
                    const band = tol + (y.tube ?? 0);
                    if (y === x || y.reseat || ((CHARTED.has(y.curve.type) || conic) && !edges.has(y)) || y.start.distanceTo(y.end) <= chord - (edges.has(x) || !y.tube ? 0 : 2 * band)) continue;
                    // A cover that runs far past the face is not this face's cut: the imprint of a whole edge of the other operand cuts nothing there (ABC 00069438).
                    if (!reaches(y.start) || !reaches(y.end)) continue;
                    const py = polyline(y);
                    if (!py) continue;
                    // Off the cover's polyline past the band: read again finer there, past the chords' sag.
                    const on = (p: Vector3): boolean => offPolyline(p, py) <= band || offCurveNear(p, y, py, mesh) <= band;
                    if (![x.start, x.end].every(on)) continue;
                    const px = imprintCurveSamples(x, mesh, COVER_SAMPLES);
                    if (px && px.every(on)) { covered.set(face, (covered.get(face) ?? new Set()).add(x)); break; }
                }
                // No one cover, but the other operand's edges laid by an overlap, end to end, run along all of it: the
                // face's section along two of its edges meeting at a corner, solved as one conic (fuzz hunt fb9ff3ce53).
                if (!covered.get(face)?.has(x) && conic) {
                    // (Not a copy of the piece end to end: that one is read above, or kept.)
                    const same = (y: ImprintCurve) => { const b = 2 * tol + (y.tube ?? 0); return Math.min(Math.max(y.start.distanceTo(x.start), y.end.distanceTo(x.end)), Math.max(y.start.distanceTo(x.end), y.end.distanceTo(x.start))) <= b; };
                    const ys = list.filter((y) => y !== x && edges.has(y) && !y.reseat && !same(y) && reaches(y.start) && reaches(y.end));
                    const under = (p: Vector3) => ys.filter((y) => { const py = polyline(y), band = tol + (y.tube ?? 0); return !!py && (offPolyline(p, py) <= band || offCurveNear(p, y, py, mesh) <= band); });
                    const px = ys.length > 1 ? imprintCurveSamples(x, mesh, COVERING_SAMPLES) : null, used = new Set<ImprintCurve>();
                    // The edges used make one path along the piece: each end of one meets another's, or its edge holds an end of the piece.
                    const ends = () => [...used].every((y) => [y.start, y.end].every((p) => under(x.start).includes(y) || under(x.end).includes(y) || [...used].some((z) => z !== y && [z.start, z.end].some((q) => p.distanceTo(q) <= 2 * tol + (y.tube ?? 0) + (z.tube ?? 0)))));
                    if (px && px.every((p) => { const u = under(p); u.forEach((y) => used.add(y)); return u.length > 0; }) && used.size > 1 && ends()) covered.set(face, (covered.get(face) ?? new Set()).add(x));
                }
            }
        }
    });
    let gone = 0;
    for (const m of lists) {
        for (const [f, list] of m) {
            const out = covered.get(f);
            if (!out) continue;
            const kept = list.filter((ic) => !out.has(ic));
            gone += list.length - kept.length;
            if (kept.length === 0) m.delete(f); else m.set(f, kept);
        }
    }
    return gone;
}

/**
 * Whether a point lies near `face`: within its corners' box (with
 * `sampled`, its curved edges' samples too) grown by half that box's
 * diagonal (room for edges that bow past the corners).
 */
function withinReachOf(mesh: HalfEdgeMesh, face: Face, sampled: boolean): (p: Vector3) => boolean {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const points = sampled
        ? mesh.getFaceHalfEdges(face).flatMap((h) => (h.curve.type === 'line' ? [h.vertex.position] : sampleHalfEdgeUniform(h, REACH_SAMPLES, mesh)))
        : mesh.getFaceVertices(face).map((v) => v.position);
    for (const v of points) {
        const q = [v.x, v.y, v.z];
        for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], q[i]); hi[i] = Math.max(hi[i], q[i]); }
    }
    const pad = 0.5 * hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    if (!Number.isFinite(pad)) return () => true;
    return (p) => [p.x, p.y, p.z].every((c, i) => c >= lo[i] - pad && c <= hi[i] + pad);
}

/** Samples of a curved edge read for a face's box. */
const REACH_SAMPLES = 9;

/** Samples of the covering piece between two of its polyline's, read where a point lies off the polyline's chord. */
const COVER_REFINE_SAMPLES = 65;

/**
 * Distance from `p` to the piece `ic`, read finer than its polyline `pts`
 * (`imprintCurveSamples(ic, mesh, pts.length)`) about the chords nearest
 * `p`: a chord's sag can pass the band where the piece bends sharply (the
 * section of two cylinders near a point where they touch: fuzz hunt
 * 2af00a2824, a piece of that section 4.9e-6 off a 257-point polyline of
 * the whole, on it to 1e-8).
 */
function offCurveNear(p: Vector3, ic: ImprintCurve, pts: readonly Vector3[], mesh: HalfEdgeMesh): number {
    let best = Infinity, at = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
        const d = offPolyline(p, [pts[i], pts[i + 1]]);
        if (d < best) { best = d; at = i; }
    }
    const n = pts.length - 1;
    if (n < 1) return best;
    const fine = imprintCurveSamples(ic, mesh, COVER_REFINE_SAMPLES, Math.max(0, at - 1) / n, Math.min(n, at + 2) / n);
    return fine ? Math.min(best, offPolyline(p, fine)) : best;
}

/** Distance from `p` to the polyline `pts`. */
function offPolyline(p: Vector3, pts: readonly Vector3[]): number {
    let best = Infinity;
    for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1];
        const ab = b.clone().sub(a), len2 = ab.lengthSq();
        const t = len2 > 0 ? Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / len2)) : 0;
        best = Math.min(best, a.clone().addScaledVector(ab, t).distanceTo(p));
    }
    return best;
}

const BRIDGE_SAMPLES = 9;

/**
 * ADR-126 D4 at a tolerant edge the cutter's face meets at a glancing
 * angle: close the gap between two curves' ends on that face with the
 * edge's own run. The face's curves with the two faces at a tolerant edge
 * are each solved on their own surface, and end on the edge up to its
 * tube apart; at a glancing angle the ends lie further apart along the
 * edge than the tube is wide, too far to be one point (`weldEndsInTubes`),
 * and a curved end cannot move. The edge's run between them lies on the
 * face, so the operand with the edge cuts it as a seam; the face had
 * nothing there, and the seam had no partner (NIST FTC 10 AP242-e2's box
 * subtract: the box's side across a patch-to-patch edge of tube 7.4e-7,
 * the two section curves ending 2.0e-6 apart along it, at a band of
 * 1.9e-7).
 *
 * On a flat, ruled or patch face of either operand, two free ends (no other end of the
 * face's curves within the band) of different curves, held by one
 * tolerant edge of the other operand whose two faces carry those curves,
 * are joined by a line when every point of the line is in the edge's
 * tube and the edge's run beside it lies on the face within the band.
 * The line is the face's side of the seam; the seam keeps the edge's own
 * curve when the operands are joined. A free end with no such other is
 * joined to the corner where an edge of the face itself runs into the
 * other solid at that tolerant edge: the curve that ends there runs along
 * the face's own edge, and is not one of the face's (ABC-0007 00079111: a
 * cutter's round end across the rim of a bored pocket, 5.2e-7 apart in a
 * tube of 1.3e-7, at a band of 3.0e-7). Returns how many lines were added.
 * @internal
 */
export function bridgeTubeGaps(
    a: HalfEdgeMesh, b: HalfEdgeMesh, lists: readonly [Map<Face, ImprintCurve[]>, Map<Face, ImprintCurve[]>], tol: number,
): number {
    const { tubed } = tubedEdges([a, b], tol);
    if (tubed.length === 0) return 0;
    let added = 0;
    for (const [side, mesh] of [[0, a], [1, b]] as const) {
        const own = lists[side], other = lists[1 - side];
        const otherMesh = mesh === a ? b : a;
        for (const [face, list] of own) {
            if (list.length === 0) continue;
            const offFace = offFaceOf(mesh, face);
            if (!offFace) continue;
            type End = { ic: ImprintCurve; p: Vector3 };
            const ends: End[] = [];
            for (const ic of list) {
                if (ic.reseat || ic.start.distanceTo(ic.end) <= tol) continue;
                ends.push({ ic, p: ic.start }, { ic, p: ic.end });
            }
            const free = ends.filter((e) => !ends.some((o) => o !== e && o.p.distanceTo(e.p) <= tol));
            const used = new Set<End>();
            for (const e of tubed) {
                if (e.mesh !== otherMesh) continue;
                const sides = [e.h.face, e.h.twin!.face].map((f) => (f ? other.get(f) ?? [] : []));
                const carried = (ic: ImprintCurve) => sides.some((l) => l.includes(ic));
                const held = free.filter((x) => !used.has(x) && carried(x.ic) && inBox(e, x.p) && edgeHolds(e.mesh, e.h, x.p, e.reach));
                for (let i = 0; i < held.length; i++) {
                    for (let j = i + 1; j < held.length; j++) {
                        const [x, y] = [held[i], held[j]];
                        if (used.has(x) || used.has(y) || x.ic === y.ic) continue;
                        if (!runFits(e, x.p, y.p, offFace)) continue;
                        list.push({ curve: LINE_CURVE, start: x.p.clone(), end: y.p.clone() });
                        used.add(x); used.add(y);
                        added++;
                    }
                }
                for (const x of held) {
                    if (used.has(x)) continue;
                    const corner = nearestCorner(x.p, sides.flat().filter((ic) => !list.includes(ic)), mesh, face, tol, (q) => inBox(e, q) && edgeHolds(e.mesh, e.h, q, e.reach) && runFits(e, x.p, q, offFace));
                    if (!corner) continue;
                    list.push({ curve: LINE_CURVE, start: x.p.clone(), end: corner.clone() });
                    used.add(x);
                    added++;
                }
            }
        }
    }
    return added;
}

/** Does the tolerant edge's run beside the line from `p` to `q` lie on the face within its tube, and the line in the tube? */
function runFits(e: Tubed, p: Vector3, q: Vector3, offFace: (p: Vector3) => number | null): boolean {
    for (let k = 1; k < BRIDGE_SAMPLES - 1; k++) {
        const at = p.clone().lerp(q, k / (BRIDGE_SAMPLES - 1)), on = nearestOnEdge(e.mesh, e.h, at);
        if (!on || on.distanceTo(at) > e.reach || (offFace(on) ?? Infinity) > e.reach) return false;
    }
    return true;
}

/**
 * The end nearest `p` of the pieces `others`, past the band from it and
 * passing `fits`, that lies on the outline of `face`: where the face's own
 * edge runs into the other solid at the tolerant edge.
 */
function nearestCorner(p: Vector3, others: readonly ImprintCurve[], mesh: HalfEdgeMesh, face: Face, tol: number, fits: (q: Vector3) => boolean): Vector3 | null {
    let best: Vector3 | null = null;
    for (const ic of others) for (const q of [ic.start, ic.end]) {
        const d = q.distanceTo(p);
        if (d <= tol || (best && d >= best.distanceTo(p)) || !fits(q)) continue;
        if (mesh.getFaceHalfEdges(face, 'all').some((h) => edgeHolds(mesh, h, q, tol))) best = q;
    }
    return best;
}

/**
 * How far a point lies off a face's surface: its plane for a flat face,
 * its patch for a freeform one (ABC 0007 00072680: two cuts of a patch
 * 8.1e-8 apart at a tolerant corner), its rails' surface for a ruled or
 * developable one (ABC 0007 00070288: a ruled cutter wall across a
 * patch-to-floor edge); `null` for any other.
 * @internal
 */
export function offFaceOf(mesh: HalfEdgeMesh, face: Face): ((p: Vector3) => number | null) | null {
    if (face.surface.kind === 'planar' || isEffectivelyPlanar(mesh, face)) {
        const plane = flatFacePlane(mesh, face);
        return plane ? (p) => Math.abs(p.clone().sub(plane.c).dot(plane.n)) : null;
    }
    const patch = gridSurfaceOfFace(face);
    if (patch) return (p) => projectToGrid(patch, p).dist;
    const k = face.surface.kind;
    return k === 'ruled' || k === 'trimmed-rail' || k === 'developable-bezier' || k === 'host-patch' ? (p) => distanceToRailSurface(mesh, face, p) : null;
}

/**
 * For each point `i`, the points `j > i` (ascending) that can lie within
 * `r` of it: those in the 27 grid cells of side `r` around its own. Every
 * point within `r` is among them (a superset: the caller still measures),
 * so the pairs read are the pairs a full `j > i` sweep finds within `r`.
 * Without a usable `r`, every `j > i`. A plate with thousands of cutter
 * walls (ABC 00060833) compared every end with every other.
 */
function endsWithin(pts: readonly Vector3[], r: number): (i: number) => number[] {
    const all = (i: number) => { const out: number[] = []; for (let j = i + 1; j < pts.length; j++) out.push(j); return out; };
    if (!(r > 0) || !Number.isFinite(r)) return all;
    const cell = (x: number) => Math.floor(x / r);
    const cells = new Map<string, number[]>();
    pts.forEach((p, i) => {
        const k = `${cell(p.x)},${cell(p.y)},${cell(p.z)}`;
        const c = cells.get(k);
        if (c) c.push(i); else cells.set(k, [i]);
    });
    return (i) => {
        const p = pts[i];
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return all(i);
        const cx = cell(p.x), cy = cell(p.y), cz = cell(p.z);
        const out: number[] = [];
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
            for (const j of cells.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) if (j > i) out.push(j);
        }
        return out.sort((a, b) => a - b);
    };
}
