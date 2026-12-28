/**
 * ADR-026 4c-S on a `trimmed-rail` band: move the seam of a whole-turn
 * wall to another ruling, so that a decal drawn across the old one is
 * drawn clear of it.
 *
 * A `trimmed-rail` wall that runs the whole way round its axis has a seam:
 * a straight edge along the ruling `u = 0`, with the wall on both of its
 * sides, from a vertex on one rim to a vertex on the other. Nothing about
 * the surface pins it there. {@link moveRailBandSeam} moves it to the
 * ruling `to`:
 *
 *  1. both rails' `startAngle` turn by `to · sweep`, so `u = 0` is the new
 *     ruling and the surface is the same point set, `S′(u, v) = S(u + to, v)`;
 *  2. each seam vertex slides along its rim to the new ruling, and the two
 *     rim arcs on either side of it are re-cut there (one longer, one
 *     shorter; a whole circle only turns its start);
 *  3. every trim the wall hosts takes `u ← u − to`.
 *
 * Only where that changes nothing else: each seam vertex meets the seam
 * and two arcs of one circle with the same face across them, the new
 * ruling lies within those two arcs, and no other edge of the wall reaches
 * it. The move is checked (the surface, the trims) and undone on any
 * disagreement.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';
import type { ArcCurve, SurfaceTrim } from './EdgeCurve';
import { isSurfaceTrim } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { railPairPoint, railPoint, type RailCurveValue, type RailPairValue } from '../math/RailPairEval';
import { projectToRailPair, railPairScale } from '../math/RailPairSurface';
import { rewriteEdgeCurve, rewriteFaceSurface, copyCurveRecord } from './EdgeCurveCopy';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { wrapU } from '../math/ClosedBandSeam';
import { SEAM_RELOCATION_VERIFY_REL } from '../math/tolerances/halfEdge';
import { TOLERANCES } from '../math/KernelTolerances';
import * as libm from '../math/fdlibm';

/** Samples along each edge of the wall read for the rulings it covers. */
const COVER_SAMPLES = 24;

/** One seam vertex and the two rim arcs it joins. */
interface SeamEnd {
    vertex: Vertex;
    /** Its rail (`A` at `v = 0`, `B` at `v = 1`). */
    rail: 'A' | 'B';
    /** The rim half-edges of the wall into and out of the vertex (the same one for a whole circle). */
    into: HalfEdge;
    out: HalfEdge;
}

/** The whole-turn rail arcs of `rails`, or `null`. */
function wholeTurn(rails: RailPairValue): { a: ArcCurve; b: ArcCurve } | null {
    const { railA: a, railB: b } = rails;
    if (a.type !== 'arc' || b.type !== 'arc') return null;
    const whole = (c: ArcCurve): boolean => Math.abs(Math.abs(c.sweepAngle) - 2 * Math.PI) <= TOLERANCES.retagFullCircleSweep;
    return whole(a) && whole(b) ? { a, b } : null;
}

/** The angle of `p` on the circle of `arc`. */
function angleOf(arc: ArcCurve, p: Vector3): number {
    const d = p.clone().sub(arc.center);
    const bin = new Vector3().crossVectors(arc.normal, arc.refAxis);
    return libm.atan2(d.dot(bin), d.dot(arc.refAxis));
}

/** `x` brought within half a turn of zero. */
function nearZero(x: number): number {
    return x - 2 * Math.PI * Math.round(x / (2 * Math.PI));
}

/** The point at angle `t` on the circle of `arc`. */
function pointAt(arc: ArcCurve, t: number): Vector3 {
    const bin = new Vector3().crossVectors(arc.normal, arc.refAxis);
    return arc.center.clone().addScaledVector(arc.refAxis, arc.radius * libm.cos(t)).addScaledVector(bin, arc.radius * libm.sin(t));
}

/**
 * The arc `arc` with its end at `from` moved to `to` on the same circle,
 * the other end kept; `null` when the arc would turn through its other end
 * or vanish.
 */
function reEnded(arc: ArcCurve, from: Vector3, to: Vector3, tol: number): ArcCurve | null {
    const s = arc.startAngle, e = arc.startAngle + arc.sweepAngle;
    const atStart = pointAt(arc, s).distanceTo(from) <= tol, atEnd = pointAt(arc, e).distanceTo(from) <= tol;
    if (atStart === atEnd) return null; // neither end, or a whole circle
    const end = atStart ? s : e;
    const moved = end + nearZero(angleOf(arc, to) - end);
    const sweep = atStart ? e - moved : moved - s;
    if (Math.sign(sweep) !== Math.sign(arc.sweepAngle) || Math.abs(sweep) >= 2 * Math.PI) return null;
    const next = copyCurveRecord(arc);
    next.startAngle = atStart ? moved : s;
    next.sweepAngle = sweep;
    return next as unknown as ArcCurve;
}

