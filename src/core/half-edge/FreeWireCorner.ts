/**
 * FreeWireCorner — ordering a corner where free wires meet: its fan, and the rotation sense that lets a new edge's loop close.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { Vector3 } from '../math/linear';
import { isDetachedWire, ringPredecessor, ringNext, writeFanOrder } from './VertexRing';
import { candidateLoopIsPlanar, candidateLoopSuccessor } from './FaceDetection';
import type { HalfEdgeMesh, Vertex, HalfEdge } from './HalfEdgeMesh';
import { fanEdgePairNormal, isFanCoplanar, outgoingEdgeDirection, outwardConeAxis } from './FanGeometry';
import { relinkVertexRotation } from './VertexFanSort';

/**
 * One walk a new half-edge's `.next` chain could take if
 * the free wire corners on its way kept (`false`) or reversed (`true`)
 * their rotation sense, and how it ended.
 */
interface ClosureWalk {
    kind: 'planar' | 'skew' | 'open';
    length: number;
    flips: Map<Vertex, boolean>;
}

/**
 * Order a free wire corner (`freeWireCornerFan`) round
 * its tangent cone, as inserting its edges through `makeFaceEdge`
 * does. For a route that wrote the ring from one plane's order (a
 * plane through two of the corner's wires), which can make a diagonal
 * of the cone adjacent. Anything else is left as it is.
 *
 * @internal
 */
export function resortFreeWireCorner(mesh: HalfEdgeMesh, v: Vertex): void {
    if (freeWireCornerFan(mesh, v)) relinkVertexRotation(mesh, v);
}

/** @internal */
export function freeWireCornerFan(mesh: HalfEdgeMesh, v: Vertex): HalfEdge[] | null {
    const start = v.halfEdge;
    if (!start) return null;
    const fan: HalfEdge[] = [];
    const maxSteps = mesh.halfEdges.size + 1;
    let h: HalfEdge | null = start;
    do {
        if (h.face !== null || !h.twin || h.twin.face !== null) return null;
        fan.push(h);
        if (fan.length > maxSteps) return null;
        h = ringNext(h);
    } while (h && h !== start);
    if (h !== start || fan.length < 3) return null;
    const normal = fanEdgePairNormal(mesh, v, fan);
    if (!normal) return null; // All collinear: no corner.
    if (isFanCoplanar(mesh, v, fan, normal)) return null;
    return fan;
}

/**
 * Before a new edge's two sides are handed to face
 * detection, choose the rotation sense of every FREE wire corner
 * (`freeWireCornerFan`) the closing walks pass through.
 *
 * **Why here.** `detectFace` does not search for a face; it follows
 * `.next`, i.e. the rotation at every vertex it passes. At a vertex
 * whose fan touches a face, that rotation is fixed by the face loops
 * (ADR-053). At a free corner nothing fixes it: the sort's sense is a
 * default, and a default that disagrees with the faces already built
 * (a floor drawn one way round) walks the loop into the wrong sector,
 * so a face that should close does not, or a skew loop closes in its
 * place. The information that decides the sense only exists now, at
 * closure, so mesh is where it is read (ADR-053's "fan order derives
 * from face loops", applied to the first loop through the corner).
 *
 * **What it does.** For each side, enumerate every walk `.next` could
 * take if each free corner on the way kept or reversed its sense
 * (`enumerateClosureWalks`; every other vertex is followed as-is).
 * Each walk ends closed-and-planar, closed-but-skew, or open. Then
 * pick the best PAIR of walks, one per side, that agree on every
 * corner they share, preferring in order:
 *
 *  1. more sides closing a planar loop — those are the faces;
 *  2. fewer sides closing a skew loop THROUGH a free corner — a free
 *     corner's sense is arbitrary, so it must not be what mints a
 *     non-planar face (a skew loop that passes no free corner has a
 *     single walk and is unaffected: ADR-003's folded n-gons and
 *     twisted quads drawn on purpose keep minting);
 *  3. fewer corners left off their GEOMETRIC default sense
 *     (`fanSenseIsDefault`: counter-clockwise seen from outside the
 *     corner's tangent cone), so ties are settled by geometry alone,
 *     never by the sense an earlier sort or closure happened to leave;
 *  4. shorter planar loops.
 *
 * The winning reversals are applied and face detection proceeds
 * exactly as before. When no walk closes, criterion 3 still decides,
 * so a corner the walks visited is left at its geometric default:
 * between closures a free corner's sense is a function of geometry.
 * If the enumeration runs out of budget nothing is changed.
 *
 * @internal
 */
