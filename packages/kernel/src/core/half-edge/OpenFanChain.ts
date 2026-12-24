/**
 * The face sectors of an open fan, as a chain (ADR-053's deferred
 * boundary-sector closure, for the case the angular fallbacks get wrong).
 *
 * At a vertex whose face-bound darts do not close into a cycle (an open
 * sheet's corner), `sectorCycleSortAndRelink` falls back to an angular
 * sort in one tangent plane. Where the faces round the vertex are not in
 * one plane (two twisted quads meeting at a corner of a hand-drawn
 * octahedron), that order can contradict the faces' own sectors, and the
 * relink then threads one face's loop into the other's: a drawing order
 * corrupted the mesh. The faces' sectors themselves give the order of the
 * face-bound darts (each dart's CCW successor in its face, `cwMap`); the
 * wires go in the gap the chain leaves.
 */
import type { HalfEdge } from './HalfEdgeMesh';

/**
 * The face-bound darts of an open fan in CCW order, when their sectors
 * form one chain covering them all (it starts at the dart no sector
 * leads to and ends at the one that leads nowhere); otherwise `null`.
 * @internal
 */
export function openFanChain(faceBound: readonly HalfEdge[], cwMap: ReadonlyMap<HalfEdge, HalfEdge>): HalfEdge[] | null {
    const members = new Set(faceBound);
    const led = new Set<HalfEdge>();
    for (const e of faceBound) {
        const n = cwMap.get(e);
        if (n && members.has(n)) led.add(n);
    }
    const starts = faceBound.filter((e) => !led.has(e));
    if (starts.length !== 1) return null;
    const chain: HalfEdge[] = [];
    const seen = new Set<HalfEdge>();
    for (let e: HalfEdge | undefined = starts[0]; e && members.has(e) && !seen.has(e); e = cwMap.get(e)) {
        chain.push(e);
        seen.add(e);
    }
    return chain.length === faceBound.length ? chain : null;
}

/**
 * The face-bound darts of a fan where several open sheets meet (each touches
 * the others at this vertex only), one sheet's chain after another, or `null`
 * when the sectors do not divide the darts into two or more open chains. The
 * darts of two sheets can alternate by angle: a floor's corner on the side of
 * an upright sheet.
 * @internal
 */
export function openFanChains(faceBound: readonly HalfEdge[], cwMap: ReadonlyMap<HalfEdge, HalfEdge>): HalfEdge[][] | null {
    const members = new Set(faceBound);
    const led = new Set<HalfEdge>();
    for (const e of faceBound) {
        const n = cwMap.get(e);
        if (n && members.has(n)) led.add(n);
    }
    const chains: HalfEdge[][] = [];
    const seen = new Set<HalfEdge>();
    for (const start of faceBound) {
        if (led.has(start)) continue;
        const chain: HalfEdge[] = [];
        for (let e: HalfEdge | undefined = start; e && members.has(e) && !seen.has(e); e = cwMap.get(e)) {
            chain.push(e);
            seen.add(e);
        }
        chains.push(chain);
    }
    return chains.length > 1 && seen.size === faceBound.length ? chains : null;
}

/**
 * Does the cyclic `order` keep every sector of every chain: no dart of
 * another chain between two darts of one?
 * @internal
 */
export function orderKeepsChains(order: readonly HalfEdge[], chains: readonly (readonly HalfEdge[])[]): boolean {
    const bound = new Set(chains.flat());
    const sub = order.filter((e) => bound.has(e));
    return chains.every((chain) => {
        const k = sub.indexOf(chain[0]);
        return k >= 0 && chain.every((e, i) => sub[(k + i) % sub.length] === e);
    });
}

/**
 * Does the cyclic `order` keep every sector of `chain` (each dart followed
 * by the next, among the chain's darts)?
 * @internal
 */
export function orderKeepsChain(order: readonly HalfEdge[], chain: readonly HalfEdge[]): boolean {
    const inChain = new Set(chain);
    const sub = order.filter((e) => inChain.has(e));
    const k = sub.indexOf(chain[0]);
    if (k < 0 || sub.length !== chain.length) return false;
    return chain.every((e, i) => sub[(k + i) % sub.length] === e);
}

/**
 * `order` with the chain's darts in the chain's order and every other
 * dart (the wires, in their order in `order`) in the gap after it.
 * @internal
 */
export function chainThenWires(order: readonly HalfEdge[], chain: readonly HalfEdge[]): HalfEdge[] {
    const inChain = new Set(chain);
    return [...chain, ...order.filter((e) => !inChain.has(e))];
}
