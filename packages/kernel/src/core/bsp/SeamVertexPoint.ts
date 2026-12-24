/**
 * Where a joined seam's vertex lies (ADR-118 slice 3, step 3 "Sew"). The
 * sew merges B's end of a seam into A's vertex there, and the result keeps
 * A's position. The two imprints solved that point apart: one side may
 * have it as a corner of its own loops, on the edge it split, and the
 * other as the end of a cut curve that stops inside a face, solved only
 * to the solver's reach. A box's bottom cut across a torus wall near its
 * lowest circle meets the wall at a grazing angle, and the cut curve's end
 * at the wall's patch boundary came out 3e-9 past it: with the box as A,
 * the result's vertex lay off the wall's patch by more than validator
 * rule 27 allows, and the intersection was refused in that order only
 * (fuzz hunt 4293349a53). The vertex now takes whichever of the two
 * positions lies nearer every kept face at it, on both sides, where A's
 * curves there can follow it.
 *
 * A third position is asked first: where a straight edge of A at the
 * vertex crosses the plane of a flat face there. A box's side cut across
 * the line two cones share (ABC 00068452, a cone 0.0127 across tangent
 * to one 0.069 across along a ruling) met it 6.9e-10 off the side in A's
 * imprint and on the large cone in B's, 3.7e-11 off the small one, whose
 * band is 2e-11: the line's crossing with the side lies on the side and
 * on the line as A has it, so on both cones as far as their edge is.
 * @see ADR-118
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { hostOf, type Host } from '../half-edge/Imprint';
import { projectToRailPair } from '../math/RailPairEval';
import { projectNearPole } from '../half-edge/TrimmedPatchProjection';
import { SEAM_POINT_NOISE_REL } from '../math/tolerances/halfEdge';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';
import { originOf } from './ExactBooleanSeams';
import { arcOntoVertices } from '../half-edge/ArcOntoEnds';
import { pointOnArc } from '../math/ArcMath';
import { curveEndTolerance } from '../half-edge/CurveEndChecks';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { TOLERANCES } from '../math/KernelTolerances';
import { gridScale } from '../math/GridSurface';
import { setVertexTolerance } from '../half-edge/ToleranceOps';

/** Curves that follow a moved end: a line, and a Bézier through its end control (`curveEndsOntoMapped`). */
const FOLLOWS = new Set<EdgeCurve['type']>(['line', 'bezier-cubic', 'rational-bezier-cubic']);

/**
 * Whether every curve of A's halves at `va` follows `va` to `p`: a line
 * or a Bézier does; an arc where it can be put through its ends there
 * (`arcOntoVertices`); any other curve (a surface intersection, an
 * ellipse) is left where it was solved, and the vertex is not moved
 * (OCCT bopcommon ZE8: a seam node 7.6e-9 off a surface intersection's end).
 */
function curvesFollow(atVa: readonly HalfEdge[], va: Vertex, p: Vector3): boolean {
    for (const h of atVa) {
        const c = h.curve;
        if (FOLLOWS.has(c.type)) continue;
        if (c.type !== 'arc') return false;
        const o = originOf(h) === va ? p : originOf(h).position, e = h.vertex === va ? p : h.vertex.position;
        const fit = arcOntoVertices(c, o, e);
        const [f0, f1] = [pointOnArc(fit, 0), pointOnArc(fit, 1)];
        const gap = Math.min(Math.max(f0.distanceTo(o), f1.distanceTo(e)), Math.max(f0.distanceTo(e), f1.distanceTo(o)));
        if (gap > curveEndTolerance([o, e])) return false;
    }
    return true;
}

/**
 * Where each straight half of A at `va` (its other end `o`) crosses the
 * plane of a flat face in `faces`, for a plane the line runs across, not
 * along ({@link ANGULAR_RESOLUTION} in sine), nearer `va` than `o`: the
 * point on that line and that plane both.
 */
function lineCrossings(atVa: readonly HalfEdge[], va: Vertex, faces: readonly Host[]): Vector3[] {
    const out: Vector3[] = [];
    for (const h of atVa) {
        if (h.curve.type !== 'line') continue;
        const o = originOf(h) === va ? h.vertex.position : originOf(h).position;
        const dir = va.position.clone().sub(o);
        const len = dir.length();
        if (!(len > 0)) continue;
        for (const host of faces) {
            if (host.kind !== 'flat') continue;
            const pl = host.model!.plane!;
            const across = pl.n.dot(dir);
            if (!(Math.abs(across) > ANGULAR_RESOLUTION * len)) continue;
            // Along the line, nearer `va` than `o`: a crossing at the other end would fold the edge to nothing.
            const t = (pl.d - pl.n.dot(o)) / across;
            if (!(Math.abs(t - 1) < 0.5)) continue;
            out.push(dir.clone().multiplyScalar(t).add(o));
        }
    }
    return out;
}

