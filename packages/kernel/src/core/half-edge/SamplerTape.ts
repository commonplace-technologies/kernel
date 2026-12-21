/**
 * What one face's sampling read of a {@link RimSampler}, so a later build
 * of the sampler can say whether the face would come out the same.
 *
 * A face's samples depend on the face itself (its surface, its loops, its
 * edges' curves) and on what the whole-mesh sampler hands it: its rims'
 * polylines, its grid or rail frame, its strip rows, the points its rims
 * were split at. The first is a key; the second is a tape of every
 * sampler call the face's sampling made and its answer. After an edit the
 * sampler is built afresh, the tape replayed against it, and the face's
 * last drawing kept when every answer is the same: an edit re-samples the
 * faces it reaches, not the mesh.
 *
 * Answers are compared by value: numbers and strings as they are, points
 * by coordinates, arrays and maps entry by entry, other objects field by
 * field, functions by their code (a frame's evaluator closes over the
 * frame's own fields, compared beside it), the same object always equal. A surface is not changed in place
 * (the grid-rim memo in `RimSampler` reads it by identity too), so the
 * key holds it by identity.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import type { RimSampler } from './RimSampler';

/** One sampler read: the member, its arguments, its answer. */
type TapeEntry = readonly [member: string, args: readonly unknown[], answer: unknown];
/** @internal */
export type SamplerTape = TapeEntry[];

/** Members a face's sampling may read; any other is not taped (and a face reading one is never kept). */
const TAPED = new Set([
    'polylineOf', 'polylineOfRaw', 'countOf', 'rowsOf', 'sideChainOf', 'railFrameOf', 'gridFrameOf',
    'stripDensityOf', 'seamShiftOf', 'seamRingsOf', 'rimUVOf', 'trimFrameOf',
]);

/**
 * `sampler`, every call of a {@link TAPED} member and its answer written
 * to `tape`; `mintedUVByFace` read one face at a time, also taped. A read
 * of any other member but `rule` (the same for every build) marks the
 * tape unkeepable.
 * @internal
 */
export function tapedSampler(sampler: RimSampler, tape: SamplerTape): RimSampler {
    return new Proxy(sampler, {
        get(target, member, receiver) {
            if (typeof member !== 'string') return Reflect.get(target, member, receiver);
            if (member === 'rule') return target.rule;
            if (member === 'mintedUVByFace') {
                return {
                    get: (id: string) => {
                        const answer = target.mintedUVByFace.get(id);
                        tape.push(['mintedUVByFace', [id], answer]);
                        return answer;
                    },
                };
            }
            const value: unknown = Reflect.get(target, member, target);
            if (typeof value !== 'function') {
                tape.push(['?', [member], UNKEEPABLE]);
                return value;
            }
            if (!TAPED.has(member)) tape.push(['?', [member], UNKEEPABLE]);
            return (...args: unknown[]) => {
                const answer: unknown = (value as (...a: unknown[]) => unknown).apply(target, args);
                tape.push([member, args, answer]);
                return answer;
            };
        },
    });
}

const UNKEEPABLE = Symbol('unkeepable');

/** Whether `sampler` gives every answer on `tape` again. */
function replays(tape: SamplerTape, sampler: RimSampler): boolean {
    const s = sampler as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const [member, args, answer] of tape) {
        if (answer === UNKEEPABLE) return false;
        let now: unknown;
        try {
            now = member === 'mintedUVByFace' ? sampler.mintedUVByFace.get(args[0] as string) : s[member](...args);
        } catch {
            return false;
        }
        if (!same(now, answer, 0)) return false;
    }
    return true;
}

/** Deeper than this, two different objects are read as different. */
const MAX_DEPTH = 8;

function same(a: unknown, b: unknown, depth: number): boolean {
    if (a === b) return true;
    // A frame's evaluator (`RailFrame.at`) is a closure over the frame's
    // own fields, compared beside it: the same code is the same function.
    if (typeof a === 'function' && typeof b === 'function') return a.toString() === b.toString();
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
        return typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b);
    }
    if (depth > MAX_DEPTH) return false;
    if (a instanceof Vector3 || b instanceof Vector3) {
        return a instanceof Vector3 && b instanceof Vector3 && a.x === b.x && a.y === b.y && a.z === b.z;
    }
    if (Array.isArray(a) || Array.isArray(b) || ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
        const x = a as ArrayLike<unknown>, y = b as ArrayLike<unknown>;
        if (Array.isArray(a) !== Array.isArray(b) || x.length !== y.length) return false;
        for (let i = 0; i < x.length; i++) if (!same(x[i], y[i], depth + 1)) return false;
        return true;
    }
    if (a instanceof Map || b instanceof Map) {
        if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
        const ea = [...a], eb = [...b];
        for (let i = 0; i < ea.length; i++) {
            if (!same(ea[i][0], eb[i][0], depth + 1) || !same(ea[i][1], eb[i][1], depth + 1)) return false;
        }
        return true;
    }
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    const ra = a as Record<string, unknown>, rb = b as Record<string, unknown>;
    for (const k of ka) if (!same(ra[k], rb[k], depth + 1)) return false;
    return true;
}

const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;
function objectId(o: object): number {
    let id = objectIds.get(o);
    if (id === undefined) objectIds.set(o, (id = nextObjectId++));
    return id;
}

/**
 * What a face's sampling reads of the face itself: its surface (by
 * identity), each loop's half-edges and their curves (by identity), and
 * `extra` (the build's weld and band).
 * @internal
 */
export function faceSamplingKey(face: Face, loops: readonly (readonly HalfEdge[])[], extra: string): string {
    const parts: Array<string | number> = [extra, objectId(face.surface)];
    for (const loop of loops) {
        parts.push('|');
        for (const he of loop) parts.push(he.id, objectId(he.curve));
    }
    return parts.join(',');
}

let kept = new WeakMap<Face, { key: string; tape: SamplerTape; drawn: unknown }>();

/**
 * Forget every drawing kept (a lazy evaluator loaded since changes what
 * the core samples, with the same reads).
 * @internal
 */
export function forgetKeptDrawings(): void {
    kept = new WeakMap();
}

/**
 * Forget the drawing kept for `face` (drawn now without the sampler, from
 * reads its tape does not hold).
 * @internal
 */
export function forgetDrawing(face: Face): void {
    kept.delete(face);
}

/**
 * The drawing kept for `face` (`null` included: a face left out), or
 * `undefined` when its key or any read on its tape differs now.
 * @internal
 */
export function keptDrawing<T>(face: Face, key: string, sampler: RimSampler): T | null | undefined {
    const hit = kept.get(face);
    if (!hit || hit.key !== key || !replays(hit.tape, sampler)) return undefined;
    return hit.drawn as T | null;
}

/**
 * Keep `drawn` for `face` under `key`, with the reads that made it.
 * @internal
 */
export function keepDrawing<T>(face: Face, key: string, tape: SamplerTape, drawn: T | null): void {
    kept.set(face, { key, tape, drawn });
}
