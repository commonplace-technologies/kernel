/**
 * Fold to a whole state (a step of a fold sequence, as a FOLD file
 * records one): states the one-crease-at-a-time drive stops short of,
 * reached by folding the creases in an order found by search, or by
 * unfolding from the state; and a state neither reaches refused
 * (`no-rigid-path`), the sheet left as it was; and a state with paper
 * through paper refused as contact.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { kernelQuery } from '../half-edge/KernelQuery';
import { fold } from '../verbs/foldVerb';
import { activeMesh } from '../verbs/VerbCore';
import { readFoldSheet } from './FoldSheet';
import '../arrangement/ArrangementFaceSync';

/**
 * A sheet of unit squares, `cols × rows`, at the top level of a new
 * document; its creases are the grid's inner lines.
 */
function gridDoc(cols: number, rows: number): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const vs: Vertex[] = [];
    for (let i = 0; i <= cols; i++) for (let j = 0; j <= rows; j++) vs.push(mesh.addVertex(new Vector3(i, j, 0)));
    const at = (i: number, j: number) => vs[i * (rows + 1) + j];
    const outline: Vertex[] = [];
    for (let i = 0; i <= cols; i++) outline.push(at(i, 0));
    for (let j = 1; j <= rows; j++) outline.push(at(cols, j));
    for (let i = cols - 1; i >= 0; i--) outline.push(at(i, rows));
    for (let j = rows - 1; j >= 1; j--) outline.push(at(0, j));
    outline.forEach((v, k) => mesh.makeFaceEdge(v, outline[(k + 1) % outline.length]));
    for (let j = 1; j < rows; j++) for (let i = 0; i < cols; i++) mesh.makeFaceEdge(at(i, j), at(i + 1, j));
    for (let i = 1; i < cols; i++) for (let j = 0; j < rows; j++) mesh.makeFaceEdge(at(i, j), at(i, j + 1));
    return { ctx, mesh };
}

/**
 * Each crease of the sheet `mesh` holds, by edge id, with the angle
 * `angleOf` gives its midpoint (x, y) and whether it runs along y.
 */
function creaseAngles(mesh: HalfEdgeMesh, angleOf: (x: number, y: number, vertical: boolean) => number): { edgeId: string; degrees: number }[] {
    const q = kernelQuery(mesh)!;
    const read = readFoldSheet(q, q.faceIds());
    if (!read.ok) throw new Error(read.reason);
    const p = read.sheet.positions;
    return read.sheet.creases.map((c) => {
        const x = (p[c.start * 3] + p[c.end * 3]) / 2, y = (p[c.start * 3 + 1] + p[c.end * 3 + 1]) / 2;
        return { edgeId: c.edgeId, degrees: angleOf(x, y, Math.abs(p[c.start * 3] - p[c.end * 3]) < 1e-9) };
    });
}

/** The largest |angle − asked| over the creases after the fold, degrees. */
function miss(mesh: HalfEdgeMesh, angles: readonly { edgeId: string; degrees: number }[], got: Record<string, number>): number {
    void mesh;
    return Math.max(...angles.map((a) => Math.abs(Math.abs(got[a.edgeId]) === 180 && Math.abs(a.degrees) === 180 ? 0 : got[a.edgeId] - a.degrees)));
}

describe('Fold to a whole state', () => {
    beforeEach(() => setMeshPostconditionGate(true));
    afterEach(() => _resetMeshPostconditionGate());

    it('folds a strip into a stack: the creases in turn, since all at once the panels meet', async () => {
        const { ctx, mesh } = gridDoc(5, 1);
        // Spiral then zigzag: x = 1, 2 valleys, 3 a mountain, 4 a valley (all shut).
        const sign: Record<number, number> = { 1: -1, 2: -1, 3: 1, 4: -1 };
        const angles = creaseAngles(mesh, (x) => sign[Math.round(x)] * 180);
        const r = await fold(ctx, { faceIds: kernelQuery(activeMesh(ctx))!.faceIds(), angles, whole: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value!.outcome).toBe('reached');
        expect(miss(mesh, angles, r.value!.angles)).toBeLessThan(0.1);
        expect(validateMesh(activeMesh(ctx), undefined, { checkFlatOverlap: true })).toEqual([]);
    });

    it('folds a 3 × 3 map flat: one way first, then the other through the stack', async () => {
        const { ctx, mesh } = gridDoc(3, 3);
        // Lines along y valleys; lines along x change side at each crossing
        // (mountain, valley, mountain), as they must to fold through the stack.
        const angles = creaseAngles(mesh, (x, _y, vertical) => (vertical ? -180 : Math.round(x - 0.5) === 1 ? -180 : 180));
        const r = await fold(ctx, { faceIds: kernelQuery(activeMesh(ctx))!.faceIds(), angles, whole: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value!.outcome).toBe('reached');
        expect(miss(mesh, angles, r.value!.angles)).toBeLessThan(0.1);
    });

    it('refuses a map fold no layer order allows, and leaves the sheet flat', async () => {
        const { ctx, mesh } = gridDoc(3, 3);
        // Every line one side all along: the second way cannot fold through the stack.
        const angles = creaseAngles(mesh, (_x, _y, vertical) => (vertical ? -180 : 180));
        const r = await fold(ctx, { faceIds: kernelQuery(activeMesh(ctx))!.faceIds(), angles, whole: true });
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.error?.code).toBe('no-rigid-path');
        const q = kernelQuery(activeMesh(ctx))!;
        for (const id of q.vertexIds()) expect(Math.abs(q.position(id)![2])).toBeLessThan(1e-12);
    });

    it('rolls a strip into a square tube whose last panel lies on its first: valid paper', async () => {
        const { ctx, mesh } = gridDoc(5, 1);
        const angles = creaseAngles(mesh, () => -90);
        const r = await fold(ctx, { faceIds: kernelQuery(activeMesh(ctx))!.faceIds(), angles, whole: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value!.outcome).toBe('reached');
        expect(validateMesh(activeMesh(ctx), undefined, { checkFlatOverlap: true })).toEqual([]);
    });

    it('refuses a state with paper through paper as contact, at once: a strip rolled past itself', async () => {
        // Kernel 0.1.4–0.1.6 reached such a state by unfolding from it: the
        // unfold started with the crossing panels through each other, so it
        // left that pair out (the Folded Hypars 2 × 2 grid at 130°).
        const { ctx, mesh } = gridDoc(3, 1);
        // Both valleys at 170°: the third panel comes back down through the first.
        const angles = creaseAngles(mesh, () => -170);
        const r = await fold(ctx, { faceIds: kernelQuery(activeMesh(ctx))!.faceIds(), angles, whole: true });
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.error?.code).toBe('contact');
        const q = kernelQuery(activeMesh(ctx))!;
        for (const id of q.vertexIds()) expect(Math.abs(q.position(id)![2])).toBeLessThan(1e-12);
        // Passing through is still asked for by name.
        const passed = await fold(ctx, { faceIds: kernelQuery(activeMesh(ctx))!.faceIds(), angles, whole: true, contact: 'pass' });
        expect(passed.ok && passed.value!.outcome).toBe('reached');
    });
});
