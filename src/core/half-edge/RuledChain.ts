/**
 * ADR-100 amendment (2026-10-19: the default is to deform to a
 * ruled surface) — the ruled face with more than four corners.
 *
 * A `ruled` quad reads its surface off two opposite boundary edges. A
 * face with more corners has no such pair, so a `ruled-chain` face names
 * two straight, non-adjacent boundary edges as its end RULINGS instead,
 * and its rails are the two chains of edges between them:
 *
 *   loop:  A(0) ─rulingA→ B(0) ─chain B→ B(1) ─rulingB→ A(1) ─chain A→ A(0)
 *
 * Each chain is parameterized by its own normalized arc length, and the
 * surface is `S(u, v) = (1 − v)·A(u) + v·B(u)`. Every edge is straight,
 * so between consecutive breakpoints of the two chains the surface is a
 * bilinear patch: ADR-003's twist, made n-sided. The face carries
 * nothing by value, so moving a vertex carries the surface with it.
 *
 * Which pair of rulings: the one whose surface twists least, as
 * `makeQuadRuledSurface` picks a quad's grain. The twist of a strip is
 * how far its four corners are from one plane; a pair is scored by its
 * worst strip, then by the sum, then by loop order.
 *
 * Pure geometry over the mesh; nothing here mutates it except
 * {@link applyRuledChains}.
 */

import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { FaceSurface, RuledChainFaceSurface } from './FaceSurface';
import { railPairToKeep } from './RailPairOfFace';
import { TOLERANCES } from '../math/KernelTolerances';
import { facePlanarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import type { RailSegment } from '../math/RailPairEval';
import { hypot2 } from '../math/hypot';

/** The two rails of a `ruled-chain` face, each a polyline with its
 * breakpoints' normalized arc-length parameters (`t[0] = 0`, last `= 1`).
 * @internal */
export interface RuledChainRails {
    a: Vector3[];
    ta: number[];
    b: Vector3[];
    tb: number[];
}

/** One planned `ruled-chain` face: its id and its two rulings' ids.
 * @internal */
export interface RuledChainPlan {
    faceId: string;
    rulingA: string;
    rulingB: string;
}

/** Where a vertex is: its position, or an override (a planned target). */
type At = (v: Vertex) => Vector3;
const here: At = (v) => v.position;

/** A face's outer loop, when it is one closed `.next` cycle. */
function outerLoop(face: Face, bound: number): HalfEdge[] | null {
    const start = face.outerLoop;
    if (!start) return null;
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = start;
    do {
        if (!h || out.length > bound) return null;
        out.push(h);
        h = h.next;
    } while (h !== start);
    return out;
}

/**
 * Can `face` be a `ruled-chain` face at all: more than four corners,
 * every edge straight, one loop and no wire inside it.
 * @internal
 */
export function isRuledChainCandidate(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.innerLoops.length > 0) return false;
    const loop = outerLoop(face, mesh.halfEdges.size);
    if (!loop || loop.length < 5) return false;
    if (!loop.every((h) => h.curve.type === 'line' && h.twin)) return false;
    // A wire lying in the face shows as more half-edges than corners.
    return mesh.getFaceHalfEdges(face, 'all').length === loop.length;
}

/** The polyline's breakpoints' normalized arc lengths, or `null` when it
 * has no length. */
function arcParams(points: readonly Vector3[]): number[] | null {
    const t = [0];
    let total = 0;
    for (let i = 1; i < points.length; i++) {
        total += points[i].distanceTo(points[i - 1]);
        t.push(total);
    }
    if (!(total > 0)) return null;
    return t.map((x) => x / total);
}

/**
 * The rails of the surface ruled between the chains that `rulingA` and
 * `rulingB` (half-edges of `loop`) leave, at the positions `at` gives;
 * `null` when they are not two non-adjacent straight edges of the loop or
 * a chain has no length.
 */
