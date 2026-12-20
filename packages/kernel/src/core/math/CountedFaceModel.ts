/**
 * A face model whose surface and rail evaluations are counted, for the
 * face–face intersection's `evaluations` statistic.
 *
 * One counting copy per face model, kept: `SurfaceProjection`'s caches
 * (the coarse grid and the extent) are keyed by the evaluator, so a copy
 * made afresh for every face pair would rebuild them for every pair the
 * face is in. The copy adds to the counter of the
 * intersection running, set by {@link withEvaluationCounter}.
 *
 * Single-threaded: the running counter is module state.
 * @internal
 */
import type { FaceModel } from './CurveSurfaceIntersection';
import type { SurfaceEval } from './CurveSurfaceSolve';
import { sharpenRegion } from './SharpenedRegion';

/** @internal */
export interface EvaluationCounter { n: number }

let running: EvaluationCounter = { n: 0 };
const COUNTED = new WeakMap<FaceModel, FaceModel>();

/**
 * Run `body` with `counter` taking the evaluations of every counted face
 * model; the outer counter is restored after, and gains nothing.
 * @internal
 */
export function withEvaluationCounter<T>(counter: EvaluationCounter, body: () => T): T {
    const outer = running;
    running = counter;
    try {
        return body();
    } finally {
        running = outer;
    }
}

/**
 * The face model with every surface and rail evaluation counted, and its
 * `uv` region sharpened.
 * @internal
 */
export function countedFaceModel(m: FaceModel): FaceModel {
    let out = COUNTED.get(m);
    if (out) return out;
    const s = m.surf;
    const surf: SurfaceEval | null = s
        ? {
            ...s,
            point: (u, v) => { running.n++; return s.point(u, v); },
            partials: (u, v) => { running.n++; return s.partials(u, v); },
            pointInto: s.pointInto && ((u, v, o) => { running.n++; return s.pointInto!(u, v, o); }),
            partialsInto: s.partialsInto && ((u, v, su, sv) => { running.n++; s.partialsInto!(u, v, su, sv); }),
        }
        : null;
    const r = m.rails;
    const rails = r ? { a: (u: number) => { running.n++; return r.a(u); }, b: (u: number) => { running.n++; return r.b(u); } } : null;
    out = { ...m, surf, rails, region: m.space === 'uv' ? sharpenRegion(m.region) : m.region };
    COUNTED.set(m, out);
    return out;
}
