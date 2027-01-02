/**
 * What `loadMesh` checks in a document's stored geometry: the curves on its
 * half-edges, the surfaces of its faces, and the tables they share
 * (`carriers`, `curveGrids`).
 *
 * A load otherwise copies these numbers as written, and the work that
 * draws, measures or validates a curve grows with them, not with the
 * file: a sweep of many turns, a radius of infinity or a control point a
 * billion model-widths away in a document of a few kilobytes would take
 * minutes or all of memory, or overflow the call stack. So every stored
 * number must be a finite number in range, every list of numbers must
 * hold only numbers, no sweep may run past one full turn, and a NURBS
 * surface's knots must be clamped and as many as its controls need. Whether the
 * geometry is otherwise right (an arc's ends on its vertices, a sound
 * frame) is still `validate`'s to report.
 * @internal
 */

import * as libm from '../math/fdlibm';
import { STORED_NUMBER_FLOOR, STORED_WEIGHT_MIN } from '../math/tolerances/halfEdge';
import { say, sentences } from '../messages/say';
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';

const TWO_PI = 2 * Math.PI;

/**
 * The most a stored sweep may turn. A full turn written with rounding, or
 * a circle a hair over a turn whose vertices carry a tolerance, still
 * loads; two turns do not.
 */
const MAX_SWEEP = TWO_PI * 1.01;

/** The most a stored start angle may turn either way. */
const MAX_START = TWO_PI * 1024;

/**
 * How far a stored number may reach, in the model's own size (the
 * largest vertex coordinate or the box's diagonal, at least 1). An arc of
 * ten thousand model-sizes' radius bows from its chord by less than a
 * hundred-thousandth of the model: nothing a kernel or a reader writes
 * comes near it, and a control point past it makes a curve that drawing
 * and measuring cannot finish.
 */
const MAX_REACH = 1e4;

/**
 * The most any stored number or vertex coordinate may be, whatever the
 * model's size: a trillion, a far georeferenced point in millimeters
 * with room to spare.
 * @internal
 */
export const MAX_COORDINATE = 1e12;

/** The range of a rational weight: past it a curve's evaluation divides to nothing or overflows. */
const MIN_WEIGHT = STORED_WEIGHT_MIN, MAX_WEIGHT = 1 / STORED_WEIGHT_MIN;

/** Keys of knot vectors: parameters, not lengths, so not held to the model's size; they never decrease. */
const KNOT_KEYS = new Set(['knots', 'knotsU', 'knotsV']);

/** The smallest a stored number may be without being zero. */
const MIN_MAGNITUDE = STORED_NUMBER_FLOOR;

/** How deep a stored curve or surface may nest objects and lists. */
const MAX_NESTING = 32;

/** Where a stored value was found, for the refusal. */
type Place = { readonly kind: 'edge' | 'face'; readonly id: string } | { readonly kind: 'shared' };

/** What is wrong with a stored value. */
type Problem =
    | { readonly unusable: string }
    | { readonly turns: number }
    | { readonly missing: true }
    | { readonly nested: true };

/** A value as a refusal shows it: short, and never throwing. */
function shown(value: unknown): string {
    if (typeof value === 'number') return String(value);
    let text: string;
    try {
        text = JSON.stringify(value) ?? String(value);
    } catch {
        text = typeof value;
    }
    return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}

/** The problem with one stored number under `key`, or `null`. */
function numberProblem(n: number, key: string, reach: number): Problem | null {
    if (!Number.isFinite(n)) return { unusable: shown(n) };
    const size = Math.abs(n);
    if (key === 'sweepAngle' && size > MAX_SWEEP) return { turns: size / TWO_PI };
    if (key === 'startAngle' && size > MAX_START) return { unusable: shown(n) };
    if (key === 'weights') return n >= MIN_WEIGHT && n <= MAX_WEIGHT ? null : { unusable: shown(n) };
    if (size > (KNOT_KEYS.has(key) ? MAX_COORDINATE : reach) || (size !== 0 && size < MIN_MAGNITUDE)) return { unusable: shown(n) };
    return null;
}

/**
 * The first problem in `value` as stored, walked as plain data: a number
 * not finite or out of range, a sweep past {@link MAX_SWEEP}, a list that
 * holds numbers and anything else, points of more than one length side
 * by side, or nesting past {@link MAX_NESTING}.
 */
