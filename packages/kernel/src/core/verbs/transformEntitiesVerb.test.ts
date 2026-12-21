/**
 * `planTransform` and `transformEntities`.
 *
 * - the plan is pure (the mesh is not touched, and planning twice answers the same);
 * - the commit makes what the plan said: the same ids removed, the same counts made,
 *   every surviving vertex where the plan's result puts it;
 * - (the commit builds what the host's Move, Rotate and Scale verbs build:
 *   a host test);
 * - the id rule: a weld keeps the end that moves (the dragged corner), and the
 *   preview leaves the weld open, the edge squeezed to zero length;
 * - the typed refusals, with the mesh untouched.
 */
import { Matrix4, Vector3 } from '../math/linear';
import { meshOf } from '../half-edge/ModelTable';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MeshHistory, meshVerbContext } from '../commands/MeshHistory';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { box as drawnBox, drawFin, finCorners } from '../half-edge/DrawnFin.testutil';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { FRAMES, box } from '../half-edge/PlaneResolve.testutil';
import { roofedBox, vertexAt } from '../half-edge/BendResolve.testutil';
import { RADIAL_FRAMES } from '../half-edge/RadialFixtures.testutil';
import { about, transformCases, translation } from './transformEntitiesVerb.testutil';
import { planTransform, transformEntities, type TransformParams, type TransformPlan, type TransformRun } from './transformEntitiesVerb';
import type { VerbError } from './VerbCore';

const json = (mesh: HalfEdgeMesh) => JSON.stringify(mesh.toJSON());
const F = FRAMES[0];

function isPlan(p: TransformPlan | VerbError): p is TransformPlan {
    return 'preview' in p;
}

function plan(mesh: HalfEdgeMesh, { options, ...params }: TransformRun): TransformPlan {
    const p = planTransform(mesh, params, options);
    if (!isPlan(p)) throw new Error(`refused: ${p.code} ${p.message}`);
    return p;
}


/** Every vertex the two meshes share, at the same place. */
function expectSamePositions(a: HalfEdgeMesh, b: HalfEdgeMesh, tol = 1e-9): void {
    for (const [id, v] of a.vertices) {
        const w = b.vertices.get(id);
        if (!w) continue;
        expect(v.position.distanceTo(w.position), id).toBeLessThan(tol);
    }
}

/** The geometry, without the ids a commit makes fresh: sorted vertex positions and face corner counts. */
function shape(mesh: HalfEdgeMesh): { points: string[]; faces: number[] } {
    const r = (x: number) => (Math.abs(x) < 5e-10 ? 0 : x).toFixed(9);
    return {
        points: [...mesh.vertices.values()].map((v) => `${r(v.position.x)} ${r(v.position.y)} ${r(v.position.z)}`).sort(),
        faces: [...mesh.faces.values()].map((f) => mesh.getFaceVertices(f, 'all').length).sort(),
    };
}

let refusals = 0;
beforeEach(() => {
    refusals = 0;
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => { refusals++; });
});
afterEach(() => {
    expect(refusals).toBe(0);
    _resetMeshPostconditionGate();
});

const CASES = transformCases(F);

describe('planTransform is pure, and transformEntities makes what it plans', () => {
    for (const c of CASES) {
        it(c.name, async () => {
            const mesh = c.build();
            const ids = c.ids(mesh);
            const params: TransformRun = { entityIds: ids, matrix: c.matrix(mesh), options: c.bend ? { bend: c.bend } : {} };
            const before = json(mesh);
            const p = plan(mesh, params);
            expect(json(mesh)).toBe(before);
            expect(p.unchanged).toBe(false);
            const again = plan(mesh, params);
            expect(json(mesh)).toBe(before);
            expect(again.removed).toEqual(p.removed);
            expect(again.createdCounts).toEqual(p.createdCounts);
            expect(again.welds).toEqual(p.welds);
            expect([...again.positions]).toEqual([...p.positions]);
            expect(shape(meshOf(again.preview))).toEqual(shape(meshOf(p.preview)));

            const ctx = meshVerbContext(mesh, new MeshHistory());
            const r = await transformEntities(ctx, { ...params, imprint: false });
            expect(r.error).toBeUndefined();
            expect(r.ok).toBe(true);
            expect(validateMesh(mesh)).toEqual([]);
            expect(r.removed).toEqual(p.removed);
            expect({ vertices: r.created.vertices.length, halfEdges: r.created.halfEdges.length, faces: r.created.faces.length }).toEqual(p.createdCounts);
            for (const [id, at] of p.positions) {
                const v = mesh.vertices.get(id);
                if (v) expect(v.position.distanceTo(new Vector3(...at)), id).toBeLessThan(1e-9);
            }
            if (p.welds.length === 0) {
                expect(shape(meshOf(p.preview))).toEqual(shape(mesh));
                expectSamePositions(meshOf(p.preview), mesh);
            }

            // One step; undo returns the mesh exactly.
            const after = json(mesh);
            expect(ctx.commandManager.undo()).toBe(true);
            expect(json(mesh)).toBe(before);
            expect(ctx.commandManager.redo()).toBe(true);
            expect(json(mesh)).toBe(after);
        });
    }
});

