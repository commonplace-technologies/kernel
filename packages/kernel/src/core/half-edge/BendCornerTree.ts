/**
 * ADR-100 Phase 3 (decision 2026-10-17, Q4) for a corner of more than
 * four faces: a corner whose planes will not meet at one point becomes a
 * tree of corners, each where three of the planes meet, joined by new
 * edges. With the faces g₀…gₙ₋₁ round the corner as the corners of a
 * polygon, each such tree is a triangulation of it: a triangle (gᵢ, gⱼ,
 * g_k) is a new corner (the three planes' meeting point), a diagonal
 * (gᵢ, gⱼ) a new edge that gᵢ and gⱼ share, and each side (gᵢ, gᵢ₊₁) the
 * edge oᵢ the corner had between them, which goes with the triangle on
 * it. Four faces give the two splits `PlaneResolve.planCornerSplit`
 * reads; five give five trees, six fourteen.
 *
 * A tree is valid when, in every face, the corners it now passes through
 * turn the way the corner turned: each step of the chain from the edge
 * arriving at the corner to the edge leaving it runs strictly inside the
 * corner's angle, and each turns the same way as the one before. Exactly
 * one tree must be valid, or the corner has no split (`needs-new-edge`).
 *
 * The tree is made on the mesh as ear clips, one MEV each, all at the
 * one corner: the face of an ear goes to a new vertex with its two
 * edges, and the two faces beside it gain the new edge.
 *
 * Pure: reads the mesh, writes nothing.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import type { BendSplit } from './BendResolve';
import { edgeIn, solvePlaneVertex, type PlaneMoveSplitOption, type PlaneRate } from './PlaneResolve';
import { collectVertexFans, isRingCorruption } from './RadialRingCore';
import { TOLERANCES } from '../math/KernelTolerances';

/** `sin²` of a corner's turn under which it has no inside to keep to. */
const MIN_SIN_SQ = TOLERANCES.planeResolveMinSinSq;
/** A step this close to a side of the corner's angle runs along it. */
const RESIDUAL = TOLERANCES.planeResolveAgreement;
/** More faces round one corner than this are not split (a heptagon's 42 trees, an octagon's 132). */
const MAX_FACES = 8;

/**
 * How a corner splits: its parts (the first stays on the corner), the new
 * edges between parts, each face's chain of parts from its arriving edge
 * to its leaving one, and the MEVs that make it.
 * @internal
 */
export interface CornerPlan {
    parts: { edges: readonly HalfEdge[]; at: Vector3 }[];
    links: readonly (readonly [number, number])[];
    paths: Map<Face, Vector3[]>;
    splits: BendSplit[];
}

/**
 * Where the start of `out` (an outgoing half-edge of the split corner)
 * goes: the part it is on.
 * @internal
 */
export function partAt(plan: CornerPlan, out: HalfEdge): Vector3 {
    for (const part of plan.parts) if (edgeIn(out, part.edges)) return part.at;
    return plan.parts[0].at;
}

/**
 * A four-face split (`PlaneResolve.planCornerSplit`) as a plan.
 * @internal
 */
export function planOfOption(v: Vertex, option: PlaneMoveSplitOption, length: number): CornerPlan {
    const stay = v.position.clone().addScaledVector(option.stay.rate, length);
    const go = v.position.clone().addScaledVector(option.go.rate, length);
    const paths = new Map<Face, Vector3[]>();
    for (const face of option.faces) {
        const leaving = [...option.stay.edges, ...option.go.edges].find((o) => o.face === face);
        const arrivingGoes = leaving?.prev ? edgeIn(leaving.prev, option.go.edges) : false;
        paths.set(face, arrivingGoes ? [go, stay] : [stay, go]);
    }
    return {
        parts: [{ edges: option.stay.edges, at: stay }, { edges: option.go.edges, at: go }],
        links: [[0, 1]],
        paths,
        splits: [{
            vertexId: v.id,
            goEdgeIds: option.go.edges.map((h) => h.id),
            faceIds: [option.faces[0].id, option.faces[1].id],
            position: go,
        }],
    };
}

