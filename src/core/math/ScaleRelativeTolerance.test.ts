/**
 * Tests for the shared scale-relative tolerance deriver (ADR-083 D2).
 *
 * @see src/core/math/ScaleRelativeTolerance.ts
 */
import { describe, it, expect } from 'vitest';
import {
    WELD_REL,
    LINEAR_REL,
    relativeCoincidenceTolerance,
    contextLinearTolerance,
    PLANARITY_REL,
    planarityBand,
    scaleFor,
    AREA_REL,
    degenerateAreaFloorSq,
    NO_EXTENT_SCALE,
    bandScale,
    facePlanarityBand,
    FACE_PLANARITY_REL,
    containmentChordDeviation,
    CHORD_DEV_REL,
    residualBandSq,
    degenerateDistanceFloor,
    DEGENERATE_DISTANCE_REL,
} from './ScaleRelativeTolerance';
import { REFERENCE_SIZE } from './tolerances/basis';

describe('scaleFor — operand AABB diagonal', () => {
    it('returns the 2D diagonal when no z is present', () => {
        // extents 3 × 4 ⇒ diagonal 5.
        const pts = [
            { x: 0, y: 0 },
            { x: 3, y: 0 },
            { x: 3, y: 4 },
        ];
        expect(scaleFor(pts)).toBe(Math.hypot(3, 4));
        expect(scaleFor(pts)).toBe(5);
    });

    it('returns the 3D diagonal when z is present', () => {
        // extents 1 × 2 × 2 ⇒ diagonal 3.
        const pts = [
            { x: 0, y: 0, z: 0 },
            { x: 1, y: 2, z: 2 },
        ];
        expect(scaleFor(pts)).toBe(Math.hypot(1, 2, 2));
        expect(scaleFor(pts)).toBe(3);
    });

    it('ignores z when absent (pure-2D operand)', () => {
        // Same x/y extents with and without z-less points ⇒ same 2D scale.
        const flat = [
            { x: -2, y: -2 },
            { x: 2, y: 2 },
        ];
        expect(scaleFor(flat)).toBe(Math.hypot(4, 4));
    });

    it('returns 0 for an empty point set', () => {
        expect(scaleFor([])).toBe(0);
    });

    it('returns 0 for a single point (zero extent)', () => {
        expect(scaleFor([{ x: 5, y: 7, z: 9 }])).toBe(0);
    });

    it('matches a hand-rolled 3D min/max bbox loop (equivalence with the shipped form)', () => {
        const pts = [
            { x: 1, y: -3, z: 10 },
            { x: -4, y: 8, z: 2 },
            { x: 6, y: 0, z: -5 },
        ];
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (const p of pts) {
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.z < minZ) minZ = p.z;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
            if (p.z > maxZ) maxZ = p.z;
        }
        const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
        expect(scaleFor(pts)).toBe(diag);
    });
});

describe('relativeCoincidenceTolerance — WELD_REL × scale', () => {
    it('is exactly WELD_REL times the scale', () => {
        expect(relativeCoincidenceTolerance(1)).toBe(WELD_REL);
        expect(relativeCoincidenceTolerance(0)).toBe(0);
        expect(relativeCoincidenceTolerance(1234.5)).toBe(WELD_REL * 1234.5);
    });

    it('WELD_REL is the documented 1e-9 relative constant', () => {
        expect(WELD_REL).toBe(1e-9);
    });
});

describe('scale-invariance — the relative tolerance tracks operand scale linearly', () => {
    const scaleBy = (k: number) =>
        (p: { x: number; y: number; z?: number }) =>
            p.z === undefined
                ? { x: p.x * k, y: p.y * k }
                : { x: p.x * k, y: p.y * k, z: p.z * k };

    it('relativeCoincidenceTolerance(scaleFor(k·pts)) === k · relativeCoincidenceTolerance(scaleFor(pts))', () => {
        const pts = [
            { x: 0, y: 0, z: 0 },
            { x: 3, y: 4, z: 12 },
            { x: -1, y: 2, z: 5 },
        ];
        const k = 7.5;
        const base = relativeCoincidenceTolerance(scaleFor(pts));
        const scaled = relativeCoincidenceTolerance(scaleFor(pts.map(scaleBy(k))));
        // FP: k·hypot vs hypot(k·components) can differ in the last ULP.
        expect(scaled).toBeCloseTo(k * base, 20);
    });

    it('holds for a 2D operand too', () => {
        const pts = [
            { x: 1, y: 1 },
            { x: 9, y: 5 },
        ];
        const k = 0.25;
        const base = relativeCoincidenceTolerance(scaleFor(pts));
        const scaled = relativeCoincidenceTolerance(scaleFor(pts.map(scaleBy(k))));
        expect(scaled).toBeCloseTo(k * base, 20);
    });
});

