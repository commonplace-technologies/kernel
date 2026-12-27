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
import type { Face, HalfEdge } from './HalfEdgeMesh';

const place = (p: Vector3): string => `${p.x},${p.y},${p.z}`;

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

/** An edge's two ends, whichever way it runs. */
const endsKey = (h: HalfEdge): string => [place(h.vertex.position), place(h.twin!.vertex.position)].sort().join(' ');

/** The same surface, by value: two planes round one outline are one plane. */
function sameSurface(a: Face, b: Face): boolean {
    if (a.surface.kind !== b.surface.kind) return false;
    if (a.surface.kind === 'planar') return true;
    return a.surface.kind === 'trimmed-patch' && JSON.stringify(a.surface) === JSON.stringify(b.surface);
}

/** Does every edge of loop `a` run along an edge of loop `b` with the same ends, within `tol` at its middle, and `b` have no other? */
function sameLoop(a: readonly HalfEdge[], b: readonly HalfEdge[], tol: number): boolean {
    if (a.length !== b.length) return false;
    const left = new Map<string, HalfEdge[]>();
    for (const h of b) left.set(endsKey(h), [...left.get(endsKey(h)) ?? [], h]);
    const middle = (h: HalfEdge): Vector3 => sampleHalfEdgeAtParameters(h, [0.5])[0];
    return a.every((h) => {
        const of = left.get(endsKey(h)), m = middle(h);
        const k = of?.findIndex((g) => middle(g).distanceTo(m) <= tol) ?? -1;
        if (k < 0) return false;
        of!.splice(k, 1);
        return true;
    });
}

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
    const cornersKey = (es: readonly HalfEdge[]): string => es.map((h) => place(h.vertex.position)).sort().join(' ');
    const loopsB = facesB.map((f) => edgesOf(f.outerLoop));
    const byCorners = new Map<string, number[]>();
    loopsB.forEach((es, j) => { if (es) { const k = cornersKey(es); byCorners.set(k, [...byCorners.get(k) ?? [], j]); } });
    // By a face's index: the holes its twin has and it has not, which a face of the twin's operand can reach it through.
    const throughA = new Map<number, Box3[]>(), throughB = new Map<number, Box3[]>(), twinOf = new Map<number, number>();
    facesA.forEach((fa, i) => {
        const es = edgesOf(fa.outerLoop);
        for (const j of es ? byCorners.get(cornersKey(es)) ?? [] : []) {
            const fb = facesB[j];
            if (!sameSurface(fa, fb) || !sameLoop(es!, loopsB[j]!, tol)) continue;
            const onlyA = ownHoles(fa, fb, tol), onlyB = ownHoles(fb, fa, tol);
            if (!onlyA || !onlyB) continue;
            throughA.set(i, onlyB);
            throughB.set(j, onlyA);
            twinOf.set(i, j);
        }
    });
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
