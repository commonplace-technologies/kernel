/**
 * ADR-106 Phase 2 — the `surface-intersection` edge's evaluator.
 *
 * Lazy: it rides in the developed-arc chunk
 * (`DEVELOPED_ARC_IMPL.surfaceIntersection`). The eager half, and what is
 * drawn until this has loaded, is `SurfaceIntersectionCore.ts`.
 *
 * The edge stores two rail pairs by value and a chart of nodes
 * (`EdgeCurve.SurfaceIntersectionCurve`). Everything here goes through
 * `math/RuledIntersectionSpan.evaluateRuledIntersectionSpan`: a point
 * between two nodes is found by holding one ruling parameter and solving
 * for the other, so it is on both surfaces to rounding.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { SurfaceIntersectionCurve } from './EdgeCurve';
import {
    type RuledIntersectionBranch,
    type RuledPair,
    prepareRuledPair,
} from '../math/RuledRuledIntersection';
import { evaluateRuledIntersectionSpan } from '../math/RuledIntersectionSpan';
import { type RailPairValue, cloneRailPair, projectToRailPair, railPairPoint } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { type SurfaceIntersectionImpl, surfaceIntersectionCache } from './SurfaceIntersectionCore';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';
import { vertexCheckBand } from './TouchBand';
import { segDistance as distanceToSegment } from '../math/CurveExtent';

/** A span is halved at most this many times when it is refined. */
const MAX_REFINE_DEPTH = 10;
/** On-surface band, as a fraction of the pair's scale. */
const ON_SURFACE_REL = TOLERANCES.railSurfaceIncidenceRel;

interface Bound {
    pair: RuledPair;
    branch: RuledIntersectionBranch;
    /** Each surface's `(0, 0)` corner when bound: a curve whose surfaces moved in place since is bound again. */
    stamp: [Vector3, Vector3];
}

/** Each surface's `(0, 0)` corner. */
const stampOf = (curve: SurfaceIntersectionCurve): [Vector3, Vector3] =>
    [railPairPoint(curve.surfaces[0], 0, 0), railPairPoint(curve.surfaces[1], 0, 0)];

function bind(curve: SurfaceIntersectionCurve): Bound {
    const hit = surfaceIntersectionCache.get(curve) as Bound | undefined;
    // A carried copy (the top edge of a pull, `PatchIntersectionCarry`) is
    // translated after it was first read, and the live drag moves it again.
    const stamp = stampOf(curve);
    if (hit && hit.stamp[0].equals(stamp[0]) && hit.stamp[1].equals(stamp[1])) return hit;
    const pair = prepareRuledPair(curve.surfaces[0], curve.surfaces[1]);
    const branch: RuledIntersectionBranch = {
        kind: 'curve',
        nodes: curve.nodes.map(([u, v, s, t]) => ({ u, v, s, t, point: railPairPoint(curve.surfaces[0], u, v) })),
        hold: [...curve.hold],
        closed: false,
        ends: null,
    };
    const bound = { pair, branch, stamp };
    surfaceIntersectionCache.set(curve, bound);
    return bound;
}

/**
 * Build the edge curve for a traced branch, or for the part of it from
 * node `from` to node `to` (both inclusive). The surfaces are stored by
 * reference to the values passed in.
 * @internal
 */
export function surfaceIntersectionFromBranch(
    s1: RailPairValue,
    s2: RailPairValue,
    branch: RuledIntersectionBranch,
    from = 0,
    to = branch.nodes.length - 1,
): SurfaceIntersectionCurve {
    return {
        type: 'surface-intersection',
        surfaces: [s1, s2],
        nodes: branch.nodes.slice(from, to + 1).map((n) => [n.u, n.v, n.s, n.t]),
        hold: branch.hold.slice(from, to),
    };
}

