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
import { facesAround } from './RuledStanding';

/**
 * Where an edge between two sides ends: the signed distance it is met at, the corner there, the sides from there on between the two, in order, and the edges from there on between those (`null` where two of them meet in none): each for one unit along the normal, and where it ends, with the faces there.
 * @internal
 */
export interface EdgeEnd<S> { readonly t: number; readonly at: Vector3; readonly between: readonly S[]; readonly along: readonly (Vector3 | null)[]; readonly far: readonly ({ readonly at: Vector3; readonly faces: readonly string[] } | null)[] }

/**
 * The corners the faces `a` and `b` share, on the way of a push, from which other faces go on between them.
 * @internal
 */
export type EdgeEnds<S> = (a: string, b: string) => readonly EdgeEnd<S>[];

/**
 * The runs of faces around the end of `h` that come between its face `a` and `b`, met from `a` across edges that go on
 * from there (`goesOn`), in order from `a`. Where `b` itself does not go on, its plane does: it may then cut the run
 * short, so each shorter run follows the longer.
 */
function facesBetween(h: HalfEdge, b: Face, goesOn: (edge: HalfEdge) => boolean): { faces: Face[]; edges: (HalfEdge | null)[] }[] {
    const v = h.vertex, a = h.face;
    for (const start of [h, h.next]) {
        const out: Face[] = [], edges: (HalfEdge | null)[] = [];
        for (let at: HalfEdge | null = start, steps = 0; at && (goesOn(at) || out.length > 0) && steps < 64; steps++) {
            const twin: HalfEdge | null = at.twin, face: Face | null = twin?.face ?? null;
            if (!twin || !face || face === a) break;
            if (face === b) return goesOn(at) ? [{ faces: out, edges: [...edges, at] }] : out.map((_, k) => ({ faces: out.slice(0, out.length - k), edges: [...edges.slice(0, out.length - k), null] }));
            if (!goesOn(at)) break;
            out.push(face);
            edges.push(at);
            // The other edge of `face` at `v`.
            at = twin.vertex === v ? twin.next : twin.prev;
        }
    }
    return [];
}

/**
 * The ends on the way `dir` along `normal`, distances counted from `from`,
 * read from `mesh` while `live.mesh` is set and as they were read then after
 * it is cleared: the frustums are built again once the push has cut the mesh.
 * @internal
 */
export function edgeEndsOn<S>(live: { mesh: HalfEdgeMesh | null }, normal: Vector3, from: Vector3, dir: number, tol: number, sideOf: (face: Face, t: number) => S | null): EdgeEnds<S> {
    const known = new Map<string, readonly EdgeEnd<S>[]>();
    const depth = (v: Vertex): number => v.position.clone().sub(from).dot(normal);
    return (a, b) => {
        const key = `${a}|${b}`;
        const had = known.get(key);
        if (had || !live.mesh) return had ?? [];
        const [fa, fb] = [live.mesh.faces.get(a), live.mesh.faces.get(b)];
        const out: EdgeEnd<S>[] = [];
        const read = (from: Face, to: Face, turned: boolean): void => {
            for (const h of live.mesh!.getFaceHalfEdges(from, 'outer')) {
                const v = h.vertex, t = depth(v);
                const far = (e: HalfEdge): Vertex => (e.vertex === v ? e.prev!.vertex : e.vertex);
                const goesOn = (e: HalfEdge): boolean => (depth(far(e)) - t) * dir > tol;
                for (const { faces, edges } of facesBetween(h, to, goesOn)) {
                    if (faces.length === 0) continue;
                    const between = faces.map((f) => sideOf(f, t));
                    const along = edges.map((e) => e && far(e).position.clone().sub(v.position).divideScalar(depth(far(e)) - t));
                    const ends = edges.map((e) => e && { at: far(e).position.clone(), faces: [...facesAround([far(e)])].map((f) => f.id) });
                    if (turned) for (const list of [between, along, ends]) list.reverse();
                    if (between.every((s) => s !== null)) out.push({ t, at: v.position.clone(), between: between as S[], along, far: ends });
                }
            }
        };
        if (fa && fb && fa !== fb) {
            read(fa, fb, false);
            read(fb, fa, true);
            const there = new Set(live.mesh.getFaceVertices(fb, 'outer'));
            for (const v of live.mesh.getFaceVertices(fa, 'outer')) if (there.has(v)) out.push({ t: depth(v), at: v.position.clone(), between: [], along: [], far: [] });
        }
        known.set(key, out);
        return out;
    };
}

/**
 * The rates of the corners the outline takes where the sides `between` come
 * in between `a` and `b`, the first of them the old corner's own: `null`
 * where an edge between two of them would not grow. A push in has the solid
 * these faces bound on the left of the outline, seen against `normal`, and
 * one out has it on the right: the rates are for each unit along `normal`,
 * so the sign is one for both.
 * @internal
 */
export function openingRates<S extends { readonly n: Vector3 }>(a: S, { between, along }: Pick<EdgeEnd<S>, 'between' | 'along'>, b: S, normal: Vector3, rateOf: (a: S, b: S) => Vector3 | null): Vector3[] | null {
    const sides = [a, ...between, b], rates: Vector3[] = [];
    for (let k = 0; k + 1 < sides.length; k++) {
        const rate = along[k]?.clone() ?? rateOf(sides[k], sides[k + 1]);
        if (!rate) return null;
        if (k > 0 && rate.clone().sub(rates[k - 1]).dot(normal.clone().cross(sides[k].n)) >= -TOLERANCES.planeResolveMinDet) return null;
        rates.push(rate);
    }
    return rates;
}
