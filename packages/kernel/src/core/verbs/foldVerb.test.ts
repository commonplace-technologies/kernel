/**
 * ADR-123 — Mark Crease and Fold as core verbs: Node, no store, the W13
 * gate on. Each is one undo step that undoes exactly, and each refusal is
 * typed with the mesh unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { fold, markCrease } from './foldVerb';
import { canRun } from '../kernelCanRun';
import { kernelQuery } from '../half-edge/KernelQuery';
import { FOLD_STEPS_LOST, storedFoldSteps } from '../folding/FoldSequence';
import { checkFlatFold } from '../folding/FoldChecks';
import { drawBulgingSheet } from '../folding/FoldSheet.curved.testutil';
import { activeMesh } from './VerbCore';
// (Loads the arrangement: a loop the edge closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

/** A Miura sheet of `n × n` panels at the top level of a new document. */
function miuraDoc(n = 3): { ctx: MeshHostContext; mesh: HalfEdgeMesh; at: (i: number, j: number) => Vertex } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const vs: Vertex[] = [];
    for (let i = 0; i <= n; i++) {
        for (let j = 0; j <= n; j++) vs.push(mesh.addVertex(new Vector3(i + (j % 2 === 1 ? 0.4 : 0), j, 0)));
    }
    // By id: a Fold commits through the command manager, which loads its
    // after-state into fresh objects, so a vertex held from before is not
    // the mesh's any more.
    const at = (i: number, j: number) => mesh.vertices.get(vs[i * (n + 1) + j].id)!;
    const outline: Vertex[] = [];
    for (let i = 0; i <= n; i++) outline.push(at(i, 0));
    for (let j = 1; j <= n; j++) outline.push(at(n, j));
    for (let i = n - 1; i >= 0; i--) outline.push(at(i, n));
    for (let j = n - 1; j >= 1; j--) outline.push(at(0, j));
    outline.forEach((v, k) => mesh.makeFaceEdge(v, outline[(k + 1) % outline.length]));
    for (let j = 1; j < n; j++) for (let i = 0; i < n; i++) mesh.makeFaceEdge(at(i, j), at(i + 1, j));
    for (let i = 1; i < n; i++) for (let j = 0; j < n; j++) mesh.makeFaceEdge(at(i, j), at(i, j + 1));
    return { ctx, mesh, at };
}

/**
 * One vertex O = (0, 0) met by three creases, which holds a rigid sheet
 * flat; the five-cornered panel spans 225° at O, so bending it draws a
 * diagonal from O.
 */
function closedCornerDoc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh; vs: Vertex[] } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const t = 2 * Math.tan((20 * Math.PI) / 180);
    const points: [number, number][] = [[-2, -2], [0, -2], [2, -2], [2, 2], [-2, 2], [-2, -t], [0, 0]];
    const vs = points.map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    for (let i = 0; i < 6; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 6]);
    for (const [a, b] of [[1, 6], [6, 4], [6, 5]]) mesh.makeFaceEdge(vs[a], vs[b]);
    return { ctx, mesh, vs };
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
/** The edge from `a` to `b`, by vertex id: an undo step rebuilds the mesh's objects from JSON. */
const edgeBetween = (mesh: HalfEdgeMesh, a: Vertex, b: Vertex) =>
    [...mesh.halfEdges.values()].find((h) => h.vertex.id === b.id && h.twin?.vertex.id === a.id)!.id;

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => {
    _resetMeshPostconditionGate();
});

