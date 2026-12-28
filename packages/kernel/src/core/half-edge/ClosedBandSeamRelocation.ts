/**
 * ADR-026 Phase 4c, slice 4c-S — relocate a monogon wall's seam pillar
 * (decision: **S-a**).
 *
 * A cylinder or frustum built by `makeCircleEdge` + `extrudeFace` has ONE
 * ruled wall whose outer loop is `railA → pillar → railB → pillar'`:
 * two self-loop arc rails (one vertex each) joined by one straight edge,
 * the **seam pillar** — the `u = 0` ruling, with the wall on both of its
 * sides. The wall's `u` domain wraps there. Nothing about the surface
 * pins the pillar to that ruling: it is where the circle's vertex happened
 * to be when the circle was drawn.
 *
 * A decal or window that straddles the pillar used to be stored in the
 * S-b encoding (continuous `u` across the seam) with the pillar running
 * straight through it — exact on the surface, but a topological fiction:
 * part of an edge of the wall lies inside a hole of the wall, and the line
 * renderer draws it across the decal. This op removes the fiction by
 * moving the pillar instead of the decal:
 *
 *  1. pick the ruling farthest from everything drawn on the wall — the
 *     same widest-gap rule `ClosedBandSeam` uses to move the TESSELLATION
 *     seam (`resolvePillarSeam`), at a fixed 1024-ruling resolution so the
 *     shift `Δu = k₀/1024` is dyadic;
 *  2. move the two rail vertices to that ruling (`A(Δu)` and `B(1 − Δu)`,
 *     the trim convention `S = (1 − v)·A(u) + v·B(1 − u)`), and rotate
 *     each rail's `startAngle` so the arc's `t = 0` lands on its vertex —
 *     the rails are the same circles, re-parameterized;
 *  3. rewrite `u ← u − Δu` on EVERY trim hosted by the wall (`uv-line`
 *     endpoints, `uv-arc` / `developed-arc` / `geodesic-circle` centers, canonical in
 *     `[0, 1)`), including the offset rims of a bump stack (4c-7), whose
 *     walls use those trims as rails.
 *
 * Every trim then evaluates to the same 3D points (to rounding), the
 * surface is the same point set with `S_new(u, v) = S_old(u + Δu, v)`,
 * and the topology is untouched (no element created or destroyed: Euler
 * is trivially unchanged). The op VERIFIES both before it returns and
 * rolls back on any disagreement, so a refused relocation leaves the
 * document bit-for-bit as it was.
 *
 * **Monogon walls only.** On a digon band (two ruled faces, two arcs per
 * rail) the "seams" are real face boundaries, and a decal cannot straddle
 * them at all (`exits-host-face`); there is no pillar to move. A wall whose
 * rails are not full-circle self-loop arcs, or whose rail vertices carry
 * any edge besides the rails and the pillar, is refused
 * (`not-a-closed-band`).
 *
 * **When it runs.** Automatically, from the ops that draw on a wall: the
 * decal imprint (`imprintDevelopedCircle`) and the Line tool's surface-trim
 * pass (windows). It only moves the pillar when something drawn on the
 * wall meets it, so a wall with nothing across its seam is never touched.
 * Both callers run inside the gesture's `SnapshotCommand`, so the
 * relocation is part of that one undo step.
 *
 * **No clear ruling** (the drawings between them cover every ruling, or a
 * slot winds all the way round): refused with `no-clear-seam`, and the
 * automatic callers keep the S-b encoding — still exact, still validator
 * clean, but the pillar crosses a decal.
 *
 * Lives in the lazy developed-arc chunk (`DEVELOPED_ARC_IMPL.seam`).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { hasRails } from './FaceSurface';
import {
    isIntrinsicCircleTrim,
    isIntrinsicCircleUV,
    isSurfaceTrim,
    type ArcCurve,
    type EllipseCurve,
    type SurfaceTrim,
} from './EdgeCurve';
import {
    sampleHalfEdgeAtParameters,
    sampleUVCurve,
    surfaceTrimSampleCount,
    tessellateHalfEdge } from './EdgeTessellation';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { projectPointToRuledUV } from './PointLocation';
import { resolvePillarSeam, wrapU } from '../math/ClosedBandSeam';
import { clearRailBandSeam } from './RailBandSeam';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { pointToEllipseAngle } from '../math/EllipseMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { SEAM_RELOCATION_VERIFY_REL } from '../math/tolerances/halfEdge';
import { TINY } from '../math/tolerances/basis';
import { deviationOf, renderDeviationFor, surfaceTrimSize } from './RenderDeviation';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { isDetachedWire } from './VertexRing';
import { copyCurveRecord } from './EdgeCurveCopy';
import type { WritableRecord } from '../math/Writable';
import * as libm from '../math/fdlibm';

/**
 * Candidate rulings for the pillar. A power of two, so `Δu = k₀/cells` is
 * exact in binary and `u − Δu` loses nothing it need not.
 */