function railsOf(loop: readonly HalfEdge[], rulingA: HalfEdge, rulingB: HalfEdge, at: At): RuledChainRails | null {
    const n = loop.length;
    const i = loop.indexOf(rulingA);
    const j = loop.indexOf(rulingB);
    if (i < 0 || j < 0 || i === j) return null;
    if ((i + 1) % n === j || (j + 1) % n === i) return null;
    if (rulingA.curve.type !== 'line' || rulingB.curve.type !== 'line') return null;
    // Chain B: from rulingA's end (B(0)) to rulingB's start (B(1)).
    const b: Vector3[] = [at(rulingA.vertex)];
    for (let k = (i + 1) % n; k !== j; k = (k + 1) % n) b.push(at(loop[k].vertex));
    // Chain A: from rulingB's end (A(1)) back to rulingA's start (A(0)),
    // reversed so it runs from A(0).
    const aBack: Vector3[] = [at(rulingB.vertex)];
    for (let k = (j + 1) % n; k !== i; k = (k + 1) % n) aBack.push(at(loop[k].vertex));
    const a = aBack.reverse();
    const ta = arcParams(a);
    const tb = arcParams(b);
    if (!ta || !tb) return null;
    return { a, ta, b, tb };
}

/**
 * The rails of a `ruled-chain` face, or `null` when its rulings no longer
 * fit its loop (a stale descriptor: callers draw the face flat).
 * @internal
 */
export function ruledChainRails(mesh: HalfEdgeMesh | null, face: Face, s: RuledChainFaceSurface): RuledChainRails | null {
    if (s.rulingA.face !== face || s.rulingB.face !== face) return null;
    const loop = outerLoop(face, mesh ? mesh.halfEdges.size : 1 << 16);
    if (!loop) return null;
    return railsOf(loop, s.rulingA, s.rulingB, here);
}

/** The point at parameter `u` of a polyline with breakpoints at `t`.
 * @internal */
export function chainPoint(points: readonly Vector3[], t: readonly number[], u: number, out = new Vector3()): Vector3 {
    if (u <= 0) return out.copy(points[0]);
    if (u >= 1) return out.copy(points[points.length - 1]);
    let k = 1;
    while (k < t.length - 1 && t[k] < u) k++;
    const span = t[k] - t[k - 1];
    const w = span > 0 ? (u - t[k - 1]) / span : 0;
    return out.lerpVectors(points[k - 1], points[k], w);
}

/** Every breakpoint of either rail, ascending, near-duplicates merged. */
function breakpoints(r: RuledChainRails): number[] {
    const all = [...r.ta, ...r.tb].sort((x, y) => x - y);
    const out: number[] = [];
    for (const x of all) if (out.length === 0 || x - out[out.length - 1] > TOLERANCES.ruledChainBreakpoint) out.push(x);
    out[out.length - 1] = 1;
    return out;
}

/**
 * The chain's strips by value (carriers K6): between consecutive
 * breakpoints of either rail, the straight rail pair whose rulings are
 * the chain's, over `[from, to]` of the chain's `u`. Each strip is the
 * bilinear patch the face is there, exactly.
 * @internal
 */
export function ruledChainStrips(r: RuledChainRails): { from: number; to: number; rails: { railA: RailSegment; railB: RailSegment } }[] {
    const knots = breakpoints(r);
    const out: { from: number; to: number; rails: { railA: RailSegment; railB: RailSegment } }[] = [];
    for (let k = 0; k + 1 < knots.length; k++) {
        const seg = (p: readonly Vector3[], t: readonly number[]): RailSegment =>
            ({ type: 'segment', a: chainPoint(p, t, knots[k]), b: chainPoint(p, t, knots[k + 1]) });
        out.push({ from: knots[k], to: knots[k + 1], rails: { railA: seg(r.a, r.ta), railB: seg(r.b, r.tb) } });
    }
    return out;
}

/**
 * At least `count` paired samples of the two rails: every breakpoint of
 * either (so the strip follows both chains exactly) plus evenly spread
 * samples between them.
 * @internal
 */
export function sampleRuledChain(r: RuledChainRails, count: number): { u: number[]; a: Vector3[]; b: Vector3[] } {
    const knots = breakpoints(r);
    const spans = knots.length - 1;
    const extra = Math.max(0, count - knots.length);
    const u: number[] = [0];
    for (let s = 0; s < spans; s++) {
        const len = knots[s + 1] - knots[s];
        const pieces = 1 + Math.round(extra * len);
        for (let p = 1; p <= pieces; p++) u.push(knots[s] + (len * p) / pieces);
    }
    u[u.length - 1] = 1;
    return {
        u,
        a: u.map((x) => chainPoint(r.a, r.ta, x)),
        b: u.map((x) => chainPoint(r.b, r.tb, x)),
    };
}