/** Every triangulation of the polygon `0 … n − 1`, as triangles `[a, b, c]` with `a < b < c`. */
function triangulations(n: number): number[][][] {
    const memo = new Map<string, number[][][]>();
    const of = (i: number, j: number): number[][][] => {
        if (j - i < 2) return [[]];
        const key = `${i},${j}`;
        const hit = memo.get(key);
        if (hit) return hit;
        const out: number[][][] = [];
        for (let k = i + 1; k < j; k++) {
            for (const left of of(i, k)) for (const right of of(k, j)) out.push([...left, ...right, [i, k, j]]);
        }
        memo.set(key, out);
        return out;
    };
    return of(0, n - 1);
}

/**
 * Plan the split of a corner of five to {@link MAX_FACES} faces, each in
 * its own plane, for a move of `length` along the planes' rates (`sign`
 * +1). `null` when the corner is not such a corner, or when not exactly
 * one tree is valid.
 * @internal
 */
export function planCornerTree(
    v: Vertex,
    rateOfFace: (face: Face) => number,
    normalOf: (face: Face) => Vector3 | null,
    length: number,
): CornerPlan | null {
    let fans: HalfEdge[][];
    try {
        fans = collectVertexFans(v, MAX_FACES + 1, 'planCornerTree');
    } catch (e) {
        if (isRingCorruption(e)) return null;
        throw e;
    }
    if (fans.length !== 1 || fans[0].length < 5 || fans[0].length > MAX_FACES) return null;
    // oᵢ in rotation order; gᵢ = oᵢ.face lies between oᵢ₋₁ and oᵢ, so
    // side (gᵢ, gᵢ₊₁) of the polygon is oᵢ.
    const out = fans[0];
    const n = out.length;
    const faces: Face[] = [];
    const normals: Vector3[] = [];
    for (const o of out) {
        if (!o.face || !o.twin || faces.includes(o.face) || o.prev?.vertex !== v) return null;
        const m = normalOf(o.face);
        if (!m) return null;
        faces.push(o.face);
        normals.push(m);
    }
    const plane = (i: number): PlaneRate => ({ normal: normals[i], rate: rateOfFace(faces[i]) });
    const rates = new Map<string, Vector3 | null>();
    const meet = (t: readonly number[]): Vector3 | null => {
        const key = t.join(',');
        if (!rates.has(key)) {
            const solved = solvePlaneVertex(t.map(plane));
            rates.set(key, solved.ok ? solved.rate : null);
        }
        return rates.get(key)!;
    };
    const valid: { tris: number[][]; rate: Vector3[] }[] = [];
    for (const tris of triangulations(n)) {
        const rate = tris.map(meet);
        if (rate.some((r) => !r)) continue;
        if (chainsTurn(v, out, normals, tris, rate as Vector3[])) valid.push({ tris, rate: rate as Vector3[] });
        if (valid.length > 1) return null;
    }
    if (valid.length !== 1) return null;
    return planOfTree(v, out, faces, valid[0].tris, valid[0].rate, length);
}

/** The triangle on side (`i`, `i + 1`): the one that holds both. */
const onSide = (tris: readonly number[][], i: number, j: number): number => tris.findIndex((t) => t.includes(i) && t.includes(j));

/**
 * In face `i`, the triangles it is in, from the one on its arriving side
 * (`i − 1`, `i`) to the one on its leaving side (`i`, `i + 1`).
 */
function chainIn(tris: readonly number[][], i: number, n: number): number[] {
    const partners = new Set<number>();
    for (const t of tris) if (t.includes(i)) for (const x of t) if (x !== i) partners.add(x);
    // Round from i − 1 back to i + 1: offsets n − 1 down to 1.
    const order = [...partners].sort((a, b) => ((b - i + n) % n) - ((a - i + n) % n));
    const chain: number[] = [];
    for (let k = 0; k + 1 < order.length; k++) chain.push(tris.findIndex((t) => t.includes(i) && t.includes(order[k]) && t.includes(order[k + 1])));
    return chain;
}