export function orientFreeWireCornersForClosure(mesh: HalfEdgeMesh, h1: HalfEdge, h2: HalfEdge): void {
    const freeFans = new Map<Vertex, HalfEdge[] | null>();
    const isFree = (v: Vertex): boolean => {
        if (!freeFans.has(v)) freeFans.set(v, freeWireCornerFan(mesh, v));
        return freeFans.get(v) !== null;
    };
    const defaults = new Map<Vertex, boolean>();
    const isDefault = (v: Vertex): boolean => {
        if (!defaults.has(v)) defaults.set(v, fanSenseIsDefault(mesh, v, freeFans.get(v)!));
        return defaults.get(v)!;
    };
    // Cheap gate: neither side's walk meets a free corner ⇒ no-op.
    if (!walkMeetsFreeCorner(mesh, h1, isFree) && !walkMeetsFreeCorner(mesh, h2, isFree)) return;

    const w1 = enumerateClosureWalks(mesh, h1, isFree);
    const w2 = enumerateClosureWalks(mesh, h2, isFree);
    if (!w1 || !w2) return; // Budget exhausted: leave the defaults.

    const compatible = (a: ClosureWalk, b: ClosureWalk): boolean => {
        for (const [v, flip] of a.flips) {
            const other = b.flips.get(v);
            if (other !== undefined && other !== flip) return false;
        }
        return true;
    };
    const score = (a: ClosureWalk, b: ClosureWalk): number[] => {
        let planar = 0;
        let skewThroughFree = 0;
        let len = 0;
        const offDefault = new Set<Vertex>();
        for (const w of [a, b]) {
            if (w.kind === 'planar') { planar++; len += w.length; }
            if (w.kind === 'skew' && w.flips.size > 0) skewThroughFree++;
            for (const [v, flip] of w.flips) if (flip === isDefault(v)) offDefault.add(v);
        }
        return [-planar, skewThroughFree, offDefault.size, len];
    };
    const better = (x: number[], y: number[]): boolean => {
        for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i];
        return false;
    };

    let best: [ClosureWalk, ClosureWalk] | null = null;
    let bestScore: number[] | null = null;
    for (const a of w1) {
        for (const b of w2) {
            if (!compatible(a, b)) continue;
            const s = score(a, b);
            if (!bestScore || better(s, bestScore)) { best = [a, b]; bestScore = s; }
        }
    }
    if (!best) return;

    const reverse = new Set<Vertex>();
    for (const w of best) for (const [v, f] of w.flips) if (f) reverse.add(v);
    for (const v of reverse) reverseFanRotation(mesh, freeFans.get(v)!);
}

/**
 * Is the free corner's current rotation its geometric
 * default: clockwise about `outwardConeAxis` in `.twin.next` walk
 * order (which is what the legacy sort leaves when it sorts
 * counter-clockwise about that axis)? A fan with no cone axis has no
 * geometric default, so its current sense counts as one.
 *
 * @internal
 */
export function fanSenseIsDefault(mesh: HalfEdgeMesh, v: Vertex, fan: HalfEdge[]): boolean {
    const axis = outwardConeAxis(mesh, v, fan);
    if (!axis) return true;
    const dirs = fan.map((e) => outgoingEdgeDirection(mesh, v, e).normalize());
    let turn = 0;
    for (let k = 0; k < dirs.length; k++) {
        turn += new Vector3().crossVectors(dirs[k], dirs[(k + 1) % dirs.length]).dot(axis);
    }
    return turn < 0;
}

/**
 * Does the plain `.next` walk from `start` pass a free wire corner?
 *
 * @internal
 */