/** How far the four corners of each strip between breakpoints are from
 * one plane: the worst and the sum.
 * @internal */
export function ruledChainTwist(r: RuledChainRails): { worst: number; sum: number } {
    const knots = breakpoints(r);
    let worst = 0;
    let sum = 0;
    const d1 = new Vector3(), d2 = new Vector3(), n = new Vector3(), w = new Vector3();
    for (let s = 0; s + 1 < knots.length; s++) {
        const a0 = chainPoint(r.a, r.ta, knots[s]);
        const a1 = chainPoint(r.a, r.ta, knots[s + 1]);
        const b0 = chainPoint(r.b, r.tb, knots[s]);
        const b1 = chainPoint(r.b, r.tb, knots[s + 1]);
        // The plane of the strip's two diagonals' directions; the twist
        // is the offset between the diagonals' midpoints along its normal.
        d1.subVectors(b1, a0);
        d2.subVectors(a1, b0);
        n.crossVectors(d1, d2);
        const len = n.length();
        if (!(len > 0)) continue;
        n.divideScalar(len);
        w.addVectors(a0, b1).sub(a1).sub(b0);
        const h = Math.abs(w.dot(n)) / 2;
        worst = Math.max(worst, h);
        sum += h;
    }
    return { worst, sum };
}

/**
 * Do segments `p0p1` and `q0q1` (2D) cross at a point inside both? An end
 * within `band` of the other segment's line (a ruling's end on the edge
 * it lands on) is on it, not across it.
 */
function crossesProperly(p0: number[], p1: number[], q0: number[], q1: number[], band: number): boolean {
    const side = (a: number[], b: number[], c: number[]) => {
        const len = hypot2(b[0] - a[0], b[1] - a[1]);
        const d = len > 0 ? ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / len : 0;
        return Math.abs(d) <= band ? 0 : d;
    };
    const d1 = side(q0, q1, p0), d2 = side(q0, q1, p1), d3 = side(p0, p1, q0), d4 = side(p0, p1, q1);
    return d1 * d2 < 0 && d3 * d4 < 0;
}

/**
 * Does every ruling through a breakpoint of either chain run inside the
 * face, read where its corners are now (before a twist, flat)? A pair of
 * rulings on a face that is not convex (an L) can sweep its rulings
 * across the notch, which is no surface of the face: its strips overlap,
 * and neither the renderer nor a Boolean can read them.
 */
function rulingsInside(loop: readonly HalfEdge[], rulingA: HalfEdge, rulingB: HalfEdge): boolean {
    const r = railsOf(loop, rulingA, rulingB, here);
    if (!r) return false;
    const pts = loop.map((h) => h.vertex.position);
    const n = new Vector3();
    for (let k = 0; k < pts.length; k++) {
        const p = pts[k], q = pts[(k + 1) % pts.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    if (!(n.lengthSq() > 0)) return false;
    n.normalize();
    const e1 = new Vector3(1, 0, 0);
    if (Math.abs(n.dot(e1)) > 0.9) e1.set(0, 1, 0);
    e1.addScaledVector(n, -n.dot(e1)).normalize();
    const e2 = new Vector3().crossVectors(n, e1);
    const flat = (p: Vector3) => [p.dot(e1), p.dot(e2)];
    const poly = pts.map(flat);
    const inside = (x: number[]) => {
        let odd = false;
        for (let k = 0, m = poly.length - 1; k < poly.length; m = k++) {
            const [xi, yi] = poly[k], [xj, yj] = poly[m];
            if ((yi > x[1]) !== (yj > x[1]) && x[0] < ((xj - xi) * (x[1] - yi)) / (yj - yi) + xi) odd = !odd;
        }
        return odd;
    };
    const band = facePlanarityBand(scaleFor(pts), TOLERANCES.facePlanarity, TOLERANCES.facePlanarity);
    const us = [...new Set([...r.ta, ...r.tb])].sort((x, y) => x - y);
    const rulings = us.map((u) => [flat(chainPoint(r.a, r.ta, u)), flat(chainPoint(r.b, r.tb, u))]);
    for (const [p, q] of rulings.slice(1, -1)) {
        for (const t of [0.25, 0.5, 0.75]) if (!inside([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])])) return false;
        for (let k = 0; k < poly.length; k++) if (crossesProperly(p, q, poly[k], poly[(k + 1) % poly.length], band)) return false;
    }
    // Between two rulings the surface is the bilinear patch on their four
    // ends, which covers their quad once only when the quad is convex.
    for (let k = 0; k + 1 < rulings.length; k++) {
        const quad = [rulings[k][0], rulings[k + 1][0], rulings[k + 1][1], rulings[k][1]];
        let sign = 0;
        for (let c = 0; c < 4; c++) {
            const o = quad[c], e = quad[(c + 1) % 4], f = quad[(c + 3) % 4];
            const le = hypot2(e[0] - o[0], e[1] - o[1]), lf = hypot2(f[0] - o[0], f[1] - o[1]);
            if (!(le > band) || !(lf > band)) continue;
            const cross = ((e[0] - o[0]) * (f[1] - o[1]) - (e[1] - o[1]) * (f[0] - o[0])) / Math.max(le, lf);
            if (Math.abs(cross) <= band) continue;
            if (sign !== 0 && Math.sign(cross) !== sign) return false;
            sign = Math.sign(cross);
        }
    }
    return true;
}

