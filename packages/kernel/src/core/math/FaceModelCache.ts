/**
 * ADR-108 K2 — the face model, read once per face.
 *
 * `intersectCurveFace` reads a face into a {@link FaceModel} (its surface
 * evaluator, its `(u, v)` trim region, bounds, a quadric or a plane when it
 * has one) before it looks at the curve. None of that depends on the
 * curve, and a pick runs it for every candidate face on every mousemove.
 * {@link cachedFaceModel} keeps the model per face and hands it back while
 * the face still reads the same.
 *
 * ## The key: what the face reads, by value
 *
 * The key is a content fingerprint: the list of every value the model
 * reads, in reading order, compared entry by entry (`Object.is`) with the
 * list the cached model was built from. It is not a hash, so two different
 * faces cannot collide; and it is not an id or a version counter, so no
 * mutation site has to remember to bump anything. A vertex moved in place
 * (`CarryTransform`), an arc re-fitted in place, a rail swapped, a hole
 * added, a face restored by undo into the same object: each changes a
 * value on the list, and the next read rebuilds.
 *
 * What goes on the list, per face (`writeFace`):
 *
 *  - the surface descriptor: plain-data kinds (`trimmed-rail`'s rails by
 *    value, `host-patch` host id and offset, the grid kinds' control nets,
 *    knots, weights, a NURBS face's `cachedPatches`) by deep value; a rail
 *    face's two rail half-edges as edges (below);
 *  - every loop, outer then inner, walked as `faceModel` walks it: each
 *    half-edge as an edge;
 *  - a `host-patch`'s host as the reader resolves it (`faces.get(id)`, the
 *    trims' host cache), with that host's surface;
 *  - which lazy evaluators are loaded (developed arcs, trimmed-rail views,
 *    surface intersections): a decal loop is unreadable before the chunk
 *    loads and readable after, so the model differs.
 *
 * An edge (`writeEdge`) is: the half-edge object, its id and its twin's;
 * the origin and destination vertex ids and positions (`x`, `y`, `z`); its
 * twin / self-loop shape; its curve by deep value; for a self-loop arc,
 * the walking sense the sampler will use (`selfLoopArcForward`, read off
 * the faces around it); and for a `surface-trim`, the host the trim
 * resolves to (the host cache) with that host's surface, and for a
 * self-loop trim the side rule's answer (`selfLoopTrimForward`, which
 * reads face labels the rest of the list does not). Object references are on the list because the model's loop
 * readers keep the half-edges they were built from and evaluate them
 * later: equal content held in different objects is a miss.
 *
 * Anything the writer does not know how to read by value (a function, a
 * typed array, a host chain deeper than {@link MAX_HOST_DEPTH}, more than
 * {@link MAX_KEY_VALUES} values) makes the face uncacheable: it is read
 * fresh, as before this cache.
 *
 * ## Cost and memory
 *
 * The key reads numbers off objects directly and calls no `Vector3`
 * method, so the pick-cost instrument (which counts `Vector3` calls) does
 * not see it; {@link FACE_MODEL_CACHE_STATS}`.keyValues` counts its
 * length instead (a cylinder wall's key is about 70 values, a NURBS
 * face's a few hundred). One entry per face, in a `WeakMap` on the face
 * object: it goes when the face goes.
 *
 * Every entry is registered with the derived caches' byte budget
 * (`CacheBudget`, ADR-122 D3) at an estimate of its size, grown as its
 * subdivision tree and loop pieces fill in; past the cap the least
 * recently read faces lose their models, and their next read builds them
 * again. A flat face's entry is about 4 KB; a NURBS face's, read a few
 * times, over 200 KB (its subdivision tree).
 *
 * ## The subdivision tree
 *
 * A cached model's surface also keeps its subdivision tree: `nodes()`
 * returns the same root nodes, and each node's `split()` its children, to
 * depth {@link NODE_MEMO_DEPTH}. A node's box is a function of its
 * parameter rectangle only, so the tree is the one the solve would build;
 * the generic solve walks it at up to five resolutions per pick, and the
 * boxes (sampled evaluations on a tangent-developable face) were most of
 * that face's cost. Below the memo depth nodes are built fresh, so the
 * tree is bounded (at most `roots · 2^NODE_MEMO_DEPTH` nodes per face).
 *
 * @see ADR-108
 * @internal
 */
import type { Face } from '../half-edge/HalfEdgeMesh';
import { KeyWriter, writeFaceModel } from './FaceContentKey';
import type { FaceModel, IntersectCurveFaceOptions } from './CurveSurfaceIntersection';
import type { SurfaceEval, SurfNode } from './CurveSurfaceSolve';
import { keepPieceTransitions, type Loop2, type Piece2, type Region } from './FaceTrimRegion';
import { cacheBudget, type CacheOwner, type CacheTicket } from '../memory/CacheBudget';
import { heldFaceModel, holdFaceModel, inHoldingScope } from './FaceModelHold';
import { PointMemo } from './PointMemo';

/**
 * Depth to which a cached surface keeps its subdivision tree.
 * @internal
 */
export const NODE_MEMO_DEPTH = 10;

