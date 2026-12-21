/**
 * The grid kinds' JSON (`GridSurfaceJSON.ts`), read the two ways a document
 * carries it: as a face's surface (`faceSurfaceToJSON` / `faceSurfaceFromJSON`)
 * and inside a `patch-intersection` edge (`edgeCurveToJSON` /
 * `edgeCurveFromJSON`). Both went through `FaceSurface.ts` before the module
 * was split out to break the `EdgeCurve` ↔ `FaceSurface` import cycle (plan
 * 132 W1); these pin that the split changed neither.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { edgeCurveFromJSON, edgeCurveToJSON, type EdgeCurveJSON, type PatchIntersectionCurve } from './EdgeCurve';
import { faceSurfaceFromJSON, faceSurfaceToJSON, type FaceSurface, type FaceSurfaceJSON } from './FaceSurface';
import type { GridFaceSurface } from './GridSurfaceJSON';

const grid = (n: number) => Array.from({ length: n }, (_, i) => new Vector3(i % 4, Math.floor(i / 4), (i * 7) % 3));
const clamped = (count: number) => [0, 0, 0, 0, ...Array.from({ length: count - 4 }, (_, i) => (i + 1) / (count - 3)), 1, 1, 1, 1];

const surfaces: GridFaceSurface[] = [
    {
        kind: 'tangent-developable',
        directrix: { type: 'bezier-cubic', controls: [new Vector3(0, 0, 0), new Vector3(1, 1, 0), new Vector3(2, 1, 0), new Vector3(3, 0, 1)] },
        rulingRange: [-0.5, 1.5],
    },
    {
        kind: 'tangent-developable',
        directrix: {
            type: 'rational-bezier-cubic',
            controls: [new Vector3(0, 0, 0), new Vector3(1, 2, 0), new Vector3(2, 2, 0), new Vector3(3, 0, 0)],
            weights: [1, 0.7, 0.7, 1],
        },
        rulingRange: [0, 1],
    },
    {
        kind: 'tangent-developable',
        directrix: { degree: 3, controls: grid(5), weights: [1, 1, 2, 1, 1], knots: clamped(5) },
        rulingRange: [0, 2],
    },
    { kind: 'rational-bezier-bicubic-patch', controls: grid(16), weights: grid(16).map((_, i) => 1 + i / 16) },
    {
        kind: 'nurbs-surface-bicubic',
        surface: { degreeU: 3, degreeV: 3, uCount: 5, vCount: 4, controls: grid(20), weights: grid(20).map(() => 1), knotsU: clamped(5), knotsV: clamped(4) },
    },
];

/** The JSON a surface writes, as a document stores it (no live objects). */
const stored = (s: FaceSurface): FaceSurfaceJSON => JSON.parse(JSON.stringify(faceSurfaceToJSON(s))) as FaceSurfaceJSON;

describe('grid face surfaces, as a face carries them', () => {
    it.each(surfaces.map((s, i) => [`${s.kind} #${i}`, s] as const))('%s reads back as it was written', (_, s) => {
        const back = faceSurfaceFromJSON(stored(s), new Map());
        expect(back).toEqual(s);
        expect(faceSurfaceToJSON(back)).toEqual(faceSurfaceToJSON(s));
    });

    it('reads the legacy untagged directrix as a cubic Bézier', () => {
        const legacy = { kind: 'tangent-developable', directrix: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 1]], sRange: [0, 1] };
        expect(faceSurfaceFromJSON(legacy as unknown as FaceSurfaceJSON, new Map())).toEqual({
            kind: 'tangent-developable',
            directrix: { type: 'bezier-cubic', controls: [new Vector3(0, 0, 0), new Vector3(1, 1, 0), new Vector3(2, 1, 0), new Vector3(3, 0, 1)] },
            rulingRange: [0, 1],
        });
    });

    it('falls back to planar on a grid of the wrong shape', () => {
        const patch = stored(surfaces[3]) as Extract<FaceSurfaceJSON, { kind: 'rational-bezier-bicubic-patch' }>;
        expect(faceSurfaceFromJSON({ ...patch, controls: patch.controls.slice(1) }, new Map())).toEqual({ kind: 'planar' });
        const nurbs = stored(surfaces[4]) as Extract<FaceSurfaceJSON, { kind: 'nurbs-surface-bicubic' }>;
        expect(faceSurfaceFromJSON({ ...nurbs, knotsU: nurbs.knotsU.slice(1) }, new Map())).toEqual({ kind: 'planar' });
    });
});

describe('grid face surfaces, as a patch-intersection edge carries them', () => {
    const edge = (g: GridFaceSurface): PatchIntersectionCurve => ({
        type: 'patch-intersection',
        surfaces: [{ grid: g }, { rails: { railA: { type: 'segment', a: new Vector3(0, 0, 0), b: new Vector3(1, 0, 0) }, railB: { type: 'segment', a: new Vector3(0, 1, 0), b: new Vector3(1, 1, 0) } } }],
        nodes: [[0, 0, 0, 0], [1, 1, 1, 0]],
        points: [new Vector3(0, 0, 0), new Vector3(1, 1, 0)],
    });

    it.each(surfaces.map((s, i) => [`${s.kind} #${i}`, s] as const))('%s reads back as it was written', (_, s) => {
        const json = JSON.parse(JSON.stringify(edgeCurveToJSON(edge(s)))) as EdgeCurveJSON;
        expect(edgeCurveFromJSON(json)).toEqual(edge(s));
    });

    it('reads a surface that is not of a grid kind as a degenerate rail pair', () => {
        const json = JSON.parse(JSON.stringify(edgeCurveToJSON(edge(surfaces[3])))) as Extract<EdgeCurveJSON, { type: 'patch-intersection' }>;
        const zero = { type: 'segment', a: new Vector3(), b: new Vector3() };
        for (const notGrid of [{ kind: 'planar' }, { kind: 'ruled', railA: 'a', railB: 'b' }]) {
            const read = edgeCurveFromJSON({ ...json, surfaces: [{ grid: notGrid as FaceSurfaceJSON }, json.surfaces[1]] }) as PatchIntersectionCurve;
            expect(read.surfaces[0]).toEqual({ rails: { railA: zero, railB: zero } });
        }
    });
});
