/**
 * ADR-026 §G — the by-value rail-pair surface (`RailPairSurface.ts`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type {
    ArcCurve,
    BezierCurve,
    BezierGeneralEdgeCurve,
    RationalBezierCubic,
    RationalBezierGeneralEdgeCurve,
} from '../half-edge/EdgeCurve';
import { deCasteljau } from '../bsp/BezierWallSolids.testutil';
import {
    type RailPairValue,
    fitRailToSamples, flipRailPair, projectToRailPair, railPairIsClosed, railPairNormal,
    railPairPoint, railPairScale, railPoint, solveRailPairOnPlanes,
} from './RailPairSurface';
import { pointOnArc } from './ArcMath';

const circle = (z: number, radius: number, sweep = 2 * Math.PI, start = 0): ArcCurve => ({
    type: 'arc', center: new Vector3(0, 0, z), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0),
    radius, startAngle: start, sweepAngle: sweep,
});
const CYL: RailPairValue = { railA: circle(0, 5), railB: circle(8, 5) };
const FRUSTUM: RailPairValue = { railA: circle(0, 5), railB: circle(8, 3) };
const HALF: RailPairValue = { railA: circle(0, 5, Math.PI), railB: circle(8, 5, Math.PI) };

describe('RailPairSurface — evaluation', () => {
    it('S(u, v) is on the cylinder, and its front normal S_u × S_v points outward for a CCW rail pair', () => {
        for (const [u, v] of [[0.1, 0.2], [0.5, 0.5], [0.93, 0.8]]) {
            const p = railPairPoint(CYL, u, v);
            expect(Math.hypot(p.x, p.y)).toBeCloseTo(5, 12);
            expect(p.z).toBeCloseTo(8 * v, 12);
            const n = railPairNormal(CYL, u, v);
            expect(n.dot(new Vector3(p.x, p.y, 0).normalize())).toBeCloseTo(1, 12);
        }
        const flipped = railPairNormal(flipRailPair(CYL), 0.3, 0.5);
        const q = railPairPoint(flipRailPair(CYL), 0.3, 0.5);
        expect(flipped.dot(new Vector3(q.x, q.y, 0).normalize())).toBeCloseTo(-1, 12);
    });

    it('a full band is closed, a half band is not', () => {
        const tol = 1e-9 * railPairScale(CYL);
        expect(railPairIsClosed(CYL, tol)).toBe(true);
        expect(railPairIsClosed(HALF, tol)).toBe(false);
    });
});

describe('RailPairSurface — projection', () => {
    it('recovers (u, v) of an on-surface point to rounding, on a cylinder and a frustum', () => {
        for (const s of [CYL, FRUSTUM, HALF]) {
            for (const [u, v] of [[0.07, 0.3], [0.5, 0.01], [0.81, 0.99], [0.999, 0.5]]) {
                const r = projectToRailPair(s, railPairPoint(s, u, v));
                expect(r.dist).toBeLessThan(1e-12);
                expect(r.u).toBeCloseTo(u, 10);
                expect(r.v).toBeCloseTo(v, 10);
            }
        }
    });

    it('on a closed band the seam ruling is u = 0 or u = 1, whichever continues the walk', () => {
        const seam = railPairPoint(CYL, 0, 0.4);
        expect(projectToRailPair(CYL, seam, { u: 0.02, v: 0.4 }).u).toBe(0);
        expect(projectToRailPair(CYL, seam, { u: 0.98, v: 0.4 }).u).toBe(1);
        // A point just across the seam from the hint is still found.
        const justPast = railPairPoint(CYL, 0.003, 0.4);
        const r = projectToRailPair(CYL, justPast, { u: 0.99, v: 0.4 });
        expect(r.dist).toBeLessThan(1e-12);
        expect(r.u).toBeCloseTo(0.003, 10);
    });

    it('reports the distance of a point a sagitta inside the wall', () => {
        const p = railPairPoint(CYL, 0.3, 0.5).multiply(new Vector3(0.999, 0.999, 1));
        expect(projectToRailPair(CYL, p).dist).toBeCloseTo(0.005, 9);
    });
});

describe('RailPairSurface — the constrained snap', () => {
    const start = railPairPoint(CYL, 0.3, 0.5).multiply(new Vector3(0.999, 0.999, 1));
    const { u: u0, v: v0 } = projectToRailPair(CYL, start);

    it('one plane across the rulings: the vertex slides along its ruling onto the plane', () => {
        const plane = { normal: new Vector3(0, 0, 1), point: new Vector3(0, 0, 4.2) };
        const sol = solveRailPairOnPlanes(CYL, [plane], u0, v0, 1e-13)!;
        expect(sol.u).toBeCloseTo(u0, 12);
        expect(railPairPoint(CYL, sol.u, sol.v).z).toBeCloseTo(4.2, 12);
    });

    it('one plane along the rulings: the vertex slides round its section onto the plane', () => {
        const plane = { normal: new Vector3(1, 0, 0), point: new Vector3(-1.5, 0, 0) };
        const sol = solveRailPairOnPlanes(CYL, [plane], u0, v0, 1e-13)!;
        expect(sol.v).toBeCloseTo(v0, 12);
        expect(railPairPoint(CYL, sol.u, sol.v).x).toBeCloseTo(-1.5, 12);
    });

    it('two planes: the one point of the surface on both', () => {
        const planes = [
            { normal: new Vector3(1, 0, 0), point: new Vector3(-1.5, 0, 0) },
            { normal: new Vector3(0, 0, 1), point: new Vector3(0, 0, 4.2) },
        ];
        const p = railPairPoint(CYL, ...Object.values(solveRailPairOnPlanes(CYL, planes, u0, v0, 1e-13)!) as [number, number]);
        expect(p.x).toBeCloseTo(-1.5, 12);
        expect(p.z).toBeCloseTo(4.2, 12);
        expect(Math.hypot(p.x, p.y)).toBeCloseTo(5, 12);
    });

    it('a plane the surface does not reach is refused, not approximated', () => {
        const plane = { normal: new Vector3(0, 0, 1), point: new Vector3(0, 0, 20) };
        expect(solveRailPairOnPlanes(CYL, [plane], u0, v0, 1e-13)).toBeNull();
        expect(solveRailPairOnPlanes(CYL, [], u0, v0, 1e-13)).toBeNull();
    });
});

describe('RailPairSurface — fitting a rail to the samples a consumer read', () => {
    const N = 33;
    const samplesOf = (arc: ArcCurve, reversed: boolean) =>
        Array.from({ length: N }, (_, k) => pointOnArc(arc, reversed ? 1 - k / (N - 1) : k / (N - 1)));

    it('an arc read forwards or backwards comes back walking the way it was read', () => {
        const arc = circle(8, 5, Math.PI, 0.4);
        for (const reversed of [false, true]) {
            const samples = samplesOf(arc, reversed);
            const fit = fitRailToSamples(arc, samples, 1e-10)!;
            for (let k = 0; k < N; k++) expect(railPoint(fit, k / (N - 1)).distanceTo(samples[k])).toBeLessThan(1e-12);
        }
    });

    it('a full circle read from a rotated start keeps that start', () => {
        const arc = circle(0, 5);
        const samples = Array.from({ length: N }, (_, k) => pointOnArc(arc, (0.37 + k / (N - 1)) % 1));
        const fit = fitRailToSamples(arc, samples, 1e-10)!;
        expect(railPoint(fit, 0).distanceTo(samples[0])).toBeLessThan(1e-12);
        expect(railPoint(fit, 0.25).distanceTo(samples[8])).toBeLessThan(1e-12);
    });

    it('an imported arc whose vertices stand off it within the end band is its rail (ABC 00068452)', () => {
        // The rail edge's ends are its vertices, 1e-11 off the arc (radially, and along it): within
        // what rule 18 lets a curve's ends stand off, past the fit's own 1e-12.
        const arc = circle(8, 5, Math.PI, 0.4);
        for (const reversed of [false, true]) {
            const samples = samplesOf(arc, reversed);
            const tangent = samples[1].clone().sub(samples[0]).normalize();
            samples[0] = samples[0].clone().addScaledVector(tangent, -1e-11);
            samples[N - 1] = samples[N - 1].clone().multiplyScalar(1 + 2e-12);
            expect(fitRailToSamples(arc, samples, 1e-12)).toBeNull();
            const fit = fitRailToSamples(arc, samples, 1e-12, 1e-10)!;
            expect(fit).not.toBeNull();
            // The curve is not moved: its interior is where it was.
            for (let k = 1; k < N - 1; k++) expect(railPoint(fit, k / (N - 1)).distanceTo(samples[k])).toBeLessThan(1e-12);
        }
        // An end off by more than the band is still refused.
        const far = samplesOf(arc, false);
        far[0] = far[0].clone().multiplyScalar(1 + 1e-6);
        expect(fitRailToSamples(arc, far, 1e-12, 1e-10)).toBeNull();
    });

    it('a Bezier and a straight rail fit; a kind the value does not carry is refused', () => {
        const bz: BezierCurve = {
            type: 'bezier-cubic',
            controls: [new Vector3(0, 0, 0), new Vector3(2, 4, 0), new Vector3(4, 4, 0), new Vector3(6, 0, 0)],
        };
        const back = fitRailToSamples(bz, [bz.controls[3], new Vector3(), bz.controls[0]].map((p, i) =>
            i === 1 ? railPoint(bz, 0.5) : p), 1e-10)!;
        expect(railPoint(back, 0).distanceTo(bz.controls[3])).toBe(0);
        const line = fitRailToSamples({ type: 'line' }, [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 0, 0)], 1e-10)!;
        expect(railPoint(line, 0.5).x).toBe(1);
        expect(fitRailToSamples({ type: 'surface-trim' }, [new Vector3(), new Vector3(1, 0, 0)], 1e-10)).toBeNull();
    });

    it('ADR-108 K4 — the rational and general-degree Béziers fit, read in either direction, weights with their controls', () => {
        const rational: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [new Vector3(0, 0, 0), new Vector3(2, 4, 1), new Vector3(4, 4, -1), new Vector3(6, 0, 0)],
            weights: [1, 0.4, 2.5, 1],
        };
        const general: BezierGeneralEdgeCurve = {
            type: 'bezier-general',
            controls: [new Vector3(0, 0, 0), new Vector3(1, 3, 0), new Vector3(3, 5, 2), new Vector3(5, 3, 0), new Vector3(6, 0, 1)],
        };
        const rationalGeneral: RationalBezierGeneralEdgeCurve = {
            type: 'rational-bezier-general',
            controls: [new Vector3(0, 0, 0), new Vector3(1, 3, 0), new Vector3(3, 5, 2), new Vector3(5, 3, 0), new Vector3(6, 0, 1)],
            weights: [1, 2, 0.5, 1.5, 1],
        };
        for (const c of [rational, general, rationalGeneral]) {
            const ws = 'weights' in c ? c.weights : null;
            for (const reverse of [false, true]) {
                const ts = Array.from({ length: N }, (_, k) => k / (N - 1));
                const samples = ts.map((t) => deCasteljau(c.controls, ws, reverse ? 1 - t : t));
                const fit = fitRailToSamples(c, samples, 1e-10);
                expect(fit?.type).toBe(c.type);
                for (const t of [0.13, 0.5, 0.91]) {
                    expect(railPoint(fit!, t).distanceTo(deCasteljau(c.controls, ws, reverse ? 1 - t : t))).toBeLessThan(1e-12);
                }
            }
        }
    });

    it('samples that are not on the curve refuse the fit', () => {
        const arc = circle(0, 5, Math.PI);
        const samples = samplesOf(arc, false);
        samples[10] = samples[10].clone().add(new Vector3(0, 0, 0.01));
        expect(fitRailToSamples(arc, samples, 1e-10)).toBeNull();
    });
});