function polyline(curve: SurfaceIntersectionCurve, maxDeviation: number): Vector3[] {
    const { pair, branch } = bind(curve);
    const nodes = branch.nodes;
    if (nodes.length === 0) return [];
    const out: Vector3[] = [nodes[0].point.clone()];
    const refine = (k: number, l0: number, l1: number, p0: Vector3, p1: Vector3, depth: number): void => {
        if (depth >= MAX_REFINE_DEPTH) return;
        const lm = 0.5 * (l0 + l1);
        const mid = evaluateRuledIntersectionSpan(pair, branch, k, lm);
        if (!mid) return;
        if (distanceToSegment(mid.point, p0, p1) <= maxDeviation) return;
        refine(k, l0, lm, p0, mid.point, depth + 1);
        out.push(mid.point);
        refine(k, lm, l1, mid.point, p1, depth + 1);
    };
    for (let k = 0; k + 1 < nodes.length; k++) {
        const hold = branch.hold[k];
        // A seam joins two copies of one point; a ruling is straight.
        if (hold === 'seam') continue;
        if (hold !== 'ruling') refine(k, 0, 1, nodes[k].point, nodes[k + 1].point, 0);
        out.push(nodes[k + 1].point.clone());
    }
    return out;
}

function pointsAt(curve: SurfaceIntersectionCurve, ts: readonly number[], onMiss?: () => void): Vector3[] {
    const { pair, branch } = bind(curve);
    const spans = branch.nodes.length - 1;
    if (spans < 1) return ts.map(() => (branch.nodes[0]?.point ?? new Vector3()).clone());
    return ts.map((t) => {
        const x = Math.min(1, Math.max(0, t)) * spans;
        const k = Math.min(spans - 1, Math.floor(x));
        const node = evaluateRuledIntersectionSpan(pair, branch, k, x - k);
        // A span that will not solve is reported by rule 37; here it reads as its chord.
        if (node) return node.point;
        onMiss?.();
        return branch.nodes[k].point.clone().lerp(branch.nodes[k + 1].point, x - k);
    });
}

/** Where curve parameter `t` falls: span `k`, fraction `lambda` of it. */
function spanOf(spans: number, t: number): { k: number; lambda: number } {
    const x = Math.min(1, Math.max(0, t)) * spans;
    const k = Math.min(spans - 1, Math.floor(x));
    return { k, lambda: x - k };
}

/** `u` moved by whole turns to the copy nearest `near` (a closed band's `u` has period 1). */
const unwrapNear = (u: number, near: number): number => u + Math.round(near - u);

/** A caller's end point within this fraction of the scale of the solved node is that node. */
const ON_SURFACE_REL_END = TOLERANCES.imprintEndSnapRel;

/** Parameters closer than this (as a fraction of one span) are one node. */
const NODE_MERGE = PARAM_RESOLUTION;

/**
 * The stretch `[t0, t1]` of the curve (see `SurfaceIntersectionImpl.slice`).
 * It is also the one way the curve is split (ADR-106 Phase 5: `[0, t]` and
 * `[t, 1]`). A span cut inside keeps its `hold` on both sides: the held
 * parameter runs monotonically between the span's ends, so it does
 * between a new node and either end too. A seam span joins two copies of
 * one point, so an end inside one is moved to the copy nearer it before
 * anything else is read: a split there cuts at that copy, and a piece
 * that would be empty is refused.
 */