const PILLAR_CELLS = 1024;


/**
 * Relative agreement demanded of the post-relocation check (surface and
 * every trim), as a fraction of the wall's scale. A guard: the achieved
 * agreement is rounding (~1e-15 · scale); anything near this is a bug and
 * the op rolls back.
 */
const VERIFY_REL = SEAM_RELOCATION_VERIFY_REL; // ≈ 9.3e-10

/**
 * Why a relocation was refused. The mesh is untouched in every case.
 * @internal
 */
export type SeamRelocationRefusal =
    /** Not a monogon wall of two full-circle self-loop arc rails joined by
     * one bare pillar (digon bands, open bands, a pillar already split). */
    | 'not-a-closed-band'
    /** No ruling misses everything drawn on the wall. */
    | 'no-clear-seam'
    /** Something on the wall could not be placed in `(u, v)`, or the
     * post-relocation check disagreed (rolled back). */
    | 'unresolved';

/**
 * What {@link relocateClosedBandSeam} did.
 * @internal
 */
export type SeamRelocationOutcome =
    | {
        status: 'relocated';
        /** The old `u` of the new pillar ruling: every hosted `u` fell by this. */
        deltaU: number;
        /** Distinct trim curves rewritten. */
        trims: number;
        /**
         * Put the pillar back where it was (ADR-108 K7: an imprint that
         * moved it and then cut nothing). Only while the wall's loop and
         * its rail vertices are as the relocation left them.
         */
        restore: () => void;
    }
    /** Nothing drawn on the wall meets the pillar (or the pillar already
     * sits on the clearest ruling). */
    | { status: 'not-needed' }
    /** The automatic hook only: the face is not a wall between two
     * self-loop rails (a digon band, an open band) — there is no pillar. */
    | { status: 'not-applicable' }
    | { status: 'refused'; reason: SeamRelocationRefusal; detail: string };

/** The monogon wall's seam structure. */
interface PillarWall {
    railA: HalfEdge;
    railB: HalfEdge;
    /** The pillar half-edge on the wall's loop running `vA → vB`, and its twin. */
    up: HalfEdge;
    down: HalfEdge;
    vA: Vertex;
    vB: Vertex;
}

/**
 * Relocate `wall`'s seam pillar to the ruling farthest from everything
 * drawn on it — when something drawn on it meets the pillar, or always
 * with `opts.force`. See the module header.
 * @internal
 */
