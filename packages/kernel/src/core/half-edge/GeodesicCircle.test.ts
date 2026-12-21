/**
 * ADR-108 D7 — the geodesic circle: a circle drawn on a wall that does not
 * unroll is the set of points at geodesic distance `r` from its center.
 *
 * Truth here never comes from the evaluator under test
 * (`math/GeodesicCircle.ts` shoots geodesics with RK4 on the Christoffel
 * form):
 *
 *  - the geodesic distance from the center to each ring point is measured
 *    by a DISCRETE energy-minimizing path (`discreteGeodesicDistance`: a
 *    Gauss–Newton relaxation of a polyline on the chart, Richardson in its
 *    segment count — no ODE, no Christoffel symbols);
 *  - the small-`r` limit is read in the hypar's own frame (`z = x·y`):
 *    the ring projects onto the tangent plane as a circle of radius `r`
 *    to `O(r³·|K|)`, and the area it encloses (a quadrature on the chart's
 *    own area element) is `πr² − πK·r⁴/12` to `O(r⁶)`;
 *  - on a developable wall (a cylinder, a cone) the geodesic circle is the
 *    developed circle, which has a closed form.
 *
 * Walls: the hyperbolic paraboloid `z = x·y`, a general twisted quad, and a
 * ruled band between tilted circles (a closed band), each axis-aligned,
 * rotated about a skew axis off the origin, and at building scale tilted
 * off the origin.
 */
// The edit lane, registered at load: this file builds meshes as it is collected (the host's first-paint rule).
import '../kernel';
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { GeodesicCircleTrim, DevelopedArcTrim } from './EdgeCurve';
import { bindSurfaceTrimHost } from './EdgeCurve';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { RAIL_ACCESS, developedArcTrimPointsAt } from './DevelopedArcTrim';
import {
    geodesicCircleCertificate,
    geodesicCirclePoints,
    geodesicCircleUVAt,
    geodesicRadiusTo,
    resetGeodesicRingCaches,
} from './GeodesicCircleTrim';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { DevelopedTrimRejection } from './DevelopedArcCore';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { geodesicCounters, resetGeodesicCounters } from '../math/GeodesicCircle';
import {
    FRAMES,
    chartPoint,
    discreteGeodesicDistance,
    enclosedArea,
    bezierSheet,
    hyparSheet,
    tiltedBand,
    twistedQuad,
    unplace,
    type GWall,
} from './GeodesicCircle.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const TS = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875];

function geodesic(w: GWall, r: number): GeodesicCircleTrim {
    const trim: GeodesicCircleTrim = {
        type: 'surface-trim',
        hostFaceId: w.host.id,
        uvCurve: { type: 'geodesic-circle', center: [w.center[0], w.center[1]], radius: r, startAngle: 0, sweepAngle: 2 * Math.PI },
    };
    bindSurfaceTrimHost(trim, w.host);
    return trim;
}

const WALLS: Array<{ make: (f: (typeof FRAMES)[number]) => GWall; r: number }> = [
    { make: hyparSheet, r: 1 },
    { make: twistedQuad, r: 0.9 },
    { make: (f) => tiltedBand(f), r: 1.5 },
];

describe('ADR-108 D7 — the ring is at geodesic distance r from its center', () => {
    for (const f of FRAMES) {
        for (const { make, r: r0 } of WALLS) {
            const name = make(f).name;
            it(`[${name}] measured by an independent discrete geodesic, to 1e-9 of r`, () => {
                const w = make(f);
                const r = r0 * f.k;
                const trim = geodesic(w, r);
                const uvs = geodesicCircleUVAt(trim, w.host, RAIL_ACCESS, TS);
                for (const uv of uvs) {
                    const L = discreteGeodesicDistance(w.host, trim.uvCurve.center, uv);
                    expect(Math.abs(L - r) / r).toBeLessThan(1e-9);
                }
                // The certificate the evaluator reports is within its own
                // tolerance (1e-10 of the wall's size).
                const cert = geodesicCircleCertificate(trim, w.host, RAIL_ACCESS);
                expect(cert.error).toBeLessThan(1e-10 * w.scale);
            }, 60_000);
        }

        it(`[hypar, ${f.name}] every ring point satisfies the surface's implicit equation`, () => {
            const w = hyparSheet(f);
            const trim = geodesic(w, 1 * f.k);
            const pts = geodesicCirclePoints(trim, w.host, RAIL_ACCESS, Array.from({ length: 64 }, (_, i) => i / 64));
            for (const p of pts) expect(w.offSurface(p)).toBeLessThan(1e-12 * w.scale * 1e3);
        });
    }
});