function slice(
    curve: SurfaceIntersectionCurve, t0In: number, t1In: number, ends?: readonly [Vector3 | null, Vector3 | null],
): SurfaceIntersectionCurve | null {
    const { pair, branch } = bind(curve);
    const spans = branch.nodes.length - 1;
    if (spans < 1) return null;
    const atSeamCopy = (t: number): number => {
        const { k, lambda } = spanOf(spans, t);
        return branch.hold[k] === 'seam' ? (lambda < 0.5 ? k : k + 1) / spans : t;
    };
    const t0 = atSeamCopy(t0In);
    const t1 = atSeamCopy(t1In);
    if (!(t1 > t0 + NODE_MERGE / spans)) return null;
    const nodeAt = (t: number, at: Vector3 | null): { node: [number, number, number, number]; k: number } | null => {
        const { k, lambda } = spanOf(spans, t);
        const hold = branch.hold[k];
        // A seam joins two copies of one point: its ends are the only points on it.
        const lam = hold === 'seam' ? (lambda < 0.5 ? 0 : 1) : lambda;
        const n = lam <= NODE_MERGE ? branch.nodes[k]
            : lam >= 1 - NODE_MERGE ? branch.nodes[k + 1]
                : evaluateRuledIntersectionSpan(pair, branch, k, lam);
        if (!n) return null;
        const clamp = (x: number): number => Math.min(1, Math.max(0, x));
        if (at && at.distanceTo(n.point) <= ON_SURFACE_REL_END * pair.scale) {
            // The caller's point (a vertex) is the end: read its parameters
            // off both surfaces, so the node is that point to rounding. Only
            // when it is ON both: a point merely near the curve (a split
            // asked a hair off it, ADR-106 Phase 5) would leave the end off
            // the curve, so the solved node is kept and the caller moves its
            // vertex there.
            const p0 = projectToRailPair(curve.surfaces[0], at, { u: n.u, v: n.v });
            const p1 = projectToRailPair(curve.surfaces[1], at, { u: n.s, v: n.t });
            // On a closed band the seam is u = 0 and u = 1: a point a hair
            // past it projects to the far copy, which would make the span
            // to it run back round the whole band. Keep the node's copy.
            const u0 = pair.closed1 ? unwrapNear(p0.u, n.u) : p0.u;
            const u1 = pair.closed2 ? unwrapNear(p1.u, n.s) : p1.u;
            const node: [number, number, number, number] = [clamp(u0), clamp(p0.v), clamp(u1), clamp(p1.v)];
            const gap = railPairPoint(curve.surfaces[0], node[0], node[1])
                .distanceTo(railPairPoint(curve.surfaces[1], node[2], node[3]));
            if (gap <= ON_SURFACE_REL * pair.scale) return { node, k };
        }
        return { node: [clamp(n.u), clamp(n.v), clamp(n.s), clamp(n.t)], k };
    };
    const first = nodeAt(t0, ends?.[0] ?? null);
    const last = nodeAt(t1, ends?.[1] ?? null);
    if (!first || !last) return null;
    const nodes: Array<[number, number, number, number]> = [first.node];
    const hold: SurfaceIntersectionCurve['hold'][number][] = [];
    // With no chart node inside the stretch, it lies in one span: the one
    // its middle is in (an end on a node may read as either span beside it).
    let spanOfLast = spanOf(spans, 0.5 * (t0 + t1)).k;
    // An end read off a caller's point can be a chart node itself, though
    // its `t` was not: a nearest search on a curve that grazes an edge
    // lands anywhere along the graze. That node is the end, and kept twice
    // it would make a span the curve stands still on (fuzz hunt
    // fb9ff3ce53, run 104: a cut ending on a box's edge tangent to a cone).
    const isEnd = (n: readonly number[], end: readonly number[]) => n.every((x, i) => Math.abs(x - end[i]) <= NODE_MERGE);
    for (let j = 1; j < spans; j++) {
        const tj = j / spans;
        if (!(tj > t0 + NODE_MERGE / spans) || !(tj < t1 - NODE_MERGE / spans)) continue;
        // Only the node next to an end: a curve through one point twice (a figure of eight's double point) has a node
        // farther along that IS the other end, kept (`bopcommon_simple` ZE8).
        const nextToFirst = !(tj - 1 / spans > t0 + NODE_MERGE / spans), nextToLast = !(tj + 1 / spans < t1 - NODE_MERGE / spans);
        if ((nextToFirst && isEnd(curve.nodes[j], first.node)) || (nextToLast && isEnd(curve.nodes[j], last.node))) continue;
        hold.push(curve.hold[j - 1]);
        nodes.push([...curve.nodes[j]] as [number, number, number, number]);
        spanOfLast = j;
    }
    hold.push(curve.hold[spanOfLast]);
    nodes.push(last.node);
    // Each piece holds its own copy of the surfaces: a transform moves
    // them in place, once per curve object.
    return {
        type: 'surface-intersection',
        surfaces: [cloneRailPair(curve.surfaces[0]), cloneRailPair(curve.surfaces[1])],
        nodes,
        hold,
    };
}

function nearestParam(curve: SurfaceIntersectionCurve, p: Vector3): { t: number; distance: number } {
    const spans = Math.max(1, curve.nodes.length - 1);
    const M = Math.max(16, 8 * spans);
    const ts = Array.from({ length: M + 1 }, (_, i) => i / M);
    const pts = pointsAt(curve, ts);
    let best = 0;
    for (let i = 1; i <= M; i++) if (pts[i].distanceToSquared(p) < pts[best].distanceToSquared(p)) best = i;
    let lo = Math.max(0, (best - 1) / M), hi = Math.min(1, (best + 1) / M);
    const phi = (Math.sqrt(5) - 1) / 2;
    const d = (t: number): number => pointsAt(curve, [t])[0].distanceToSquared(p);
    for (let k = 0; k < 60; k++) {
        const a = hi - phi * (hi - lo), b = lo + phi * (hi - lo);
        if (d(a) <= d(b)) hi = b; else lo = a;
    }
    const t = 0.5 * (lo + hi);
    return { t, distance: Math.sqrt(d(t)) };
}

