/**
 * ADR-124 Q1 (decision 2026-10-29) — a cylinder holds while its cap
 * tilts: the cap's corners slide down the wall's straight edges, its rim
 * becomes an ellipse on the same cylinder, and the wall stays put. In the
 * three frames of the bend re-solve's fixtures.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { validateMesh } from './MeshValidator';
import { FRAMES, flatAt, halfRound, P, round, toLocal, type Frame } from './PlaneResolve.testutil';
import { applyHeldCurves, planCylinderHold, type CylinderHoldPlan } from './CylinderHold';
import { rotationTargets } from '../verbs/VertexPlacement';
import { pointOnEllipse } from '../math/EllipseMath';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';

const turn = (pivot: Vector3, axis: Vector3, angle: number): Matrix4 =>
    new Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
        .multiply(new Matrix4().makeRotationAxis(axis, angle))
        .multiply(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));

/** Plan the hold of `face` turned by `angle` about `axis` through `pivot`, and apply it. */
function tilt(m: HalfEdgeMesh, face: Face, pivot: Vector3, axis: Vector3, angle: number): CylinderHoldPlan | null {
    const ids = new Set(m.getFaceVertices(face, 'outer').map((v) => v.id));
    const plan = planCylinderHold(m, rotationTargets(m, ids, pivot, axis, angle), turn(pivot, axis, angle));
    if (!plan) return null;
    for (const [id, p] of plan.positions) m.vertices.get(id)!.position.copy(p);
    applyHeldCurves(m, plan.curves);
    return plan;
}

/** Every vertex and every point of every ellipse on the unit cylinder about local z. */
function onUnitCylinder(m: HalfEdgeMesh, f: Frame): void {
    for (const v of m.vertices.values()) {
        const l = toLocal(f, v.position);
        expect(Math.hypot(l.x, l.y)).toBeCloseTo(1, 9);
    }
    let ellipses = 0;
    for (const h of m.halfEdges.values()) {
        if (h.curve.type !== 'ellipse') continue;
        ellipses++;
        for (const t of [0.1, 0.4, 0.8]) {
            const l = toLocal(f, pointOnEllipse(h.curve, t));
            expect(Math.hypot(l.x, l.y)).toBeCloseTo(1, 9);
        }
    }
    expect(ellipses).toBeGreaterThan(0);
}

const axisX = (f: Frame) => new Vector3(1, 0, 0).transformDirection(f.m).normalize();
const axisY = (f: Frame) => new Vector3(0, 1, 0).transformDirection(f.m).normalize();

describe.each(FRAMES)('CylinderHold — $name', (f) => {
    it.each([true, false])('holds a cylinder whose cap tilts (one circle: %s)', (circle) => {
        const m = round(f, circle);
        const plan = tilt(m, flatAt(m, f, 1), P(f, 0, 0, 1), axisX(f), 0.3);
        expect(plan).not.toBeNull();
        expect(plan!.wallIds.length).toBeGreaterThan(0);
        expect(validateMesh(m)).toEqual([]);
        onUnitCylinder(m, f);
        // The base stays where it was.
        expect(() => flatAt(m, f, 0)).not.toThrow();
    });

    it('holds again when the tilted cap tilts a second way', () => {
        const m = round(f, true);
        const top = flatAt(m, f, 1);
        expect(tilt(m, top, P(f, 0, 0, 1), axisX(f), 0.3)).not.toBeNull();
        expect(tilt(m, top, P(f, 0, 0, 1), axisY(f), 0.2)).not.toBeNull();
        expect(validateMesh(m)).toEqual([]);
        onUnitCylinder(m, f);
    });

    it('holds half a cylinder: its back corners slide down the straight wall edges', () => {
        for (const axis of [axisX(f), axisY(f)]) {
            const m = halfRound(f);
            expect(tilt(m, flatAt(m, f, 1), P(f, 0, 0.5, 1), axis, 0.3)).not.toBeNull();
            expect(validateMesh(m)).toEqual([]);
        }
    });

    it('does not hold a cone: it follows', () => {
        const m = round(f, true, 0.5);
        expect(tilt(m, flatAt(m, f, 1), P(f, 0, 0, 1), axisX(f), 0.3)).toBeNull();
    });

    it('does not hold when the tilted cap would reach the base', () => {
        const m = round(f, true);
        expect(tilt(m, flatAt(m, f, 1), P(f, 0, 0, 1), axisX(f), 1.2)).toBeNull();
    });

    it('does not hold a cap that only slides or turns in its own plane', () => {
        const m = round(f, true);
        const top = flatAt(m, f, 1);
        const ids = new Set(m.getFaceVertices(top, 'outer').map((v) => v.id));
        const up = new Vector3(0, 0, 1).transformDirection(f.m).normalize();
        const lift = new Matrix4().makeTranslation(up.x * 0.2, up.y * 0.2, up.z * 0.2);
        const lifted = new Map([...ids].map((id) => [id, m.vertices.get(id)!.position.clone().applyMatrix4(lift)]));
        expect(planCylinderHold(m, lifted, lift)).toBeNull();
        const spin = turn(P(f, 0, 0, 1), up, 0.4);
        expect(planCylinderHold(m, rotationTargets(m, ids, P(f, 0, 0, 1), up, 0.4), spin)).toBeNull();
    });
});
