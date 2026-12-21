/**
 * ADR-110 — the eager seam of the radial ring (`RadialRing.ts`).
 *
 * The default reader, {@link radialNextOf}, is a few lines and is read
 * wherever an edge is; it lives here, with the three readers phase 2 moved
 * every edge-level and fan-level question to:
 *
 * - {@link edgeOf} — the edge's canonical half-edge, for identity,
 *   counting and dedupe;
 * - {@link facesAroundEdge} — every face on the edge, in radial order;
 * - {@link collectVertexFans} — every fan at a vertex, joined through the
 *   radial rings of the fans' edges (ADR-110 D4).
 *
 * Validator rule 29 and the copy of a stored ring live in `RadialRing.ts`,
 * off the first-paint path: until ADR-110 phase 4 no edge stores a ring,
 * so neither is ever needed before something loads one (a document that
 * saved a ring starts the load as it is read). Under vitest a setup file
 * loads it for every test (`tests/test-setup/radialRing.ts`).
 *
 * On an edge that stores no ring each reader answers from the pair
 * (`h`, `h.twin`) without walking: that is the implicit one-use ring of
 * ADR-110 D2 (absent `radialNext` means `twin`), not a fallback, and it
 * keeps {@link edgeOf} O(1) on every one-use edge. Phase 2 checked those
 * answers against a walk of the implicit ring under vitest; phase 5
 * removed that cross-check, as plan 109 removed ADR-109's.
 *
 * @module
 */
import { kernelPart } from '../kernelPart';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import { collectVertexRing, VertexRingCorruption } from './VertexRingWalk';

/**
 * The next face-bearing half-edge around `h`'s edge, in radial order
 * (ADR-110 D2): the stored `h.radialNext` where the edge has more than
 * one use, else the implicit one-use ring: `h.twin` when it has a face,
 * `h` itself when it does not. `null` for a free half-edge
 * (`h.face === null`), which is in no ring.
 *
 * @internal
 */
export function radialNextOf(h: HalfEdge): HalfEdge | null {
    const stored = h.radialNext;
    if (stored) return stored;
    if (!h.face) return null;
    const t = h.twin;
    return t && t.face ? t : h;
}

/**
 * A walk around an edge found its stored radial ring corrupt (a member
 * with no successor, a ring that does not return to its start).
 *
 * @internal
 */
export class RadialRingCorruption extends Error {
    /** The accessor that walked the ring. */
    readonly site: string;
    /** The half-edge the walk started from. */
    readonly halfEdgeId: string;

    constructor(site: string, halfEdgeId: string, detail: string) {
        super(/* internal */ `${site}: the radial ring at half-edge ${halfEdgeId} is corrupt: ${detail}`);
        this.name = 'RadialRingCorruption';
        this.site = site;
        this.halfEdgeId = halfEdgeId;
    }
}

/**
 * Whether `e` is a walk's report of a corrupt ring: ADR-109's
 * `VertexRingCorruption` (a vertex ring) or {@link RadialRingCorruption}
 * (an edge's radial ring). For the tolerant callers of
 * {@link collectVertexFans} that must not throw.
 *
 * @internal
 */
export function isRingCorruption(e: unknown): boolean {
    return e instanceof VertexRingCorruption || e instanceof RadialRingCorruption;
}

/**
 * The bound {@link edgeOf} and {@link facesAroundEdge} walk a stored ring
 * with: they are called without the mesh, so without
 * `mesh.loopWalkBound()`. No edge has this many faces.
 */
const EDGE_WALK_BOUND = 1 << 16;

/**
 * The face-bearing half-edges around `h`'s edge, in radial order from
 * `h` (or from its twin, when `h` is free). Empty for a wire (no face on
 * either side). Throws {@link RadialRingCorruption} when a stored ring
 * does not close within `bound` steps (pass `mesh.loopWalkBound()`).
 * O(faces on the edge).
 *
 * @internal
 */
