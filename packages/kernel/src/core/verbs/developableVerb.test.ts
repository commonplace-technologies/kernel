/**
 * Make Developable, Developable Brush and Tangent Developable as core
 * verbs: headless (Node, no store), through the W13
 * gate, one undo step each, typed refusals with the model unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { chainFixtures } from '../math/DevelopableChain.testutil';
import {
    developableBrush,
    developableBrushParams,
    makeDevelopable,
    makeDevelopableParams,
    TANGENT_DEVELOPABLE_DEGENERATE_MESSAGE,
    tangentDevelopable,
    tangentDevelopableParams,
} from './developableVerb';
import { activeMesh } from './VerbCore';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';

type P3 = [number, number, number];

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    return { ctx, mesh: activeMesh(ctx) };
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
const tuple = (p: Vector3): P3 => [p.x, p.y, p.z];
const controls = (c: BezierCurve) => c.controls.map(tuple) as [P3, P3, P3, P3];
const counts = (m: HalfEdgeMesh) => ({ V: m.vertices.size, E: m.halfEdges.size / 2, F: m.faces.size });

/** A space cubic (not planar), the rail / directrix every case draws. */
const RAIL: [P3, P3, P3, P3] = [[0, 0, 0], [1, 1, 0], [2, 1, 0.5], [3, 0, 1]];

// The first verb in a file loads its kernel chunks (dynamic imports).
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

/** One committed verb is one undo step that puts the mesh back. */
function undoesInOneStep(ctx: MeshHostContext, mesh: HalfEdgeMesh, before: string, name: string): void {
    expect(ctx.commandManager.recentSteps(10)).toEqual([name]);
    ctx.commandManager.undo();
    expect(json(mesh)).toBe(before);
    expect(ctx.commandManager.canUndo()).toBe(false);
}

describe('makeDevelopable', () => {
    it('makes a cylindrical developable-bezier patch from one rail, in one undo step', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await makeDevelopable(ctx, makeDevelopableParams.parse({
            kind: 'rail',
            rail: RAIL,
            family: { kind: 'cylindrical', offset: [0, 0, 2] },
        }));
        expect(r.ok).toBe(true);
        const face = mesh.faces.get(r.value!.faceId)!;
        expect(face.surface.kind).toBe('developable-bezier');
        expect(counts(mesh)).toEqual({ V: 4, E: 4, F: 1 });
        // The partner rail is the rail moved by the offset.
        const zs = [...mesh.vertices.values()].map((v) => v.position.z).sort((a, b) => a - b);
        expect(zs).toEqual([0, 1, 2, 3]);
        expect(validateMesh(mesh)).toEqual([]);
        undoesInOneStep(ctx, mesh, before, 'Make Developable');
    });

    it('a conic family converges on its apex', async () => {
        const { ctx, mesh } = doc();
        const r = await makeDevelopable(ctx, { kind: 'rail',
            rail: RAIL,
            family: { kind: 'conic', apex: [1.5, -3, 0], scale: 0.5 },
        });
        expect(r.ok).toBe(true);
        expect(mesh.faces.get(r.value!.faceId)?.surface.kind).toBe('developable-bezier');
        expect(validateMesh(mesh)).toEqual([]);
    });

    it.each([
        ['degenerate-ruling', { kind: 'rail' as const, rail: RAIL, family: { kind: 'cylindrical' as const, offset: [0, 0, 0] as P3 } }],
        ['degenerate-ruling', { kind: 'rail' as const, rail: RAIL, family: { kind: 'conic' as const, apex: [9, 9, 9] as P3, scale: 1 } }],
        // Scaled by -1 the partner lies across the apex: every ruling runs through it.
        ['degenerate-ruling', { kind: 'rail' as const, rail: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]] as [P3, P3, P3, P3], family: { kind: 'conic' as const, apex: [0, 0, 3.5] as P3, scale: -1 } }],
        ['degenerate-rail', { kind: 'rail' as const, rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [0, 0, 0]] as [P3, P3, P3, P3], family: { kind: 'cylindrical' as const, offset: [0, 0, 1] as P3 } }],
    ])('refuses %s, nothing changed', async (code, params) => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await makeDevelopable(ctx, params);
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe(code);
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });
});

