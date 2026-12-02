/**
 * A saved document is untrusted input. Trim
 * rims (whose host rails are rail values, themselves possibly trim rims)
 * and trimmed patches (whose patch is a face surface) read by value, so a
 * crafted file could nest them until the stack runs out. Past
 * MAX_GEOMETRY_JSON_NESTING the read takes the corrupt path each already
 * has: a rail value reads as `null`, a face surface as planar.
 */
import { describe, expect, it } from 'vitest';
import { railValueFromJSON, type RailCurveValueJSON } from './EdgeCurve';
import { MAX_GEOMETRY_JSON_NESTING } from './GridSurfaceJSON';
import { faceSurfaceFromJSON, type FaceSurfaceJSON } from './FaceSurface';

const segment: RailCurveValueJSON = { type: 'segment', a: [0, 0, 0], b: [1, 0, 0] };
const uvCurve = { type: 'uv-line', start: [0, 0], end: [1, 0] };
/** A trim rim whose host's rail A is a trim rim, `depth` times down to a segment. */
function nestedRim(depth: number): RailCurveValueJSON {
    let rail = segment;
    for (let i = 0; i < depth; i++) rail = { type: 'trim-rim', host: { railA: rail, railB: segment }, uvCurve, offset: 0 } as unknown as RailCurveValueJSON;
    return rail;
}
/** A trimmed patch of a trimmed patch …, `depth` times. */
function nestedPatch(depth: number): FaceSurfaceJSON {
    let s = { kind: 'planar' } as unknown as FaceSurfaceJSON;
    for (let i = 0; i < depth; i++) s = { kind: 'trimmed-patch', patch: s, reversed: false } as unknown as FaceSurfaceJSON;
    return s;
}

describe('curve and surface JSON nested past any writer\'s', () => {
    it('a trim rim a few levels deep still reads', () => {
        expect(railValueFromJSON(nestedRim(3))?.type).toBe('trim-rim');
    });
    it('a trim rim nested past the limit reads as null, not a stack overflow', () => {
        expect(railValueFromJSON(nestedRim(MAX_GEOMETRY_JSON_NESTING + 1))).toBeNull();
        expect(() => railValueFromJSON(nestedRim(200_000))).not.toThrow();
    });
    it('a trimmed patch nested without end reads as planar, not a stack overflow', () => {
        expect(faceSurfaceFromJSON(nestedPatch(200_000) as never, new Map())).toEqual({ kind: 'planar' });
    });
    it('the guard unwinds: a normal read after a refused one still reads', () => {
        railValueFromJSON(nestedRim(MAX_GEOMETRY_JSON_NESTING + 5));
        expect(railValueFromJSON(nestedRim(MAX_GEOMETRY_JSON_NESTING - 1))?.type).toBe('trim-rim');
    });
});