describe('ADR-108 D7 — Bézier rails: finite-difference jets, the looser certificate', () => {
    for (const f of FRAMES) {
        it(`[${bezierSheet(f).name}] the host does not unroll, and the ring is at geodesic distance r to 1e-6 of r`, async () => {
            const w = bezierSheet(f);
            const { developSurfaceTrimHost } = await import('./DevelopedArcTrim');
            const hd = developSurfaceTrimHost(w.host);
            expect(hd.ok).toBe(false);
            if (!hd.ok) expect(hd.reason).toBe('non-developable-host');
            const r = 0.8 * f.k;
            const res = imprintDevelopedCircle(w.mesh, w.host, w.center, r);
            expect(res.trim.uvCurve.type).toBe('geodesic-circle');
            const trim = res.trim as GeodesicCircleTrim;
            for (const uv of geodesicCircleUVAt(trim, w.host, RAIL_ACCESS, [0, 0.3, 0.6, 0.85])) {
                const L = discreteGeodesicDistance(w.host, trim.uvCurve.center, uv);
                expect(Math.abs(L - r) / r).toBeLessThan(1e-6);
            }
        }, 60_000);
    }
});

describe('ADR-108 D7 — small r: the ring tends to the tangent-plane circle', () => {
    // In the hypar's own frame the center is the origin, the tangent plane
    // is z = 0, and K = −1 there (−1/k² placed).
    for (const f of FRAMES) {
        it(`[${f.name}] the in-plane radius deviates by at most r³·|K|/6, and the deviation scales as r³`, () => {
            const devs: number[] = [];
            for (const rl of [0.08, 0.04, 0.02]) {
                const w = hyparSheet(f);
                const r = rl * f.k;
                const trim = geodesic(w, r);
                const pts = geodesicCirclePoints(trim, w.host, RAIL_ACCESS, Array.from({ length: 32 }, (_, i) => i / 32));
                let dev = 0;
                for (const p of pts) {
                    const q = unplace(f, p);
                    dev = Math.max(dev, Math.abs(Math.hypot(q.x, q.y) - rl));
                    // The normal part is the second fundamental form's,
                    // (r²/2)·II(d, d) = x·y to leading order: at most r²/2.
                    expect(Math.abs(q.z)).toBeLessThanOrEqual(0.5 * rl * rl * (1 + 1e-3));
                }
                expect(dev).toBeLessThanOrEqual((rl ** 3) / 6 * (1 + 0.05));
                expect(dev).toBeGreaterThan(0);
                devs.push(dev);
            }
            // Halving r divides the deviation by ~8 (cubic).
            expect(devs[0] / devs[1]).toBeGreaterThan(7);
            expect(devs[0] / devs[1]).toBeLessThan(9);
            expect(devs[1] / devs[2]).toBeGreaterThan(7);
            expect(devs[1] / devs[2]).toBeLessThan(9);
        });

        it(`[${f.name}] the enclosed area is πr² − πK·r⁴/12 (independent quadrature)`, () => {
            for (const rl of [0.05, 0.025]) {
                const w = hyparSheet(f);
                const r = rl * f.k;
                const K = -1 / (f.k * f.k);
                const n = 256;
                const uvs = geodesicCircleUVAt(geodesic(w, r), w.host, RAIL_ACCESS, Array.from({ length: n }, (_, i) => i / n));
                const A = enclosedArea(w.host, w.center, uvs);
                const term = (Math.PI * Math.abs(K) * r ** 4) / 12;
                // Within 0.2 % of the curvature term (the rest is O(r⁶))…
                expect(Math.abs(A - (Math.PI * r * r - (Math.PI * K * r ** 4) / 12))).toBeLessThan(2e-3 * term);
                // …which the flat disc misses entirely.
                expect(A - Math.PI * r * r).toBeGreaterThan(0.99 * term);
            }
        });
    }
});

describe('ADR-108 D7 — on a developable wall the geodesic circle is the developed circle', () => {
    const cases: Array<{ name: string; make: () => ReturnType<typeof buildMonogonSolid>; c: [number, number]; r: number; tol: number }> = [
        { name: 'cylinder', make: () => buildMonogonSolid({ radius: 5, height: 8 }), c: [0.3, 0.5], r: 1.5, tol: 1e-10 },
        {
            name: 'cylinder, rotated + off-origin',
            make: () => buildMonogonSolid({ center: new Vector3(13.7, -4.2, 6.9), axis: new Vector3(0.31, -0.52, 0.79), radius: 5, height: 8 }),
            c: [0.9, 0.45], r: 2, tol: 1e-10,
        },
        { name: 'frustum (a cone)', make: () => buildMonogonSolid({ radius: 5, height: 8, scale: 0.6 }), c: [0.3, 0.5], r: 1.2, tol: 1e-10 },
    ];
    for (const c of cases) {
        it(`[${c.name}] the two rings agree point for point`, () => {
            const { wall } = c.make();
            const circle = { center: c.c, radius: c.r, startAngle: 0.4, sweepAngle: 2 * Math.PI };
            const dev: DevelopedArcTrim = { type: 'surface-trim', hostFaceId: wall.id, uvCurve: { type: 'developed-arc', ...circle } };
            const geo: GeodesicCircleTrim = { type: 'surface-trim', hostFaceId: wall.id, uvCurve: { type: 'geodesic-circle', ...circle } };
            const ts = Array.from({ length: 24 }, (_, i) => i / 24);
            const a = developedArcTrimPointsAt(dev, wall, ts);
            const b = developedArcTrimPointsAt(geo, wall, ts);
            for (let i = 0; i < ts.length; i++) expect(a[i].distanceTo(b[i])).toBeLessThan(c.tol * 8);
        });
    }
});