describe('the id rule: a weld keeps the corner that moves, and the preview leaves it open', () => {
    it('a box\'s top corner slid onto the next: the dragged corner keeps its id', () => {
        const mesh = box(F);
        const dragged = vertexAt(mesh, F, 1, 1, 1);
        const other = vertexAt(mesh, F, -1, 1, 1);
        const p = plan(mesh, { entityIds: [dragged.id], matrix: translation(-2, 0, 0) });
        expect(p.welds).toHaveLength(1);
        expect(p.welds[0].keepId).toBe(dragged.id);
        expect(p.welds[0].dropId).toBe(other.id);
        const edge = mesh.halfEdges.get(p.welds[0].edgeId)!;
        expect(new Set([edge.vertex.id, edge.twin!.vertex.id])).toEqual(new Set([dragged.id, other.id]));
        expect(p.removed.vertices).toEqual([other.id]);
        expect(new Set(p.removed.halfEdges)).toEqual(new Set([edge.id, edge.twin!.id]));
        expect(p.removed.faces).toEqual([]);
        expect(p.note).toBe('The edge closes up: its ends join');
        // The preview keeps both corners, one on the other.
        const a = meshOf(p.preview).vertices.get(dragged.id)!;
        const b = meshOf(p.preview).vertices.get(other.id)!;
        expect(a.position.distanceTo(b.position)).toBeLessThan(1e-9);
        expect(meshOf(p.preview).vertices.size).toBe(8);
    });

    for (const [name, f] of Object.entries(RADIAL_FRAMES)) {
        it(`a box corner moved onto the fin standing on it, ${name}`, async () => {
            const mesh = drawnBox(f);
            const c = finCorners(f, 0, 2);
            drawFin(mesh, new MeshHistory(), c, [0, 1, 2, 3]);
            const tol = 1e-9 * f.s;
            const corner = mesh.findVertexAt(c[1], tol)!;
            const finTop = mesh.findVertexAt(c[2], tol)!;
            const d = c[2].clone().sub(c[1]);
            const params: TransformParams = { entityIds: [corner.id], matrix: translation(d.x, d.y, d.z) };
            const p = plan(mesh, params);
            expect(p.welds.map((w) => [w.keepId, w.dropId])).toEqual([[corner.id, finTop.id]]);
            expect(meshOf(p.preview).vertices.has(corner.id)).toBe(true);
            expect(meshOf(p.preview).vertices.has(finTop.id)).toBe(true);
            expect(meshOf(p.preview).vertices.get(corner.id)!.position.distanceTo(meshOf(p.preview).vertices.get(finTop.id)!.position)).toBeLessThan(tol);

            const r = await transformEntities(meshVerbContext(mesh), { ...params, imprint: false });
            expect(r.ok).toBe(true);
            expect(mesh.vertices.has(corner.id)).toBe(true);
            expect(mesh.vertices.has(finTop.id)).toBe(false);
            expect(r.removed).toEqual(p.removed);
            expect(r.value?.welds).toEqual(p.welds);
            expect(validateMesh(mesh)).toEqual([]);
        });
    }

    it('a split corner keeps its id; the new corner and its edge are new', async () => {
        const mesh = roofedBox(F);
        const roof = [vertexAt(mesh, F, 1, 1, 1).id, vertexAt(mesh, F, 1, -1, 1).id].sort();
        const params: TransformRun = {
            entityIds: [vertexAt(mesh, F, 1, 1, 0).id, vertexAt(mesh, F, 1, -1, 0).id],
            matrix: about(new Vector3(1, 0, 0), new Matrix4().makeRotationZ(0.2)),
            options: { bend: 'flat' },
        };
        const p = plan(mesh, params);
        expect(p.bend).toBe('flat');
        expect(p.splits.map((x) => x.vertexId).sort()).toEqual(roof);
        expect(p.removed).toEqual({ vertices: [], halfEdges: [], faces: [] });
        expect(p.createdCounts).toEqual({ vertices: 2, halfEdges: 4, faces: 0 });
        expect(p.note).toBe('New edges keep the corners flat');
        const r = await transformEntities(meshVerbContext(mesh), { ...params, imprint: false });
        expect(r.ok).toBe(true);
        for (const id of roof) expect(mesh.vertices.has(id)).toBe(true);
        for (const s of p.splits) {
            const fresh = r.created.vertices.map((id) => mesh.vertices.get(id)!).find((v) => v.position.distanceTo(new Vector3(...s.position)) < 1e-9);
            expect(fresh, s.vertexId).toBeDefined();
        }
        expect(r.value?.splits).toEqual(p.splits);
    });

    it('a fold\'s crease is a new soft edge; the creased face keeps its id on one piece', async () => {
        const mesh = box(F);
        const params: TransformRun = { entityIds: [vertexAt(mesh, F, 1, 1, 1).id], matrix: translation(0, 0, 0.4), options: { bend: 'fold' } };
        const p = plan(mesh, params);
        expect(p.bend).toBe('fold');
        expect(p.creases).toHaveLength(1);
        expect(p.readings.foldVariantCount).toBeGreaterThan(1);
        expect(p.removed.faces).toEqual([]);
        expect(p.createdCounts).toEqual({ vertices: 0, halfEdges: 2, faces: 1 });
        const r = await transformEntities(meshVerbContext(mesh), { ...params, imprint: false });
        expect(r.ok).toBe(true);
        const crease = mesh.halfEdges.get(r.created.halfEdges[0])!;
        expect(crease.isSoft).toBe(true);
        expect(new Set([crease.vertex.id, crease.twin!.vertex.id])).toEqual(new Set(p.creases[0]));
    });
});