export function relocateClosedBandSeam(
    mesh: HalfEdgeMesh,
    wall: Face,
    opts: { force?: boolean; extraPaths?: ReadonlyArray<readonly number[]>; to?: number; wiresFirst?: boolean } = {},
): SeamRelocationOutcome {
    // `wiresFirst`: a ruling clear of the detached wires lying on the wall
    // as well (`wirePathsOnWall`), else of the rest alone (DeepCAD
    // 0097-00979264 has wires over every ruling).
    if (opts.wiresFirst) {
        const wires = wirePathsOnWall(mesh, wall);
        const rest = { ...opts, wiresFirst: false };
        if (wires.length === 0) return relocateClosedBandSeam(mesh, wall, rest);
        const out = relocateClosedBandSeam(mesh, wall, { ...rest, extraPaths: [...(opts.extraPaths ?? []), ...wires] });
        return out.status === 'relocated' ? out : relocateClosedBandSeam(mesh, wall, rest);
    }
    const pw = pillarWall(mesh, wall);
    if (typeof pw === 'string') return refuse('not-a-closed-band', pw);

    // ── What is drawn on the wall, in u ─────────────────────────────
    // (ADR-026 4c-X: plus what is about to be drawn, `extraPaths`: the
    // `u` samples of a circle not yet in the mesh.)
    const hosted = hostedTrims(mesh, wall);
    const cover = coverage(mesh, wall, hosted);
    if (typeof cover === 'string') return refuse('unresolved', cover);
    let du: number;
    if (opts.to !== undefined) {
        // ADR-026 4c-X — to a given ruling (a circle wider than the band
        // is round wants the pillar through its center, the ruling
        // farthest from where it overlaps itself), which must be clear of
        // everything already drawn on the wall.
        du = wrapU(opts.to);
        if (du === 0) return { status: 'not-needed' };
        if ([...cover.rings, ...cover.paths].some((seq, i) => coversRuling(seq, du, i < cover.rings.length))) {
            return refuse('no-clear-seam', /* internal */ 'something drawn on this wall crosses the ruling the seam must move to');
        }
    } else {
        for (const p of opts.extraPaths ?? []) cover.paths.push([...p]);
        const seam = resolvePillarSeam(cover.rings, cover.paths, PILLAR_CELLS);
        if (!seam.blockedAtSeam && !opts.force) return { status: 'not-needed' };
        if (seam.best === null) {
            return refuse('no-clear-seam', /* internal */ 'the drawings on this wall leave no ruling clear of them');
        }
        if (seam.best === 0) return { status: 'not-needed' };
        du = seam.best / PILLAR_CELLS;
    }

    // ── Before-state, for the check and the rollback ────────────────
    const scale = wallScale(pw);
    const surfaceBefore = surfaceProbe(pw, du);
    const trimBefore = new Map<SurfaceTrim, Vector3[]>();
    for (const [trim, he] of hosted) trimBefore.set(trim, tessellateHalfEdge(he, deviationOf(he), mesh));
    const arcs = railArcs(pw);
    // Every curve this writes, as it was: a curve record is never written
    // in place (`EdgeCurveCopy.ts`), so the rollback puts these back.
    const curvesBefore: Array<[HalfEdge, HalfEdge['curve']]> = [];
    for (const { halves } of arcs) for (const h of halves) curvesBefore.push([h, h.curve]);
    // Each trim on every half-edge that holds it (not only the twins).
    const holders = new Map<SurfaceTrim, HalfEdge[]>();
    if (hosted.size > 0) {
        for (const h of mesh.halfEdges.values()) {
            const c = h.curve;
            if (!isSurfaceTrim(c) || !hosted.has(c)) continue;
            const list = holders.get(c);
            if (list) list.push(h);
            else holders.set(c, [h]);
            curvesBefore.push([h, c]);
        }
    }
    const saved = {
        pA: pw.vA.position.clone(),
        pB: pw.vB.position.clone(),
    };
    const rollback = () => {
        pw.vA.position.copy(saved.pA);
        pw.vB.position.copy(saved.pB);
        for (const [h, c] of curvesBefore) h.curve = c;
        reindex(mesh, wall, pw);
    };

    // ── Move the pillar: the rails re-parameterized, not re-shaped ──
    const [newA] = sampleHalfEdgeAtParameters(pw.railA, [du]);
    const [newB] = sampleHalfEdgeAtParameters(pw.railB, [1 - du]);
    for (const { arc, rail, halves } of arcs) {
        const next = { ...arc, startAngle: angleOnArc(arc, rail === 'A' ? newA : newB) };
        for (const h of halves) h.curve = next;
    }
    pw.vA.position.copy(newA);
    pw.vB.position.copy(newB);
    for (const [trim, halves] of holders) {
        const next = copyCurveRecord(trim);
        next.uvCurve = shiftedUV(next.uvCurve, du);
        for (const h of halves) h.curve = next;
    }
    reindex(mesh, wall, pw);

    // ── Verify, or put everything back ──────────────────────────────
    const tol = VERIFY_REL * scale;
    const surfaceAfter = surfaceProbe(pw, 0);
    for (let i = 0; i < surfaceAfter.length; i++) {
        if (!(surfaceAfter[i].distanceTo(surfaceBefore[i]) <= tol)) {
            rollback();
            return refuse('unresolved', /* internal */ 'the re-parameterized wall did not reproduce the surface');
        }
    }
    for (const [trim, he] of hosted) {
        const before = trimBefore.get(trim)!;
        const after = tessellateHalfEdge(he, deviationOf(he), mesh);
        if (after.length !== before.length || after.some((p, i) => !(p.distanceTo(before[i]) <= tol))) {
            rollback();
            return refuse('unresolved', /* internal */ 'a trim on the wall did not evaluate to the same points after the move');
        }
    }
    return { status: 'relocated', deltaU: du, trims: hosted.size, restore: rollback };
}

