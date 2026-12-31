/**
 * What `loadMesh` checks in a document's stored geometry: the curves on its
 * half-edges, the surfaces of its faces, and the tables they share
 * (`carriers`, `curveGrids`). Each number in them is finite and present,
 * and no stored sweep runs past one full turn.
 *
 * A load otherwise copies these numbers as written, and the work that
 * draws, measures or validates a curve grows with them, not with the
 * file: a sweep of many turns or a radius of infinity in a document of a
 * few kilobytes would take minutes or all of memory. Whether the geometry
 * is otherwise right (an arc's ends on its vertices, a sound frame) is
 * still `validate`'s to report.
 * @internal
 */

import { say, sentences } from '../messages/say';
import type { HalfEdgeMesh } from './HalfEdgeMesh';

const TWO_PI = 2 * Math.PI;

/**
 * The most a stored sweep may turn. A full turn written with rounding, or
 * a circle a hair over a turn whose vertices carry a tolerance, still
 * loads; two turns do not.
 */
const MAX_SWEEP = TWO_PI * 1.01;

/** Keys a stored sweep is written under. */
const SWEEP_KEYS = new Set(['sweepAngle']);

/** Where a stored value was found, for the refusal. */
type Place = { readonly kind: 'edge' | 'face'; readonly id: string } | { readonly kind: 'shared' };

/**
 * The first problem in `value` as stored, walked as plain data: a number
 * that is not finite (an overflow such as `1e999` reads as Infinity; a
 * NaN a writer let through), or a sweep past {@link MAX_SWEEP}.
 */
function walkStored(value: unknown, key: string, seen: Set<object>): { readonly value: string } | { readonly turns: number } | null {
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return { value: String(value) };
        if (SWEEP_KEYS.has(key) && Math.abs(value) > MAX_SWEEP) return { turns: Math.abs(value) / TWO_PI };
        return null;
    }
    if (!value || typeof value !== 'object' || seen.has(value)) return null;
    seen.add(value);
    if (Array.isArray(value)) {
        for (const v of value) {
            const p = walkStored(v, key, seen);
            if (p) return p;
        }
        return null;
    }
    for (const [k, v] of Object.entries(value)) {
        const p = walkStored(v, k, seen);
        if (p) return p;
    }
    return null;
}

/** The numbers a loaded curve or rail value must hold, by kind: `undefined` for a kind with none checked here. */
function requiredNumbers(c: unknown): unknown[] | undefined {
    if (!c || typeof c !== 'object') return undefined;
    const r = c as Record<string, unknown>;
    const xyz = (p: unknown): unknown[] => {
        const v = p as { x?: unknown; y?: unknown; z?: unknown } | null | undefined;
        return [v?.x, v?.y, v?.z];
    };
    const list = (ps: unknown): unknown[] => (Array.isArray(ps) && ps.length > 0 ? ps.flatMap(xyz) : [NaN]);
    switch (r.type) {
        case 'arc':
            return [...xyz(r.center), ...xyz(r.normal), ...xyz(r.refAxis), r.radius, r.startAngle, r.sweepAngle];
        case 'ellipse':
            return [...xyz(r.center), ...xyz(r.axisU), ...xyz(r.axisV), r.startAngle, r.sweepAngle];
        case 'bezier-cubic':
        case 'rational-bezier-cubic':
        case 'bezier-general':
        case 'rational-bezier-general':
            return [...list(r.controls), ...(Array.isArray(r.weights) ? r.weights : [])];
        case 'segment':
            return [...xyz(r.a), ...xyz(r.b)];
        case 'surface-trim': {
            const uv = r.uvCurve as Record<string, unknown> | undefined;
            if (!uv) return [NaN];
            const pair = (p: unknown): unknown[] => (Array.isArray(p) ? [p[0], p[1]] : [NaN]);
            const own = uv.type === 'uv-line' ? [...pair(uv.start), ...pair(uv.end)]
                : [...pair(uv.center), uv.radius, uv.startAngle, uv.sweepAngle];
            return r.offset === undefined ? own : [...own, r.offset];
        }
        default:
            return undefined;
    }
}

/** The first loaded curve whose numbers are not all present and finite, as a missing or bad value. */
function missingIn(c: unknown): string | null {
    const nums = requiredNumbers(c);
    if (!nums) return null;
    for (const n of nums) if (typeof n !== 'number' || !Number.isFinite(n)) return String(n);
    return null;
}

/** The refusal for a problem at `place`. */
function refusal(place: Place, p: { readonly value: string } | { readonly turns: number }): string {
    const where = place.kind === 'shared' ? { place: 'shared', id: '' } : { place: place.kind, id: place.id };
    if ('turns' in p) return sentences(say('unreadable#many-turns', { ...where, turns: p.turns }));
    return p.value === 'undefined'
        ? sentences(say('unreadable#geometry-missing', where))
        : sentences(say('unreadable#geometry-not-finite', { ...where, value: p.value }));
}

/**
 * The first problem in the stored geometry of `payload` as written, as a
 * sentence, or `null`: every number anywhere in it, and every sweep.
 * Checked before the records are read, so no reading meets them.
 * @internal
 */
export function writtenGeometryProblem(payload: Record<string, unknown>): string | null {
    const seen = new Set<object>();
    for (const h of payload.halfEdges as Array<Record<string, unknown>>) {
        const p = walkStored(h?.curve, 'curve', seen);
        if (p) return refusal({ kind: 'edge', id: String(h.id) }, p);
    }
    for (const f of payload.faces as Array<Record<string, unknown>>) {
        const p = walkStored(f?.surface, 'surface', seen);
        if (p) return refusal({ kind: 'face', id: String(f.id) }, p);
    }
    for (const key of ['carriers', 'curveGrids']) {
        const p = walkStored(payload[key], key, seen);
        if (p) return refusal({ kind: 'shared' }, p);
    }
    return null;
}

/**
 * The first number of a loaded curve, or of a curve a face's surface
 * holds by value, that is missing or not finite, as a sentence, or
 * `null`: a number the file left out reads as missing, which no walk of
 * what was written sees.
 * @internal
 */
export function loadedGeometryProblem(mesh: HalfEdgeMesh): string | null {
    for (const h of mesh.halfEdges.values()) {
        const bad = missingIn(h.curve);
        if (bad !== null) return refusal({ kind: 'edge', id: h.id }, { value: bad });
    }
    for (const f of mesh.faces.values()) {
        const s = f.surface as unknown as Record<string, unknown> | null | undefined;
        if (!s || typeof s !== 'object') continue;
        for (const rail of [s.railA, s.railB]) {
            const bad = missingIn(rail);
            if (bad !== null) return refusal({ kind: 'face', id: f.id }, { value: bad });
        }
    }
    return null;
}
