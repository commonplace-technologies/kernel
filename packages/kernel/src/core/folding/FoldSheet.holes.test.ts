/**
 * Sheets with holes fold. A hole inside one
 * panel turns with it; panels standing round a hole in the sheet must
 * close round it, in turn and in place (Tachi's loop constraint), so a
 * frame creased along one line folds on that line and a frame whose
 * creases do not line up does not fold at all.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { kernelQuery } from '../half-edge/KernelQuery';
import { readFoldSheet } from './FoldSheet';
import { RigidFoldSolver } from './RigidFoldSolver';
import { planFold } from './planFold';

/**
 * A sheet drawn in z = 0: the outline (counter-clockwise), then the hole's
 * loop, then the creases; the face filling the hole is erased.
 */
function holed(points: readonly (readonly [number, number])[], outline: readonly number[], hole: readonly number[], creases: readonly (readonly [number, number])[]) {
    const mesh = new HalfEdgeMesh();
    const v = points.map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    for (let i = 0; i < outline.length; i++) mesh.makeFaceEdge(v[outline[i]], v[outline[(i + 1) % outline.length]]);
    for (const [a, b] of creases) mesh.makeFaceEdge(v[a], v[b]);
    for (let i = 0; i < hole.length; i++) mesh.makeFaceEdge(v[hole[i]], v[hole[(i + 1) % hole.length]]);
    // The face the hole's loop closed: the one whose outline is the hole's.
    const holeIds = new Set(hole.map((i) => v[i].id));
    const q = kernelQuery(mesh)!;
    const pane = q.faceIds().find((id) => {
        const f = q.face(id)!;
        return f.outline.length === hole.length && f.outline.every((x) => holeIds.has(x));
    });
    if (!pane) throw new Error('no face fills the hole');
    mesh.deleteEntities(new Set([pane]));
    return { mesh, v };
}

const crease = (mesh: HalfEdgeMesh, a: Vector3, b: Vector3) => {
    const q = kernelQuery(mesh)!;
    const r = readFoldSheet(q, q.faceIds());
    if (!r.ok) throw new Error(r.reason);
    const at = (p: Vector3) => r.sheet.vertexIds.findIndex((id) => q.position(id)!.every((x, k) => Math.abs(x - p.getComponent(k)) < 1e-12));
    const s = at(a), e = at(b);
    const c = r.sheet.creases.find((k) => (k.start === s && k.end === e) || (k.start === e && k.end === s));
    if (!c) throw new Error('no such crease');
    return c.edgeId;
};

describe('a hole in one panel', () => {
    // A 4 × 4 square creased along x = −1; a window [0.5, 1.5] × [−0.5, 0.5] in the right panel.
    const build = () => holed(
        [[-2, -2], [-1, -2], [2, -2], [2, 2], [-1, 2], [-2, 2], [0.5, -0.5], [0.5, 0.5], [1.5, 0.5], [1.5, -0.5]],
        [0, 1, 2, 3, 4, 5],
        [6, 7, 8, 9],
        [[1, 4]],
    );

    it('reads as a sheet whose panel has a hole, and needs no loop round it', () => {
        const { mesh } = build();
        const q = kernelQuery(mesh)!;
        const r = readFoldSheet(q, q.faceIds());
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.sheet.panelHoles.flat().length).toBe(1);
        expect(r.sheet.holeLoops).toHaveLength(0);
    });

    it('folds along a line clear of it, the window turning with its panel', () => {
        const { mesh, v } = build();
        const q = kernelQuery(mesh)!;
        const ground = q.faceIds().find((id) => q.face(id)!.holes.length === 0)!;
        const plan = planFold(q, { faceIds: q.faceIds(), groundFaceId: ground, angles: [{ edgeId: crease(mesh, v[1].position, v[4].position), degrees: 90 }] });
        expect(plan.ok && plan.outcome).toBe('reached');
        if (!plan.ok) return;
        const p = plan.solver.positions();
        const at = (vertex: { id: string }) => {
            const i = plan.sheet.vertexIds.indexOf(vertex.id);
            return new Vector3(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
        };
        // A right angle about x = −1: x − (−1) becomes height.
        for (const k of [6, 7, 8, 9]) {
            const rest = v[k].position;
            const now = at(v[k]);
            expect(Math.abs(now.x + 1)).toBeLessThan(1e-9);
            expect(Math.abs(now.z)).toBeCloseTo(rest.x + 1, 9);
            expect(now.y).toBeCloseTo(rest.y, 9);
        }
    });
});

describe('a hole the panels stand round', () => {
    // A 4 × 4 frame round a 2 × 2 hole, creased across its top and bottom bars.
    const frame = (bottomX: number) => holed(
        [[-2, -2], [bottomX, -2], [2, -2], [2, 2], [0, 2], [-2, 2], [-1, -1], [bottomX, -1], [1, -1], [1, 1], [0, 1], [-1, 1]],
        [0, 1, 2, 3, 4, 5],
        [6, 7, 8, 9, 10, 11],
        [[10, 4], [1, 7]],
    );

    it('reads one loop round the hole', () => {
        const { mesh } = frame(0);
        const q = kernelQuery(mesh)!;
        const r = readFoldSheet(q, q.faceIds());
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.sheet.panelIds).toHaveLength(2);
        expect(r.sheet.holeLoops).toHaveLength(1);
        expect(r.sheet.holeLoops[0].entries).toHaveLength(2);
        expect(new RigidFoldSolver(r.sheet).degreesOfFreedom()).toBe(1);
    });

    it('folds on its one line: the far crease follows the driven one', () => {
        const { mesh, v } = frame(0);
        const q = kernelQuery(mesh)!;
        const top = crease(mesh, v[10].position, v[4].position);
        const bottom = crease(mesh, v[1].position, v[7].position);
        const plan = planFold(q, { faceIds: q.faceIds(), angles: [{ edgeId: top, degrees: 90 }] });
        expect(plan.ok && plan.outcome).toBe('reached');
        if (!plan.ok) return;
        const deg = (id: string) => (plan.solver.angle(plan.sheet.creaseByEdge.get(id)!) * 180) / Math.PI;
        expect(Math.abs(deg(top))).toBeCloseTo(90, 6);
        expect(Math.abs(deg(bottom))).toBeCloseTo(90, 6);
        expect(plan.solver.spread()).toBeLessThan(1e-9);
    });

    it('does not fold when its creases do not line up: the loop round the hole locks it', () => {
        const { mesh, v } = frame(0.5);
        const q = kernelQuery(mesh)!;
        const r = readFoldSheet(q, q.faceIds());
        expect(r.ok && new RigidFoldSolver(r.sheet).degreesOfFreedom()).toBe(0);
        const plan = planFold(q, { faceIds: q.faceIds(), angles: [{ edgeId: crease(mesh, v[10].position, v[4].position), degrees: 90 }] });
        expect(plan.ok).toBe(false);
        expect(!plan.ok && plan.code).toBe('locked');
    });
});