describe('contextLinearTolerance (ADR-083 Phase 1 B auto-scale)', () => {
    it('is LINEAR_REL × the context scale', () => {
        expect(contextLinearTolerance(10, 1e-9)).toBe(LINEAR_REL * 10);
    });

    it('reproduces the historical 1e-6 default at unit scale', () => {
        expect(contextLinearTolerance(1, 1e-9)).toBe(1e-6);
    });

    it('auto-tightens for a watch and auto-loosens for a site', () => {
        const watch = contextLinearTolerance(0.002, 1e-9); // ~2 mm
        const site = contextLinearTolerance(100, 1e-9); // ~100 m
        expect(watch).toBeLessThan(site);
        expect(watch).toBe(LINEAR_REL * 0.002);
        expect(site).toBe(LINEAR_REL * 100);
    });

    it('falls back (never collapses to 0) for an empty/degenerate context', () => {
        expect(contextLinearTolerance(0, 1e-6)).toBe(1e-6);
        expect(contextLinearTolerance(-1, 1e-6)).toBe(1e-6);
    });

    it('LINEAR_REL is ~3 orders looser than WELD_REL (human band vs exact-redraw)', () => {
        expect(LINEAR_REL).toBeGreaterThan(WELD_REL);
        expect(LINEAR_REL / WELD_REL).toBeCloseTo(1e3, 5);
    });
});

describe('degenerateAreaFloorSq (ADR-083 — the detectFace degenerate-area floor)', () => {
    it('reproduces detectFace\'s historical absolute 1e-10 areaSq floor at unit loop extent', () => {
        // THE CALIBRATION: areaSq floor 1e-10 ⇒ |Newell| floor 1e-5 at L=1
        // ⇒ AREA_REL = 1e-5. Squaring the area-shaped floor is what makes the
        // dimensions agree ([L⁴] on both sides of the comparison).
        expect(AREA_REL).toBe(1e-5);
        expect(degenerateAreaFloorSq(1)).toBeCloseTo(1e-10, 20);
        expect(Math.sqrt(degenerateAreaFloorSq(1))).toBeCloseTo(1e-5, 15);
    });

    it('is (AREA_REL · scale²)² — i.e. [L⁴], scaling as the FOURTH power', () => {
        expect(degenerateAreaFloorSq(3)).toBeCloseTo((AREA_REL * 9) ** 2, 20);
        // 10× the operand ⇒ 10⁴× the floor (an area² quantity).
        expect(degenerateAreaFloorSq(10) / degenerateAreaFloorSq(1)).toBeCloseTo(1e4, 6);
    });

    it('admits a legitimate watch-scale rectangle the absolute floor rejected', () => {
        // 2.4 mm × 1.6 mm plate: |Newell| = 2·A = 7.68e-6 ⇒ areaSq ≈ 5.9e-11,
        // BELOW the historical absolute 1e-10 (the authoring blocker).
        const w = 2.4e-3;
        const d = 1.6e-3;
        const areaSq = (2 * w * d) ** 2;
        expect(areaSq).toBeLessThan(1e-10);
        const L = scaleFor([
            { x: 0, y: 0, z: 0 },
            { x: w, y: d, z: 0 },
        ]);
        expect(areaSq).toBeGreaterThan(degenerateAreaFloorSq(L));
    });

    it('still rejects a true sliver at ANY scale (the verdict is scale-invariant)', () => {
        // Aspect ratio 1e-7 — degenerate by shape, not by size.
        for (const S of [1e-3, 1, 1e3]) {
            const w = 1 * S;
            const d = 1e-7 * S;
            const areaSq = (2 * w * d) ** 2;
            const L = scaleFor([
                { x: 0, y: 0, z: 0 },
                { x: w, y: d, z: 0 },
            ]);
            expect(areaSq).toBeLessThan(degenerateAreaFloorSq(L));
        }
    });

    it('is the unit-extent floor for a zero-extent operand, so its |N|² = 0 is rejected', () => {
        expect(degenerateAreaFloorSq(0)).toBe(AREA_REL * AREA_REL);
        expect(0).toBeLessThan(degenerateAreaFloorSq(0));
    });

    it('honors a caller-supplied rel override', () => {
        expect(degenerateAreaFloorSq(2, 1e-3)).toBeCloseTo((1e-3 * 4) ** 2, 20);
    });
});

describe('planarityBand (ADR-083 Phase 1 Family 1)', () => {
    it('is PLANARITY_REL × the face scale', () => {
        expect(planarityBand(10)).toBe(PLANARITY_REL * 10);
    });

    it('reproduces the historical absolute 0.01 planarity tolerance at unit face extent', () => {
        expect(planarityBand(1)).toBe(0.01);
    });

    it('scale-adapts: a large face gets a proportionally looser absolute band', () => {
        expect(planarityBand(100)).toBeGreaterThan(planarityBand(1));
        expect(planarityBand(0.002)).toBeLessThan(planarityBand(1));
    });
});

