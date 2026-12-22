/**
 * A solid imprint's curve pieces that close round a closed band on one of
 * its circles, joined into that circle (`SolidImprint.ts`, step 2c).
 *
 * The face × face solver answers per pair of faces, and the solid imprint
 * clips each answer to both faces. Where the other operand's surface comes
 * in several faces (a sphere read as eight rational bicubic patches,
 * OCCT `bopcommon_simple` ZI8: a cylinder whose top lies at the sphere's
 * center), the cut round the band arrives as several pieces, each with
 * both ends inside the band. Imprinted one at a time they are wires, and
 * the last one closes them into a ring the imprint reads as an island:
 * a disc on the band where the band should be divided in two, which no
 * later step can read (`surface-unresolved`, "The face boundary cannot be
 * read").
 *
 * When the pieces close, go round the band once, and all lie on one
 * circle of it (a constant-`v` section of a rail pair whose rails are
 * circles about one axis: a cylinder's or a cone's), they ARE that
 * circle: one closed arc, which the imprint divides the band along
 * (`splitBand`, two bands between their own rails). Exact (R1): the arc
 * is the band's own section (`railSectionCurve`), checked against every
 * piece's points, not fitted to them. Pieces on one such circle that
 * cover it all the way round however they overlap (`coverCircles`) are
 * that circle too. Pieces that do not close, or close off any such
 * circle, are left as they were.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import {
    closedArcImprintCurve, hostOf, loopsOf, sliceImprintCurve, splitBand,
    type ImprintCurve, type ImprintFaceResult, type ImprintOptions,
} from './Imprint';
import { bandTurns, chainSamples, segStart, type BandChainSeg } from './BandChain';
import { activeWeldTolerance } from './Cutter';
import { TOLERANCES } from '../math/KernelTolerances';
import { imprintCurvePoint } from './ImprintCurvePoint';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { railSectionCurve } from '../math/RailPairSurface';
import { projectToRailPair, type RailPairValue } from '../math/RailPairEval';
import { pointOnArc } from '../math/ArcMath';
import type { ArcCurve } from './EdgeCurve';
import { intersectCurves, type CurveRef } from '../math/CurveIntersection';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;

/** Samples per piece checked against the circle. */
const PIECE_SAMPLES = 8;
/** How far past a whole turn, in radians, pieces on one circle must run in all to count as overlapping answers. */
const OVERLAP_TURN = Math.PI / 2;

/** Distance from `p` to the circle `arc` lies on (its whole circle). */
function offCircle(arc: ArcCurve, p: Vector3): number {
    const d = new Vector3().subVectors(p, arc.center);
    const h = d.dot(arc.normal);
    const radial = Math.sqrt(Math.max(0, d.lengthSq() - h * h));
    return hypot2(h, radial - arc.radius);
}

/** One piece of a chain: its index, and whether the chain walks it end to start. */
interface Link { k: number; flip: boolean }

/** The pieces of `list` that chain end to end back to where they began, each chain in order. */
function closedChains(list: readonly ImprintCurve[], tol: number): Link[][] {
    const used = new Set<number>();
    const chains: Link[][] = [];
    const near = endsNear(list, tol);
    // A walk that ran out without closing, and at no step met a piece it
    // had taken already: a walk from any piece it took the right way round
    // follows it from there (the same first free piece at each step) and
    // runs out too, never meeting its own start. Such a piece is skipped
    // while `used` stays as it was. A carve's hundreds of cutter-wall
    // sections along an open run of a band (ABC 00060821) walked the rest
    // of the run from each piece.
    const deadAt = new Map<number, number>();
    for (let s = 0; s < list.length; s++) {
        if (used.has(s) || deadAt.get(s) === used.size) continue;
        const chain: Link[] = [{ k: s, flip: false }];
        const taken = new Set<number>([s]);
        const start = list[s].start;
        let end = list[s].end;
        let closed = false;
        let metTaken = false;
        for (;;) {
            if (chain.length > 1 && end.distanceTo(start) <= tol) { closed = true; break; }
            // A piece may come either way round: its start or its end meets this end.
            let next = -1;
            let flip = false;
            for (const k of near(end)) {
                if (used.has(k)) continue;
                const atStart = list[k].start.distanceTo(end) <= tol;
                const atEnd = !atStart && list[k].end.distanceTo(end) <= tol;
                if (!atStart && !atEnd) continue;
                if (taken.has(k)) { metTaken = true; continue; }
                if (next < 0) { next = k; flip = atEnd; if (metTaken) break; }
            }
            if (next < 0) break;
            chain.push({ k: next, flip });
            taken.add(next);
            end = flip ? list[next].start : list[next].end;
        }
        if (closed) {
            for (const l of chain) used.add(l.k);
            chains.push(chain);
        } else if (!metTaken) {
            for (const l of chain) if (!l.flip) deadAt.set(l.k, used.size);
        }
    }
    return chains;
}