export function collectRadialRing(h: HalfEdge, bound: number, site: string): HalfEdge[] {
    const start = h.face ? h : h.twin && h.twin.face ? h.twin : null;
    if (!start) return [];
    const out: HalfEdge[] = [];
    let m: HalfEdge = start;
    let steps = 0;
    do {
        out.push(m);
        const n = radialNextOf(m);
        if (!n) throw new RadialRingCorruption(site, start.id, `half-edge ${m.id} has no successor`);
        m = n;
        if (++steps > bound) throw new RadialRingCorruption(site, start.id, `the ring does not close within ${bound} steps`);
    } while (m !== start);
    return out;
}

/** Whether `h`'s edge carries a stored radial ring (either half stores one). */
function storesRing(h: HalfEdge): boolean {
    return !!h.radialNext || !!h.twin?.radialNext;
}

/** The half of `h`'s pair with the smaller id: the one-use answer of {@link edgeOf}. */
function pairCanonical(h: HalfEdge): HalfEdge {
    const t = h.twin;
    return t && t.id < h.id ? t : h;
}

/** {@link edgeOf} read off the ring: the smallest id over every member and its twin. */
function canonicalFromRing(h: HalfEdge, bound: number): HalfEdge {
    let best: HalfEdge | null = null;
    for (const m of collectRadialRing(h, bound, 'edgeOf')) {
        if (!best || m.id < best.id) best = m;
        const t = m.twin;
        if (t && t.id < best.id) best = t;
    }
    return best ?? pairCanonical(h);
}

/**
 * The edge's canonical half-edge (ADR-110 phase 2): the same half-edge for
 * every half of every use of one edge, so it names the edge. Use it for
 * identity, counting and dedupe (`seen.add(edgeOf(h))`), never for a
 * direction: which half it is says nothing about the edge's orientation.
 *
 * It is the half-edge with the smallest id among the halves of every use
 * (ADR-110 calls it the first member of the ring). Ids are saved with the
 * document and sort by when they were drawn (`EntityId.ts`), so the
 * choice is stable for the edge's life: a use added later has larger ids
 * and leaves it as it was. It changes only when the half it names is
 * removed. On a one-use edge that is the
 * half of `h`'s pair with the smaller id; on a wire likewise. O(1) on a
 * one-use edge, O(faces on the edge) otherwise; throws
 * {@link RadialRingCorruption} on a stored ring that does not close.
 *
 * @internal
 */
export function edgeOf(h: HalfEdge): HalfEdge {
    return storesRing(h) ? canonicalFromRing(h, EDGE_WALK_BOUND) : pairCanonical(h);
}

/** {@link halfEdgesOfEdge}'s one-use answer: `h`, then `h.twin`. */
function pairHalves(h: HalfEdge): HalfEdge[] {
    return h.twin ? [h, h.twin] : [h];
}

/** {@link halfEdgesOfEdge} read off the ring: `h`'s pair, then each other use's pair. */
function halvesFromRing(h: HalfEdge, bound: number): HalfEdge[] {
    const out = pairHalves(h);
    for (const m of collectRadialRing(h, bound, 'halfEdgesOfEdge')) {
        if (out.includes(m)) continue;
        out.push(m);
        if (m.twin && !out.includes(m.twin)) out.push(m.twin);
    }
    return out;
}

/**
 * Every half-edge of `h`'s edge: both halves of every use, `h` and
 * `h.twin` first, then each other use's two halves in radial order. On a
 * one-use edge, `[h, h.twin]`. For the sites that act on every half of an
 * edge (the spatial index holds each half). O(faces on the edge); throws
 * {@link RadialRingCorruption} on a stored ring that does not close.
 *
 * @internal
 */
export function halfEdgesOfEdge(h: HalfEdge): HalfEdge[] {
    return storesRing(h) ? halvesFromRing(h, EDGE_WALK_BOUND) : pairHalves(h);
}

/** The faces of `members`, in order (a face on both halves of a slit appears twice). */
function facesOf(members: readonly HalfEdge[]): Face[] {
    const out: Face[] = [];
    for (const m of members) if (m.face) out.push(m.face);
    return out;
}

