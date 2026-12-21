/**
 * The content hash `Arrangement2D.structure()` names a cell by: a
 * two-lane MurmurHash3-style hash of each edge's endpoint float bits.
 * Moved out of `Arrangement2D.ts` unchanged.
 */
import type { Pt } from './predicates';

// Shared scratch for float-bit hashing (single-threaded module scope).
const _hashF64 = new Float64Array(4);
const _hashU32 = new Uint32Array(_hashF64.buffer);

/** One murmur3-style mixed absorption step (breaks the 2-adic degeneracy
 * a plain multiplicative hash has on sparse float-exponent bits). */
function mixWord(h: number, w: number): number {
    let k = Math.imul(w, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, 0x1b873593);
    h ^= k;
    h = (h << 13) | (h >>> 19);
    return (Math.imul(h, 5) + 0xe6546b64) | 0;
}

/**
 * Two-lane murmur-style hash of one undirected edge's endpoint float
 * bits (endpoints canonically ordered, so both traversal directions
 * hash identically). Content-hash only — no security property needed;
 * the two independently-seeded lanes + per-cell edge count + area make
 * in-plane collisions vanishingly unlikely. Numeric bit hashing (no
 * strings) keeps `cells()` inside the ADR-080 10k-segment perf budget.
 */
/** @internal */
export function hashEdgeBits(a: Pt, b: Pt): readonly [number, number] {
    const swap = a.x > b.x || (a.x === b.x && a.y > b.y);
    const p = swap ? b : a;
    const q = swap ? a : b;
    _hashF64[0] = p.x;
    _hashF64[1] = p.y;
    _hashF64[2] = q.x;
    _hashF64[3] = q.y;
    let h1 = 0x811c9dc5 | 0;
    let h2 = 0x27220a95 | 0;
    for (let i = 0; i < 8; i++) {
        const w = _hashU32[i];
        h1 = mixWord(h1, w);
        h2 = mixWord(h2, w ^ 0x9e3779b9);
    }
    return [fmix32(h1), fmix32(h2)];
}

/**
 * murmur3 final avalanche.
 * @internal
 */
export function fmix32(h: number): number {
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
}