describe('refusals leave the mesh untouched', () => {
    const refusalOf = (mesh: HalfEdgeMesh, params: TransformParams): string => {
        const p = planTransform(mesh, params);
        return isPlan(p) ? 'planned' : p.code;
    };

    it('operands and matrices', async () => {
        const mesh = box(F);
        const before = json(mesh);
        const corner = vertexAt(mesh, F, 1, 1, 1).id;
        expect(refusalOf(mesh, { entityIds: [], matrix: translation(1, 0, 0) })).toBe('nothing-to-transform');
        expect(refusalOf(mesh, { entityIds: ['nope'], matrix: translation(1, 0, 0) })).toBe('unknown-entity');
        expect(refusalOf(mesh, { entityIds: [corner], matrix: new Matrix4().makeScale(-1, 1, 1) })).toBe('reflects');
        expect(refusalOf(mesh, { entityIds: [corner], matrix: new Matrix4().makeScale(1, 1, 0) })).toBe('degenerate-matrix');
        const projective = new Matrix4();
        projective.elements[3] = 0.5;
        expect(refusalOf(mesh, { entityIds: [corner], matrix: projective })).toBe('not-affine');
        expect(refusalOf(mesh, { entityIds: [corner], matrix: translation(Number.NaN, 0, 0) })).toBe('invalid-operands');
        expect(refusalOf(mesh, { entityIds: [corner], matrix: translation(1e8, 0, 0) })).toBe('too-far');
        // An identity plans nothing, and the commit refuses it.
        const id = planTransform(mesh, { entityIds: [corner], matrix: new Matrix4() });
        expect(isPlan(id) && id.unchanged).toBe(true);
        const ctx = meshVerbContext(mesh);
        const r = await transformEntities(ctx, { entityIds: [corner], matrix: new Matrix4() });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('no-change');
        const bad = await transformEntities(ctx, { entityIds: ['nope'], matrix: translation(1, 0, 0) });
        expect(bad.error?.code).toBe('unknown-entity');
        expect(ctx.commandManager.canUndo()).toBe(false);
        expect(json(mesh)).toBe(before);
    });

    it('a map that keeps unit volume but flattens one direction is degenerate (review)', () => {
        const mesh = box(F);
        const corner = vertexAt(mesh, F, 1, 1, 1).id;
        expect(refusalOf(mesh, { entityIds: [corner], matrix: new Matrix4().makeScale(1e-14, 1e7, 1e7) })).toBe('degenerate-matrix');
    });

    it('a bend the re-solve refuses comes back with its reason', async () => {
        // Turned too far for a split either way.
        const mesh = roofedBox(F);
        const before = json(mesh);
        const params: TransformRun = {
            entityIds: [vertexAt(mesh, F, 1, 1, 0).id, vertexAt(mesh, F, 1, -1, 0).id],
            matrix: about(new Vector3(1, 0, 0), new Matrix4().makeRotationZ(1.2)),
            options: { bend: 'flat' },
        };
        const p = planTransform(mesh, { entityIds: params.entityIds, matrix: params.matrix }, params.options);
        expect(isPlan(p) ? 'planned' : p.code).toBe('needs-new-edge');
        const r = await transformEntities(meshVerbContext(mesh), params);
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe((p as VerbError).code);
        expect(json(mesh)).toBe(before);
    });
});

describe('a map whose linear part is nearly the identity, far from the origin (review)', () => {
    it('moves what it plans: a 5e-7 turn about the origin moves a box at 1e6 by half a unit', async () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(1e6, 0, 0), max: new Vector3(1e6 + 2, 1, 3) });
        const ids = [...mesh.faces.keys()];
        const params: TransformParams = { entityIds: ids, matrix: new Matrix4().makeRotationZ(5e-7) };
        const p = plan(mesh, params);
        expect(p.unchanged).toBe(false);
        const r = await transformEntities(meshVerbContext(mesh), params);
        expect(r.error).toBeUndefined();
        for (const [id, [x, y, z]] of p.positions) {
            const v = mesh.vertices.get(id)!.position;
            expect(Math.hypot(v.x - x, v.y - y, v.z - z)).toBeLessThan(1e-6);
        }
        // Every corner moved about half a unit across.
        for (const v of mesh.vertices.values()) expect(v.position.y).toBeGreaterThan(0.49);
    });
});