/**
 * ADR-026 4c-X — could {@link relocateClosedBandSeam} move `wall`'s pillar
 * to the ruling `to` (its `opts.to`)? `null` when it could (or the pillar
 * is there already); otherwise why not. Reads, never writes.
 * @internal
 */
export function seamRelocationRefusal(mesh: HalfEdgeMesh, wall: Face, to: number): string | null {
    const pw = pillarWall(mesh, wall);
    if (typeof pw === 'string') return pw;
    const du = wrapU(to);
    if (du === 0) return null;
    const cover = coverage(mesh, wall, hostedTrims(mesh, wall));
    if (typeof cover === 'string') return cover;
    if ([...cover.rings, ...cover.paths].some((seq, i) => coversRuling(seq, du, i < cover.rings.length))) {
        return 'something drawn on this wall crosses the ruling the seam must move to';
    }
    return null;
}

/**
 * The automatic hook: relocate `wall`'s pillar when something drawn on it
 * meets it; otherwise (or when refused) leave the document as it is — the
 * S-b encoding is still exact. Never throws for a refusal.
 * @internal
 */
export function relocateSeamIfStraddled(mesh: HalfEdgeMesh, wall: Face): SeamRelocationOutcome {
    // A `trimmed-rail` band's seam is a real edge, moved by `RailBandSeam`.
    if (wall.surface.kind === 'trimmed-rail') {
        const moved = clearRailBandSeam(mesh, wall);
        return moved ? { status: 'relocated', deltaU: moved.to, trims: moved.trims, restore: moved.undo } : { status: 'not-applicable' };
    }
    if (!isMonogonWallCandidate(wall)) return { status: 'not-applicable' };
    return relocateClosedBandSeam(mesh, wall);
}

// ─── Structure ──────────────────────────────────────────────────

/**
 * Does the `u` sequence `seq` (a ring when `closed`) reach the ruling
 * `to`: a sample on it, or a step between two samples (the short way
 * round) across it?
 */