/** The rail pair a face lies on, when it carries one by value. */
function faceRails(face: Face | null): RailPairValue | null {
    return face && face.surface.kind === 'trimmed-rail' ? face.surface.rails : null;
}

/**
 * Validator rule 37 — every `surface-intersection` edge:
 *  (a) has a well-formed chart (≥ 2 nodes, one `hold` per span, finite
 *      parameters in `[0, 1]`);
 *  (b) is not a self-loop;
 *  (c) has every node on BOTH of its surfaces at the stored parameters;
 *  (d) starts and ends at the edge's two vertices (within a tolerant
 *      vertex's tolerance, ADR-126 D8);
 *  (e) can be evaluated at the middle of every span;
 *  (f) lies on the surface of each `trimmed-rail` face beside it.
 */
function validate(mesh: HalfEdgeMesh): string[] {
    const errors: string[] = [];
    const seen = new Set<SurfaceIntersectionCurve>();
    const walk: Array<[string, HalfEdge]> = [...mesh.halfEdges];
    for (const [id, h] of walk) {
        const curve = h.curve;
        if (curve.type !== 'surface-intersection' || seen.has(curve)) continue;
        seen.add(curve);
        const tag = `HalfEdge ${id}: surface-intersection`;
        const n = curve.nodes.length;
        if (n < 2 || curve.hold.length !== n - 1) {
            errors.push(`${tag} chart is malformed (${n} nodes, ${curve.hold.length} spans)`);
            continue;
        }
        if (curve.nodes.some((node) => node.length !== 4 || node.some((x) => !Number.isFinite(x) || x < 0 || x > 1))) {
            errors.push(`${tag} chart has a parameter outside [0, 1]`);
            continue;
        }
        if (!h.twin) { errors.push(`${tag} has no twin`); continue; }
        if (h.twin.vertex === h.vertex) { errors.push(`${tag} is a self-loop (a closed curve is two edges)`); continue; }
        if (h.twin.curve !== curve) errors.push(`${tag} is not shared with its twin`);

        const { pair, branch } = bind(curve);
        const tol = ON_SURFACE_REL * pair.scale;
        let worst = 0;
        for (const node of branch.nodes) {
            worst = Math.max(worst, node.point.distanceTo(railPairPoint(curve.surfaces[1], node.s, node.t)));
        }
        if (!(worst <= tol)) {
            errors.push(`${tag} nodes are not on both surfaces (off by ${worst.toExponential(2)} > ${tol.toExponential(2)})`);
            continue;
        }
        const first = branch.nodes[0].point, last = branch.nodes[n - 1].point;
        const origin = h.twin.vertex.position, dest = h.vertex.position;
        // Each end widens by its vertex's band (`TouchBand`), as for `patch-intersection`.
        const to = vertexCheckBand(h.twin.vertex), td = vertexCheckBand(h.vertex);
        const ends = Math.min(
            Math.max(first.distanceTo(origin) - to, last.distanceTo(dest) - td),
            Math.max(first.distanceTo(dest) - td, last.distanceTo(origin) - to),
        );
        if (!(ends <= tol)) {
            errors.push(`${tag} does not start and end at the edge's vertices (off by ${ends.toExponential(2)})`);
        }
        for (let k = 0; k + 1 < n; k++) {
            const hold = curve.hold[k];
            if (hold === 'seam' || hold === 'ruling') continue;
            if (!evaluateRuledIntersectionSpan(pair, branch, k, 0.5)) {
                errors.push(`${tag} span ${k} cannot be evaluated`);
                break;
            }
        }
        for (const face of [h.face, h.twin.face]) {
            const rails = faceRails(face);
            if (!rails) continue;
            let off = 0;
            for (const node of branch.nodes) off = Math.max(off, projectToRailPair(rails, node.point).dist);
            if (!(off <= tol)) {
                errors.push(`${tag} does not lie on face ${face!.id}'s surface (off by ${off.toExponential(2)})`);
            }
        }
    }
    return errors;
}

/**
 * The implementation the developed-arc chunk registers.
 * @internal
 */
export const SURFACE_INTERSECTION_IMPL: SurfaceIntersectionImpl = { polyline, pointsAt, validate, slice, nearestParam };