describe('developableBrush', () => {
    it('a pair developable as a whole: one developable-bezier face, no notice, one undo step', async () => {
        const { ctx, mesh } = doc();
        const { railA, railB } = chainFixtures.wholeCylinder();
        const before = json(mesh);
        const r = await developableBrush(ctx, developableBrushParams.parse({ railA: controls(railA), railB: controls(railB) }));
        expect(r.ok).toBe(true);
        expect(r.value?.kind).toBe('developable-bezier');
        expect(r.value?.faceIds).toHaveLength(1);
        expect(mesh.faces.get(r.value!.faceIds[0])?.surface.kind).toBe('developable-bezier');
        expect(r.notices).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
        undoesInOneStep(ctx, mesh, before, 'Developable Brush');
    });

    it('a cylinder then a cone: a chain of two faces sharing a ruling, named in a status notice', async () => {
        const { ctx, mesh } = doc();
        const { railA, railB } = chainFixtures.cylinderThenCone();
        const before = json(mesh);
        const r = await developableBrush(ctx, { railA: controls(railA), railB: controls(railB) });
        expect(r.ok).toBe(true);
        expect(r.value?.kind).toBe('chain');
        expect(r.value!.faceIds.map((id) => mesh.faces.get(id)?.surface.kind)).toEqual(['developable-bezier', 'trimmed-rail']);
        expect(r.notices).toEqual([expect.objectContaining({ level: 'status', code: 'developableBrush.chain' })]);
        expect(r.notices[0].message).toMatch(/2 developable faces .*cylinder and cone/);
        const { V, E, F } = counts(mesh);
        expect(V - E + F).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
        undoesInOneStep(ctx, mesh, before, 'Developable Brush');
    });

    it('a twisted pair: the ruled fallback, with a warning that says why', async () => {
        const { ctx, mesh } = doc();
        const { railA, railB } = chainFixtures.twisted();
        const r = await developableBrush(ctx, { railA: controls(railA), railB: controls(railB) });
        expect(r.ok).toBe(true);
        expect(r.value?.kind).toBe('ruled');
        expect(r.notices).toEqual([expect.objectContaining({ level: 'warning', code: 'developableBrush.ruled-fallback' })]);
        expect(r.notices[0].message).toMatch(/a fitted chain would move the second rail by .*more than the tolerance/);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a slightly twisted pair, with a fit tolerance: paper faces on rail A, the second rail moved within it, said so', async () => {
        const { ctx, mesh } = doc();
        const { railA, railB } = chainFixtures.twisted();
        const [b0, b1, b2, b3] = railB.controls;
        const slight = { ...railB, controls: [b0, b1.clone().setZ(0.001), b2.clone().setZ(-0.001), b3] as typeof railB.controls };
        const before = json(mesh);
        const r = await developableBrush(ctx, developableBrushParams.parse({ railA: controls(railA), railB: controls(slight), fitTolerance: 1e-3 }));
        expect(r.ok).toBe(true);
        expect(r.value?.kind).toBe('fitted');
        expect(r.notices).toEqual([expect.objectContaining({ level: 'status', code: 'developableBrush.fitted' })]);
        expect(r.notices[0].message).toMatch(/No developable surface passes through both rails, so the second rail moved by at most/);
        const { developabilityCertificate, isPaperCertificate } = await import('../analysis/DevelopabilityCertificate');
        for (const id of r.value!.faceIds) expect(isPaperCertificate(developabilityCertificate(mesh, mesh.faces.get(id)!))).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        undoesInOneStep(ctx, mesh, before, 'Developable Brush');
    });

    it('rails meeting along a curved correspondence, with a fit tolerance: a fitted chain of paper faces, one undo step', async () => {
        const { ctx, mesh } = doc();
        const { railA, railB } = chainFixtures.curvedCone();
        const before = json(mesh);
        const r = await developableBrush(ctx, developableBrushParams.parse({ railA: controls(railA), railB: controls(railB), fitTolerance: 1e-3 }));
        expect(r.ok).toBe(true);
        expect(r.value?.kind).toBe('fitted');
        expect(r.notices).toEqual([expect.objectContaining({ level: 'status', code: 'developableBrush.fitted' })]);
        expect(r.notices[0].message).toMatch(/second rail moved by at most/);
        const { developabilityCertificate, isPaperCertificate } = await import('../analysis/DevelopabilityCertificate');
        expect(r.value!.faceIds.length).toBeGreaterThan(1);
        for (const id of r.value!.faceIds) expect(isPaperCertificate(developabilityCertificate(mesh, mesh.faces.get(id)!))).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        undoesInOneStep(ctx, mesh, before, 'Developable Brush');
    });

    it('a twisted pair, creased: paper cones on both rails exactly, folded along shared rulings, one undo step', async () => {
        const { ctx, mesh } = doc();
        const { railA, railB } = chainFixtures.twisted();
        const before = json(mesh);
        const r = await developableBrush(ctx, developableBrushParams.parse({ railA: controls(railA), railB: controls(railB), creased: true }));
        expect(r.ok).toBe(true);
        expect(r.value?.kind).toBe('creased');
        expect(r.value!.faceIds.length).toBeGreaterThanOrEqual(2);
        expect(r.notices).toEqual([expect.objectContaining({ level: 'status', code: 'developableBrush.creased' })]);
        expect(r.notices[0].message).toMatch(/cone faces were made that meet both rails exactly, folded along/);
        const { developabilityCertificate, isPaperCertificate } = await import('../analysis/DevelopabilityCertificate');
        for (const id of r.value!.faceIds) expect(isPaperCertificate(developabilityCertificate(mesh, mesh.faces.get(id)!))).toBe(true);
        // Both rails are kept exactly: their four corners are vertices of the result.
        const corners = [railA.controls[0], railA.controls[3], railB.controls[0], railB.controls[3]];
        for (const c of corners) expect([...mesh.vertices.values()].some((v) => v.position.distanceTo(c) < 1e-12)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        undoesInOneStep(ctx, mesh, before, 'Developable Brush');
    });

    it('creased asks nothing of a pair an exact chain spans', async () => {
        const { ctx } = doc();
        const { railA, railB } = chainFixtures.cylinderThenCone();
        const r = await developableBrush(ctx, developableBrushParams.parse({ railA: controls(railA), railB: controls(railB), creased: true }));
        expect(r.value?.kind).toBe('chain');
    });

    it('the same rails at the model tolerance: the ruled fallback says how far a fit would move rail B', async () => {
        const { ctx } = doc();
        const { railA, railB } = chainFixtures.curvedCone();
        const r = await developableBrush(ctx, { railA: controls(railA), railB: controls(railB) });
        expect(r.ok).toBe(true);
        expect(r.value?.kind).toBe('ruled');
        expect(r.notices[0].message).toMatch(/a fitted chain would move the second rail by .*more than the tolerance/);
    });

    it('a rail whose ends coincide: refused `degenerate-rail`, nothing changed', async () => {
        const { ctx, mesh } = doc();
        const { railB } = chainFixtures.wholeCylinder();
        const before = json(mesh);
        const r = await developableBrush(ctx, { railA: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [0, 0, 0]], railB: controls(railB) });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('degenerate-rail');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });
});