/**
 * For a point, the pieces (ascending) whose start or end can lie within
 * `tol` of it: those with an end in the 27 grid cells of side `tol` around
 * its own, a superset the caller still measures, so it finds what a walk
 * over every piece finds, in the same order. Without a usable `tol`,
 * every piece. A carve of hundreds of cutter walls round a band (ABC
 * 00060821) walked every piece at every step of every chain.
 */
function endsNear(list: readonly ImprintCurve[], tol: number): (p: Vector3) => Iterable<number> {
    const all = list.map((_, k) => k);
    if (!(tol > 0) || !Number.isFinite(tol)) return () => all;
    const cell = (x: number) => Math.floor(x / tol);
    // Cells by a hash of their coordinates: two cells sharing a slot only add candidates.
    const slot = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
    const cells = new Map<number, number[]>();
    const finite = (q: Vector3) => Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z);
    for (let k = 0; k < list.length; k++) {
        for (const q of [list[k].start, list[k].end]) {
            if (!finite(q)) return () => all;
            const c = slot(cell(q.x), cell(q.y), cell(q.z));
            const at = cells.get(c);
            if (!at) cells.set(c, [k]); else if (at[at.length - 1] !== k) at.push(k);
        }
    }
    const seen = new Int32Array(list.length).fill(-1);
    let stamp = 0;
    return (p) => {
        if (!finite(p)) return all;
        stamp++;
        const cx = cell(p.x), cy = cell(p.y), cz = cell(p.z);
        const out: number[] = [];
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
            const at = cells.get(slot(cx + dx, cy + dy, cz + dz));
            if (at) for (const k of at) if (seen[k] !== stamp) { seen[k] = stamp; out.push(k); }
        }
        return out.sort((a, b) => a - b);
    };
}

/** The angle of `p` about the circle `arc`'s axis, from its reference axis. */
function angleOn(arc: ArcCurve, p: Vector3): number {
    const d = new Vector3().subVectors(p, arc.center);
    const w = new Vector3().crossVectors(arc.normal, arc.refAxis);
    return libm.atan2(d.dot(w), d.dot(arc.refAxis));
}

/**
 * Pieces lying on one circle of the band that together cover it all the
 * way round, however they overlap: that circle (`drop`, `add`). A circle
 * along the boundary between two of the other operand's faces (OCCT
 * `bop*_simple` ZL5: a cylinder through a torus's tube, cutting it on the
 * circles where its quarter patches meet) arrives from the faces on both
 * sides, each answer in fragments that overlap the other's, which neither
 * chain into a ring nor can be imprinted one over another.
 */
