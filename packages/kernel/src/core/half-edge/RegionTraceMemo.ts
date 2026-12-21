/**
 * What a region trace (`traceRegionCycle`, FaceRegion.ts) reads, read once
 * for the length of the trace: a flat face's normal, a vertex's ring and
 * the threaded half-edges either side of each of its wires, and whether a
 * half-edge continues the region. A trace reads only. Read afresh, each
 * wire it passed read the face's whole outline and its vertex's whole
 * ring, at both its ends: quadratic in a face holding thousands of wires,
 * cubic at a vertex where hundreds meet (ABC 00067941: a box cut from a
 * finely faceted part, its faces crossed by a wire per facet).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import { isDetachedWire } from './VertexRing';

/**
 * A vertex's ring, its threaded members, and for each member the nearest
 * threaded one before it round the ring (`null` when it has none).
 * @internal
 */
export interface RingView {
    ring: readonly HalfEdge[];
    threaded: readonly HalfEdge[];
    threadedBefore(h: HalfEdge): HalfEdge | null;
}

interface Memo {
    normals: Map<Face, Vector3 | null>;
    rings: Map<Vertex, RingView>;
    inRegion: Map<Face, Map<HalfEdge, boolean>>;
}

let memo: Memo | null = null;

/**
 * `run` with what a trace reads memoized; nested calls share the outer
 * trace's memo. It is dropped when the outer call returns, so no edit
 * sees anything read before it.
 * @internal
 */
export function withRegionTraceMemo<T>(run: () => T): T {
    if (memo) return run();
    memo = { normals: new Map(), rings: new Map(), inRegion: new Map() };
    try {
        return run();
    } finally {
        memo = null;
    }
}

/**
 * `face`'s normal from the active trace's memo, or `compute()` when no
 * trace is running. The vector is shared: callers read it only.
 * @internal
 */
export function tracedNormal(face: Face, compute: () => Vector3 | null): Vector3 | null {
    if (!memo) return compute();
    let n = memo.normals.get(face);
    if (n === undefined) memo.normals.set(face, (n = compute()));
    return n;
}

function view(ring: readonly HalfEdge[]): RingView {
    const threaded = ring.filter((e) => !isDetachedWire(e));
    let before: Map<HalfEdge, HalfEdge | null> | null = null;
    return {
        ring,
        threaded,
        threadedBefore(h) {
            if (!before) {
                // Two passes round the ring: in the second, `last` is the
                // nearest threaded member before each, wrapping round (as
                // a walk back from it finds one).
                before = new Map();
                let last: HalfEdge | null = null;
                for (let pass = 0; pass < 2; pass++) {
                    for (const e of ring) {
                        if (pass === 1) before.set(e, last);
                        if (!isDetachedWire(e)) last = e;
                    }
                }
            }
            return before.get(h) ?? null;
        },
    };
}

/**
 * The ring at `u` (`collect()`) as a {@link RingView}, from the active
 * trace's memo when one is running.
 * @internal
 */
export function tracedRing(u: Vertex, collect: () => HalfEdge[]): RingView {
    if (!memo) return view(collect());
    let v = memo.rings.get(u);
    if (!v) memo.rings.set(u, (v = view(collect())));
    return v;
}

/**
 * Whether `x` continues `face`'s region (`compute()`), from the active
 * trace's memo when one is running.
 * @internal
 */
export function tracedInRegion(x: HalfEdge, face: Face, compute: () => boolean): boolean {
    if (!memo) return compute();
    let m = memo.inRegion.get(face);
    if (!m) memo.inRegion.set(face, (m = new Map()));
    let r = m.get(x);
    if (r === undefined) m.set(x, (r = compute()));
    return r;
}