function coversRuling(seq: readonly number[], to: number, closed: boolean): boolean {
    const n = seq.length;
    for (let i = 0; i < n; i++) {
        const a = wrapU(seq[i]);
        if (a === to) return true;
        if (i + 1 >= n && !closed) break;
        const b = wrapU(seq[(i + 1) % n]);
        let d = b - a;
        d -= Math.round(d);
        // `to` measured from `a` the way the step runs, in (−1, 1).
        let x = to - a;
        x -= Math.round(x - d / 2);
        if (d >= 0 ? x >= 0 && x <= d : x <= 0 && x >= d) return true;
    }
    return false;
}

function refuse(reason: SeamRelocationRefusal, detail: string): SeamRelocationOutcome {
    return { status: 'refused', reason, detail };
}

function selfLoop(he: HalfEdge): boolean {
    return !!he.twin && he.twin.vertex === he.vertex;
}

/** Cheap pre-filter: a rail-pair face whose rails are both self-loops. */
function isMonogonWallCandidate(wall: Face): boolean {
    const s = wall.surface;
    return hasRails(s) && selfLoop(s.railA) && selfLoop(s.railB);
}

function isFullCircleArc(he: HalfEdge): boolean {
    const c = he.curve;
    // ADR-107 — a full ellipse re-parameterizes the same way (only its
    // `startAngle` changes).
    return (c.type === 'arc' || c.type === 'ellipse')
        && Math.abs(Math.abs(c.sweepAngle) - 2 * Math.PI) <= TOLERANCES.retagFullCircleSweep;
}

/**
 * Recognize the monogon wall: loop `[railA, up, railB, down]` (any
 * rotation), full-circle arc rails, one straight pillar with the wall on
 * both sides, and nothing else at either rail vertex. A string says why
 * not.
 */
function pillarWall(mesh: HalfEdgeMesh, wall: Face): PillarWall | string {
    if (mesh.faces.get(wall.id) !== wall || !wall.outerLoop) return 'the wall is not in the model';
    const s = wall.surface;
    if (!hasRails(s)) return 'the face is not a ruled wall';
    const { railA, railB } = s;
    if (!selfLoop(railA) || !selfLoop(railB)) return 'the wall is not a closed band (a rail is not a self-loop)';
    if (!isFullCircleArc(railA) || !isFullCircleArc(railB)) return 'the rails are not full circles';
    if (railA.face !== wall || railB.face !== wall) return 'the rails are not on the wall';
    const vA = railA.vertex;
    const vB = railB.vertex;
    if (vA === vB) return 'the rails share a vertex';
    const up = railA.next;
    const down = railB.next;
    if (!up || !down || up.twin !== down || up.next !== railB || down.next !== railA) {
        return 'the wall loop is not rail, pillar, rail, pillar';
    }
    if (up.curve.type !== 'line' || up.face !== wall || down.face !== wall) return 'the pillar is not a bare ruling';
    if (up.vertex !== vB || down.vertex !== vA) return 'the pillar does not join the rail vertices';
    if (wall.innerLoops.some((h) => h === up || h === down)) return 'the pillar is part of an inner loop';
    // Nothing else may hang off the rail vertices: 3 outgoing half-edges each.
    const allowed = new Set<HalfEdge>([railA, railA.twin!, railB, railB.twin!, up, down]);
    let atA = 0, atB = 0;
    for (const he of mesh.halfEdges.values()) {
        const origin = he.twin?.vertex;
        if (origin !== vA && origin !== vB) continue;
        if (!allowed.has(he)) return 'another edge meets a rail vertex';
        if (origin === vA) atA++;
        else atB++;
    }
    if (atA !== 3 || atB !== 3) return 'the rail vertices are not simple';
    return { railA, railB, up, down, vA, vB };
}