describe('coordinate-magnitude floor', () => {
    it('a small operand far from the origin is never welded tighter than its coordinates resolve', async () => {
        const { relativeCoincidenceTolerance: rel, copyMatchTolerance: copy, magnitudeFor, scaleFor: sf, coordinateFloor } = await import('./ScaleRelativeTolerance');
        // A 10 cm mullion on a UTM site (y = 4.5e6 m): one ulp there is 9.3e-10.
        const pts = [{ x: 500_000, y: 4_500_000, z: 0 }, { x: 500_000.1, y: 4_500_000, z: 0 }];
        const ulp = 2 ** (Math.floor(Math.log2(4_500_000)) - 52);
        expect(1e-9 * sf(pts)).toBeLessThan(ulp);
        expect(rel(sf(pts), magnitudeFor(pts))).toBeGreaterThanOrEqual(4 * ulp);
        expect(copy(1, 1e5)).toBeGreaterThanOrEqual(4 * 2 ** (16 - 52)); // a 1 m net at 1e5
        expect(coordinateFloor(0)).toBe(0);
    });

    it('changes nothing for an operand near the origin', async () => {
        const { relativeCoincidenceTolerance: rel, copyMatchTolerance: copy, magnitudeFor, scaleFor: sf } = await import('./ScaleRelativeTolerance');
        for (const s of [1e-3, 1, 1e3]) {
            const pts = [{ x: -s, y: 0.3 * s, z: 0 }, { x: s, y: 2 * s, z: 0.5 * s }];
            expect(rel(sf(pts), magnitudeFor(pts))).toBe(1e-9 * sf(pts));
            expect(copy(sf(pts), magnitudeFor(pts))).toBe(1e-12 * sf(pts));
        }
    });
});

describe('Arrangement2D far from the origin', () => {
    // A 10 cm square crossed by k chords through one point. Off the origin
    // the crossings are computed to the coordinates' ulps (9.3e-10 at
    // 4.5e6), above the bare 1e-9 · L weld (1.4e-10): without the floor
    // they fail to weld and the square divides differently (k = 7 at
    // (3e6, 7e6): 19 cells; k = 9 at (5e5, 4.5e6): 21).
    it('divides a 10 cm square on a UTM site as it divides one at the origin', async () => {
        const { Arrangement2D } = await import('../arrangement/Arrangement2D');
        const cellsAt = (ox: number, oy: number, k: number): number => {
            const a = new Arrangement2D();
            const p = (x: number, y: number) => ({ x: ox + x, y: oy + y });
            a.insertSegment(p(0, 0), p(0.1, 0));
            a.insertSegment(p(0.1, 0), p(0.1, 0.1));
            a.insertSegment(p(0.1, 0.1), p(0, 0.1));
            a.insertSegment(p(0, 0.1), p(0, 0));
            const c = { x: 0.0371, y: 0.0629 };
            const clip = (u: { x: number; y: number }) => ({ x: Math.min(0.1, Math.max(0, c.x + u.x)), y: Math.min(0.1, Math.max(0, c.y + u.y)) });
            for (let i = 0; i < k; i++) {
                const t = 0.3 + i * 0.7;
                const d = { x: 0.2 * Math.cos(t), y: 0.2 * Math.sin(t) };
                const A = clip({ x: -d.x, y: -d.y }), B = clip(d);
                a.insertSegment(p(A.x, A.y), p(B.x, B.y));
            }
            return a.cells().length;
        };
        for (const k of [7, 9]) {
            const atOrigin = cellsAt(0, 0, k);
            expect(cellsAt(500_000, 4_500_000, k), `k=${k}`).toBe(atOrigin);
            expect(cellsAt(3e6, 7e6, k), `k=${k}`).toBe(atOrigin);
        }
    });
});

describe('a zero extent takes the unit reference size', () => {
    it('NO_EXTENT_SCALE is basis.ts REFERENCE_SIZE', () => {
        expect(NO_EXTENT_SCALE).toBe(REFERENCE_SIZE);
    });

    it('every band at scale 0 is the band at unit scale, never 0', () => {
        for (const bad of [0, -1, Number.NaN]) {
            expect(bandScale(bad)).toBe(1);
            expect(planarityBand(bad)).toBe(planarityBand(1));
            expect(facePlanarityBand(bad, 1e-6, 1e-6)).toBe(FACE_PLANARITY_REL);
            expect(degenerateAreaFloorSq(bad)).toBe(degenerateAreaFloorSq(1));
            expect(containmentChordDeviation(bad)).toBe(CHORD_DEV_REL);
            expect(residualBandSq(bad)).toBe(residualBandSq(1));
            expect(degenerateDistanceFloor(bad)).toBe(DEGENERATE_DISTANCE_REL);
        }
    });

    it('a band with an extent is unchanged', () => {
        expect(planarityBand(2e-3)).toBe(PLANARITY_REL * 2e-3);
        expect(containmentChordDeviation(1e3)).toBe(CHORD_DEV_REL * 1e3);
    });
});