/**
 * Points a cached loop piece read by evaluation keeps, per piece. The
 * containment rows of a plane × ruled-face clip read a piece at well past
 * a thousand distinct parameters (ABC 00068270: 21 million reads past the
 * old cap of 1,024, each a point of an intersection curve solved afresh).
 * @internal
 */
const PIECE_MEMO_POINTS = 1 << 17;

/**
 * Estimated bytes of an entry per value of its key: the key, the model it
 * was built from, and what the model's region keeps as it is read.
 * Measured on a production-like build (bundled without kept function
 * names, which the `tsx` loader adds at about 245 B a closure), each
 * surface kind of `CurveSurfaceIntersection.testutil.ts` read by six rays:
 * 35 to 45 B a value, except a cylinder wall (15) and a flat box face (30);
 * so the estimate errs high.
 * @internal
 */
const ENTRY_BYTES_PER_KEY_VALUE = 40;

/**
 * Estimated bytes of one kept subdivision node, with the boxes it was
 * built from: about 2 KB on a NURBS face and a rational bicubic patch,
 * measured as above.
 * @internal
 */
const NODE_BYTES = 2100;

/**
 * Estimated bytes of one kept loop-piece point: three numbers and a flag
 * a slot in a {@link PointMemo} at most half full, 50 B (a `Map` of
 * tuples had measured about 113 B on a trimmed-rail face).
 * @internal
 */
const POINT_BYTES = 50;

/**
 * Counters for the cost tests (count-based).
 * @internal
 */
export const FACE_MODEL_CACHE_STATS = {
    /** Models built (a miss, or an uncacheable face). */
    builds: 0,
    /** Models handed back from the cache. */
    hits: 0,
    /** Faces the key could not read by value. */
    uncacheable: 0,
    /** Values written to keys, summed. */
    keyValues: 0,
};

let enabled = true;

/**
 * Turn the cache off (`false`) or on. Tests compare the cached answer with
 * the fresh one; nothing in production calls this.
 * @internal
 */
export function setFaceModelCacheEnabled(on: boolean): void {
    enabled = on;
}

// ─── The key ─────────────────────────────────────────────────────────

/**
 * The key of `face` as `intersectCurveFace` reads it with `opts`, or
 * `null` when the face cannot be read by value.
 * @internal
 */
export function faceModelKey(face: Face, opts: IntersectCurveFaceOptions): unknown[] | null {
    const w = new KeyWriter();
    writeFaceModel(w, face, opts);
    FACE_MODEL_CACHE_STATS.keyValues += w.out.length;
    return w.ok ? w.out : null;
}

