/**
 * Where a corner of a pushed face's moving outline runs off the end of the
 * edge it slides along (`OffsetPastEvent`).
 *
 * A corner of the outline lies between two of the faces beside, on the edge
 * they share. Where that edge ends in a corner of the solid and other faces
 * stand between the two from there on, the outline takes an edge in each of
 * them, of no length yet: a neighbor cut off at a slant gives way to the
 * face that cuts it from one end to the other (Thingi10K 59080). It is the
 * vertex event the edge events of a weighted straight skeleton leave out.
 *
 * Where the solid only widens there (a bar joined to the side of a boss),
 * the edges would have less than no length: the two faces hold their planes
 * on through it, and the outline is left as it is.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * Where an edge between two sides ends: the signed distance it is met at, the corner there, and the sides from there on between the two, in order.
 * @internal
 */
export interface EdgeEnd<S> { readonly t: number; readonly at: Vector3; readonly between: readonly S[] }

/**
 * The ends of the edges the faces `a` and `b` share, on the way of a push.
 * @internal
 */
export type EdgeEnds<S> = (a: string, b: string) => readonly EdgeEnd<S>[];

/** The faces around `v` from `a`, met across its edge `h` with `b`, the other way round to `b`; `null` where that fan is open. */
function facesBetween(h: HalfEdge, v: Vertex, a: Face, b: Face): Face[] | null {
    const out: Face[] = [];
    let at: HalfEdge | null = h;
    for (let face: Face | null = a, steps = 0; steps < 64; steps++) {
        // The other edge of `face` at `v`, and the face across it.
        const other: HalfEdge | null | undefined = at!.vertex === v ? at!.next : at!.prev;
        at = other?.twin ?? null;
        face = at?.face ?? null;
        if (!face || face === a) return null;
        if (face === b) return out;
        out.push(face);
    }
    return null;
}

/**
 * The ends on the way `dir` along `normal`, distances counted from `from`,
 * read from `mesh` while `live.mesh` is set and as they were read then after
 * it is cleared: the frustums are built again once the push has cut the mesh.
 * @internal
 */
export function edgeEndsOn<S>(live: { mesh: HalfEdgeMesh | null }, normal: Vector3, from: Vector3, dir: number, sideOf: (face: Face, t: number) => S | null): EdgeEnds<S> {
    const known = new Map<string, readonly EdgeEnd<S>[]>();
    const depth = (v: Vertex): number => v.position.clone().sub(from).dot(normal);
    return (a, b) => {
        const key = `${a}|${b}`;
        const had = known.get(key);
        if (had || !live.mesh) return had ?? [];
        const [fa, fb] = [live.mesh.faces.get(a), live.mesh.faces.get(b)];
        const out: EdgeEnd<S>[] = [];
        for (const h of fa && fb && fa !== fb ? live.mesh.getFaceHalfEdges(fa, 'outer') : []) {
            if (h.twin?.face !== fb) continue;
            const [p, q] = [h.vertex, h.twin!.vertex];
            const v = (depth(p) - depth(q)) * dir > 0 ? p : q;
            const between = facesBetween(h, v, fa!, fb!)?.map((f) => sideOf(f, depth(v)));
            if (between && between.length > 0 && between.every((s) => s !== null)) out.push({ t: depth(v), at: v.position.clone(), between: between as S[] });
        }
        known.set(key, out);
        return out;
    };
}

/**
 * The rates of the corners the outline takes where the sides `between` come
 * in between `a` and `b`, the first of them the old corner's own: `null`
 * where an edge between two of them would not grow. `grow` is the way the
 * face goes along `normal`, 1 or -1, times 1 where the outline has the solid
 * on its left and -1 where on its right.
 * @internal
 */
export function openingRates<S extends { readonly n: Vector3 }>(a: S, between: readonly S[], b: S, normal: Vector3, grow: number, rateOf: (a: S, b: S) => Vector3 | null): Vector3[] | null {
    const sides = [a, ...between, b], rates: Vector3[] = [];
    for (let k = 0; k + 1 < sides.length; k++) {
        const rate = rateOf(sides[k], sides[k + 1]);
        if (!rate) return null;
        if (k > 0 && rate.clone().sub(rates[k - 1]).dot(normal.clone().cross(sides[k].n)) * grow <= TOLERANCES.planeResolveMinDet) return null;
        rates.push(rate);
    }
    return rates;
}
