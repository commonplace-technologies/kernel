/**
 * ADR-123 phase 5 — panels that would pass through each other stop the
 * fold; layers that only touch, and panels that share a corner, do not;
 * `contact: 'pass'` lets them through.
 */
import { describe, expect, it } from 'vitest';
import { kernelQuery } from '../half-edge/KernelQuery';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { drawPattern, miuraSheet } from './FoldSheet.testutil';
import { planFold, type FoldPlan } from './planFold';
import { trianglesCross } from './PanelContact';

const tri = (...p: number[]) => Float64Array.from(p);

describe('trianglesCross', () => {
    it('sees two triangles pass through each other', () => {
        expect(trianglesCross(tri(0, 0, 0, 2, 0, 0, 0, 2, 0), tri(0.5, 0.5, -1, 0.5, 0.5, 1, 1.5, 0.2, 0), 1e-9)).toBe(true);
    });
    it('leaves out layers lying on each other, a triangle resting on another along an edge, and a shared corner', () => {
        expect(trianglesCross(tri(0, 0, 0, 2, 0, 0, 0, 2, 0), tri(0.1, 0.1, 0, 1, 0.1, 0, 0.1, 1, 0), 1e-9)).toBe(false);
        expect(trianglesCross(tri(0, 0, 0, 2, 0, 0, 0, 2, 0), tri(0.2, 0.2, 0, 1, 0.2, 0, 0.5, 0.5, 1), 1e-9)).toBe(false);
        expect(trianglesCross(tri(0, 0, 0, 2, 0, 0, 0, 2, 0), tri(0, 0, 0, -1, 0, 1, -1, 1, 1), 1e-9)).toBe(false);
    });
});

/**
 * A strip of three panels, 3, 1 and 1.5 wide, creased at x = 1 and x = 2.
 * Curl the end panel up by 120°, then the middle one the same way: the
 * end panel's far edge comes down onto the first panel at about 100.9°
 * (sin θ + 1.5 sin(θ + 120°) = 0), inside it.
 */
function strip() {
    const f = drawPattern(
        [[-2, 0], [1, 0], [2, 0], [3.5, 0], [3.5, 1], [2, 1], [1, 1], [-2, 1]],
        [0, 1, 2, 3, 4, 5, 6, 7],
        [[1, 6], [2, 5]],
    );
    const creaseAt = (x: number) => f.sheet.creases.find((c) => Math.abs(f.sheet.positions[c.start * 3] - x) < 1e-9)!.edgeId;
    const ground = f.sheet.panelIds.find((id) => (f.q.face(id)?.area ?? 0) > 2.5)!;
    return { ...f, inner: creaseAt(1), outer: creaseAt(2), ground };
}

const apply = (mesh: HalfEdgeMesh, plan: FoldPlan) => {
    if (!plan.ok) throw new Error(plan.message);
    const p = plan.solver.positions();
    plan.sheet.vertexIds.forEach((id, i) => mesh.vertices.get(id)!.position.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]));
};

const degreesOf = (plan: FoldPlan, edgeId: string) => {
    if (!plan.ok) throw new Error(plan.message);
    return (plan.solver.angle(plan.sheet.creaseByEdge.get(edgeId)!) * 180) / Math.PI;
};

describe('a fold stops where its panels meet', () => {
    it('stops the curl where the end panel comes down on the first, and passes through when asked', () => {
        const s = strip();
        const faceIds = s.q.faceIds();
        apply(s.mesh, planFold(kernelQuery(s.mesh)!, { faceIds, groundFaceId: s.ground, angles: [{ edgeId: s.outer, degrees: 120 }] }));
        const q = kernelQuery(s.mesh)!;
        const stopped = planFold(q, { faceIds, groundFaceId: s.ground, angles: [{ edgeId: s.inner, degrees: 150 }] });
        expect(stopped.ok && stopped.outcome).toBe('contact');
        expect(degreesOf(stopped, s.inner)).toBeCloseTo(100.9, 0);
        const passed = planFold(q, { faceIds, groundFaceId: s.ground, angles: [{ edgeId: s.inner, degrees: 150 }], contact: 'pass' });
        expect(passed.ok && passed.outcome).toBe('reached');
        expect(degreesOf(passed, s.inner)).toBeCloseTo(150, 6);
    });

    it('does not stop a fold that starts with its panels already through each other', () => {
        const s = strip();
        const faceIds = s.q.faceIds();
        apply(s.mesh, planFold(kernelQuery(s.mesh)!, { faceIds, groundFaceId: s.ground, angles: [{ edgeId: s.outer, degrees: 120 }] }));
        apply(s.mesh, planFold(kernelQuery(s.mesh)!, { faceIds, groundFaceId: s.ground, angles: [{ edgeId: s.inner, degrees: 130 }], contact: 'pass' }));
        const on = planFold(kernelQuery(s.mesh)!, { faceIds, groundFaceId: s.ground, angles: [{ edgeId: s.inner, degrees: 140 }] });
        expect(on.ok && on.outcome).toBe('reached');
    });

    it('refuses with a reason when the panels meet at once', () => {
        const s = strip();
        const faceIds = s.q.faceIds();
        apply(s.mesh, planFold(kernelQuery(s.mesh)!, { faceIds, groundFaceId: s.ground, angles: [{ edgeId: s.outer, degrees: 120 }] }));
        const q = kernelQuery(s.mesh)!;
        apply(s.mesh, planFold(q, { faceIds, groundFaceId: s.ground, angles: [{ edgeId: s.inner, degrees: 150 }] }));
        const again = planFold(kernelQuery(s.mesh)!, { faceIds, groundFaceId: s.ground, angles: [{ edgeId: s.inner, degrees: 150 }] });
        expect(again.ok).toBe(false);
        expect(!again.ok && again.code).toBe('contact');
    });

    it('lets a Miura fold nearly flat: layers lying on each other only touch', () => {
        const f = miuraSheet(3, 3);
        const plan = planFold(f.q, { faceIds: f.q.faceIds(), angles: [{ edgeId: f.sheet.creases[0].edgeId, degrees: 179 }] });
        expect(plan.ok).toBe(true);
        expect(plan.ok && plan.outcome).not.toBe('contact');
        expect(Math.abs(degreesOf(plan, f.sheet.creases[0].edgeId))).toBeGreaterThan(170);
    });
});
