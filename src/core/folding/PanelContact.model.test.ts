/**
 * A fold stops where its panels would pass
 * through the rest of the model, not only through each other; and a
 * panel carried clean through something within one solver step is
 * caught (ADR-123 D8 named that gap).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { kernelQuery } from '../half-edge/KernelQuery';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { drawPattern, miuraSheet } from './FoldSheet.testutil';
import { planFold, type FoldPlan } from './planFold';
import { PanelContact } from './PanelContact';
import { readFoldSheet } from './FoldSheet';

const degreesOf = (plan: FoldPlan, edgeId: string) => {
    if (!plan.ok) throw new Error(plan.message);
    return (plan.solver.angle(plan.sheet.creaseByEdge.get(edgeId)!) * 180) / Math.PI;
};

/** A box `[x0, x1] × [y0, y1] × [z0, z1]` added to `mesh` as a closed shell. */
function addBox(mesh: HalfEdgeMesh, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void {
    addPolygonPrismShell(mesh, [
        new Vector3(x0, y0, z0), new Vector3(x1, y0, z0), new Vector3(x1, y1, z0), new Vector3(x0, y1, z0),
    ], z1 - z0);
}

/** A square of side 2, creased along x = 0; the panel at x < 0 is the ground. */
function hinge() {
    const f = drawPattern(
        [[-1, -1], [0, -1], [1, -1], [1, 1], [0, 1], [-1, 1]],
        [0, 1, 2, 3, 4, 5],
        [[1, 4]],
    );
    const sheetFaces = f.q.faceIds();
    const crease = f.sheet.creases[0].edgeId;
    const ground = f.sheet.panelIds.find((id) => {
        const outline = f.q.face(id)!.outline;
        return outline.some((v) => f.q.position(v)![0] < -0.5);
    })!;
    return { ...f, sheetFaces, crease, ground };
}

describe('a fold stops at the rest of the model', () => {
    it('stops a panel folding into a box beside it, either way it turns', () => {
        // Boxes above and below the turning panel, clear of the sheet. The
        // panel's section in xz is a segment from the crease; it first meets
        // the box's corner (0.6, ±0.5) at atan(0.5 / 0.6) ≈ 39.8°.
        for (const sign of [1, -1]) {
            const s = hinge();
            addBox(s.mesh, 0.3, 0.6, -0.2, 0.2, 0.5, 1);
            addBox(s.mesh, 0.3, 0.6, -0.2, 0.2, -1, -0.5);
            const q = kernelQuery(s.mesh)!;
            const plan = planFold(q, { faceIds: s.sheetFaces, groundFaceId: s.ground, angles: [{ edgeId: s.crease, degrees: sign * 90 }] });
            expect(plan.ok && plan.outcome).toBe('contact');
            expect(Math.abs(degreesOf(plan, s.crease))).toBeCloseTo(39.81, 0);
            const passed = planFold(q, { faceIds: s.sheetFaces, groundFaceId: s.ground, angles: [{ edgeId: s.crease, degrees: sign * 90 }], contact: 'pass' });
            expect(passed.ok && passed.outcome).toBe('reached');
        }
    });

    it('lets a panel fold onto a face of the model it comes to rest on', () => {
        // A slab whose top is the plane z = 0 to the right, under the
        // panel: folding up away from it is free, and the panel lying on it
        // touches without passing through.
        const s = hinge();
        addBox(s.mesh, 0.2, 0.9, -0.5, 0.5, -0.4, -0.2);
        const q = kernelQuery(s.mesh)!;
        for (const degrees of [90, -90]) {
            const plan = planFold(q, { faceIds: s.sheetFaces, groundFaceId: s.ground, angles: [{ edgeId: s.crease, degrees }] });
            expect(plan.ok).toBe(true);
            // One way is clear; the other meets the slab's near top corner.
            if (plan.ok && plan.outcome === 'contact') expect(Math.abs(degreesOf(plan, s.crease))).toBeLessThan(90);
        }
        const outcomes = [90, -90].map((d) => {
            const p = planFold(q, { faceIds: s.sheetFaces, groundFaceId: s.ground, angles: [{ edgeId: s.crease, degrees: d }] });
            return p.ok ? p.outcome : p.code;
        });
        expect(outcomes.sort()).toEqual(['contact', 'reached']);
    });

    it('does not stop at a face the panel already passes through, nor at a box out of reach', () => {
        const s = hinge();
        // A plate across the crease's line of motion, through the turning
        // panel at rest and at every angle it turns to.
        const plate = [[0.4, -0.5], [0.6, -0.5], [0.6, 0.5], [0.4, 0.5]].map(([x, z]) => s.mesh.addVertex(new Vector3(x, 0, z)));
        for (let i = 0; i < 4; i++) s.mesh.makeFaceEdge(plate[i], plate[(i + 1) % 4]);
        addBox(s.mesh, 5, 6, -0.5, 0.5, 0, 1); // far beyond the sheet's reach
        const q = kernelQuery(s.mesh)!;
        const plan = planFold(q, { faceIds: s.sheetFaces, groundFaceId: s.ground, angles: [{ edgeId: s.crease, degrees: 60 }] });
        expect(plan.ok && plan.outcome).toBe('reached');
    });
});

describe('a panel carried through something within one step is caught', () => {
    /**
     * A strip 0.05 wide whose turning panel is 100 long: each solver step
     * of 2° carries its tip 3.5. A small plate stands in the plane through
     * the crease at 45° (radius 99 to 100.5): the panel is never across its
     * plane, only on one side of it and then on the other, so a check of
     * each step's end alone never sees it.
     */
    function longStrip() {
        const f = drawPattern(
            [[-1, 0], [0, 0], [100, 0], [100, 0.05], [0, 0.05], [-1, 0.05]],
            [0, 1, 2, 3, 4, 5],
            [[1, 4]],
        );
        const sheetFaces = f.q.faceIds();
        const crease = f.sheet.creases[0].edgeId;
        const ground = f.sheet.panelIds.find((id) => (f.q.face(id)!.area ?? 0) < 1)!;
        const c = Math.SQRT1_2;
        const at = (r: number, y: number, s: number) => f.mesh.addVertex(new Vector3(r * c, y, s * r * c));
        return { ...f, sheetFaces, crease, ground, at };
    }

    for (const sign of [1, -1]) {
        it(`stops before the plate (turning ${sign > 0 ? 'up' : 'down'})`, () => {
            const s = longStrip();
            const corners = [s.at(99, -0.5, sign), s.at(100.5, -0.5, sign), s.at(100.5, 0.5, sign), s.at(99, 0.5, sign)];
            for (let i = 0; i < 4; i++) s.mesh.makeFaceEdge(corners[i], corners[(i + 1) % 4]);
            const q = kernelQuery(s.mesh)!;
            expect(q.faceIds().length).toBe(3);
            // Which way turns the tip up depends on the crease's direction: try both.
            const outcomes = [90, -90].map((d) => {
                const p = planFold(q, { faceIds: s.sheetFaces, groundFaceId: s.ground, angles: [{ edgeId: s.crease, degrees: d }] });
                if (!p.ok) return p.code;
                if (p.outcome === 'contact') expect(Math.abs(degreesOf(p, s.crease))).toBeLessThan(45.01);
                return p.outcome;
            });
            expect(outcomes.sort()).toEqual(['contact', 'reached']);
        });
    }

    it('sees, between two states each clear, a panel that passed through another', () => {
        const s = longStrip();
        const sheet = readFoldSheet(kernelQuery(s.mesh)!, s.sheetFaces);
        if (!sheet.ok) throw new Error(sheet.reason);
        const contact = new PanelContact(sheet.sheet, {
            triangles: [Float64Array.of(
                99 * Math.SQRT1_2, -0.5, 99 * Math.SQRT1_2, 100.5 * Math.SQRT1_2, -0.5, 100.5 * Math.SQRT1_2, 100.5 * Math.SQRT1_2, 0.5, 100.5 * Math.SQRT1_2,
                99 * Math.SQRT1_2, -0.5, 99 * Math.SQRT1_2, 100.5 * Math.SQRT1_2, 0.5, 100.5 * Math.SQRT1_2, 99 * Math.SQRT1_2, 0.5, 99 * Math.SQRT1_2,
            )],
        });
        const turned = (deg: number) => {
            const p = Float64Array.from(sheet.sheet.positions);
            const t = (deg * Math.PI) / 180;
            for (let v = 0; v < p.length / 3; v++) {
                const x = p[v * 3];
                if (x > 0) { p[v * 3] = x * Math.cos(t); p[v * 3 + 2] = x * Math.sin(t); }
            }
            return p;
        };
        expect(contact.penetrates(turned(44))).toBe(false);
        expect(contact.penetrates(turned(46))).toBe(false);
        contact.begin(turned(44));
        expect(contact.step(turned(46))).toBe(true);
        // The same step short of the plate is clear, and so is one past it
        // that started past it.
        contact.begin(turned(40));
        expect(contact.step(turned(43))).toBe(false);
        contact.begin(turned(46));
        expect(contact.step(turned(50))).toBe(false);
    });
});

describe('a panel standing across a plate\'s plane beside it, whose tip crosses over the plate within one step, is caught', () => {
    /**
     * The same strip, and a plate parallel to the flat sheet at the height
     * its tip reaches at 31°, over x = 84 to 88: the tip passes through it
     * (at x = 100 cos 31° ≈ 85.7) between the steps at 30° and 32°. At 32°
     * the panel stands across the plate's plane at x ≈ 82, beside the
     * plate, and at 30° wholly below it: neither state crosses the plate,
     * and the panel never went wholly from one side of the plane to the
     * other, so only the part of it that did (its tip) shows the pass.
     */
    const tipAngle = 31;
    function stripUnderPlate(up: number) {
        const f = drawPattern(
            [[-1, 0], [0, 0], [100, 0], [100, 0.05], [0, 0.05], [-1, 0.05]],
            [0, 1, 2, 3, 4, 5],
            [[1, 4]],
        );
        const sheetFaces = [...f.q.faceIds()];
        const crease = f.sheet.creases[0].edgeId;
        const ground = f.sheet.panelIds.find((id) => (f.q.face(id)!.area ?? 0) < 1)!;
        const z = up * 100 * Math.sin((tipAngle * Math.PI) / 180);
        const c = [[84, -0.5], [88, -0.5], [88, 0.5], [84, 0.5]].map(([x, y]) => f.mesh.addVertex(new Vector3(x, y, z)));
        for (let i = 0; i < 4; i++) f.mesh.makeFaceEdge(c[i], c[(i + 1) % 4]);
        return { ...f, sheetFaces, crease, ground, q: kernelQuery(f.mesh)! };
    }

    for (const up of [1, -1]) {
        it(`stops where the tip meets the plate (${up > 0 ? 'above' : 'below'} the sheet)`, () => {
            const s = stripUnderPlate(up);
            const outcomes = [90, -90].map((d) => {
                const p = planFold(s.q, { faceIds: s.sheetFaces, groundFaceId: s.ground, angles: [{ edgeId: s.crease, degrees: d }] });
                if (!p.ok) return p.code;
                if (p.outcome === 'contact') expect(Math.abs(degreesOf(p, s.crease))).toBeCloseTo(tipAngle, 1);
                return p.outcome;
            });
            expect(outcomes.sort()).toEqual(['contact', 'reached']);
        });
    }

    it('does not stop a panel that stands across the plane beside the plate and turns clear of it', () => {
        // The same plate moved past the tip's reach (x = 101 to 105): the
        // panel still stands across its plane through the turn.
        const s = stripUnderPlate(1);
        const sheet = readFoldSheet(s.q, s.sheetFaces);
        if (!sheet.ok) throw new Error(sheet.reason);
        const z = 100 * Math.sin((tipAngle * Math.PI) / 180);
        const contact = new PanelContact(sheet.sheet, {
            triangles: [Float64Array.of(101, -0.5, z, 105, -0.5, z, 105, 0.5, z, 101, -0.5, z, 105, 0.5, z, 101, 0.5, z)],
        });
        const turned = (deg: number) => {
            const p = Float64Array.from(sheet.sheet.positions);
            const t = (deg * Math.PI) / 180;
            for (let v = 0; v < p.length / 3; v++) {
                const x = p[v * 3];
                if (x > 0) { p[v * 3] = x * Math.cos(t); p[v * 3 + 2] = x * Math.sin(t); }
            }
            return p;
        };
        contact.begin(turned(32));
        expect(contact.step(turned(30))).toBe(false);
        contact.begin(turned(40));
        expect(contact.step(turned(34))).toBe(false);
    });
});

describe('panels that share a corner swing round it, not through it', () => {
    it('folds a Miura sheet on from a partial fold, its flat panels round a vertex left alone', () => {
        // Fold fuzz (2026-11-25): with one crease folded 30°, the next fold's
        // first hair of a step took a flat panel from one side of a barely
        // tilted neighbor's plane to the other, round the corner they share.
        for (const second of [5, 7, 9]) {
            const f = miuraSheet(3, 3);
            const apply = (plan: FoldPlan) => {
                if (!plan.ok) throw new Error(plan.message);
                const p = plan.solver.positions();
                plan.sheet.vertexIds.forEach((id, i) => f.mesh.vertices.get(id)!.position.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]));
            };
            const q0 = kernelQuery(f.mesh)!;
            const a = planFold(q0, { faceIds: q0.faceIds(), angles: [{ edgeId: f.sheet.creases[6].edgeId, degrees: 30 }], followMarks: false });
            expect(a.ok && a.outcome).toBe('reached');
            apply(a);
            const q1 = kernelQuery(f.mesh)!;
            const b = planFold(q1, { faceIds: q1.faceIds(), angles: [{ edgeId: f.sheet.creases[second].edgeId, degrees: -30 }] });
            expect(b.ok && b.outcome, `crease ${second}`).toBe('reached');
        }
    });
});