/** Distance from `p` to the face's surface (a patch's, in its domain). */
function gapTo(host: Host, p: Vector3): number {
    if (host.kind === 'flat') {
        const pl = host.model!.plane!;
        return Math.abs(pl.n.dot(p) - pl.d);
    }
    if (host.kind === 'grid') return projectNearPole(host.grid!.patch, p, 0).dist;
    return projectToRailPair(host.rails!, p).dist;
}

/**
 * Move each of A's seam vertices that B's ends merge into onto the
 * position, A's own or one of those B ends', that lies nearest the
 * surfaces of every kept face at it (the largest of its distances to
 * them, smallest). A's curves ending there are left to the caller to
 * put back on it. Returns the vertices moved.
 * @internal
 */
export function seamVerticesOntoBothSides(
    vmap: ReadonlyMap<Vertex, Vertex>,
    ca: HalfEdgeMesh,
    cb: HalfEdgeMesh,
    halves: readonly HalfEdge[],
    diagonal: number,
): Set<Vertex> {
    const moved = new Set<Vertex>();
    const noise = SEAM_POINT_NOISE_REL * diagonal;
    const ends = new Map<Vertex, Vertex[]>();
    for (const [vb, va] of vmap) {
        if (vb.position.distanceTo(va.position) <= noise) continue;
        const list = ends.get(va);
        if (list) list.push(vb); else ends.set(va, [vb]);
    }
    if (ends.size === 0) return moved;
    // The kept faces at each vertex, on its own side.
    const facesAt = new Map<Vertex, Set<Face>>();
    const halvesAtA = new Map<Vertex, HalfEdge[]>();
    for (const h of halves) {
        if (ca.halfEdges.get(h.id) !== h) continue;
        for (const v of [h.vertex, originOf(h)]) if (ends.has(v)) { const l = halvesAtA.get(v); if (l) l.push(h); else halvesAtA.set(v, [h]); }
    }
    const add = (v: Vertex, f: Face | null) => {
        if (!f) return;
        const s = facesAt.get(v);
        if (s) s.add(f); else facesAt.set(v, new Set([f]));
    };
    for (const h of halves) { add(h.vertex, h.face); add(originOf(h), h.face); }
    const hosts = new Map<Face, Host | null>();
    const hostIn = (f: Face): Host | null => {
        if (hosts.has(f)) return hosts.get(f)!;
        const mesh = ca.faces.get(f.id) === f ? ca : cb.faces.get(f.id) === f ? cb : null;
        const h = mesh ? hostOf(mesh, f) : null;
        const out = typeof h === 'string' ? null : h;
        hosts.set(f, out);
        return out;
    };
    for (const [va, vbs] of ends) {
        const faces: Array<Host> = [];
        for (const v of [va, ...vbs]) {
            for (const f of facesAt.get(v) ?? []) {
                const host = hostIn(f);
                if (host) faces.push(host);
            }
        }
        if (faces.length === 0) continue;
        const worst = (p: Vector3): number => {
            let w = 0;
            for (const host of faces) w = Math.max(w, gapTo(host, p));
            return w;
        };
        let best = va.position, bestGap = worst(va.position);
        // A straight edge's crossing with a flat face first, then B's ends; a crossing no farther
        // from A's point than twice the gap the two imprints left (the crossing lies about as far as B's end).
        const atVa = halvesAtA.get(va) ?? [];
        const reach = 2 * Math.max(...vbs.map((vb) => vb.position.distanceTo(va.position)));
        for (const p of [...lineCrossings(atVa, va, faces), ...vbs.map((vb) => vb.position)]) {
            if (!(p.distanceTo(va.position) <= reach)) continue;
            const g = worst(p);
            if (g < 0.5 * bestGap && curvesFollow(atVa, va, p)) { best = p; bestGap = g; }
        }
        if (best !== va.position) { va.position.copy(best); moved.add(va); }
        // Off a patch past its band at every point offered (two surfaces met at a grazing angle): the
        // vertex keeps the gap as its own tolerance (ADR-126 D8), as one an imprint solved a hair off does.
        const onBand = (host: Host): number => (host.kind === 'grid' ? TOLERANCES.railSurfaceIncidenceRel * gridScale(host.grid!.patch) : Infinity);
        if (faces.some((host) => gapTo(host, va.position) > onBand(host))) setVertexTolerance(va, Math.max(va.tol ?? 0, bestGap));
    }
    return moved;
}
