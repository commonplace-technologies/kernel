/**
 * One evaluator per surface in a loaded mesh.
 *
 * A grid surface (a NURBS or Bézier patch, a tangent developable) is
 * carried by value: by its trimmed-patch face, and again by each
 * `patch-intersection` edge beside it, which carries both its surfaces.
 * A load makes a separate descriptor of each, and `gridSurfaceEval` keeps
 * one evaluator (the Bézier decomposition and the solvers' caches) per
 * descriptor, so a face's surface was decomposed once for the face and
 * once more for every edge that carries it. ABC 00067529 (278 NURBS faces,
 * 522 such edges) read 2,072 edge copies: ~200 MB of evaluators per
 * loaded copy of the part, and its corpus run, which holds a few copies at
 * once, ran out of heap (2026-11-16).
 *
 * {@link twinGridSurfaces} points each edge's copy at the first
 * descriptor of the same mesh that holds the same numbers (the face's,
 * when there is one), and `gridSurfaceEval` uses that descriptor's
 * evaluator while the two still read the same. The descriptors stay
 * separate objects, so an edit that moves one moves only that one, and
 * its next read builds its own evaluator. The pointer is per mesh;
 * `gridSurfaceEval` also shares one evaluator among descriptors of any
 * mesh that hold the same numbers bit for bit (a copy of the document),
 * and the caches kept per evaluator compare trims by value, so a copy's
 * reads find the original's answers instead of piling up beside them.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { isGridKind } from './GridCarrier';
import type { PatchIntersectionCurve, PatchIntersectionSurface } from './EdgeCurve';
import { setEdgeCurve } from './RadialRingCore';

const TWIN = new WeakMap<object, object>();

/**
 * The `patch-intersection` edge descriptors whose numbers are held in
 * arrays other edges' descriptors hold too ({@link twinGridSurfaces}).
 * A STEP edge on a NURBS surface reads as one kernel edge per Bézier
 * piece, each carrying both surfaces by value: ABC 0007 00074810 (three
 * threads of ~1,000 controls) read 4,856 copies, 4.9 M control points,
 * about 300 MB per loaded copy of the part, and its corpus case ran out of
 * an 8 GB heap (2026-11-29). The edges of one surface now hold one set
 * of arrays, and {@link ownGridParts}, which every mover reaches through
 * `gridControlPoints(g, true)`, gives a descriptor its own copy before
 * anything moves it. A face's own descriptor never shares: its surface
 * has writers that are not movers.
 */
const BORROWED = new WeakSet<object>();

/**
 * Give `g` arrays of its own if it shares them with other edges'
 * descriptors, so moving it moves only it. Every mover calls this, through
 * `gridControlPoints(g, true)`, before it writes a control point.
 * @internal
 */
export function ownGridParts(g: object): void {
    if (!BORROWED.delete(g)) return;
    const r = g as { surface?: NurbsLike; controls?: Vector3[]; weights?: number[] };
    if (r.surface) {
        const s = r.surface;
        r.surface = { ...s, controls: s.controls.map((p) => p.clone()), weights: [...s.weights], knotsU: [...s.knotsU], knotsV: [...s.knotsV] };
    } else if (r.controls && r.weights) {
        r.controls = r.controls.map((p) => p.clone());
        r.weights = [...r.weights];
    }
}

interface NurbsLike { degreeU: number; degreeV: number; uCount: number; vCount: number; controls: Vector3[]; weights: number[]; knotsU: number[]; knotsV: number[] }

/** Each shared set of arrays' JSON, by the array that holds its control points ({@link sharedGridJSON}). */
const JSON_OF = new WeakMap<object, { kind: string; json: unknown }>();

/**
 * `make()`'s JSON of `g`, made once for every descriptor that shares `g`'s
 * arrays ({@link twinGridSurfaces}): an edge's copy is written with the
 * same object as the other edges' copies of its surface. A mesh's JSON
 * held one copy of a surface per edge beside it, so ABC 0007 00074810's
 * pushes, each writing the part to JSON a few times (the undo snapshot,
 * the restore), ran past a 4 GB heap (2026-11-29). The arrays never
 * change while shared ({@link ownGridParts} replaces them before a mover
 * writes), so neither does their JSON; a reader of it must not change it.
 * @internal
 */
export function sharedGridJSON<T>(g: object, make: () => T): T {
    if (!BORROWED.has(g)) return make();
    const r = g as { kind: string; surface?: object; controls?: object };
    const key = r.surface ?? r.controls;
    if (!key) return make();
    const hit = JSON_OF.get(key);
    if (hit && hit.kind === r.kind) return hit.json as T;
    const json = make();
    JSON_OF.set(key, { kind: r.kind, json });
    return json;
}

/**
 * The descriptor `g` reads its evaluator from, when {@link twinGridSurfaces} gave it one.
 * @internal
 */
export function gridSurfaceTwin(g: object): object | undefined {
    return TWIN.get(g);
}