/**
 * Whether `x`, a half of `h`'s edge ({@link halfEdgesOfEdge}), runs the
 * way `h` does: `h` itself, or a half of another use with the same two
 * ends in the same order. `h.twin` runs the other way, and so does every
 * half of another use of a self-loop (a circle rim), whose sense its ends
 * cannot give: ADR-110 phase 3 settles that one (plan 110 §0.2.2,
 * `selfLoopArcForward`). For the sites that publish a per-half sample
 * list to the other halves of an edge, reversed for a half that runs the
 * other way.
 *
 * @internal
 */
export function runsSameWay(x: HalfEdge, h: HalfEdge): boolean {
    if (x === h) return true;
    if (x === h.twin) return false;
    const end = x.vertex;
    const start = x.twin?.vertex;
    return end === h.vertex && start === h.twin?.vertex && start !== end;
}

/**
 * Publish `list` (a per-half-edge sample list, in `h`'s walk order) to the
 * other halves of `h`'s edge (ADR-110 phase 2: of every use), reversed
 * for a half that runs the other way ({@link runsSameWay}). A half that
 * already has an entry keeps it unless `overwrite`. On a one-use edge
 * that is `map.set(h.twin.id, [...list].reverse())`. The converters key
 * their edge samples by half-edge id, so the face across reads the same
 * points.
 *
 * @internal
 */
export function publishToOtherHalves<T>(
    map: Map<string, T[]>,
    h: HalfEdge,
    list: readonly T[],
    overwrite: boolean,
): void {
    for (const x of halfEdgesOfEdge(h)) {
        if (x === h || (!overwrite && map.has(x.id))) continue;
        map.set(x.id, runsSameWay(x, h) ? [...list] : [...list].reverse());
    }
}

/** {@link facesAroundEdge}'s one-use answer: `h.face`, then `h.twin.face`. */
function pairFaces(h: HalfEdge): Face[] {
    const out: Face[] = [];
    if (h.face) out.push(h.face);
    const t = h.twin;
    if (t && t.face) out.push(t.face);
    return out;
}

/**
 * Every face on `h`'s edge, in radial order, starting at `h.face` (or at
 * the face of `h.twin` when `h` is free). A face met on two halves (a
 * slit, a face on both sides of an edge) appears twice; empty for a wire.
 * On a one-use edge this is `[h.face, h.twin.face]` with the missing ones
 * left out, which is what reading `h.twin.face` gave. O(faces on the
 * edge); throws {@link RadialRingCorruption} on a stored ring that does
 * not close.
 *
 * "The faces across from `h`" is this list less its first entry when `h`
 * has a face.
 *
 * @internal
 */
export function facesAroundEdge(h: HalfEdge): Face[] {
    return storesRing(h) ? facesOf(collectRadialRing(h, EDGE_WALK_BOUND, 'facesAroundEdge')) : pairFaces(h);
}

/**
 * Join `fans` (the fans of `v` found so far, the first from
 * `v.halfEdge`) through the radial rings of their members: a use of a
 * member's edge whose half leaving `v` is in no fan yet starts another.
 * Only edges that store a ring are walked: an implicit one-use ring never
 * leads to another fan.
 */
function joinFans(v: Vertex, fans: HalfEdge[][], bound: number, site: string): void {
    let inFan: Set<HalfEdge> | null = null;
    for (let i = 0; i < fans.length; i++) {
        for (const h of fans[i]) {
            if (!storesRing(h)) continue;
            // A stored ring is walked through its pointers, so a member
            // that has just lost its face (mid-deletion) still leads on.
            for (const m of storedRingMembers(h, bound, site)) {
                for (const c of [m, m.twin]) {
                    if (!c || c === h || c.twin?.vertex !== v) continue;
                    if (!inFan) {
                        inFan = new Set<HalfEdge>();
                        for (const fan of fans) for (const x of fan) inFan.add(x);
                    }
                    if (inFan.has(c)) continue;
                    const fan = collectVertexRing(v, bound, site, c);
                    for (const x of fan) inFan.add(x);
                    fans.push(fan);
                }
            }
        }
    }
}

/**
 * The members of `h`'s stored ring, read through the raw `radialNext`
 * pointers from whichever of `h` / `h.twin` stores one (faces are not
 * read). Throws {@link RadialRingCorruption} when the ring does not close.
 */
