/**
 * ADR-100 D5 / ADR-124 plan step 1, for flat faces (`BendCurvedHold.ts`):
 * a flat face with a curved edge beside a kept-flat re-solve holds its
 * plane rigid, as a straight-edged face does, while the bend keeps its
 * corners in its plane and moves no end of its curves. In the three
 * frames of `PlaneResolve.testutil`. When its curves all border right
 * circular cylinders it may tilt instead: each corner on a cylinder
 * slides along its ruling, and each rim is re-cut as the ellipse the new
 * plane makes with its cylinder.
 */
import { describe, expect, it } from 'vitest';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { resolveMoveBend, type MoveBendResult } from './BendResolve';
import { FRAMES, P, halfRound, round } from './PlaneResolve.testutil';
import { conicOf } from './CylinderHold';
import { circularRailPair } from '../math/RailPairCircular';
import { D, bulgedBox, toLocal, vertexAt } from './BendResolve.testutil';

/** Every curved half-edge's curve, by id. */
const curves = (m: HalfEdgeMesh): string =>
    JSON.stringify([...m.halfEdges.values()].filter((h) => h.curve.type !== 'line').map((h) => [h.id, h.curve]));

describe.each(FRAMES)('a flat face with an arc edge holds its plane — $name', (f) => {
    const run = (m: HalfEdgeMesh, at: readonly [number, number, number], d: readonly [number, number, number], mode?: 'twist'): MoveBendResult => {
        const pristine = JSON.stringify(m.toJSON());
        const r = resolveMoveBend(m, [vertexAt(m, f, ...at).id], D(f, ...d), mode ? { mode } : {});
        expect(JSON.stringify(m.toJSON())).toBe(pristine);
        return r;
    };

    it('a bottom corner slid toward the arc: the far side leans, both arc caps hold, no curve moves', () => {
        const m = bulgedBox(f);
        const before = curves(m);
        const r = run(m, [-1, 1, 0], [0.3, 0, 0]);
        expect(r.kind).toBe('resolved');
        if (r.kind !== 'resolved') return;
        expect(curves(m)).toBe(before);
        // Four corners of the side x = −1 move, each in its own cap's plane
        // (z = 0 or 1) and along its side's plane (y = ±1): the side leans.
        expect(r.positions.size).toBe(4);
        for (const [id, p] of r.positions) {
            const was = toLocal(f, m.vertices.get(id)!.position);
            const now = toLocal(f, p);
            expect(was.x).toBeCloseTo(-1, 9);
            expect(now.z).toBeCloseTo(was.z, 9);
            expect(now.y).toBeCloseTo(was.y, 9);
        }
        expect(toLocal(f, r.positions.get(vertexAt(m, f, -1, 1, 0).id)!).x).toBeCloseTo(-0.7, 9);
        // Neither arc's end is among the moved corners.
        for (const h of m.halfEdges.values()) {
            if (h.curve.type === 'line') continue;
            expect(r.positions.has(h.vertex.id)).toBe(false);
        }
    });

    it('a top corner pulled outward: the side x = −1 leans the other way, the top cap holds', () => {
        const m = bulgedBox(f);
        const r = run(m, [-1, 1, 1], [-0.3, 0, 0]);
        expect(r.kind).toBe('resolved');
        if (r.kind !== 'resolved') return;
        for (const [id, p] of r.positions) {
            expect(toLocal(f, p).z).toBeCloseTo(toLocal(f, m.vertices.get(id)!.position).z, 9);
        }
    });

    it('a side tangent to the cylinder turns about the seam: the seam corners stay on the wall, no curve moves', () => {
        const m = bulgedBox(f);
        const before = curves(m);
        const r = run(m, [-1, 1, 0], [0, 0.3, 0]);
        expect(r.kind).toBe('resolved');
        if (r.kind !== 'resolved') return;
        expect(r.heldCurves).toBeUndefined();
        expect(curves(m)).toBe(before);
        for (const id of r.positions.keys()) expect(toLocal(f, m.vertices.get(id)!.position).x).toBeCloseTo(-1, 9);
    });

    it('twisting, a corner lifted off an arc cap takes the twist as before', () => {
        const m = bulgedBox(f);
        expect(run(m, [-1, 1, 1], [0, 0, 0.3], 'twist').kind).toBe('translate');
    });
});