type Vec = { x: number; y: number; z: number };
interface GridLike {
    kind: string;
    controls?: readonly Vec[];
    weights?: readonly number[];
    surface?: { degreeU: number; degreeV: number; uCount: number; vCount: number; controls: readonly Vec[]; weights: readonly number[]; knotsU: readonly number[]; knotsV: readonly number[] };
    directrix?: { controls: readonly Vec[]; weights?: readonly number[]; knots?: readonly number[] };
    rulingRange?: readonly number[];
}


/** Every number `g` is made of, in order (`gridSurfaceEval`'s own list is the authority; this one only pairs copies). */
function numbersOf(g: GridLike): number[] {
    const out: number[] = [];
    const pts = (ps: readonly Vec[] | undefined) => { out.push(ps?.length ?? -1); for (const p of ps ?? []) out.push(p.x, p.y, p.z); };
    const nums = (xs: readonly number[] | undefined) => { out.push(xs?.length ?? -1); for (const x of xs ?? []) out.push(x); };
    if (g.surface) {
        const s = g.surface;
        out.push(s.degreeU, s.degreeV, s.uCount, s.vCount);
        pts(s.controls); nums(s.weights); nums(s.knotsU); nums(s.knotsV);
    } else if (g.directrix) {
        pts(g.directrix.controls); nums(g.directrix.weights); nums(g.directrix.knots); nums(g.rulingRange);
    } else {
        pts(g.controls); nums(g.weights);
    }
    return out;
}

const same = (a: readonly number[], b: readonly number[]): boolean => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
};

/**
 * Pair the grid surfaces of `mesh` that hold the same numbers: each
 * `patch-intersection` edge's surface takes the face's descriptor (or the
 * first edge's) as its twin. Run by the load, before the edges are indexed.
 * @internal
 */
export function twinGridSurfaces(mesh: HalfEdgeMesh): void {
    const buckets = new Map<string, Array<{ g: GridLike; n: number[] }>>();
    const take = (g: GridLike): void => {
        if (!isGridKind(g.kind) || TWIN.has(g)) return;
        const n = numbersOf(g);
        const key = `${g.kind}|${n.length}|${n[n.length - 1]}`;
        const list = buckets.get(key);
        const hit = list?.find((e) => same(e.n, n));
        if (hit) { if (hit.g !== g) TWIN.set(g, hit.g); return; }
        if (list) list.push({ g, n }); else buckets.set(key, [{ g, n }]);
    };
    let any = false;
    for (const he of mesh.halfEdges.values()) if (he.curve.type === 'patch-intersection') { any = true; break; }
    if (!any) return;
    for (const f of mesh.faces.values()) {
        const s = f.surface as unknown as GridLike & { patch?: GridLike };
        if (s.kind === 'trimmed-patch' && s.patch) take(s.patch);
        else take(s);
    }
    const seen = new Set<object>();
    // The first edge descriptor of each surface: the others hold its arrays.
    const lender = new Map<object, { g: GridLike; n?: number[] }>();
    for (const he of mesh.halfEdges.values()) {
        const c = he.curve;
        if (c.type !== 'patch-intersection' || seen.has(c)) continue;
        seen.add(c);
        // A curve record is never written in place (`EdgeCurveCopy.ts`):
        // an edge that borrows arrays gets a new record, which holds a new
        // descriptor of the same numbers.
        let surfaces: [PatchIntersectionSurface, PatchIntersectionSurface] | null = null;
        for (let k = 0; k < 2; k++) {
            const s = c.surfaces[k];
            if (!('grid' in s)) continue;
            const g = s.grid as unknown as GridLike;
            take(g);
            if (g.kind === 'tangent-developable' || !isGridKind(g.kind)) continue;
            const key = TWIN.get(g) ?? g;
            const l = lender.get(key);
            if (!l) { lender.set(key, { g }); continue; }
            const from = l.g;
            if (from === g || from.kind !== g.kind) continue;
            if (g.surface ? g.surface === from.surface : g.controls === from.controls) continue;
            // The twin is set once; either may have moved since.
            l.n ??= numbersOf(from);
            if (!same(l.n, numbersOf(g))) continue;
            const borrower: GridLike = g.surface
                ? { ...g, surface: from.surface }
                : { ...g, controls: from.controls, weights: from.weights };
            const twin = TWIN.get(g);
            if (twin !== undefined) TWIN.set(borrower, twin);
            surfaces ??= [c.surfaces[0], c.surfaces[1]];
            surfaces[k] = { grid: borrower as unknown as Extract<PatchIntersectionSurface, { grid: unknown }>['grid'] };
            BORROWED.add(from);
            BORROWED.add(borrower);
        }
        if (surfaces !== null) {
            const next: PatchIntersectionCurve = { ...c, surfaces };
            seen.add(next);
            setEdgeCurve(he, next);
        }
    }
}