describe('tangentDevelopable', () => {
    it('makes a tangent-developable face over [0, farDistance], in one undo step', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await tangentDevelopable(ctx, tangentDevelopableParams.parse({ kind: 'tangent', directrix: RAIL, farDistance: 0.5 }));
        expect(r.ok).toBe(true);
        const face = mesh.faces.get(r.value!.faceId)!;
        expect(face.surface.kind).toBe('tangent-developable');
        if (face.surface.kind !== 'tangent-developable') throw new Error('kind');
        expect(face.surface.rulingRange).toEqual([0, 0.5]);
        expect(validateMesh(mesh)).toEqual([]);
        undoesInOneStep(ctx, mesh, before, 'Tangent Developable');
    });

    it.each([
        ['coincident controls', { kind: 'tangent' as const, directrix: [[1, 1, 0], [1, 1, 0], [1, 1, 0], [1, 1, 0]] as [P3, P3, P3, P3], farDistance: 1 }],
        ['an empty ruling range', { kind: 'tangent' as const, directrix: RAIL, nearDistance: 1, farDistance: 0.5 }],
        ['a handle on the start point', { kind: 'tangent' as const, directrix: [[0, 1.5, 0], [0, 1.5, 0], [2, 0, 0], [3, 0, 0]] as [P3, P3, P3, P3], farDistance: 0.5 }],
        ['a handle on the end point', { kind: 'tangent' as const, directrix: [[0, 0, 0], [1, 1, 0], [3, 0, 0], [3, 0, 0]] as [P3, P3, P3, P3], farDistance: 0.5 }],
    ])('%s: refused `degenerate-directrix`, nothing changed', async (_what, params) => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await tangentDevelopable(ctx, params);
        expect(r.ok).toBe(false);
        expect(r.error).toEqual({ code: 'degenerate-directrix', message: TANGENT_DEVELOPABLE_DEGENERATE_MESSAGE, kind: 'geometry' });
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('malformed parameters fail the schema', () => {
        expect(tangentDevelopableParams.safeParse({ directrix: RAIL, sMax: 0 }).success).toBe(false);
        expect(tangentDevelopableParams.safeParse({ directrix: RAIL.slice(0, 3), sMax: 1 }).success).toBe(false);
        expect(makeDevelopableParams.safeParse({ kind: 'rail' as const, rail: RAIL, family: { kind: 'spherical' } }).success).toBe(false);
    });
});