/** A whole circle `arc` turned to start at `to`. */
function reStarted(arc: ArcCurve, to: Vector3): ArcCurve {
    const next = copyCurveRecord(arc);
    next.startAngle = angleOf(arc, to);
    return next as unknown as ArcCurve;
}

/** The seam half-edges of `face` (its own both sides) and each end's rims, or why not. */
function seamOf(mesh: HalfEdgeMesh, face: Face, rails: RailPairValue, tol: number): { up: HalfEdge; ends: [SeamEnd, SeamEnd] } | string {
    const edges = mesh.getFaceHalfEdges(face, 'all');
    const seams = edges.filter((h) => h.twin?.face === face);
    if (seams.length !== 2 || seams[0].twin !== seams[1]) return 'the wall has no one seam';
    const up = seams[0];
    if (up.curve.type !== 'line') return 'the seam is not a ruling';
    const ends: SeamEnd[] = [];
    for (const vertex of [up.twin!.vertex, up.vertex]) {
        // The rims: the wall's other half-edges into and out of the vertex.
        const into = edges.filter((h) => h.vertex === vertex && h.twin?.face !== face);
        const out = edges.filter((h) => h.twin?.vertex === vertex && h.twin?.face !== face);
        if (into.length !== 1 || out.length !== 1) return 'a seam vertex is not between two rim edges';
        const [i, o] = [into[0], out[0]];
        if (i.curve.type !== 'arc' || o.curve.type !== 'arc' || i.twin?.face !== o.twin?.face || !i.twin?.face) {
            return 'a seam vertex is not between two arcs of one face';
        }
        // Nothing else at the vertex: the seam's two halves and the two rims, each with its twin.
        let degree = 0;
        for (const h of mesh.halfEdges.values()) if (h.twin?.vertex === vertex) degree++;
        if (degree !== 3) return 'another edge meets a seam vertex';
        const q = projectToRailPair(rails, vertex.position);
        if (q.dist > tol || Math.min(q.v, 1 - q.v) > tol / railPairScale(rails)) return 'a seam vertex is not on a rail';
        ends.push({ vertex, rail: q.v < 0.5 ? 'A' : 'B', into: i, out: o });
    }
    if (ends[0].rail === ends[1].rail) return 'the seam does not run from rail to rail';
    return { up, ends: [ends[0], ends[1]] };
}

/**
 * Does an edge of `face` other than the seam and the rim arcs at its ends
 * reach the ruling `to` (its samples' `u`, the short way between two)?
 */
function rulingMet(mesh: HalfEdgeMesh, face: Face, rails: RailPairValue, skip: ReadonlySet<HalfEdge>, to: number): boolean {
    for (const h of mesh.getFaceHalfEdges(face, 'all')) {
        if (skip.has(h)) continue;
        const pts = tessellateHalfEdge(h, deviationOf(h), mesh);
        const us = (pts.length > COVER_SAMPLES ? pts.filter((_, i) => i % Math.ceil(pts.length / COVER_SAMPLES) === 0 || i === pts.length - 1) : pts)
            .map((p) => projectToRailPair(rails, p).u);
        for (let i = 0; i < us.length; i++) {
            const a = wrapU(us[i]);
            if (Math.abs(nearZero(2 * Math.PI * (a - to))) < ANGULAR_RESOLUTION) return true;
            if (i + 1 >= us.length) break;
            let d = wrapU(us[i + 1]) - a;
            d -= Math.round(d);
            let x = wrapU(to) - a;
            x -= Math.round(x - d / 2);
            if (d >= 0 ? x >= 0 && x <= d : x <= 0 && x >= d) return true;
        }
    }
    return false;
}

/**
 * Move `face`'s seam to the ruling `to` (`0 < to < 1`, in its current
 * `u`). Returns a function that puts it back, or `null`, the mesh
 * unchanged, when the seam cannot be moved there.
 * @internal
 */
