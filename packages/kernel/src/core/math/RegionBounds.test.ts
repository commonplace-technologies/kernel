/**
 * A trimmed region of a patch is boxed by its own stretch of the surface:
 * the subdivision's nodes the region reaches, not every node of the patch.
 * A thread's flank cut into hundreds of pieces boxed each piece as the
 * whole flank, so the imprint solved every piece against every face near
 * the flank (ABC 00069097: 336,069 face pairs where 31,842 boxes meet).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { patchSurface } from './CurveSurfaceSolve';
import type { Region } from './FaceTrimRegion';
import { boundsOfNodes, regionBounds, surfaceBoxesHold } from './RegionBounds';

// A long bowed band: a cubic arc about 20 across in x, 1 tall in z.
const arc = [new Vector3(-10, 0, 0), new Vector3(-10, 13, 0), new Vector3(10, 13, 0), new Vector3(10, 0, 0)];
const controls: Vector3[] = [];
for (const p of arc) for (let j = 0; j <= 3; j++) controls.push(p.clone().setZ(j / 3));
const surf = patchSurface([{ controls, weights: controls.map(() => 1), u0: 0, u1: 1, v0: 0, v1: 1 }]);

/** The square `[u0, u1] × [0, 1]` of the domain, walked as segments. */
function strip(u0: number, u1: number): Region {
    const c: Array<readonly [number, number]> = [[u0, 0], [u1, 0], [u1, 1], [u0, 1]];
    return {
        outer: { kind: 'path', pieces: c.map((a, i) => ({ kind: 'seg' as const, a, b: c[(i + 1) % 4] })) },
        holes: [], domain: { x0: 0, x1: 1, y0: 0, y1: 1 }, period: null,
    };
}

describe('regionBounds', () => {
    it('holds the region and is far smaller than the patch where the region is a narrow strip', () => {
        const box = regionBounds(surf, strip(0.45, 0.55))!;
        const whole = boundsOfNodes(surf);
        for (let i = 0; i <= 20; i++) for (let j = 0; j <= 4; j++) {
            const p = surf.point(0.45 + (0.1 * i) / 20, j / 4).toArray();
            for (let k = 0; k < 3; k++) {
                expect(p[k]).toBeGreaterThanOrEqual(box.lo[k]);
                expect(p[k]).toBeLessThanOrEqual(box.hi[k]);
            }
        }
        expect(box.hi[0] - box.lo[0]).toBeLessThan(0.3 * (whole.hi[0] - whole.lo[0]));
    });

    it('is the whole patch\'s box, or within it, where the region is the whole domain', () => {
        const box = regionBounds(surf, strip(0, 1))!, whole = boundsOfNodes(surf);
        for (let k = 0; k < 3; k++) {
            expect(box.lo[k]).toBeGreaterThanOrEqual(whole.lo[k]);
            expect(box.hi[k]).toBeLessThanOrEqual(whole.hi[k]);
        }
    });

    it('is the same box however finely the outline is cut', () => {
        const coarse = strip(0.45, 0.55), fine = strip(0.45, 0.55), n = 1024;
        const sides = coarse.outer!.kind === 'path' ? coarse.outer!.pieces : [];
        const at = (a: readonly [number, number], b: readonly [number, number], k: number) => (k === n ? b : [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n] as const);
        fine.outer = { kind: 'path', pieces: sides.flatMap((s) => Array.from({ length: n }, (_, k) => ({ kind: 'seg' as const, a: at(s.a, s.b, k), b: at(s.a, s.b, k + 1) }))) };
        expect(regionBounds(surf, fine)).toEqual(regionBounds(surf, coarse));
    });

    it('reads each point of a hole given by evaluation once, however many boxes ask, for the same box', () => {
        // As wide as long, so its boxes are split both ways and some lie inside the outline.
        const net = Array.from({ length: 16 }, (_, k) => new Vector3(Math.floor(k / 4) / 3, (k % 4) / 3, k === 5 ? 0.5 : 0));
        const square = patchSurface([{ controls: net, weights: net.map(() => 1), u0: 0, u1: 1, v0: 0, v1: 1 }]);
        const quad: Array<readonly [number, number]> = [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]];
        const reads = new Map<string, number>();
        const evaluated: Region = {
            ...strip(0, 1),
            holes: [{ kind: 'path', pieces: quad.map((a, i) => {
                const b = quad[(i + 1) % 4];
                return { kind: 'fn' as const, a, b, at: (t: number) => {
                    reads.set(`${i}:${t}`, (reads.get(`${i}:${t}`) ?? 0) + 1);
                    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])] as const;
                } };
            }) }],
        };
        const segments: Region = { ...strip(0, 1), holes: [{ kind: 'path', pieces: quad.map((a, i) => ({ kind: 'seg' as const, a, b: quad[(i + 1) % 4] })) }] };
        expect(regionBounds(square, evaluated)).toEqual(regionBounds(square, segments));
        expect(reads.size).toBeGreaterThan(0);
        expect(Math.max(...reads.values())).toBe(1);
    });

    it('declines a region whose outline is given only as a function', () => {
        const fn: Region = { outer: { kind: 'path', pieces: [{ kind: 'fn', at: () => [0, 0], a: [0, 0], b: [0, 0] }] }, holes: [], domain: null, period: null };
        expect(regionBounds(surf, fn)).toBeNull();
    });
});

describe('surfaceBoxesHold', () => {
    it('holds every point within the pad of the surface, and leaves out one in the bow of the band', () => {
        const pad = 1e-3;
        for (let i = 0; i <= 40; i++) for (let j = 0; j <= 4; j++) {
            const p = surf.point(i / 40, j / 4);
            for (const [dx, dy, dz] of [[1, 0, 0], [0, -1, 0], [0, 0, 1]]) {
                expect(surfaceBoxesHold(surf, { x: p.x + 0.99 * pad * dx, y: p.y + 0.99 * pad * dy, z: p.z + 0.99 * pad * dz }, pad)).toBe(true);
            }
        }
        // Within the whole surface's box, far from the surface.
        expect(surfaceBoxesHold(surf, new Vector3(0, 3, 0.5), pad)).toBe(false);
    });
});