function coverCircles(
    mesh: HalfEdgeMesh, rails: RailPairValue, list: readonly ImprintCurve[], tol: number,
    drop: Set<number>, add: ImprintCurve[],
): void {
    const groups: Array<{ arc: ArcCurve; spans: Array<[number, number]>; ks: number[] }> = [];
    for (let k = 0; k < list.length; k++) {
        const at = imprintCurvePoint(list[k], mesh);
        if (!at) continue;
        const pts = Array.from({ length: PIECE_SAMPLES + 1 }, (_, i) => at(i / PIECE_SAMPLES));
        let g = groups.find((x) => pts.every((p) => offCircle(x.arc, p) <= tol));
        if (!g) {
            const arc = railSectionCurve(rails, 0, 1, projectToRailPair(rails, pts[0]).v, tol);
            if (!arc || typeof arc === 'string' || arc.type !== 'arc' || pts.some((p) => offCircle(arc, p) > tol)) continue;
            g = { arc, spans: [], ks: [] };
            groups.push(g);
        }
        // The angles the piece runs over, unwrapped along it.
        let raw = angleOn(g.arc, pts[0]), a = raw;
        let lo = a, hi = a;
        for (let i = 1; i < pts.length; i++) {
            const next = angleOn(g.arc, pts[i]);
            let da = next - raw;
            da -= 2 * Math.PI * Math.round(da / (2 * Math.PI));
            raw = next;
            a += da;
            lo = Math.min(lo, a);
            hi = Math.max(hi, a);
        }
        g.spans.push([lo, hi]);
        g.ks.push(k);
    }
    for (const g of groups) {
        // Whole circles already (a coaxial wall's, met twice: DeepCAD
        // 0008) are left as they come.
        if (g.ks.length < 2 || g.ks.every((k) => list[k].start.distanceTo(list[k].end) <= tol)) continue;
        // Covered all the way round: the spans, each brought to start in
        // [0, 2π) and sorted, leave no gap wider than `tol` along the
        // circle, back round to where the first starts.
        const gap = tol / g.arc.radius;
        const spans = g.spans.map(([lo, hi]) => {
            const s = lo - 2 * Math.PI * Math.floor(lo / (2 * Math.PI));
            return [s, s + (hi - lo)] as [number, number];
        }).sort((x, y) => x[0] - y[0]);
        let reach = spans[0][1];
        let covered = true;
        for (const [lo, hi] of spans.slice(1)) {
            if (lo > reach + gap) { covered = false; break; }
            reach = Math.max(reach, hi);
        }
        if (!covered || reach < spans[0][0] + 2 * Math.PI - gap) continue;
        // Only where the pieces overlap (each answer covers what its
        // neighbor's does): pieces that meet end to end are left to
        // `closedChains`, or kept where they do not close (a coaxial
        // wall's overlap, DeepCAD 0008, keeps its own ring).
        const total = spans.reduce((t, [lo, hi]) => t + (hi - lo), 0);
        if (total < 2 * Math.PI + OVERLAP_TURN) continue;
        const p0 = pointOnArc(g.arc, 0);
        add.push(closedArcImprintCurve({ curve: g.arc, start: p0, end: p0.clone() }));
        for (const k of g.ks) drop.add(k);
    }
}

/**
 * Join, on each closed band of `mesh` in `onFace`, the pieces that close
 * round it on one of its circles (see the module doc). Returns how many
 * circles replaced pieces.
 * @internal
 */
export function joinBandRings(mesh: HalfEdgeMesh, onFace: Map<Face, ImprintCurve[]>, tol: number): number {
    let joined = 0;
    for (const [face, list] of onFace) {
        if (list.length < 2 || face.innerLoops.length > 0) continue;
        if (face.surface.kind !== 'ruled' && face.surface.kind !== 'trimmed-rail') continue;
        const m = faceModel(face, { faces: mesh.faces });
        if (typeof m === 'string' || !m.railValue || m.region.period !== 1) continue;
        const rails = m.railValue;
        if (rails.railA.type !== 'arc' || rails.railB.type !== 'arc') continue;
        const chains = closedChains(list, tol);
        const drop = new Set<number>();
        const add: ImprintCurve[] = [];
        coverCircles(mesh, rails, list, tol, drop, add);
        for (const chain of chains) {
            if (chain.some(({ k }) => drop.has(k))) continue;
            const pts: Vector3[] = [];
            let ok = true;
            for (const { k, flip } of chain) {
                const at = imprintCurvePoint(list[k], mesh);
                if (!at) { ok = false; break; }
                for (let i = 0; i <= PIECE_SAMPLES; i++) pts.push(at(flip ? 1 - i / PIECE_SAMPLES : i / PIECE_SAMPLES));
            }
            if (!ok) continue;
            const v = projectToRailPair(rails, pts[0]).v;
            const arc = railSectionCurve(rails, 0, 1, v, tol);
            if (!arc || typeof arc === 'string' || arc.type !== 'arc') continue;
            if (pts.some((p) => offCircle(arc, p) > tol)) continue;
            // Round the band once: the angle about the axis, unwrapped
            // along the chain, turns a whole turn (not back and forth).
            const u = arc.refAxis.clone();
            const w = new Vector3().crossVectors(arc.normal, u);
            const angle = (p: Vector3): number => {
                const d = new Vector3().subVectors(p, arc.center);
                return libm.atan2(d.dot(w), d.dot(u));
            };
            let turn = 0;
            let prev = angle(pts[0]);
            for (let i = 1; i < pts.length; i++) {
                const a = angle(pts[i]);
                let da = a - prev;
                if (da > Math.PI) da -= 2 * Math.PI;
                if (da < -Math.PI) da += 2 * Math.PI;
                turn += da;
                prev = a;
            }
            if (Math.abs(Math.abs(turn) - 2 * Math.PI) > 0.25 * Math.PI) continue;
            const p0 = pointOnArc(arc, 0);
            add.push(closedArcImprintCurve({ curve: arc, start: p0, end: p0.clone() }));
            for (const { k } of chain) drop.add(k);
        }
        if (add.length === 0) continue;
        onFace.set(face, [...list.filter((_, k) => !drop.has(k)), ...add]);
        joined += add.length;
    }
    return joined;
}