describe('markCrease', () => {
    it('marks both halves of a crease as one undo step, and clears them', async () => {
        const { ctx, mesh, at } = miuraDoc();
        const edgeId = edgeBetween(mesh, at(1, 0), at(1, 1));
        const before = json(mesh);
        const marked = await markCrease(ctx, { edgeIds: [edgeId], kind: 'valley', degrees: 90 });
        expect(marked.ok).toBe(true);
        const h = mesh.halfEdges.get(edgeId)!;
        expect(h.crease).toEqual({ kind: 'valley', angle: 90 });
        expect(h.twin!.crease).toEqual({ kind: 'valley', angle: 90 });
        // Saved, and loaded back.
        expect(json(mesh)).toContain('"crease"');
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
        ctx.commandManager.redo();
        expect(mesh.halfEdges.get(edgeId)!.crease).toEqual({ kind: 'valley', angle: 90 });
        const cleared = await markCrease(ctx, { edgeIds: [edgeId], kind: 'none' });
        expect(cleared.ok).toBe(true);
        expect(mesh.halfEdges.get(edgeId)!.crease).toBeUndefined();
    });

    it('refuses an edge on the boundary, and a mark that changes nothing', async () => {
        const { ctx, mesh, at } = miuraDoc();
        const boundary = edgeBetween(mesh, at(0, 0), at(1, 0));
        const before = json(mesh);
        const refused = await markCrease(ctx, { edgeIds: [boundary], kind: 'mountain' });
        expect(refused.ok).toBe(false);
        if (!refused.ok) expect(refused.error?.code).toBe('not-a-crease');
        expect(json(mesh)).toBe(before);
        const crease = edgeBetween(mesh, at(1, 0), at(1, 1));
        expect((await markCrease(ctx, { edgeIds: [crease], kind: 'mountain' })).ok).toBe(true);
        const again = await markCrease(ctx, { edgeIds: [crease], kind: 'mountain' });
        expect(again.ok).toBe(false);
        if (!again.ok) expect(again.error?.code).toBe('nothing-to-mark');
    });
});