/**
 * The rulings that make `face` the least-twisted ruled surface through
 * its corners where `targets` puts them (the rest where they are), or
 * `null` when it cannot be a `ruled-chain` face.
 * @internal
 */
export function planRuledChain(
    mesh: HalfEdgeMesh,
    face: Face,
    targets: ReadonlyMap<string, Vector3> = new Map(),
): RuledChainPlan | null {
    if (!isRuledChainCandidate(mesh, face)) return null;
    const loop = outerLoop(face, mesh.halfEdges.size)!;
    const at: At = (v) => targets.get(v.id) ?? v.position;
    const n = loop.length;
    const tol = facePlanarityBand(scaleFor(loop.map((h) => at(h.vertex))), TOLERANCES.facePlanarity, TOLERANCES.facePlanarity);
    let best: { i: number; j: number; worst: number; sum: number } | null = null;
    for (let i = 0; i < n; i++) {
        for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue;
            const r = railsOf(loop, loop[i], loop[j], at);
            if (!r || !rulingsInside(loop, loop[i], loop[j])) continue;
            const t = ruledChainTwist(r);
            // Within the planarity band, two twists are the same twist.
            if (!best || t.worst < best.worst - tol || (Math.abs(t.worst - best.worst) <= tol && t.sum < best.sum - tol)) {
                best = { i, j, ...t };
            }
        }
    }
    if (!best) return null;
    return { faceId: face.id, rulingA: loop[best.i].id, rulingB: loop[best.j].id };
}

/**
 * What a rail-pair face becomes when `split` (a half-edge of its outline
 * `loop`, read before the change) gains a vertex, or `null` for `planar`:
 * a curved face keeps its surface by value as a `trimmed-rail`
 * (`railPairToKeep`); a twisted quad with straight edges, no hole and no
 * wire becomes a `ruled-chain` face on the two edges beside `split`
 * (ADR-100 amendment A5). That is exactly the quad's patch: a bilinear
 * patch is the same surface read between either pair of opposite edges,
 * and each chain is parameterized by arc length, which on a straight
 * edge is its own parameter.
 * @internal
 */
export function surfaceAfterSplit(mesh: HalfEdgeMesh, face: Face, loop: readonly HalfEdge[], split: HalfEdge): FaceSurface | null {
    const kept = railPairToKeep(face, loop);
    if (kept) return { kind: 'trimmed-rail', rails: kept.rails, sourceKind: kept.sourceKind };
    if (face.surface.kind !== 'ruled' || face.innerLoops.length > 0 || loop.length !== 4) return null;
    const i = loop.indexOf(split);
    if (i < 0 || !loop.every((h) => h.curve.type === 'line' && h.twin)) return null;
    if (mesh.getFaceHalfEdges(face, 'all').length !== 4) return null;
    if (coplanar(loop.map((h) => h.vertex.position))) return null;
    return { kind: 'ruled-chain', rulingA: loop[(i + 1) % 4], rulingB: loop[(i + 3) % 4] };
}