/** The distinct conic curve objects (arcs, ellipses) on both halves of both rails. */
function railArcs(pw: PillarWall): Array<{ arc: ArcCurve | EllipseCurve; rail: 'A' | 'B'; halves: HalfEdge[] }> {
    const byCurve = new Map<ArcCurve | EllipseCurve, { arc: ArcCurve | EllipseCurve; rail: 'A' | 'B'; halves: HalfEdge[] }>();
    for (const [he, rail] of [
        [pw.railA, 'A'], [pw.railA.twin!, 'A'], [pw.railB, 'B'], [pw.railB.twin!, 'B'],
    ] as const) {
        const c = he.curve as ArcCurve | EllipseCurve;
        const at = byCurve.get(c);
        if (at) at.halves.push(he);
        else byCurve.set(c, { arc: c, rail, halves: [he] });
    }
    return [...byCurve.values()];
}

/** Every distinct trim curve hosted by `wall`, with one half-edge carrying it. */
function hostedTrims(mesh: HalfEdgeMesh, wall: Face): Map<SurfaceTrim, HalfEdge> {
    const out = new Map<SurfaceTrim, HalfEdge>();
    for (const he of mesh.halfEdges.values()) {
        const c = he.curve;
        if (isSurfaceTrim(c) && c.hostFaceId === wall.id && !out.has(c)) out.set(c, he);
    }
    return out;
}

// ─── Coverage in u ──────────────────────────────────────────────

/**
 * The `u` samples of everything drawn on the wall: each inner loop of the
 * wall as a closed ring (in loop order), and every hosted trim as an open
 * path (a trim not on any wall loop — a nested decal's rim, a bump's
 * lifted rim — sits inside a ring already, but reading it costs nothing
 * and keeps the rule "every trim on the wall misses the pillar" local).
 */
function coverage(
    mesh: HalfEdgeMesh,
    wall: Face,
    hosted: ReadonlyMap<SurfaceTrim, HalfEdge>,
): { rings: number[][]; paths: number[][] } | string {
    const rings: number[][] = [];
    for (let li = 0; li < wall.innerLoops.length; li++) {
        const ring: number[] = [];
        for (const he of mesh.getFaceEdges(wall, li)) {
            const us = edgeU(mesh, wall, he);
            if (!us) return 'an edge on the wall could not be placed on its surface';
            ring.push(...us);
        }
        rings.push(ring);
    }
    const paths: number[][] = [];
    for (const [trim, he] of hosted) {
        const us = trimU(trim, wall) ?? edgeU(mesh, wall, he);
        if (!us) return 'a trim on the wall could not be placed on its surface';
        paths.push(us);
    }
    return { rings, paths };
}

/**
 * The `u` samples of every detached wire lying on `wall` (within the
 * face-planarity tolerance of its surface along all its length): a cut whose
 * ends are still free, waiting for the cut that closes it. Passed as
 * `extraPaths`, they keep the seam from moving under such a wire, where the
 * piece the wire later bounds would straddle the seam (ABC 00062695).
 * @internal
 */
export function wirePathsOnWall(mesh: HalfEdgeMesh, wall: Face): number[][] {
    const on = TOLERANCES.facePlanarity;
    const paths: number[][] = [];
    for (const he of mesh.halfEdges.values()) {
        if (!he.twin || he.id > he.twin.id || !isDetachedWire(he)) continue;
        const us: number[] = [];
        for (const p of tessellateHalfEdge(he, deviationOf(he), mesh)) {
            const uv = projectPointToRuledUV(p, wall);
            if (!uv || !(uv.distSq <= on * on)) { us.length = 0; break; }
            us.push(uv.u);
        }
        if (us.length > 0) paths.push(us);
    }
    return paths;
}

/** A trim's `u` samples from its descriptor (no inversion). */
function trimU(trim: SurfaceTrim, wall: Face): number[] | null {
    if (isIntrinsicCircleTrim(trim)) {
        const impl = developedArcImplOrNull();
        if (!impl) return null;
        try {
            return impl.developedArcUVSamples(trim, wall, renderDeviationFor(surfaceTrimSize(trim))).map(([u]) => u);
        } catch {
            return null;
        }
    }
    const uv = trim.uvCurve;
    if (isIntrinsicCircleUV(uv)) return null;
    return sampleUVCurve(uv, surfaceTrimSampleCount(uv, renderDeviationFor(surfaceTrimSize(trim)))).map(([u]) => u);
}