describe('ADR-108 D7 — the inverse (the radius under the cursor)', () => {
    for (const f of FRAMES) {
        it(`[hypar, ${f.name}] the geodesic distance to a ring point is the radius`, () => {
            const w = hyparSheet(f);
            const r = 0.9 * f.k;
            const trim = geodesic(w, r);
            for (const uv of geodesicCircleUVAt(trim, w.host, RAIL_ACCESS, [0.1, 0.45, 0.8])) {
                const d = geodesicRadiusTo(w.host, w.center, uv, RAIL_ACCESS);
                expect(d).not.toBeNull();
                expect(Math.abs(d! - r) / r).toBeLessThan(1e-9);
            }
        });
    }
});

describe('ADR-108 D7 — refusals: past the cut locus, off the face', () => {
    function refused(run: () => unknown, reason: string, mesh: HalfEdgeMesh): void {
        const before = JSON.stringify(mesh.toJSON());
        let caught: unknown = null;
        try { run(); } catch (e) { caught = e; }
        expect(caught).toBeInstanceOf(DevelopedTrimRejection);
        expect((caught as DevelopedTrimRejection).reason).toBe(reason);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    }

    for (const f of FRAMES) {
        it(`[tall tilted band, ${f.name}] geodesics round the band meet before r: refused past-cut-locus; a smaller r imprints`, () => {
            // Radius 1.5, height 16: half way round is ≈ π·1.5 ≈ 4.7.
            const w = tiltedBand(f, 1.5, 16, 15);
            refused(() => imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 6 * f.k), 'past-cut-locus', w.mesh);
            const ok = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 3.5 * f.k);
            expect(ok.trim.uvCurve.type).toBe('geodesic-circle');
        });

        it(`[hypar, ${f.name}] a circle that runs off the sheet is refused exits-host-face`, () => {
            const w = hyparSheet(f);
            refused(() => imprintDevelopedCircle(w.mesh, w.host, w.center, 3 * f.k), 'exits-host-face', w.mesh);
        });
    }

    it('a non-positive radius is refused invalid-radius', () => {
        const w = hyparSheet(FRAMES[0]);
        refused(() => imprintDevelopedCircle(w.mesh, w.host, w.center, 0), 'invalid-radius', w.mesh);
    });
});

describe('ADR-108 D7 — cost, by evaluation counts', () => {
    it('one ring is shot once: a second read of the same circle evaluates nothing', () => {
        const w = hyparSheet(FRAMES[1]);
        // Cold caches: another file in this worker may have shot this ring.
        resetGeodesicRingCaches();
        resetGeodesicCounters();
        const res = imprintDevelopedCircle(w.mesh, w.host, w.center, 1);
        const imprintJets = geodesicCounters.jets;
        // Certificate (8 probes, doubling) + the check ring + the render ring.
        expect(imprintJets).toBeGreaterThan(0);
        expect(imprintJets).toBeLessThan(200_000);
        resetGeodesicCounters();
        // The ring the renderer reads, the vertex point, the rule-15 check.
        developedArcTrimPointsAt(res.trim, w.host, [0, 0.5]);
        geodesicCircleUVAt(res.trim as GeodesicCircleTrim, w.host, RAIL_ACCESS, [0, 0.25, 0.5]);
        expect(geodesicCounters.jets).toBe(0);
        // A point the ring has not been asked for costs one ray.
        geodesicCircleUVAt(res.trim as GeodesicCircleTrim, w.host, RAIL_ACCESS, [0.123456]);
        expect(geodesicCounters.rays).toBe(1);
        const cert = geodesicCircleCertificate(res.trim as GeodesicCircleTrim, w.host, RAIL_ACCESS);
        expect(geodesicCounters.steps).toBe(cert.steps);
    });

    it('a twisted quad at r = 0.9 certifies at 32 RK4 steps or fewer', () => {
        const w = twistedQuad(FRAMES[0]);
        expect(geodesicCircleCertificate(geodesic(w, 0.9), w.host, RAIL_ACCESS).steps).toBeLessThanOrEqual(32);
    });
});

describe('ADR-108 D7 — the chart reads the same surface the trims do', () => {
    it('the evaluator and the rail sampler agree on the center', () => {
        const w = twistedQuad(FRAMES[1]);
        const [p] = geodesicCirclePoints(geodesic(w, 1e-6), w.host, RAIL_ACCESS, [0]);
        expect(p.distanceTo(chartPoint(w.host, 0.5, 0.5))).toBeLessThan(2e-6);
    });
});