/**
 * Divide the closed band `face` along each chain of `list`'s pieces that
 * closes round it off any one circle (`imprintBandChain`: two planes of a
 * box through a slanted hole wall, DeepCAD 0057), before its pieces are
 * imprinted one at a time, which would close them into an island. Returns
 * the pieces still to imprint and the faces now standing where `face`
 * stood; a chain that does not divide the band is left in the list.
 * @internal
 */
export function cutBandChains(
    mesh: HalfEdgeMesh, face: Face, list: readonly ImprintCurve[], tol: number,
): { rest: ImprintCurve[]; pieces: Face[] } {
    const pieces: Face[] = [face];
    if (list.length < 2 || (face.surface.kind !== 'ruled' && face.surface.kind !== 'trimmed-rail')) return { rest: [...list], pieces };
    const drop = new Set<number>();
    for (const chain of closedChains(list, tol)) {
        if (chain.length < 2) continue;
        const segs = chain.map(({ k, flip }) => ({ curve: list[k], flip }));
        for (const f of [...pieces]) {
            if (mesh.faces.get(f.id) !== f) continue;
            const r = imprintBandChain(mesh, f, segs, { tol });
            if (!r) continue;
            for (const p of r.pieces) if (!pieces.includes(p)) pieces.push(p);
            for (const { k } of chain) drop.add(k);
            break;
        }
    }
    return { rest: list.filter((_, k) => !drop.has(k)), pieces };
}

/**
 * Divide the closed band `face` along a cut all the way round it that
 * arrives as several curves end to end (`chain`, in its walk): two planes
 * of a box meeting a slanted hole wall, each cutting it in a curve from
 * one point of the box's edge to the other (DeepCAD 0057). Imprinted one
 * at a time they are wires, and the last one closes them into a ring the
 * imprint reads as an island: a piece with no inner loop whose boundary
 * winds round the band, which no later step can read. Read as one cut,
 * they divide the band in two (`splitBand`), each piece holding one rim.
 *
 * The chain must lie inside the band (meeting none of its loop's edges but
 * the seam), cross the seam ruling once, and go round the band once. It is
 * restarted at the seam crossing (the piece holding it cut there). `null`
 * when any of that does not hold, with nothing changed: the caller then
 * imprints the pieces one at a time.
 * @internal
 */