/** A half-edge's `u` samples: its descriptor when it is a trim on the
 * wall, else its tessellation inverted onto the wall. */
function edgeU(mesh: HalfEdgeMesh, wall: Face, he: HalfEdge): number[] | null {
    const c = he.curve;
    if (isSurfaceTrim(c) && c.hostFaceId === wall.id) {
        const us = trimU(c, wall);
        if (us) return us;
    }
    const out: number[] = [];
    for (const p of tessellateHalfEdge(he, deviationOf(he), mesh)) {
        const uv = projectPointToRuledUV(p, wall);
        if (!uv) return null;
        out.push(uv.u);
    }
    return out.length > 0 ? out : null;
}

// ─── The re-parameterization ────────────────────────────────────

/** The angle (in the arc's own frame) of a point on the arc's circle; for
 * an ellipse (ADR-107), its `θ` by the affine pull-back. */
function angleOnArc(arc: ArcCurve | EllipseCurve, p: Vector3): number {
    if (arc.type === 'ellipse') return pointToEllipseAngle(arc, p);
    const d = p.clone().sub(arc.center);
    const bin = new Vector3().crossVectors(arc.normal, arc.refAxis);
    return libm.atan2(d.dot(bin), d.dot(arc.refAxis));
}

/** A hosted `(u, v)` curve with `u ← u − Δu`, canonical on the band. */
function shiftedUV(uv: SurfaceTrim['uvCurve'], du: number): WritableRecord<SurfaceTrim['uvCurve']> {
    if (uv.type === 'uv-line') {
        // Shift both ends by the SAME whole turn, so a line stays the
        // run it was (short way, continuous) — only its origin moves.
        const x = uv.start[0] - du;
        const k = Math.floor(x);
        return { type: 'uv-line', start: [wrapU(x), uv.start[1]], end: [uv.end[0] - du - k, uv.end[1]] };
    }
    return { ...uv, center: [wrapU(uv.center[0] - du), uv.center[1]] };
}

/** `S(u, v)` in the trim convention at a fixed probe grid, `u` offset by `du`. */
function surfaceProbe(pw: PillarWall, du: number): Vector3[] {
    const out: Vector3[] = [];
    for (let i = 1; i < 16; i++) {
        const u = i / 16 + du;
        const w = u - Math.floor(u);
        const [a] = sampleHalfEdgeAtParameters(pw.railA, [w]);
        const [b] = sampleHalfEdgeAtParameters(pw.railB, [1 - w]);
        for (const v of [0, 0.5, 1]) out.push(a.clone().multiplyScalar(1 - v).addScaledVector(b, v));
    }
    return out;
}

function wallScale(pw: PillarWall): number {
    const pts = sampleHalfEdgeAtParameters(pw.railA, [0.25, 0.5, 0.75])
        .concat(sampleHalfEdgeAtParameters(pw.railB, [0.25, 0.5, 0.75]));
    return Math.max(scaleFor(pts), TINY);
}

/** Refresh the spatial index and face caches after the vertices moved. */
function reindex(mesh: HalfEdgeMesh, wall: Face, pw: PillarWall): void {
    for (const he of [pw.railA, pw.railA.twin!, pw.railB, pw.railB.twin!, pw.up, pw.down]) {
        const start = he.twin!.vertex.position;
        const end = he.vertex.position;
        mesh.spatialIndex.update({ id: he.id, position: start, type: 'edge', start, end });
    }
    for (const v of [pw.vA, pw.vB]) {
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
    }
    const faces = new Set<Face>([wall]);
    for (const he of [pw.railA.twin!, pw.railB.twin!]) if (he.face) faces.add(he.face);
    for (const f of faces) {
        invalidateFaceSimpleCache(mesh, f);
        mesh.reindexFace(f);
    }
}