describe('fold', () => {
    it('folds a Miura sheet by one crease, moving vertices only, as one undo step that passes the validator', async () => {
        const { ctx, mesh, at } = miuraDoc();
        const counts = () => [mesh.vertices.size, mesh.halfEdges.size, mesh.faces.size];
        const startCounts = counts();
        const before = json(mesh);
        const faceIds = [...mesh.faces.keys()];
        const driven = edgeBetween(mesh, at(1, 1), at(1, 2));
        const result = await fold(ctx, { faceIds, angles: [{ edgeId: driven, degrees: 100 }] });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value!.outcome).toBe('reached');
        expect(Math.abs(result.value!.angles[mesh.halfEdges.get(driven)!.id] ?? result.value!.angles[mesh.halfEdges.get(driven)!.twin!.id])).toBeCloseTo(100, 6);
        expect(result.value!.movedVertexIds.length).toBeGreaterThan(0);
        // A rigid fold is certified: the sheet still folds from its sheet (plan 202 K7 §6 rule 5).
        expect(result.value!.sheet).toBe('kept');
        expect(counts()).toEqual(startCounts);
        expect(result.created).toEqual({ vertices: [], halfEdges: [], faces: [] });
        expect(validateMesh(mesh)).toEqual([]);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('folds every marked crease towards its mark, and back to flat', async () => {
        const { ctx, mesh, at } = miuraDoc();
        const n = 3;
        for (let i = 0; i <= n; i++) {
            for (let j = 0; j <= n; j++) {
                if (i > 0 && i < n && j < n) {
                    const kind = i % 2 === 0 ? 'mountain' : 'valley';
                    await markCrease(ctx, { edgeIds: [edgeBetween(mesh, at(i, j), at(i, j + 1))], kind });
                }
                if (j > 0 && j < n && i < n) {
                    const kind = (i + j) % 2 === 1 ? 'mountain' : 'valley';
                    await markCrease(ctx, { edgeIds: [edgeBetween(mesh, at(i, j), at(i + 1, j))], kind });
                }
            }
        }
        const faceIds = [...mesh.faces.keys()];
        const half = await fold(ctx, { faceIds, progress: 0.5 });
        expect(half.ok).toBe(true);
        if (half.ok) expect(half.value!.outcome).toBe('reached');
        const zs = [...mesh.vertices.values()].map((v) => v.position.z);
        expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(0.3);
        expect(validateMesh(mesh)).toEqual([]);
        const flat = await fold(ctx, { faceIds, progress: 0 });
        expect(flat.ok).toBe(true);
        // Flat again: every vertex back in one plane, the ground panel's
        // (the largest panel, which a folded sheet's rounding may pick
        // differently, so the plane need not be z = 0).
        const face = [...mesh.faces.values()][0];
        const corners = mesh.getFaceVertices(face);
        const normal = mesh.computePathNormal(corners).normalize();
        for (const v of mesh.vertices.values()) {
            expect(Math.abs(v.position.clone().sub(corners[0].position).dot(normal))).toBeLessThan(1e-6);
        }
    });

    it('folds a sheet shut, in half to ±180°, and to a mark\'s default angle: its panels lie on each other', async () => {
        for (const degrees of [180, -180, undefined]) {
            const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
            const mesh = activeMesh(ctx);
            const vs = [[-1, 0], [0, 0], [1, 0], [1, 1], [0, 1], [-1, 1]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
            vs.forEach((v, k) => mesh.makeFaceEdge(v, vs[(k + 1) % vs.length]));
            mesh.makeFaceEdge(vs[1], vs[4]);
            const crease = edgeBetween(mesh, vs[1], vs[4]);
            const faceIds = [...mesh.faces.keys()];
            const before = json(mesh);
            const result = degrees === undefined
                ? (await markCrease(ctx, { edgeIds: [crease], kind: 'valley' }), await fold(ctx, { faceIds, progress: 1 }))
                : await fold(ctx, { faceIds, angles: [{ edgeId: crease, degrees }] });
            expect(result.ok).toBe(true);
            if (!result.ok) return;
            expect(result.value!.outcome).toBe('reached');
            expect(Math.abs(Object.values(result.value!.angles)[0])).toBeCloseTo(180, 6);
            // The free corners meet: (-1, 0) and (-1, 1) land on (1, 0) and (1, 1).
            for (const [a, b] of [[0, 2], [5, 3]]) {
                expect(mesh.vertices.get(vs[a].id)!.position.distanceTo(mesh.vertices.get(vs[b].id)!.position)).toBeLessThan(1e-9);
            }
            expect(validateMesh(mesh, undefined, { checkFlatOverlap: true })).toEqual([]);
            if (degrees !== undefined) {
                ctx.commandManager.undo();
                expect(json(mesh)).toBe(before);
            }
        }
    });

    it('refuses a sheet that is not one, and a crease that is not the sheet\'s, leaving the mesh unchanged', async () => {
        const { ctx, mesh, at } = miuraDoc();
        const faceIds = [...mesh.faces.keys()];
        const before = json(mesh);
        const boundary = edgeBetween(mesh, at(0, 0), at(1, 0));
        const notCrease = await fold(ctx, { faceIds, angles: [{ edgeId: boundary, degrees: 45 }] });
        expect(notCrease.ok).toBe(false);
        if (!notCrease.ok) expect(notCrease.error?.code).toBe('unknown-crease');
        const empty = await fold(ctx, { faceIds: ['nope'], angles: [{ edgeId: boundary, degrees: 45 }] });
        expect(empty.ok).toBe(false);
        if (!empty.ok) expect(empty.error?.code).toBe('unknown-face');
        expect(json(mesh)).toBe(before);
    });

    it('with a material, refuses a sheet its plate cannot be made of, and reads crease joints by either half (ADR-135 T5)', async () => {
        const { ctx, mesh, vs } = closedCornerDoc();
        const faceIds = [...mesh.faces.keys()];
        const driven = edgeBetween(mesh, vs[1], vs[6]);
        const before = json(mesh);
        // Three bends meet at O: a bent plate needs a relief there.
        const bent = await fold(ctx, { faceIds, angles: [{ edgeId: driven, degrees: 30 }], material: { thickness: 0.05, side: 'middle' } });
        expect(bent.ok).toBe(false);
        if (!bent.ok) expect(bent.error?.code).toBe('plate');
        // Hinged there (each crease named by the half running into O), the plate is made, and the sheet still locks.
        const creases = [[1, 6], [4, 6], [5, 6]].map(([a, b]) => ({ edgeId: edgeBetween(mesh, vs[a], vs[b]), joint: 'hinge' as const }));
        const hinged = await fold(ctx, { faceIds, angles: [{ edgeId: driven, degrees: 30 }], material: { thickness: 0.05, side: 'middle', creases } });
        expect(hinged.ok).toBe(false);
        if (!hinged.ok) expect(hinged.error?.code).toBe('locked');
        expect(json(mesh)).toBe(before);
    });

    it('bends a panel to free a closed vertex: the diagonal it bent along becomes an edge, as one undo step', async () => {
        const { ctx, mesh, vs } = closedCornerDoc();
        const faceIds = [...mesh.faces.keys()];
        const driven = edgeBetween(mesh, vs[1], vs[6]);
        const before = json(mesh);
        const rigid = await fold(ctx, { faceIds, angles: [{ edgeId: driven, degrees: 30 }] });
        expect(rigid.ok).toBe(false);
        if (!rigid.ok) expect(rigid.error?.code).toBe('locked');
        expect(json(mesh)).toBe(before);

        const faces = mesh.faces.size;
        const bent = await fold(ctx, { faceIds, angles: [{ edgeId: driven, degrees: 30 }], bend: true });
        expect(bent.ok).toBe(true);
        if (!bent.ok) return;
        const { bentEdgeIds, angles } = bent.value!;
        expect(bentEdgeIds.length).toBeGreaterThan(0);
        expect(bent.value!.sheet).toBe('unchecked');
        // Only the diagonals that bent: one more face for each.
        expect(mesh.faces.size).toBe(faces + bentEdgeIds.length);
        for (const id of bentEdgeIds) {
            const h = mesh.halfEdges.get(id)!;
            expect(h.face && h.twin?.face).toBeTruthy();
            expect(Math.abs(angles[id])).toBeGreaterThan(1e-3);
        }
        expect(Object.keys(angles).some((id) => id.startsWith('virtual:'))).toBe(false);
        expect(validateMesh(mesh)).toEqual([]);
        // The bent faces are flat again, now as triangles.
        const zs = [...mesh.vertices.values()].map((v) => v.position.z);
        expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(0.1);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });
});

describe('followMarks names no motion (MCP testing, 2026-12-04)', () => {
    it('alone it is refused as nothing-to-fold, pointing at progress: 1, which folds every mark', async () => {
        const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        const vs = [[-1, 0], [0, 0], [1, 0], [1, 1], [0, 1], [-1, 1]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        vs.forEach((v, k) => mesh.makeFaceEdge(v, vs[(k + 1) % vs.length]));
        mesh.makeFaceEdge(vs[1], vs[4]);
        const crease = edgeBetween(mesh, vs[1], vs[4]);
        const faceIds = [...mesh.faces.keys()];
        expect((await markCrease(ctx, { edgeIds: [crease], kind: 'valley', degrees: 90 })).ok).toBe(true);
        const before = json(mesh);
        for (const checkOnly of [true, false]) {
            const alone = await fold(ctx, { faceIds, followMarks: true }, { checkOnly });
            expect(alone.error?.code).toBe('nothing-to-fold');
            expect(alone.error?.message).toMatch(/followMarks only chooses.*progress: 1/);
        }
        expect(json(mesh)).toBe(before);
        const all = await fold(ctx, { faceIds, followMarks: true, progress: 1 });
        expect(all.ok).toBe(true);
        expect(Object.values(all.value!.angles)[0]).toBeCloseTo(-90, 6);
    });
});

describe('the checks alone (canRun) refuse what the commit refuses before it solves (review)', () => {
    it('fold: a crease not the sheet\'s, no angles, a ground face not the sheet\'s, a material that cannot be plated; markCrease: nothing to mark', async () => {
        const { ctx, mesh, at } = miuraDoc();
        const faceIds = [...mesh.faces.keys()];
        const boundary = edgeBetween(mesh, at(0, 0), at(1, 0));
        const crease = edgeBetween(mesh, at(1, 0), at(1, 1));
        const corner = closedCornerDoc();
        const cornerFaces = [...corner.mesh.faces.keys()];
        const cornerCrease = edgeBetween(corner.mesh, corner.vs[1], corner.vs[6]);
        const cases: [MeshHostContext, Parameters<typeof fold>[1], string][] = [
            [ctx, { faceIds, angles: [{ edgeId: boundary, degrees: 45 }] }, 'unknown-crease'],
            [ctx, { faceIds }, 'nothing-to-fold'],
            [ctx, { faceIds, groundFaceId: 'nope', angles: [{ edgeId: crease, degrees: 45 }] }, 'unknown-face'],
            [ctx, { faceIds, groundFaceId: 'nope', reshape: { vertexId: at(1, 1).id, to: [1, 1, 1] } }, 'unknown-face'],
            [corner.ctx, { faceIds: cornerFaces, angles: [{ edgeId: cornerCrease, degrees: 30 }], material: { thickness: 0.05, side: 'middle' } }, 'plate'],
        ];
        for (const [c, params, code] of cases) {
            const asked = await fold(c, params, { checkOnly: true });
            expect(asked.error?.code, code).toBe(code);
            expect((await fold(c, params)).error?.code, code).toBe(code);
        }
        expect((await markCrease(ctx, { edgeIds: [crease], kind: 'mountain' })).ok).toBe(true);
        const again = await markCrease(ctx, { edgeIds: [crease], kind: 'mountain' }, { checkOnly: true });
        expect(again.error?.code).toBe('nothing-to-mark');
        expect((await markCrease(ctx, { edgeIds: [crease], kind: 'valley' }, { checkOnly: true })).ok).toBe(true);
    });

    it('fold: a ground face in the model but not among the folded faces is not-in-operand, one not in the model unknown-face', async () => {
        const { ctx, mesh, at } = miuraDoc();
        const q = kernelQuery(mesh)!;
        const left = q.faceIds().find((id) => q.face(id)!.outline.includes(at(0, 0).id))!;
        const faceIds = q.faceIds().filter((id) => id !== left);
        const crease = edgeBetween(mesh, at(1, 1), at(2, 1));
        const before = json(mesh);
        for (const [groundFaceId, code] of [[left, 'not-in-operand'], ['nope', 'unknown-face']] as const) {
            const params = { faceIds, groundFaceId, angles: [{ edgeId: crease, degrees: 45 }] };
            expect((await fold(ctx, params, { checkOnly: true })).error?.code, code).toBe(code);
            expect((await canRun(ctx, 'fold', params)).ok).toBe(false);
            expect((await fold(ctx, params)).error?.code, code).toBe(code);
        }
        expect(json(mesh)).toBe(before);
    });
});

describe('Fold on a sheet with a curved side', () => {
    it('folds a sheet with a curved side on its straight crease, the curve turning with its panel', async () => {
        const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        const v = drawBulgingSheet(mesh);
        const q0 = kernelQuery(mesh)!;
        const arc = q0.edgeIds().find((id) => q0.edge(id)!.curve === 'arc')!;
        const crease = q0.edgeIds().find((id) => q0.edge(id)!.faceIds.length === 2)!;
        const ground = q0.faceIds().find((id) => q0.face(id)!.outline.includes(v.a.id))!;
        const before = JSON.stringify(mesh.toJSON());
        const r = await fold(ctx, { faceIds: q0.faceIds(), groundFaceId: ground, angles: [{ edgeId: crease, degrees: 90 }] });
        expect(r.ok && r.value!.outcome).toBe('reached');
        const q = kernelQuery(mesh)!;
        // The bulge's tip, (3, 0, 0) at rest, turned a right angle about x = 0.
        const tip = q.edgePointAt(arc, 0.5)!;
        expect(Math.abs(tip[0])).toBeLessThan(1e-9);
        expect(tip[1]).toBeCloseTo(0, 9);
        expect(Math.abs(tip[2])).toBeCloseTo(3, 9);
        // Its ends are the panel's corners, where they went.
        const ends = [q.edgePointAt(arc, 0)!, q.edgePointAt(arc, 1)!];
        for (const p of ends) expect(Math.abs(p[2])).toBeCloseTo(2, 9);
        expect(validateMesh(mesh, '+1', { expectClosed: false })).toEqual([]);
        ctx.commandManager.undo();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});

const stepsOf = (mesh: HalfEdgeMesh) => {
    const q = kernelQuery(mesh)!;
    return storedFoldSteps(q, q.faceIds());
};
const degrees = (a: number) => (a * 180) / Math.PI;

// A sheet's fold steps stored on its creases (`HalfEdge.foldSteps`).
describe('fold steps stored on the creases', () => {
    it('appends a step per Fold, on both halves; undo takes it off and save carries it', async () => {
        const { ctx, mesh, at } = miuraDoc();
        const faceIds = [...mesh.faces.keys()];
        const driven = edgeBetween(mesh, at(1, 1), at(1, 2));
        const flat = json(mesh);
        expect(stepsOf(mesh)).toMatchObject({ ok: true, steps: [] });

        const first = await fold(ctx, { faceIds, angles: [{ edgeId: driven, degrees: 60 }] });
        if (!first.ok) throw new Error(first.error?.message);
        const afterFirst = json(mesh);
        const second = await fold(ctx, { faceIds, angles: [{ edgeId: driven, degrees: 120 }] });
        if (!second.ok) throw new Error(second.error?.message);

        for (const [edgeId, d] of Object.entries(second.value!.angles)) {
            const h = mesh.halfEdges.get(edgeId)!;
            expect(h.foldSteps).toHaveLength(2);
            expect(h.twin!.foldSteps).toEqual(h.foldSteps);
            expect(h.foldSteps![0]).toBeCloseTo(first.value!.angles[edgeId], 9);
            expect(h.foldSteps![1]).toBeCloseTo(d, 9);
        }
        const read = stepsOf(mesh);
        if (!read.ok) throw new Error(read.reason);
        expect(read.steps).toHaveLength(2);
        read.sheet.creases.forEach((c, i) => expect(degrees(read.steps[1].angles[i])).toBeCloseTo(second.value!.angles[c.edgeId], 9));

        // Saved and loaded: the same record.
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(json(mesh)));
        expect(json(loaded)).toBe(json(mesh));
        const back = stepsOf(loaded);
        expect(back.ok && back.steps.length).toBe(2);

        // A FOLD file carries them as frames: a host test.

        ctx.commandManager.undo();
        expect(json(mesh)).toBe(afterFirst);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(flat);
        expect(flat).not.toContain('foldSteps');
    });

    it('loads a document saved without fold steps unchanged, as a sheet with none', () => {
        const { mesh } = miuraDoc();
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(json(mesh)));
        expect(json(loaded)).toBe(json(mesh));
        expect([...loaded.halfEdges.values()].some((h) => h.foldSteps)).toBe(false);
        expect(stepsOf(loaded)).toMatchObject({ ok: true, steps: [] });
    });

    it('reads a crease drawn after a step as flat at it, and appends it on the next Fold', async () => {
        const { ctx, mesh, at } = miuraDoc();
        const driven = edgeBetween(mesh, at(1, 1), at(1, 2));
        const first = await fold(ctx, { faceIds: [...mesh.faces.keys()], angles: [{ edgeId: driven, degrees: 40 }] });
        if (!first.ok) throw new Error(first.error?.message);
        // A diagonal across the corner panel, which does not move.
        const diagonal = mesh.makeFaceEdge(at(0, 0), at(1, 1));
        const read = stepsOf(mesh);
        if (!read.ok) throw new Error(read.reason);
        expect(read.steps).toHaveLength(1);
        const k = read.sheet.creaseByEdge.get(kernelQuery(mesh)!.edgeIdOf(diagonal.id)!)!;
        expect(read.steps[0].angles[k]).toBe(0);

        const second = await fold(ctx, { faceIds: [...mesh.faces.keys()], angles: [{ edgeId: driven, degrees: 80 }] });
        if (!second.ok) throw new Error(second.error?.message);
        const h = mesh.halfEdges.get(diagonal.id)!;
        expect(h.foldSteps).toHaveLength(2);
        expect(h.foldSteps![0]).toBe(0);
    });

    it('keeps the steps of a folded crease split in two: each part has the angle the crease had', async () => {
        const { ctx, mesh, at } = miuraDoc();
        const driven = edgeBetween(mesh, at(1, 1), at(1, 2));
        const first = await fold(ctx, { faceIds: [...mesh.faces.keys()], angles: [{ edgeId: driven, degrees: 50 }] });
        if (!first.ok) throw new Error(first.error?.message);
        const h = mesh.halfEdges.get(driven)!;
        mesh.splitEdge(h, h.vertex.position.clone().add(h.twin!.vertex.position).multiplyScalar(0.5));
        const read = stepsOf(mesh);
        if (!read.ok) throw new Error(read.reason);
        expect(read.steps).toHaveLength(1);
    });

    it('says the sheet no longer folds from its sheet when its creases disagree, and the next Fold starts the record again', async () => {
        const { ctx, mesh, at } = miuraDoc();
        const driven = edgeBetween(mesh, at(1, 1), at(1, 2));
        const first = await fold(ctx, { faceIds: [...mesh.faces.keys()], angles: [{ edgeId: driven, degrees: 50 }] });
        if (!first.ok) throw new Error(first.error?.message);
        // As a sheet joined from two folded apart would: one crease with a step more.
        const h = mesh.halfEdges.get(driven)!;
        h.foldSteps = [...h.foldSteps!, 10];
        h.twin!.foldSteps = [...h.foldSteps];
        expect(stepsOf(mesh)).toMatchObject({ ok: false, reason: 'steps-lost', message: FOLD_STEPS_LOST });
        expect(FOLD_STEPS_LOST).toContain('no longer folds from its sheet');

        // Two steps whose angles do not close at a vertex.
        h.foldSteps = [50, 0];
        h.twin!.foldSteps = [50, 0];
        for (const e of mesh.halfEdges.values()) if (e !== h && e !== h.twin && e.foldSteps) e.foldSteps = [...e.foldSteps.slice(0, 1), e.foldSteps[0]];
        expect(stepsOf(mesh)).toMatchObject({ ok: false, reason: 'steps-lost' });

        const again = await fold(ctx, { faceIds: [...mesh.faces.keys()], angles: [{ edgeId: driven, degrees: 70 }] });
        if (!again.ok) throw new Error(again.error?.message);
        const read = stepsOf(mesh);
        if (!read.ok) throw new Error(read.reason);
        // The state it started from (folded, no stored step), then where it ended.
        expect(read.steps).toHaveLength(2);
        read.sheet.creases.forEach((c, i) => expect(degrees(read.steps[1].angles[i])).toBeCloseTo(again.value!.angles[c.edgeId], 9));
    });

    it('goes to a stored step as a whole state, leaving the steps as they were; refuses a step it does not have', async () => {
        const { ctx, mesh, at } = miuraDoc();
        const faceIds = [...mesh.faces.keys()];
        const driven = edgeBetween(mesh, at(1, 1), at(1, 2));
        for (const d of [45, 90]) {
            const r = await fold(ctx, { faceIds, angles: [{ edgeId: driven, degrees: d }] });
            if (!r.ok) throw new Error(r.error?.message);
        }
        const kept = mesh.halfEdges.get(driven)!.foldSteps;
        const back = await fold(ctx, { faceIds, step: 1 });
        if (!back.ok) throw new Error(back.error?.message);
        expect(back.value!.angles[driven] ?? back.value!.angles[mesh.halfEdges.get(driven)!.twin!.id]).toBeCloseTo(kept![0], 4);
        expect(mesh.halfEdges.get(driven)!.foldSteps).toEqual(kept);
        const flat = await fold(ctx, { faceIds, step: 0 });
        if (!flat.ok) throw new Error(flat.error?.message);
        for (const d of Object.values(flat.value!.angles)) expect(Math.abs(d)).toBeLessThan(1e-4);
        const none = await fold(ctx, { faceIds, step: 3 });
        expect(none.ok).toBe(false);
        if (!none.ok) expect(none.error?.code).toBe('no-such-step');
    });
});

describe('reshape a folded sheet', () => {
    it.each([false, true])('drags a vertex of a folded Miura sheet: one undo step, still developable (flat-foldable kept: %s), steps dropped', async (flatFoldable) => {
        const { ctx, mesh, at } = miuraDoc();
        const faceIds = [...mesh.faces.keys()];
        const driven = edgeBetween(mesh, at(1, 1), at(1, 2));
        const folded = await fold(ctx, { faceIds, angles: [{ edgeId: driven, degrees: 60 }] });
        if (!folded.ok) throw new Error(folded.error?.message);
        const before = json(mesh);
        const groundFaceId = [...mesh.faces.values()].find((f) => kernelQuery(mesh)!.face(f.id)!.outline.includes(at(0, 0).id))!.id;
        const corner = mesh.vertices.get(at(3, 3).id)!;
        const to: [number, number, number] = [corner.position.x + 0.1, corner.position.y - 0.1, corner.position.z + 0.2];
        const r = await fold(ctx, { faceIds, groundFaceId, reshape: { vertexId: corner.id, to, flatFoldable } });
        if (!r.ok) throw new Error(r.error?.message);
        expect(r.value!.movedVertexIds).toContain(corner.id);
        // Panels change shape: still developable, but no longer the sheet it folded from.
        expect(r.value!.sheet).toBe('lost');
        expect(r.value!.sheetLoss).toBe('no longer folds from its sheet');
        expect(validateMesh(mesh)).toEqual([]);
        expect([...mesh.halfEdges.values()].some((h) => h.foldSteps)).toBe(false);
        const check = checkFlatFold(kernelQuery(mesh)!, faceIds);
        if (!check.ok) throw new Error(check.message);
        expect(check.problems.filter((p) => p.check === 'developable' || (flatFoldable && p.check === 'kawasaki'))).toEqual([]);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('refuses a vertex of the panel holding still, leaving the mesh unchanged', async () => {
        const { ctx, mesh, at } = miuraDoc();
        const faceIds = [...mesh.faces.keys()];
        const groundFaceId = [...mesh.faces.values()].find((f) => kernelQuery(mesh)!.face(f.id)!.outline.includes(at(0, 0).id))!.id;
        const before = json(mesh);
        const r = await fold(ctx, { faceIds, groundFaceId, reshape: { vertexId: at(0, 0).id, to: [0, 0, 1] } });
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.error?.code).toBe('fixed-vertex');
        expect(json(mesh)).toBe(before);
    });
});