function storedRingMembers(h: HalfEdge, bound: number, site: string): HalfEdge[] {
    const start = h.radialNext ? h : h.twin!;
    const out: HalfEdge[] = [];
    let m: HalfEdge = start;
    let steps = 0;
    do {
        out.push(m);
        const n = m.radialNext;
        if (!n) throw new RadialRingCorruption(site, start.id, `half-edge ${m.id} has no successor`);
        m = n;
        if (++steps > bound) throw new RadialRingCorruption(site, start.id, `the ring does not close within ${bound} steps`);
    } while (m !== start);
    return out;
}

/**
 * Every fan at `v` (ADR-110 D4): each a cycle of the vertex ring
 * (`rotationNext`, ADR-109), the first from `v.halfEdge`, the others
 * reached through the radial rings of the edges they share with a fan
 * already found, in the order they are met. Empty when `v` has no edge.
 * A vertex with one use on every edge has one fan, the ring
 * `collectVertexRing(v)` reads.
 *
 * Throws ADR-109's `VertexRingCorruption` when a fan's ring does not
 * close within `bound` steps (pass `mesh.loopWalkBound()`), and
 * {@link RadialRingCorruption} when a stored radial ring does not.
 * Fans that meet only at `v`, with no shared edge, are not joined
 * (ADR-110 D4; ADR-034 property 4). O(deg v) when no edge at `v` stores
 * a ring.
 *
 * @internal
 */
export function collectVertexFans(v: Vertex, bound: number, site: string): HalfEdge[][] {
    const first = collectVertexRing(v, bound, site);
    if (first.length === 0) return [];
    const fans: HalfEdge[][] = [first];
    joinFans(v, fans, bound, site);
    return fans;
}

/**
 * Whether any half-edge of `mesh` stores a radial ring. One pass over the
 * half-edges; `false` on every mesh until ADR-110 phase 4.
 *
 * @internal
 */
export function meshStoresRadialRing(mesh: HalfEdgeMesh): boolean {
    for (const h of mesh.halfEdges.values()) if (h.radialNext) return true;
    return false;
}

/**
 * What `RadialRing.ts` registers: rule 29, the copier, and (ADR-110 phase
 * 3) the operations on an edge with more than one use (`RadialEdgeOps.ts`).
 * @internal
 */
export interface RadialRingImpl {
    checkRadialRings(mesh: HalfEdgeMesh): string[];
    copyRadialRings(copyOf: ReadonlyMap<HalfEdge, HalfEdge>, bound: number): void;
}

/**
 * ADR-110 phase 3 — the operations on an edge with more than one use
 * (`RadialEdgeOps.ts`): a lazy module of its own, loaded with the radial
 * ring's checker ({@link loadRadialRing}). It imports the kernel (the
 * tessellator, the rail surfaces), so it is kept out of the checker's
 * import graph, which a vitest setup file loads before a test can mock a
 * kernel module.
 * @internal
 */
export type RadialEdgeOpsImpl = typeof import('./RadialEdgeOps').RADIAL_EDGE_OPS;

let registeredOps: RadialEdgeOpsImpl | null = null;

/**
 * Called by `RadialEdgeOps.ts` when it evaluates.
 * @internal
 */
export function registerRadialEdgeOps(ops: RadialEdgeOpsImpl | null): void {
    registeredOps = ops;
}

/**
 * The registered operations, or `null` (and the load started).
 * @internal
 */
export function radialEdgeOpsOrNull(): RadialEdgeOpsImpl | null {
    if (!registeredOps) void loadRadialRing().catch(() => undefined);
    return registeredOps;
}

/**
 * ADR-110 D6 — give `h`'s edge a new curve: every half of every use takes
 * the one object, as the two halves of a use always have. On a one-use
 * edge that is `h.curve = h.twin.curve = curve`.
 * @internal
 */
export function setEdgeCurve(h: HalfEdge, curve: EdgeCurve): void {
    if (!storesRing(h)) {
        h.curve = curve;
        if (h.twin) h.twin.curve = curve;
        return;
    }
    for (const x of halfEdgesOfEdge(h)) x.curve = curve;
}