describe.each(FRAMES)('a cap on a cylinder tilts: its corners slide along the rulings, its rim is re-cut — $name', (f) => {
    const run = (m: HalfEdgeMesh, at: readonly [number, number, number], d: readonly [number, number, number]): MoveBendResult => {
        const pristine = JSON.stringify(m.toJSON());
        const r = resolveMoveBend(m, [vertexAt(m, f, ...at).id], D(f, ...d));
        expect(JSON.stringify(m.toJSON())).toBe(pristine);
        return r;
    };
    /** Every point of each re-cut rim lies on its plane and on the cylinder it was on. */
    const expectOnCylinder = (m: HalfEdgeMesh, r: MoveBendResult, center: readonly [number, number], radius: number): void => {
        expect(r.kind).toBe('resolved');
        if (r.kind !== 'resolved') return;
        expect(r.heldCurves?.length).toBeGreaterThan(0);
        for (const { curve } of r.heldCurves!) {
            expect(curve.type).toBe('ellipse');
            if (curve.type !== 'ellipse') continue;
            for (let k = 0; k <= 8; k++) {
                const th = curve.startAngle + (curve.sweepAngle * k) / 8;
                const p = toLocal(f, curve.center.clone().addScaledVector(curve.axisU, Math.cos(th)).addScaledVector(curve.axisV, Math.sin(th)));
                expect(Math.hypot(p.x - center[0], p.y - center[1])).toBeCloseTo(radius, 9);
            }
        }
        // The rim's corners slid straight up or down their rulings.
        for (const [id, p] of r.positions) {
            const was = toLocal(f, m.vertices.get(id)!.position);
            const now = toLocal(f, p);
            expect(now.x).toBeCloseTo(was.x, 9);
            expect(now.y).toBeCloseTo(was.y, 9);
        }
    };

    it('the half cylinder of a bulged box: a far corner of the top lifted, the top tilts and the rim becomes an ellipse', () => {
        const m = bulgedBox(f);
        expectOnCylinder(m, run(m, [-1, 1, 1], [0, 0, 0.3]), [1, 0], 1);
    });

    it('a corner on the rim itself, lifted along its ruling', () => {
        const m = bulgedBox(f);
        expectOnCylinder(m, run(m, [1, 1, 1], [0, 0, 0.3]), [1, 0], 1);
    });

    it('a cylinder of two half walls, and half a cylinder: a rim corner lifted', () => {
        let m = round(f, false);
        expectOnCylinder(m, run(m, [1, 0, 1], [0, 0, 0.3]), [0, 0], 1);
        m = halfRound(f);
        expectOnCylinder(m, run(m, [1, 0, 1], [0, 0, 0.3]), [0, 0], 1);
    });

    it('still refused: a corner lifted off its cone ruling, and a tilt that would reach the other rim', () => {
        let m = round(f, false, 0.5);
        let r = run(m, [0.5, 0, 1], [0, 0, 0.3]);
        expect(r.kind === 'refused' && r.rejection.reason).toBe('curved-neighbor');
        m = bulgedBox(f);
        r = run(m, [-1, 1, 1], [0, 0, -2.5]);
        expect(r.kind === 'refused' && r.rejection.reason).toBe('curved-neighbor');
    });
});

describe.each(FRAMES)('a cap on a cone tilts: its corners slide along the rulings, the wall stays the cone (2026-11-29) — $name', (f) => {
    const run = (m: HalfEdgeMesh, ids: readonly (readonly [number, number, number])[], d: readonly [number, number, number]): MoveBendResult => {
        const pristine = JSON.stringify(m.toJSON());
        const r = resolveMoveBend(m, ids.map((at) => vertexAt(m, f, ...at).id), D(f, ...d));
        expect(JSON.stringify(m.toJSON())).toBe(pristine);
        return r;
    };
    // round(f, false, 0.5): radius 1 at z = 0, radius 0.5 at z = 1, apex at z = 2.
    const radiusAt = (z: number): number => (2 - z) / 2;
    const expectOnCone = (m: HalfEdgeMesh, r: MoveBendResult): void => {
        expect(r.kind).toBe('resolved');
        if (r.kind !== 'resolved') return;
        expect(r.heldCurves?.length).toBeGreaterThan(0);
        for (const held of r.heldCurves!) {
            const { curve } = held;
            expect(curve.type === 'ellipse' || curve.type === 'arc').toBe(true);
            const e = conicOf(curve)!;
            for (let k = 0; k <= 8; k++) {
                const th = e.startAngle + (e.sweepAngle * k) / 8;
                const p = toLocal(f, e.center.clone().addScaledVector(e.axisU, Math.cos(th)).addScaledVector(e.axisV, Math.sin(th)));
                expect(Math.hypot(p.x, p.y)).toBeCloseTo(radiusAt(p.z), 9);
            }
            // The wall is held as the cone it was: a cut of its circular rails.
            expect(held.wall?.surface.kind).toBe('trimmed-rail');
            const s = held.wall!.surface;
            if (s.kind !== 'trimmed-rail') continue;
            const cone = circularRailPair(s.rails);
            expect(cone).not.toBeNull();
            expect(Math.abs(cone!.rA - cone!.rB)).toBeGreaterThan(0.1);
        }
        // Each corner slid along its ruling through the apex.
        const apex = P(f, 0, 0, 2);
        for (const [id, p] of r.positions) {
            const was = m.vertices.get(id)!.position.clone().sub(apex);
            const now = p.clone().sub(apex);
            expect(now.clone().cross(was).length()).toBeLessThan(1e-9 * f.s * f.s * 10);
        }
    };

    it('a rim corner slid along its ruling toward the apex: the cap tilts, its rims are re-cut as ellipses', () => {
        const m = round(f, false, 0.5);
        expectOnCone(m, run(m, [[0.5, 0, 1]], [-0.15, 0, 0.3]));
    });

    it('a rim corner slid down its ruling', () => {
        const m = round(f, false, 0.5);
        expectOnCone(m, run(m, [[-0.5, 0, 1]], [-0.1, 0, -0.2]));
    });
});
