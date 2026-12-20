// Regression for docs/limitations/live/adr-100-what-the-bend-re-solve-still-refuses.md
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';
import type { HalfEdgeMesh } from '../HalfEdgeMesh';
import { resolveBend, resolveMoveBend, type MoveBendResult } from '../BendResolve';
import { FRAMES, P, box, round } from '../PlaneResolve.testutil';
import { D, bossedBox, bulgedBox, holedBox, kiteRoof, roofedBox, sheet, splitEll, toLocal, vertexAt } from '../BendResolve.testutil';

describe('regression: ADR-100 — what the bend re-solve still refuses', () => {
    // Rotated, tilted and off-origin: an axis-aligned box hides plane-fit errors.
    const f = FRAMES[1];
    const answer = (m: HalfEdgeMesh, run: () => MoveBendResult): string => {
        const pristine = JSON.stringify(m.toJSON());
        const r = run();
        // Whatever the answer, the mesh is as it was.
        expect(JSON.stringify(m.toJSON())).toBe(pristine);
        if (r.kind === 'refused') return r.rejection.reason;
        if (r.kind === 'resolved' && r.splits) return 'split';
        if ((r.kind === 'resolved' || r.kind === 'translate') && r.welds) return 'weld';
        return r.kind;
    };
    /** The bottom edge of the side x = 1 of the pyramid-roofed box, turned `angle` in plan. */
    const turnedSide = (m: HalfEdgeMesh, angle: number): Map<string, Vector3> => {
        const turn = new Matrix4().makeTranslation(1, 0, 0).multiply(new Matrix4().makeRotationZ(angle)).multiply(new Matrix4().makeTranslation(-1, 0, 0));
        const out = new Map<string, Vector3>();
        for (const [x, y] of [[1, 1], [1, -1]]) {
            const q = toLocal(f, vertexAt(m, f, x, y, 0).position).applyMatrix4(turn);
            out.set(vertexAt(m, f, x, y, 0).id, P(f, q.x, q.y, q.z));
        }
        return out;
    };

    it('positive controls: a corner of four faces holds, coplanar faces part by one more ring, a hole rides its face', () => {
        let m = roofedBox(f);
        expect(answer(m, () => resolveMoveBend(m, [vertexAt(m, f, 1, 1, 0).id], D(f, 0.3, 0, 0)))).toBe('resolved');
        m = splitEll(f);
        const ids = [vertexAt(m, f, 0, 0, 1).id, vertexAt(m, f, 1, 3, 1).id, vertexAt(m, f, 0, 3, 1).id];
        expect(answer(m, () => resolveMoveBend(m, ids, D(f, 0, 0, 0.3)))).toBe('resolved');
        m = holedBox(f);
        expect(answer(m, () => resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id], D(f, 0, 0, 0.3)))).toBe('resolved');
    });

    it('positive controls: a corner of four faces that cannot stay one point splits; an edge that closes up welds', () => {
        let m = roofedBox(f);
        expect(answer(m, () => resolveBend(m, turnedSide(m, 0.2)))).toBe('split');
        m = box(f);
        expect(answer(m, () => resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id], D(f, 0, 0, -1)))).toBe('weld');
    });

    it('positive control: a flat face with an arc edge beside the bend holds its plane (D5, 2026-11-28)', () => {
        const m = bulgedBox(f);
        expect(answer(m, () => resolveMoveBend(m, [vertexAt(m, f, -1, 1, 0).id], D(f, 0.3, 0, 0)))).toBe('resolved');
    });

    it('positive control: a cap tilted on a cylinder re-cuts its rim, the corners sliding along the rulings (2026-11-28)', () => {
        const m = bulgedBox(f);
        expect(answer(m, () => resolveMoveBend(m, [vertexAt(m, f, -1, 1, 1).id], D(f, 0, 0, 0.3)))).toBe('resolved');
    });

    it('positive control: a cap tilted on a cone, its corner slid along its ruling, re-cuts its rim (2026-11-29)', () => {
        const m = round(f, false, 0.5);
        expect(answer(m, () => resolveMoveBend(m, [vertexAt(m, f, 0.5, 0, 1).id], D(f, -0.15, 0, 0.3)))).toBe('resolved');
    });

    it('curved-neighbor: a corner moved off its cone ruling, or a tilt that would reach the cylinder\'s other rim', () => {
        let m = round(f, false, 0.5);
        expect(answer(m, () => resolveMoveBend(m, [vertexAt(m, f, 0.5, 0, 1).id], D(f, 0, 0, 0.3)))).toBe('curved-neighbor');
        m = bulgedBox(f);
        expect(answer(m, () => resolveMoveBend(m, [vertexAt(m, f, -1, 1, 1).id], D(f, 0, 0, -2.5)))).toBe('curved-neighbor');
    });

    it('positive control: a corner of five faces that cannot stay one point splits into a tree (2026-11-29)', () => {
        const m = kiteRoof(f);
        const c = Math.cos(Math.PI / 5), h = 2 - c * c, a = (k: number) => (Math.PI * k) / 180;
        const ids = [vertexAt(m, f, Math.cos(a(144)), Math.sin(a(144)), 1).id, vertexAt(m, f, c * Math.cos(a(108)), c * Math.sin(a(108)), h).id, vertexAt(m, f, -c, 0, h).id];
        expect(answer(m, () => resolveMoveBend(m, ids, D(f, 0, 0.1, -0.05)))).toBe('split');
    });

    it('needs-new-edge: a corner of four faces with no valid split that way', () => {
        const m = roofedBox(f);
        expect(answer(m, () => resolveBend(m, turnedSide(m, 1.2)))).toBe('needs-new-edge');
    });

    it('edge-collapses: an edge of two triangles cannot weld, and an edge whose ends pass each other is refused', () => {
        let m = roofedBox(f);
        expect(answer(m, () => resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id], D(f, -1, -1, 1)))).toBe('edge-collapses');
        m = box(f);
        expect(answer(m, () => resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id], D(f, 0, 0, -1.5)))).toBe('edge-collapses');
    });

    it('positive control: a boss or a pocket held by nothing else rides its face (2026-11-28)', () => {
        for (const height of [0.25, -0.25]) {
            const m = bossedBox(f, height);
            expect(answer(m, () => resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id], D(f, 0, 0, 0.3)))).toBe('resolved');
        }
    });

    it('holed-face: a boss whose corner the gesture also takes cannot ride its face', () => {
        const m = bossedBox(f);
        expect(answer(m, () => resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id, vertexAt(m, f, 0.5, 0.5, 1.25).id], D(f, 0, 0, 0.3)))).toBe('holed-face');
    });

    it('positive control: a gesture that bends nothing welds an edge it closes up (2026-11-29)', () => {
        // A sheet's corner slid in its own plane onto its neighbor: nothing bends.
        const { mesh: m, vertices } = sheet(f, [[0, 0], [2, 0], [2, 2], [0, 2]]);
        expect(answer(m, () => resolveMoveBend(m, [vertices[1].id], D(f, -2, 0, 0)))).toBe('weld');
    });

    it('edge-collapses: a gesture that bends nothing and closes up an edge of a triangle', () => {
        const { mesh: m, vertices } = sheet(f, [[0, 0], [2, 0], [0, 2]]);
        expect(answer(m, () => resolveMoveBend(m, [vertices[1].id], D(f, -2, 0, 0)))).toBe('edge-collapses');
    });
});