/**
 * ADR-110 phase 3 — whether any edge of `face`'s loops (outer and inner)
 * carries another face (stores a radial ring): the guard of an operation
 * that reads the face across each edge as THE neighbor and has not
 * learned more than one use yet. O(loop length).
 * @internal
 */
export function faceHasSharedEdge(face: Face): boolean {
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        let h = root;
        let steps = 0;
        while (h) {
            if (storesRing(h)) return true;
            h = h.next;
            if (h === root || ++steps > EDGE_WALK_BOUND) break;
        }
    }
    return false;
}

/**
 * ADR-110 phase 3 — {@link faceHasSharedEdge}, or a corner of `face` where
 * another fan meets (a fin on another edge at that corner): the guard of
 * an operation that also re-seats or splits the face's corners. O(loop
 * length × degree).
 * @internal
 */
export function faceMeetsAnotherUse(face: Face, bound: number): boolean {
    if (faceHasSharedEdge(face)) return true;
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        let h = root;
        let steps = 0;
        while (h) {
            try {
                if (collectVertexFans(h.vertex, bound, 'faceMeetsAnotherUse').length > 1) return true;
            } catch {
                return true;
            }
            h = h.next;
            if (h === root || ++steps > EDGE_WALK_BOUND) break;
        }
    }
    return false;
}

/**
 * Whether `h`'s edge stores a radial ring (more than one use). O(1).
 * @internal
 */
export function edgeStoresRadialRing(h: HalfEdge): boolean {
    return storesRing(h);
}

/**
 * The stored ring of `h`'s edge as it stands, read through the raw
 * `radialNext` pointers (a member that has lost its face, or has been
 * deleted, still leads on), and the edge's ends: what an operation
 * captures before it changes the edge, for `settleRadialRings` to put
 * right afterwards. `null` when the edge stores no ring.
 * @internal
 */
export function captureStoredRing(h: HalfEdge): { members: HalfEdge[]; ends: Vertex[] } | null {
    const start = h.radialNext ? h : h.twin?.radialNext ? h.twin : null;
    if (!start) return null;
    const members: HalfEdge[] = [];
    let m: HalfEdge | null = start;
    let k = 0;
    while (m && k++ <= EDGE_WALK_BOUND) {
        members.push(m);
        m = m.radialNext;
        if (m === start) break;
    }
    const ends = [h.vertex];
    if (h.twin && h.twin.vertex !== h.vertex) ends.push(h.twin.vertex);
    return { members, ends };
}

/**
 * The registered implementation, or throw: for an operation on an edge
 * that stores a radial ring, which only the lazy module can have made (a
 * document that saved one starts the load as it is read).
 * @internal
 */
export function requireRadialEdgeOps(site: string): RadialEdgeOpsImpl {
    const ops = radialEdgeOpsOrNull();
    if (!ops) throw new Error(`${site}: an edge with more than one use, and the radial ring module is still loading (await loadRadialRing())`);
    return ops;
}

let registered: RadialRingImpl | null = null;

/**
 * Called by `RadialRing.ts` when its module evaluates (`null` unregisters,
 * for a test of the not-yet-loaded path).
 * @internal
 */
export function registerRadialRingImpl(impl: RadialRingImpl | null): void {
    registered = impl;
}


/**
 * Load (once) the radial ring's checker and copier.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadRadialRing(): Promise<void> {
    return radialRingPart();
}

const radialRingPart = kernelPart('radial-ring', async () => {
    const [mod, ops] = await Promise.all([import('./RadialRing'), import('./RadialEdgeOps')]);
    registerRadialRingImpl(mod.RADIAL_RING_IMPL);
    registerRadialEdgeOps(ops.RADIAL_EDGE_OPS);
});

/**
 * The registered implementation, or `null` (and the load started).
 * @internal
 */
export function radialRingImplOrNull(): RadialRingImpl | null {
    if (!registered) void loadRadialRing().catch(() => undefined);
    return registered;
}