export function walkMeetsFreeCorner(mesh: HalfEdgeMesh, start: HalfEdge, isFree: (v: Vertex) => boolean): boolean {
    let curr: HalfEdge | null = start;
    for (let i = 0, n = mesh.loopWalkBound(); i < n && curr; i++) {
        // A free corner has no face on either side of any edge, so a
        // face-bound arrival rules the vertex out without a fan walk.
        if (curr.face === null && curr.twin && curr.twin.face === null && isFree(curr.vertex)) return true;
        // ADR-109 phase 4 — the step face detection takes (the ring).
        curr = candidateLoopSuccessor(curr);
        if (curr === start) return false;
    }
    return false;
}

/**
 * Every walk `.next` could take from `start` if each
 * free wire corner it meets either kept its current sense or reversed
 * it (every other vertex is followed as-is). A walk ends when it
 * returns to `start` (closed: `planar` or `skew` by
 * `candidateLoopIsPlanar`, the same test `detectFacePair` ranks
 * sides with) or when it cannot close as a simple loop (`open`: a
 * dead end, a U-turn, a revisited vertex, or the face-detection depth
 * cap). Each walk carries the senses it assumed. Returns `null` when
 * the branching exceeds its budget.
 *
 * @internal
 */
export function enumerateClosureWalks(mesh: HalfEdgeMesh, start: HalfEdge, isFree: (v: Vertex) => boolean): ClosureWalk[] | null {
    const out: ClosureWalk[] = [];
    const origin = start.twin?.vertex;
    if (!origin) return null;
    // A walk may be as long as any legal loop (`loopWalkBound`).
    // The branching budget stays what it was under the retired
    // 50-step depth cap (50 × 16): it bounds the enumeration's total
    // work, not a loop's length, and running out of it leaves the
    // default senses in place.
    const maxDepth = mesh.loopWalkBound();
    let budget = 800;
    const path: HalfEdge[] = [start];
    const seen = new Set<Vertex>([start.vertex]);
    const flips = new Map<Vertex, boolean>();
    const emit = (kind: ClosureWalk['kind']) => {
        out.push({ kind, length: path.length, flips: new Map(flips) });
    };

    const visit = (curr: HalfEdge): boolean => {
        if (--budget < 0) return false;
        const v = curr.vertex;
        const options: { next: HalfEdge | null; flip: boolean | undefined }[] = [];
        // ADR-109 phase 4 — steps read the stored ring, as face
        // detection does (`candidateLoopSuccessor`).
        if (isFree(v)) {
            options.push({ next: candidateLoopSuccessor(curr), flip: false });
            // Reversing the fan makes the arrival leave by the edge on
            // its OTHER side: the ring predecessor of its twin.
            options.push({ next: curr.twin ? ringPredecessor(curr.twin, mesh.loopWalkBound()) : null, flip: true });
        } else {
            options.push({ next: candidateLoopSuccessor(curr), flip: undefined });
        }
        for (const { next, flip } of options) {
            if (flip !== undefined) flips.set(v, flip);
            if (next === start) {
                emit(path.length >= 3 && candidateLoopIsPlanar(mesh, path) ? 'planar'
                    : path.length >= 3 ? 'skew' : 'open');
            } else if (!next || next === curr.twin || v === origin
                || seen.has(next.vertex) || path.length >= maxDepth) {
                emit('open');
            } else {
                path.push(next);
                seen.add(next.vertex);
                const ok = visit(next);
                seen.delete(next.vertex);
                path.pop();
                if (!ok) return false;
            }
            if (flip !== undefined) flips.delete(v);
        }
        return true;
    };
    return visit(start) ? out : null;
}

/**
 * Reverse the cyclic order of an all-wire fan (given in rotation
 * order, as `freeWireCornerFan` returns it) and relink it. Safe only
 * because no face passes through the vertex.
 *
 * @internal
 */
export function reverseFanRotation(_mesh: HalfEdgeMesh, fan: HalfEdge[]): void {
    // `fan[k + 1] === fan[k].twin.next` now; afterwards
    // `fan[k] === fan[k + 1].twin.next`.
    // ADR-109 phase 4 — the ring is written reversed and the
    // threading from it; a detached wire stays out of the threading.
    writeFanOrder(fan, new Set(fan.filter(isDetachedWire)));
}
