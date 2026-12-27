/**
 * Twin faces: a face of one operand and a face of the other with one
 * outer outline, edge for edge, on one surface. A push's cutter is swept
 * from the pushed face, so its near cap is that face again.
 *
 * What a twin meets is already known. The faces round the pushed face meet
 * it along its own edges, by the solid being one, so they meet the cap
 * along the same edges, which the cap has too: nothing to cut. Solved
 * again, the answer hangs on where the face's plane is taken to be. An
 * imported face whose corners stand off flat within its edges' tolerance
 * met the faces beside it along false curves a few hundred nanometers from
 * its outline, which one solid was cut by and the other was not
 * (ABC 00068761: one corner of 32 stands 0.7 um off).
 *
 * A hole one twin has and the other has not is the exception: what goes
 * down the hole does cross the other twin, inside the hole. A face whose
 * box reaches no such hole is still answered.
 *
 * A twin speaks for the faces of its own shell only. An operand may be
 * several solids that share volume, and another one's face can run through
 * the twin with no edge there.
 * @internal
 */
import { Box3, type Vector3 } from '../math/linear';
import { sampleHalfEdgeAtParameters, sampleHalfEdgeUniform } from './EdgeTessellation';
import type { Box3 as FaceBox } from '../math/CurveSurfaceSolve';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';

/** The edges of one loop; `null` for one that does not close. */
function edgesOf(start: HalfEdge | null): HalfEdge[] | null {
    const out: HalfEdge[] = [];
    let h = start;
    do {
        if (!h?.twin) return null;
        out.push(h);
        h = h.next;
    } while (h !== start);
    return out;
}

/** Do two records hold the same numbers to `tol`, and otherwise the same? A sweep's cap is its face to the last bit only. */
function sameTo(a: unknown, b: unknown, tol: number): boolean {
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= tol;
    if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return a === b;
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => k in b && sameTo(a[k as never], b[k as never], tol));
}

/** The same surface, by value, whichever way it faces: two planes round one outline are one plane. */
function sameSurface(a: Face, b: Face, tol: number): boolean {
    if (a.surface.kind === 'planar') return b.surface.kind === 'planar';
    return a.surface.kind === 'trimmed-patch' && b.surface.kind === 'trimmed-patch' && sameTo(a.surface.patch, b.surface.patch, tol);
}

/** Each edge of loop `a` with the edge of loop `b` it runs along, their ends and middles within `tol`; `null` unless each has one of its own. */
function matchLoops(a: readonly HalfEdge[], b: readonly HalfEdge[], tol: number): Array<[HalfEdge, HalfEdge]> | null {
    const ends = (h: HalfEdge): [Vector3, Vector3] => [h.twin!.vertex.position, h.vertex.position];
    const middle = (h: HalfEdge): Vector3 => sampleHalfEdgeAtParameters(h, [0.5])[0];
    const near = (p: Vector3, q: Vector3): boolean => p.distanceTo(q) <= tol;
    // An edge no longer than the tolerance is a corner: the cutter does not raise a wall on it (`foldHairWalls`).
    const seen = (h: HalfEdge): boolean => { const [p, q] = ends(h); return !near(p, q) || !near(middle(h), q); };
    const left = b.filter(seen), pairs: Array<[HalfEdge, HalfEdge]> = [], own = a.filter(seen);
    if (own.length !== left.length || own.length === 0) return null;
    for (const h of own) {
        const [p, q] = ends(h);
        const k = left.findIndex((g) => {
            const [r, s] = ends(g);
            return ((near(p, r) && near(q, s)) || (near(p, s) && near(q, r))) && near(middle(h), middle(g));
        });
        if (k < 0) return null;
        pairs.push([h, left.splice(k, 1)[0]]);
    }
    return pairs;
}

const sameLoop = (a: readonly HalfEdge[], b: readonly HalfEdge[], tol: number): boolean => matchLoops(a, b, tol) !== null;

/** Points of each edge of a hole its box is read from. */
const HOLE_SAMPLES = 8;

/** The boxes of the holes of `f` that `g` does not have, a little wide; `null` where one cannot be read. */
function ownHoles(f: Face, g: Face, tol: number): Box3[] | null {
    const others = g.innerLoops.map(edgesOf);
    const out: Box3[] = [];
    for (const loop of f.innerLoops) {
        const es = edgesOf(loop);
        if (!es) return null;
        if (others.some((o) => o && sameLoop(es, o, tol))) continue;
        const box = new Box3().setFromPoints(es.flatMap((h) => sampleHalfEdgeUniform(h, HOLE_SAMPLES)));
        out.push(box.expandByScalar(tol + box.min.distanceTo(box.max) / HOLE_SAMPLES));
    }
    return out;
}

