/**
 * A guard on the radial-edge settle's D3 re-pairing (`RadialEdgeOps`):
 * a pairing that would pinch a vertex is not made.
 */
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { collectVertexFans, isRingCorruption } from './RadialRingCore';

/**
 * Whether pairing `p` and `q` (two uses of one edge, D3) would make one fan
 * at an end of the edge out of two fans that each hold a use of another
 * edge there: the one fan would then pass along that edge twice, which no
 * order round the vertex can hold. The uses are left as they are. A use of
 * that other edge in `pairingToo` (halves the same settle pairs as well,
 * as when a face enclosed by a closed solid goes and each of its edges
 * keeps one face above and one below) does not count: once both are
 * paired the edge has one use there.
 *
 * @internal
 */
export function pairingPinchesAnEnd(mesh: HalfEdgeMesh, p: HalfEdge, q: HalfEdge, pairingToo: ReadonlySet<HalfEdge> = new Set()): boolean {
    const bound = mesh.loopWalkBound();
    for (const v of [p.vertex, p.twin!.vertex]) {
        let fans: HalfEdge[][];
        try { fans = collectVertexFans(v, bound, 'settleRadialRings'); } catch (e) {
            if (!isRingCorruption(e)) throw e;
            return true;
        }
        const out = (h: HalfEdge): HalfEdge => (h.twin!.vertex === v ? h : h.twin!);
        const fp = fans.findIndex((f) => f.includes(out(p)));
        const fq = fans.findIndex((f) => f.includes(out(q)));
        if (fp < 0 || fq < 0 || fp === fq) continue;
        const counts = (h: HalfEdge): boolean => !pairingToo.has(h);
        const ends = new Set(fans[fp].filter((h) => h !== out(p) && counts(h)).map((h) => h.vertex));
        if (fans[fq].some((h) => h !== out(q) && counts(h) && ends.has(h.vertex))) return true;
    }
    return false;
}