/**
 * Make each planned face a `ruled-chain` face. A plan whose face or
 * rulings are gone is skipped.
 * @internal
 */
export function applyRuledChains(mesh: HalfEdgeMesh, plans: readonly RuledChainPlan[]): void {
    for (const p of plans) {
        const face = mesh.faces.get(p.faceId);
        const rulingA = mesh.halfEdges.get(p.rulingA);
        const rulingB = mesh.halfEdges.get(p.rulingB);
        if (!face || !rulingA || !rulingB || rulingA.face !== face || rulingB.face !== face) continue;
        face.surface = { kind: 'ruled-chain', rulingA, rulingB };
    }
}

/**
 * Is the `ruled-chain` descriptor of `face` consistent with its loop: two
 * non-adjacent straight edges of it, every edge straight, no hole or wire.
 * A reason when not (validator wording), `null` when it is.
 * @internal
 */
export function ruledChainProblem(mesh: HalfEdgeMesh, face: Face, s: RuledChainFaceSurface): string | null {
    if (!mesh.halfEdges.has(s.rulingA.id) || !mesh.halfEdges.has(s.rulingB.id)) return 'a ruling is not in the mesh';
    if (s.rulingA.face !== face || s.rulingB.face !== face) return 'a ruling is not on this face';
    if (!isRuledChainCandidate(mesh, face)) return 'the face is not a straight-edged loop of five or more corners with no hole or wire';
    if (!ruledChainRails(mesh, face, s)) return 'the rulings are not two non-adjacent edges of the outer loop';
    return null;
}

/** Are the points within the planarity band of one plane (Newell's)? */
function coplanar(points: readonly Vector3[]): boolean {
    const n = new Vector3();
    const c = new Vector3();
    for (let i = 0; i < points.length; i++) {
        const p = points[i], q = points[(i + 1) % points.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
        c.add(p);
    }
    if (!(n.lengthSq() > 0)) return true;
    n.normalize();
    c.divideScalar(points.length);
    const band = facePlanarityBand(scaleFor(points), TOLERANCES.facePlanarity, TOLERANCES.facePlanarity);
    return points.every((p) => Math.abs(n.dot(p) - n.dot(c)) <= band);
}

/**
 * Is `face` a `ruled-chain` face whose rulings fit its loop and whose
 * corners are not in one plane?
 * @internal
 */
export function isTwistedRuledChain(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.surface.kind !== 'ruled-chain' || ruledChainProblem(mesh, face, face.surface)) return false;
    return !coplanar(mesh.getFaceVertices(face, 'outer').map((v) => v.position));
}

/**
 * Put a `ruled-chain` face's descriptor right after an edit changed its
 * loop (an edge split, a merge, a winding flip): rulings that still fit
 * are kept; otherwise the least-twisted pair is chosen again; a face that
 * is flat, or can no longer be a `ruled-chain` face, becomes `planar`
 * (the conservative downgrade a `ruled` quad gets in the same places).
 * @internal
 */
export function reconcileRuledChain(mesh: HalfEdgeMesh, face: Face): void {
    if (face.surface.kind !== 'ruled-chain') return;
    const corners = mesh.getFaceVertices(face, 'outer').map((v) => v.position);
    if (!isRuledChainCandidate(mesh, face) || coplanar(corners)) {
        face.surface = { kind: 'planar' };
        return;
    }
    if (!ruledChainProblem(mesh, face, face.surface)) return;
    const plan = planRuledChain(mesh, face);
    if (plan) applyRuledChains(mesh, [plan]);
    else face.surface = { kind: 'planar' };
}

/**
 * The faces of `faceIds` that are `ruled-chain` and now flat become
 * `planar` again, so they take every planar edit (a line drawn on them, a
 * face push). The inverse of {@link applyRuledChains}, for a gesture that
 * puts a twisted face back in a plane.
 * @internal
 */
export function flattenRuledChains(mesh: HalfEdgeMesh, faceIds: Iterable<string>): void {
    for (const id of faceIds) {
        const face = mesh.faces.get(id);
        if (!face || face.surface.kind !== 'ruled-chain') continue;
        if (coplanar(mesh.getFaceVertices(face, 'outer').map((v) => v.position))) face.surface = { kind: 'planar' };
    }
}