function imprintBandChain(
    mesh: HalfEdgeMesh, face: Face, chain: readonly BandChainSeg[], opts: ImprintOptions = {},
): ImprintFaceResult | null {
    if (chain.length < 2 || face.surface.kind !== 'ruled' && face.surface.kind !== 'trimmed-rail') return null;
    const host = hostOf(mesh, face, opts);
    if (typeof host === 'string' || host.kind !== 'rails' || !host.closedBand || host.patchOf !== undefined) return null;
    const tol = opts.tol ?? Math.max(activeWeldTolerance(), TOLERANCES.railSurfaceIncidenceRel * host.scale);
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    const seam = loop.find((e) => e.twin && loop.includes(e.twin));
    if (!seam) return null;
    const edges = loopsOf(mesh, face).flatMap((l) => l.edges);
    // Where the chain meets the seam: once, and nowhere else on the loops.
    let cross: { k: number; t: number; point: Vector3 } | null = null;
    for (let k = 0; k < chain.length; k++) {
        const ic = chain[k].curve;
        const ref: CurveRef = { curve: ic.curve, start: ic.start, end: ic.end };
        for (const e of edges) {
            if (e === seam.twin) continue;
            const r = intersectCurves(ref, { curve: e.curve, start: originOf(e).position, end: e.vertex.position },
                { tol, hostOf: (id) => mesh.faces.get(id) ?? null });
            if (r.kind !== 'ok' || r.overlaps.length > 0) return null;
            if (r.crossings.length === 0) continue;
            if (e !== seam) return null;
            for (const c of r.crossings) {
                if (cross && cross.point.distanceTo(c.point) <= tol) continue;
                if (cross) return null;
                cross = { k, t: c.tA, point: c.point.clone() };
            }
        }
    }
    if (!cross) return null;
    // Round the band once.
    const pts = chainSamples(chain, mesh);
    if (!pts || Math.abs(bandTurns(host.rails!, host.scale, pts) ?? 0) !== 1) return null;
    // Restart the chain at the crossing.
    const { k, t, point } = cross;
    const sg = chain[k];
    const rest = [...chain.slice(k + 1), ...chain.slice(0, k)];
    let segs: BandChainSeg[];
    if (segStart(sg).distanceTo(point) <= tol) segs = [sg, ...rest];
    else if ((sg.flip ? sg.curve.start : sg.curve.end).distanceTo(point) <= tol) segs = [...rest, sg];
    else {
        const a = sliceImprintCurve(sg.curve, 0, t, sg.curve.start, point, mesh);
        const b = sliceImprintCurve(sg.curve, t, 1, point, sg.curve.end, mesh);
        if (!a || !b) return null;
        segs = sg.flip
            ? [{ curve: a, flip: true }, ...rest, { curve: b, flip: true }]
            : [{ curve: b, flip: false }, ...rest, { curve: a, flip: false }];
    }
    const out: ImprintFaceResult = { faceId: face.id, pieces: [face], edges: [], wires: [], skipped: [] };
    const r = splitBand(mesh, face, host, { curve: segs[0].curve, inside: pts[0], chain: segs }, tol, new Set([face]));
    if (typeof r === 'string') return null;
    out.pieces.push(r.other);
    out.edges.push(...r.edges);
    return out;
}

/**
 * The closed `ruled` bands on which two closed curves cross: each is cut
 * with `wholeBandRails` (`SolidImprint.ts`, step 3). The first ring
 * divides a `ruled` band into two bands between their own rails
 * (`splitBand`), and the second ring, which runs across both, then lies
 * off each one's rails (`off-face`) and is not cut: two equal cylinders
 * whose axes cross (OCCT `bop*_simple` ZE1, DeepCAD 0051) meet in two
 * ellipses round each wall that cross where the walls touch, and the
 * lenses between them were never made. Pieces on the whole band's rails
 * hold both rings. Rings that do not cross (the two ends of a hole) leave
 * the band to be divided into bands.
 * @internal
 */
export function crossingRingBands(mesh: HalfEdgeMesh, onFace: ReadonlyMap<Face, ImprintCurve[]>, tol: number): Set<Face> {
    const out = new Set<Face>();
    for (const [face, list] of onFace) {
        if (face.surface.kind !== 'ruled') continue;
        const rings = list.filter((c) => c.start.distanceTo(c.end) <= tol);
        if (rings.length >= 2 && anyCross(mesh, rings, tol)) out.add(face);
    }
    return out;
}

/** Do two of the closed curves meet (K1: a crossing or an overlap)? */
function anyCross(mesh: HalfEdgeMesh, rings: readonly ImprintCurve[], tol: number): boolean {
    for (let i = 0; i < rings.length; i++) {
        for (let j = i + 1; j < rings.length; j++) {
            const r = intersectCurves(
                { curve: rings[i].curve, start: rings[i].start, end: rings[i].end },
                { curve: rings[j].curve, start: rings[j].start, end: rings[j].end },
                { tol, hostOf: (id) => mesh.faces.get(id) ?? null },
            );
            if (r.kind !== 'ok' || r.crossings.length > 0 || r.overlaps.length > 0) return true;
        }
    }
    return false;
}