/** Each face's shell, by a face of it: what twins reach from it. */
function shellsOf(faces: readonly Face[]): Map<Face, Face> {
    const shell = new Map<Face, Face>();
    for (const seed of faces) {
        if (shell.has(seed)) continue;
        shell.set(seed, seed);
        const stack = [seed];
        for (let f = stack.pop(); f; f = stack.pop()) {
            for (const loop of [f.outerLoop, ...f.innerLoops]) {
                for (const h of edgesOf(loop) ?? []) {
                    const g = h.twin!.face;
                    if (g && !shell.has(g)) { shell.set(g, seed); stack.push(g); }
                }
            }
        }
    }
    return shell;
}

/** The twins among `facesA` and `facesB`, by index, each with its outer edges and the other's that run along them. */
function twinsOf(facesA: readonly Face[], facesB: readonly Face[], tol: number): Array<{ i: number; j: number; edges: Array<[HalfEdge, HalfEdge]> }> {
    const loopsB = facesB.map((f) => (f.surface.kind === 'planar' || f.surface.kind === 'trimmed-patch' ? edgesOf(f.outerLoop) : null));
    // Every corner of B's faces along x: the faces with a corner where a face of A has its first.
    const corners = loopsB.flatMap((es, j) => (es ?? []).map((h) => ({ p: h.vertex.position, j }))).sort((u, v) => u.p.x - v.p.x);
    const at = (p: Vector3): Set<number> => {
        let lo = 0, hi = corners.length;
        while (lo < hi) { const m = (lo + hi) >> 1; if (corners[m].p.x < p.x - tol) lo = m + 1; else hi = m; }
        const js = new Set<number>();
        for (; lo < corners.length && corners[lo].p.x <= p.x + tol; lo++) if (corners[lo].p.distanceTo(p) <= tol) js.add(corners[lo].j);
        return js;
    };
    const out: Array<{ i: number; j: number; edges: Array<[HalfEdge, HalfEdge]> }> = [];
    facesA.forEach((fa, i) => {
        const es = edgesOf(fa.outerLoop);
        for (const j of es ? at(es[0].vertex.position) : []) {
            if (es!.length !== loopsB[j]!.length || !sameSurface(fa, facesB[j], tol)) continue;
            const edges = matchLoops(es!, loopsB[j]!, tol);
            if (edges) out.push({ i, j, edges });
        }
    });
    return out;
}

/**
 * The outer edges of twins of `a` and `b`, each edge of `a` with the edge of `b` it runs along.
 * @internal
 */
export function twinEdges(a: HalfEdgeMesh, b: HalfEdgeMesh, tol: number): Array<[HalfEdge, HalfEdge]> {
    return twinsOf([...a.faces.values()], [...b.faces.values()], tol).flatMap((t) => t.edges);
}

/**
 * `near` (the faces of B each face of A is to be solved against, by index)
 * without the pairs a twin answers: each twin with the faces of the other
 * twin's shell that reach none of the holes only the other twin has, and two
 * twins with the same holes with each other. `boxes` holds every face's.
 * @internal
 */
export function withoutTwins(
    near: readonly (readonly number[])[], facesA: readonly Face[], facesB: readonly Face[], boxes: ReadonlyMap<Face, FaceBox>, tol: number,
): readonly (readonly number[])[] {
    // By a face's index: the holes its twin has and it has not, which a face of the twin's operand can reach it through.
    const throughA = new Map<number, Box3[]>(), throughB = new Map<number, Box3[]>(), twinOf = new Map<number, number>();
    for (const { i, j } of twinsOf(facesA, facesB, tol)) {
        const onlyA = ownHoles(facesA[i], facesB[j], tol), onlyB = ownHoles(facesB[j], facesA[i], tol);
        if (!onlyA || !onlyB) continue;
        throughA.set(i, onlyB);
        throughB.set(j, onlyA);
        twinOf.set(i, j);
    }
    if (twinOf.size === 0) return near;
    const apart = (h: Box3, { lo, hi }: FaceBox): boolean => [0, 1, 2].some((k) => h.max.getComponent(k) < lo[k] || h.min.getComponent(k) > hi[k]);
    const shellA = shellsOf(facesA), shellB = shellsOf(facesB);
    const clear = (holes: readonly Box3[], f: Face): boolean => holes.every((h) => apart(h, boxes.get(f)!));
    const answeredFor = new Map<number, number>([...twinOf].map(([i, j]) => [j, i]));
    return near.map((js, i) => js.filter((j) => {
        const twinB = twinOf.get(i), twinA = answeredFor.get(j);
        if (twinB === j) return throughA.get(i)!.length + throughB.get(j)!.length > 0;
        const byB = twinB !== undefined && shellB.get(facesB[twinB]) === shellB.get(facesB[j]) && clear(throughA.get(i)!, facesB[j]);
        const byA = twinA !== undefined && shellA.get(facesA[twinA]) === shellA.get(facesA[i]) && clear(throughB.get(j)!, facesA[i]);
        return !byB && !byA;
    }));
}