/** Does every face's chain of new corners turn the way its corner turned? */
function chainsTurn(v: Vertex, out: readonly HalfEdge[], normals: readonly Vector3[], tris: readonly number[][], rate: readonly Vector3[]): boolean {
    const n = out.length;
    for (let i = 0; i < n; i++) {
        const chain = chainIn(tris, i, n);
        if (chain.length < 2) continue;
        if (chain.includes(-1)) return false;
        const leaving = out[i];
        const arriving = leaving.prev!;
        const m = normals[i];
        const uIn = v.position.clone().sub(arriving.twin!.vertex.position).normalize();
        const uOut = leaving.vertex.position.clone().sub(v.position).normalize();
        const turn = new Vector3().crossVectors(uIn, uOut).dot(m);
        if (!(Math.abs(turn) > MIN_SIN_SQ)) return false;
        let prev = uIn;
        for (let k = 0; k + 1 < chain.length; k++) {
            const step = rate[chain[k + 1]].clone().sub(rate[chain[k]]);
            if (!(step.lengthSq() > 0)) return false;
            step.normalize();
            const first = new Vector3().crossVectors(uIn, step).dot(m);
            const second = new Vector3().crossVectors(step, uOut).dot(m);
            if (!(first * turn > 0 && second * turn > 0)) return false;
            if (Math.abs(first) <= RESIDUAL || Math.abs(second) <= RESIDUAL) return false;
            // Each step turns the same way as the one before.
            if (k > 0 && !(new Vector3().crossVectors(prev, step).dot(m) * turn > 0)) return false;
            prev = step;
        }
    }
    return true;
}

/** The plan of a valid tree, its MEVs as ear clips at `v`. */
function planOfTree(
    v: Vertex, out: readonly HalfEdge[], faces: readonly Face[], tris: number[][], rate: Vector3[], length: number,
): CornerPlan {
    const n = out.length;
    const at = rate.map((r) => v.position.clone().addScaledVector(r, length));
    // The ears in clip order; the last triangle left stays on the corner.
    const polygon = [...Array(n).keys()];
    const left = new Set(tris.keys());
    const order: number[] = [];
    while (left.size > 1) {
        let clipped = false;
        for (let k = 0; k < polygon.length && !clipped; k++) {
            const a = polygon[(k + polygon.length - 1) % polygon.length], i = polygon[k], b = polygon[(k + 1) % polygon.length];
            const t = [...left].find((x) => [a, i, b].every((y) => tris[x].includes(y)));
            if (t === undefined) continue;
            order.push(t);
            left.delete(t);
            polygon.splice(k, 1);
            clipped = true;
        }
        if (!clipped) break;
    }
    const stay = [...left][0];
    const index = [stay, ...order];
    const partOf = (t: number): number => index.indexOf(t);
    const parts = index.map((t) => ({ edges: [] as HalfEdge[], at: at[t] }));
    for (let i = 0; i < n; i++) parts[partOf(onSide(tris, i, (i + 1) % n))].edges.push(out[i]);
    // A diagonal joins the two triangles on it.
    const links: [number, number][] = [];
    for (let x = 0; x < tris.length; x++) {
        for (let y = x + 1; y < tris.length; y++) {
            if (tris[x].filter((p) => tris[y].includes(p)).length === 2) links.push([partOf(x), partOf(y)]);
        }
    }
    const paths = new Map<Face, Vector3[]>();
    for (let i = 0; i < n; i++) paths.set(faces[i], chainIn(tris, i, n).map((t) => at[t]));
    // Ear clips: the ear's middle face goes with its two sides; the faces
    // either side of it gain the new edge.
    const splits: BendSplit[] = [];
    const ring = [...Array(n).keys()];
    for (const t of order) {
        const k = ring.findIndex((i, j) => {
            const a = ring[(j + ring.length - 1) % ring.length], b = ring[(j + 1) % ring.length];
            return [a, i, b].every((y) => tris[t].includes(y));
        });
        const a = ring[(k + ring.length - 1) % ring.length], i = ring[k], b = ring[(k + 1) % ring.length];
        splits.push({
            vertexId: v.id,
            goEdgeIds: [],
            goBetween: [[faces[a].id, faces[i].id], [faces[i].id, faces[b].id]],
            faceIds: [faces[a].id, faces[b].id],
            position: at[t],
        });
        ring.splice(k, 1);
    }
    return { parts, links, paths, splits };
}