function walkStored(value: unknown, key: string, reach: number, depth: number): Problem | null {
    if (typeof value === 'number') return numberProblem(value, key, reach);
    if (!value || typeof value !== 'object') return null;
    if (depth >= MAX_NESTING) return { nested: true };
    if (Array.isArray(value)) {
        const numbers = value.filter((v) => typeof v === 'number').length;
        if (numbers > 0 && numbers < value.length) return { unusable: shown(value.find((v) => typeof v !== 'number')) };
        // A list of points: one length for all.
        const lengths = new Set<number>();
        for (const v of value) {
            if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'number')) lengths.add(v.length);
        }
        if (lengths.size > 1) return { missing: true };
        if (KNOT_KEYS.has(key) && numbers > 0) {
            for (let i = 1; i < value.length; i++) if (value[i] < value[i - 1]) return { unusable: shown(value[i]) };
        }
        for (const v of value) {
            const p = walkStored(v, key, reach, depth + 1);
            if (p) return p;
        }
        return null;
    }
    const conic = (value as Record<string, unknown>).type === 'arc' || (value as Record<string, unknown>).type === 'ellipse';
    for (const [k, v] of Object.entries(value)) {
        // A conic's center and axes may lie far out: a plane nearly along a cylinder's axis cuts an ellipse millions of model-sizes across. What it reaches is read below.
        const p = walkStored(v, k, conic ? MAX_COORDINATE : reach, depth + 1);
        if (p) return p;
    }
    return conic ? conicProblem(value as Record<string, unknown>, reach) : knotsProblem(value as Record<string, unknown>);
}

/** A stored `[x, y, z]`, or `null` when it is not three numbers. */
function xyz(v: unknown): [number, number, number] | null {
    return Array.isArray(v) && v.length === 3 && v.every((c) => typeof c === 'number') ? v as [number, number, number] : null;
}

/**
 * The problem with a stored arc or ellipse, its numbers known to be
 * finite, or `null`: the curve must start within `reach` of the origin
 * and be no longer than `reach` (its sweep times its widest radius), as
 * the numbers of any other curve must be; its center and axes may not.
 */
function conicProblem(curve: Record<string, unknown>, reach: number): Problem | null {
    const c = xyz(curve.center), start = typeof curve.startAngle === 'number' ? curve.startAngle : 0;
    const sweep = typeof curve.sweepAngle === 'number' ? Math.abs(curve.sweepAngle) : 0;
    let u: [number, number, number] | null, v: [number, number, number] | null;
    if (curve.type === 'ellipse') [u, v] = [xyz(curve.axisU), xyz(curve.axisV)];
    else {
        const r = typeof curve.radius === 'number' ? curve.radius : 0, ref = xyz(curve.refAxis), n = xyz(curve.normal);
        if (!ref || !n) return null;
        u = [ref[0] * r, ref[1] * r, ref[2] * r];
        v = [(n[1] * ref[2] - n[2] * ref[1]) * r, (n[2] * ref[0] - n[0] * ref[2]) * r, (n[0] * ref[1] - n[1] * ref[0]) * r];
    }
    if (!c || !u || !v) return null;
    const radius = Math.max(Math.hypot(...u), Math.hypot(...v));
    const at = c.map((ci, i) => ci + libm.cos(start) * u![i] + libm.sin(start) * v![i]);
    if (sweep * radius > reach) return { unusable: shown(radius) };
    const far = at.find((x) => Math.abs(x) > reach);
    return far === undefined ? null : { unusable: shown(far) };
}

/**
 * The problem with a stored NURBS surface's knots, or `null`: each knot
 * list must be clamped, its first and its last `degree + 1` knots equal,
 * over a span that is not empty, and hold `count + degree + 1` knots. The
 * kernel draws, measures and writes no other kind: one that is not would
 * throw in each of them. A bicubic surface writes no degree: it is 3.
 * Walked after the numbers themselves, which are known to be finite.
 */
function knotsProblem(surface: Record<string, unknown>): Problem | null {
    for (const [knotsKey, countKey, degreeKey] of [['knotsU', 'countU', 'degreeU'], ['knotsV', 'countV', 'degreeV']] as const) {
        const knots = surface[knotsKey], count = surface[countKey];
        if (!Array.isArray(knots) || typeof count !== 'number') continue;
        const degree = typeof surface[degreeKey] === 'number' ? surface[degreeKey] as number : 3;
        if (knots.length !== count + degree + 1) return { missing: true };
        const start = oddOneOut(knots.slice(0, degree + 1) as number[]), end = oddOneOut(knots.slice(-degree - 1) as number[]);
        if (start !== null) return { unusable: shown(start) };
        if (end !== null) return { unusable: shown(end) };
        if (knots[0] === knots[knots.length - 1]) return { unusable: shown(knots[0]) };
    }
    return null;
}