export function moveRailBandSeam(mesh: HalfEdgeMesh, face: Face, to: number): (() => void) | null {
    if (face.surface.kind !== 'trimmed-rail') return null;
    const rails = face.surface.rails;
    const turn = wholeTurn(rails);
    if (!turn || !(to > 0 && to < 1)) return null;
    const scale = railPairScale(rails);
    const tol = TOLERANCES.railSurfaceIncidenceRel * scale;
    const seam = seamOf(mesh, face, rails, 100 * tol);
    if (typeof seam === 'string') return null;
    const skip = new Set<HalfEdge>([seam.up, seam.up.twin!, ...seam.ends.flatMap((e) => [e.into, e.out])]);
    if (rulingMet(mesh, face, rails, skip, to)) return null;

    // The new places, and each rim re-cut there.
    const writes: Array<{ h: HalfEdge; curve: ArcCurve }> = [];
    const moves: Array<{ vertex: Vertex; to: Vector3 }> = [];
    for (const end of seam.ends) {
        const at = railPoint((end.rail === 'A' ? rails.railA : rails.railB) as RailCurveValue, to);
        const into = end.into.curve as ArcCurve, out = end.out.curve as ArcCurve;
        if (end.into === end.out || into === out && end.into.twin === end.out) {
            writes.push({ h: end.into, curve: reStarted(into, at) });
        } else {
            // The new place lies on one of the two arcs: that one is cut short, the other runs on to it.
            const a = reEnded(into, end.vertex.position, at, 100 * tol);
            const b = reEnded(out, end.vertex.position, at, 100 * tol);
            if (!a || !b) return null;
            // Together they still turn as far as they did.
            if (Math.abs(Math.abs(a.sweepAngle) + Math.abs(b.sweepAngle) - Math.abs(into.sweepAngle) - Math.abs(out.sweepAngle)) > ANGULAR_RESOLUTION) return null;
            writes.push({ h: end.into, curve: a }, { h: end.out, curve: b });
        }
        moves.push({ vertex: end.vertex, to: at });
    }

    // Before, for the check and the undo.
    const probe = (r: RailPairValue, du: number): Vector3[] => {
        const out: Vector3[] = [];
        for (let i = 1; i < 16; i++) for (const v of [0, 0.5, 1]) out.push(railPairPoint(r, wrapU(i / 16 + du), v));
        return out;
    };
    const surfaceBefore = probe(rails, to);
    const hosted = new Map<SurfaceTrim, HalfEdge[]>();
    for (const h of mesh.halfEdges.values()) {
        if (isSurfaceTrim(h.curve) && h.curve.hostFaceId === face.id) hosted.set(h.curve, [...(hosted.get(h.curve) ?? []), h]);
    }
    const trimBefore = new Map<SurfaceTrim, Vector3[]>();
    for (const [t, hs] of hosted) trimBefore.set(t, tessellateHalfEdge(hs[0], deviationOf(hs[0]), mesh));
    const curvesBefore: Array<[HalfEdge, HalfEdge['curve']]> = [];
    for (const { h } of writes) for (const x of [h, h.twin!]) curvesBefore.push([x, x.curve]);
    for (const hs of hosted.values()) for (const h of hs) curvesBefore.push([h, h.curve]);
    const surfaceWas = face.surface;
    const placesWere = moves.map((m) => m.vertex.position.clone());
    const touched = (): void => {
        for (const m of moves) mesh.spatialIndex.update({ id: m.vertex.id, position: m.vertex.position, type: 'vertex' });
        for (const [h] of curvesBefore) mesh.reindexEdgePair(h);
        mesh.reindexEdgePair(seam.up);
        for (const f of new Set<Face>([face, ...seam.ends.map((e) => e.into.twin!.face!)])) {
            invalidateFaceSimpleCache(mesh, f);
            mesh.reindexFace(f);
        }
    };
    const undo = (): void => {
        face.surface = surfaceWas;
        moves.forEach((m, i) => m.vertex.position.copy(placesWere[i]));
        for (const [h, c] of curvesBefore) h.curve = c;
        touched();
    };

    // Write.
    rewriteFaceSurface(face, (s) => {
        if (s.kind !== 'trimmed-rail') return;
        const r = s.rails;
        r.railA = { ...turn.a, startAngle: turn.a.startAngle + to * turn.a.sweepAngle };
        r.railB = { ...turn.b, startAngle: turn.b.startAngle + to * turn.b.sweepAngle };
    });
    for (const { h, curve } of writes) rewriteEdgeCurve<ArcCurve>(h, (c) => Object.assign(c, curve));
    for (const m of moves) m.vertex.position.copy(m.to);
    for (const [t, hs] of hosted) {
        const next = copyCurveRecord(t);
        const uv = next.uvCurve;
        if (uv.type === 'uv-line') {
            const x = uv.start[0] - to, k = Math.floor(x);
            next.uvCurve = { type: 'uv-line', start: [wrapU(x), uv.start[1]], end: [uv.end[0] - to - k, uv.end[1]] };
        } else {
            next.uvCurve = { ...uv, center: [wrapU(uv.center[0] - to), uv.center[1]] };
        }
        for (const h of hs) h.curve = next;
    }
    touched();

    // Check: the same surface, the same trims, the seam on its new ruling.
    const check = SEAM_RELOCATION_VERIFY_REL * scale;
    const after = face.surface.kind === 'trimmed-rail' ? probe(face.surface.rails, 0) : [];
    const same = after.length === surfaceBefore.length && after.every((p, i) => p.distanceTo(surfaceBefore[i]) <= check)
        && [...hosted].every(([t, hs]) => {
            const before = trimBefore.get(t)!, now = tessellateHalfEdge(hs[0], deviationOf(hs[0]), mesh);
            return now.length === before.length && now.every((p, i) => p.distanceTo(before[i]) <= check);
        });
    if (!same) {
        undo();
        return null;
    }
    return undo;
}