function sameKey(a: readonly unknown[], b: readonly unknown[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
}

// ─── The subdivision tree ────────────────────────────────────────────

/** Where a cached entry's lazily kept parts report their bytes. */
interface Grows {
    ticket: CacheTicket | null;
}

function grew(g: Grows | undefined, bytes: number): void {
    if (g?.ticket) cacheBudget.grow(g.ticket, bytes);
}

function memoNode(n: SurfNode, depth: number, g?: Grows): SurfNode {
    if (depth >= NODE_MEMO_DEPTH) return n;
    let kids: readonly SurfNode[] | null = null;
    return {
        u0: n.u0, u1: n.u1, v0: n.v0, v1: n.v1, box: n.box,
        split: () => {
            if (!kids) {
                kids = Object.freeze(n.split().map((k) => memoNode(k, depth + 1, g)));
                grew(g, kids.length * NODE_BYTES);
            }
            return kids as SurfNode[];
        },
    };
}

/**
 * `surf`, keeping its subdivision tree to {@link NODE_MEMO_DEPTH}.
 * @internal
 */
export function memoizeSurfaceNodes(surf: SurfaceEval, g?: Grows): SurfaceEval {
    let roots: readonly SurfNode[] | null = null;
    return {
        ...surf,
        nodes: () => {
            if (!roots) {
                roots = Object.freeze(surf.nodes().map((n) => memoNode(n, 0, g)));
                grew(g, roots.length * NODE_BYTES);
            }
            return roots as SurfNode[];
        },
    };
}

// ─── Loop pieces read by evaluation ─────────────────────────────────

/**
 * A loop piece the reader cannot put in closed form (an arc or a Bézier
 * edge on a curved face, a trim on another host) is a function of its own
 * parameter `s`, each point an evaluation of the edge and a projection
 * onto the surface. The containment test samples it at the same `s`
 * (`i / n`, the bisection midpoints) for every query, so a cached face
 * keeps the points it has read: the function is deterministic in `s`, so
 * a kept point is the point the function would return. At most
 * {@link PIECE_MEMO_POINTS} per piece; past that, points are read fresh.
 */
function memoPiece(p: Piece2, g?: Grows): Piece2 {
    if (p.kind !== 'fn') return p;
    const at = p.at;
    const kept = new PointMemo(PIECE_MEMO_POINTS);
    const out: Piece2 = {
        kind: 'fn', a: p.a, b: p.b,
        at: (s) => {
            const hit = kept.get(s);
            if (hit) return hit;
            const q = at(s);
            if (kept.set(s, q[0], q[1])) grew(g, POINT_BYTES);
            return q;
        },
    };
    // Deterministic in `s`, so its transitions by query are too.
    keepPieceTransitions(out);
    return out;
}

function memoLoop(l: Loop2, g?: Grows): Loop2 {
    return l.kind === 'path' ? { kind: 'path', pieces: l.pieces.map((p) => memoPiece(p, g)) } : l;
}

function memoRegion(r: Region, g?: Grows): Region {
    return { ...r, outer: r.outer ? memoLoop(r.outer, g) : null, holes: r.holes.map((l) => memoLoop(l, g)) };
}

// ─── The cache ───────────────────────────────────────────────────────

interface Entry {
    key: unknown[];
    model: FaceModel | string;
    grows: Grows;
}

const CACHE = new WeakMap<Face, Entry>();

/** The budget drops an entry by forgetting it. */
const OWNER: CacheOwner = {
    evict: (face) => { CACHE.delete(face as Face); },
};

/**
 * Is `model` still the cache's model for `face` (not yet dropped by the
 * budget)? Read without writing the face's key: for a caller that holds
 * a keyed face's model while the face stands still (`ExactSolidClassify`'s
 * held shell), and reads it again only once the budget has dropped it.
 * @internal
 */
export function stillCachedFaceModel(face: Face, model: FaceModel): boolean {
    return CACHE.get(face)?.model === model;
}

/**
 * `face`'s model built apart from the cache, for a caller that keeps it
 * while the face stands still and reads only its surface and region: its
 * loop pieces keep their points, and no subdivision tree grows on it.
 * @internal
 */
export function regionFaceModel(
    face: Face, opts: IntersectCurveFaceOptions, build: (face: Face, opts: IntersectCurveFaceOptions) => FaceModel | string,
): FaceModel | string {
    FACE_MODEL_CACHE_STATS.builds++;
    const built = build(face, opts);
    return typeof built === 'string' ? built : { ...built, region: memoRegion(built.region) };
}

/**
 * `build(face, opts)`, or the model built for this face before when the
 * face still reads the same (see the module doc). A refusal (a string) is
 * cached like a model. The model is shared: callers read it, never write.
 *
 * `keepUncached`: a face too large to key (past `MAX_KEY_VALUES`: a flat
 * face bounded by `patch-intersection` edges, which carry their two
 * surfaces by value) is built afresh each call, but its loop pieces still
 * keep their points and transitions for as long as the caller holds the
 * model. For a caller that reads the model only while the face stands
 * still (one face × face solve): its containment queries are thousands,
 * each otherwise re-solving every piece's samples (ABC 00069438's carve,
 * 2026-11-17).
 *
 * `read.keyed` says whether the face was keyed (its model is the cache's,
 * which the budget may drop): a caller that holds models across many
 * reads holds only the unkeyed ones and reads a keyed face here each
 * time, so the budget still bounds the subdivision trees its reads grow.
 * @internal
 */
export function cachedFaceModel(
    face: Face,
    opts: IntersectCurveFaceOptions,
    build: (face: Face, opts: IntersectCurveFaceOptions) => FaceModel | string,
    keepUncached = false,
    read?: { keyed: boolean },
): FaceModel | string {
    if (!enabled) {
        FACE_MODEL_CACHE_STATS.builds++;
        return build(face, opts);
    }
    const held = heldFaceModel(face, opts.faces) as FaceModel | string | undefined;
    if (held !== undefined) {
        FACE_MODEL_CACHE_STATS.hits++;
        return held;
    }
    const key = faceModelKey(face, opts);
    if (read) read.keyed = key !== null;
    if (!key) {
        FACE_MODEL_CACHE_STATS.uncacheable++;
        FACE_MODEL_CACHE_STATS.builds++;
        const built = build(face, opts);
        // Held (`FaceModelHold.ts`) or kept by the caller, its loop pieces keep their points.
        const kept = (keepUncached || inHoldingScope()) && typeof built !== 'string' ? { ...built, region: memoRegion(built.region) } : built;
        holdFaceModel(face, opts.faces, kept);
        return kept;
    }
    const hit = CACHE.get(face);
    if (hit && sameKey(hit.key, key)) {
        FACE_MODEL_CACHE_STATS.hits++;
        if (hit.grows.ticket) cacheBudget.touch(hit.grows.ticket);
        holdFaceModel(face, opts.faces, hit.model);
        return hit.model;
    }
    if (hit?.grows.ticket) cacheBudget.drop(hit.grows.ticket);
    FACE_MODEL_CACHE_STATS.builds++;
    const built = build(face, opts);
    const grows: Grows = { ticket: null };
    const model = typeof built === 'string'
        ? built
        : { ...built, surf: built.surf ? memoizeSurfaceNodes(built.surf, grows) : null, region: memoRegion(built.region, grows) };
    CACHE.set(face, { key, model, grows });
    grows.ticket = cacheBudget.register(OWNER, face, key.length * ENTRY_BYTES_PER_KEY_VALUE);
    holdFaceModel(face, opts.faces, model);
    return model;
}