/** The knot of `run` unlike the rest (the first unlike the most common), or `null` when all are equal. */
function oddOneOut(run: readonly number[]): number | null {
    if (run.every((k) => k === run[0])) return null;
    const counts = new Map<number, number>();
    for (const k of run) counts.set(k, (counts.get(k) ?? 0) + 1);
    let common = run[0];
    for (const [k, n] of counts) if (n > counts.get(common)!) common = k;
    return run.find((k) => k !== common)!;
}

/** The model's size as {@link MAX_REACH} reads it, from the vertices as written. */
function modelSize(payload: Record<string, unknown>): number {
    let size = 1;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const v of payload.vertices as Array<Record<string, unknown>>) {
        const p = v?.position as Record<string, unknown> | unknown[] | undefined;
        const xyz = Array.isArray(p) ? p : [p?.x, p?.y, p?.z];
        for (let i = 0; i < 3; i++) {
            const c = xyz[i];
            if (typeof c !== 'number' || !Number.isFinite(c)) continue;
            size = Math.max(size, Math.abs(c));
            lo[i] = Math.min(lo[i], c);
            hi[i] = Math.max(hi[i], c);
        }
    }
    const span = Math.hypot(...lo.map((l, i) => (hi[i] > l ? hi[i] - l : 0)));
    return Math.max(size, span);
}

/** The refusal for a problem at `place`. */
function refusal(place: Place, p: Problem): string {
    const where = place.kind === 'shared' ? { place: 'shared', id: '' } : { place: place.kind, id: place.id };
    if ('turns' in p) return sentences(say('unreadable#many-turns', { ...where, turns: p.turns }));
    if ('missing' in p) return sentences(say('unreadable#geometry-missing', where));
    if ('nested' in p) return sentences(say('unreadable#geometry-nested', { ...where, levels: MAX_NESTING }));
    return sentences(say('unreadable#geometry-not-finite', { ...where, value: p.unusable }));
}

/**
 * The first problem in the stored geometry of `payload` as written, as a
 * sentence, or `null`. Checked before the records are read, so no reading
 * meets them.
 * @internal
 */
export function writtenGeometryProblem(payload: Record<string, unknown>): string | null {
    const reach = Math.min(MAX_COORDINATE, MAX_REACH * modelSize(payload));
    for (const h of payload.halfEdges as Array<Record<string, unknown>>) {
        const p = walkStored(h?.curve, 'curve', reach, 0);
        if (p) return refusal({ kind: 'edge', id: String(h.id) }, p);
    }
    for (const f of payload.faces as Array<Record<string, unknown>>) {
        const p = walkStored(f?.surface, 'surface', reach, 0);
        if (p) return refusal({ kind: 'face', id: String(f.id) }, p);
    }
    for (const key of ['carriers', 'curveGrids']) {
        const p = walkStored(payload[key], key, reach, 0);
        if (p) return refusal({ kind: 'shared' }, p);
    }
    return null;
}

/** Keys a loaded curve or surface holds one number under. */
const NUMBER_KEYS = new Set(['radius', 'startAngle', 'sweepAngle']);

/**
 * Whether `value` as loaded leaves a number out: a point with a
 * coordinate that is not a finite number, or a number field that is not
 * one. Walks plain objects, lists and points only, never a record such as
 * a half-edge or a face.
 */
function leavesOut(value: unknown, key: string, depth: number): boolean {
    if (NUMBER_KEYS.has(key) && (typeof value !== 'number' || !Number.isFinite(value))) return true;
    if (!value || typeof value !== 'object' || depth >= MAX_NESTING) return false;
    if (value instanceof Vector3) return !(Number.isFinite(value.x) && Number.isFinite(value.y) && Number.isFinite(value.z));
    if (Array.isArray(value)) return value.some((v) => v === undefined || leavesOut(v, key, depth + 1));
    if (Object.getPrototypeOf(value) !== Object.prototype) return false;
    for (const [k, v] of Object.entries(value)) {
        if (leavesOut(v, k, depth + 1)) return true;
    }
    return false;
}

/**
 * The first curve or surface, as loaded, that leaves a number out, as a
 * sentence, or `null`: a number the file left out reads as missing,
 * which no walk of what was written sees.
 * @internal
 */
export function loadedGeometryProblem(mesh: HalfEdgeMesh): string | null {
    for (const h of mesh.halfEdges.values()) {
        if (leavesOut(h.curve, 'curve', 0)) return refusal({ kind: 'edge', id: h.id }, { missing: true });
    }
    for (const f of mesh.faces.values()) {
        if (leavesOut(f.surface, 'surface', 0)) return refusal({ kind: 'face', id: f.id }, { missing: true });
    }
    return null;
}