/** Rulings tried for the seam, from the one opposite a drawing outward. */
const SEAM_TRIES = 16;

/**
 * Draw something at `u` on `face` across its seam: `admit(u′)` is tried
 * with the seam moved to each of {@link SEAM_TRIES} rulings away from `u`
 * (`u′` the drawing's `u` after the move), and the first that admits is
 * kept. `null`, the mesh unchanged, when none does.
 * @internal
 */
export function acrossRailBandSeam<T>(mesh: HalfEdgeMesh, face: Face, u: number, admit: (u: number) => T): { value: T; undo: () => void } | null {
    if (face.surface.kind !== 'trimmed-rail' || !wholeTurn(face.surface.rails)) return null;
    for (let k = 0; k < SEAM_TRIES; k++) {
        // Opposite first, then either side of it.
        const step = Math.ceil(k / 2) * (k % 2 === 1 ? 1 : -1) / (2 * SEAM_TRIES);
        const to = wrapU(u + 0.5 + step);
        if (!(to > 0 && to < 1)) continue;
        const undo = moveRailBandSeam(mesh, face, to);
        if (!undo) continue;
        try {
            return { value: admit(wrapU(u - to)), undo };
        } catch {
            undo();
        }
    }
    return null;
}

/** The `u` midway along a `uv-line` trim on `face` that runs across the seam (past a whole turn), else `null`. */
function trimAcrossSeam(mesh: HalfEdgeMesh, face: Face): number | null {
    for (const h of mesh.halfEdges.values()) {
        const c = h.curve;
        if (!isSurfaceTrim(c) || c.hostFaceId !== face.id || c.uvCurve.type !== 'uv-line') continue;
        const [a, b] = [c.uvCurve.start[0], c.uvCurve.end[0]];
        const lo = Math.min(a, b), hi = Math.max(a, b), n = Math.floor(hi);
        if (n > lo && n < hi) return wrapU((a + b) / 2);
    }
    return null;
}

/**
 * When a line drawn on `face` runs across its seam (a window drawn over
 * it, stored with its `u` running on past a whole turn), move the seam to
 * a ruling clear of everything on the face, from the one opposite the
 * line outward, as a decal across it does: the ruling it moved to (in the
 * old `u`), the trims rewritten, and the undo. `null`, the mesh unchanged,
 * when nothing crosses the seam or no ruling tried is clear.
 * @internal
 */
export function clearRailBandSeam(mesh: HalfEdgeMesh, face: Face): { to: number; trims: number; undo: () => void } | null {
    const u = trimAcrossSeam(mesh, face);
    if (u === null) return null;
    const moved = acrossRailBandSeam(mesh, face, u, (now) => {
        if (trimAcrossSeam(mesh, face) !== null) throw new Error('still across the seam');
        return now;
    });
    if (!moved) return null;
    const trims = new Set<SurfaceTrim>();
    for (const h of mesh.halfEdges.values()) if (isSurfaceTrim(h.curve) && h.curve.hostFaceId === face.id) trims.add(h.curve);
    return { to: wrapU(u - moved.value), trims: trims.size, undo: moved.undo };
}
