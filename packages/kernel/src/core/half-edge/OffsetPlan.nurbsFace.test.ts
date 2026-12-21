/**
 * ADR-035 — Offset (push) on a freeform face. Its exact
 * offset is no NURBS surface, so the face is shifted as it is
 * (`FreeformShift`): pulled out, moved along its facing direction with a
 * straight wall along each edge; pushed in, carved under by the solid that
 * same shift sweeps. Either way the volume changes by the shift's prism:
 * the face's area seen along the direction, times the distance. A loose
 * freeform sheet is pushed into a slab, that same prism (owner decision
 * 2026-12-21).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { FRAMES, frameBox, nurbsDomeBox } from '../bsp/GridSolids.testutil';
import { meshDifference } from '../bsp/MeshBoolean';
import { loadKernel } from '../kernelLoad';
import { densifiedOuterBoundary, planOffset } from './OffsetPlan';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { computeMassProperties } from './MassProperties';
import { isShiftableFreeform } from './FreeformShift';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';

beforeAll(async () => { await loadKernel(); }, 60_000);

const T = 300_000;
const freeformOf = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find(isShiftableFreeform)!;
const volume = (mesh: HalfEdgeMesh): number => computeMassProperties(mesh).volume ?? NaN;

/** The dome box with a notch cut from one side of its top: the dome is then a trimmed patch. */
function notchCut(): HalfEdgeMesh {
    const f = FRAMES[0];
    const box = frameBox(f, new Vector3(3.2, 1, 1), new Vector3(5, 2, 12));
    const r = meshDifference(nurbsDomeBox(f).mesh, box, { refitCurvedFaces: true });
    if (!r.ok) throw new Error(`Boolean failed: ${r.reason}`);
    return r.mesh;
}

async function push(json: ReturnType<HalfEdgeMesh['toJSON']>, distance: number) {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    mesh.fromJSON(json);
    const before = volume(mesh);
    const r = await pushFaceVerb(ctx, { faceId: freeformOf(mesh).id, distance });
    return { r, mesh, change: volume(mesh) - before };
}

describe('Offset (push) on a freeform face', () => {
    it('plans a pull out as a shift, and a push in as a carve', () => {
        const { mesh } = nurbsDomeBox(FRAMES[0]);
        const face = freeformOf(mesh);
        const out = planOffset(mesh, face, 0.5);
        expect(out.kind).toBe('patch-push');
        expect(out.kind === 'patch-push' && out.by?.length()).toBeCloseTo(0.5, 12);
        expect(planOffset(mesh, face, -0.5).kind).toBe('composer-carve');
    });

    it('shifts the face out and carves under it in by the same prism', async () => {
        const solid = nurbsDomeBox(FRAMES[0]);
        const d = 0.5;
        const out = await push(solid.mesh.toJSON(), d);
        expect(out.r.ok).toBe(true);
        expect(validateMesh(out.mesh, '+1', { expectClosed: true })).toEqual([]);
        // The shifted face is the same surface moved: its kind is kept.
        expect(isShiftableFreeform(freeformOf(out.mesh))).toBe(true);
        const inward = await push(solid.mesh.toJSON(), -d);
        expect(inward.r.ok).toBe(true);
        expect(validateMesh(inward.mesh, '+1', { expectClosed: true })).toEqual([]);
        // Out, the prism is the face's area seen along the direction: the
        // length of its boundary's vector area (the direction is that
        // vector's). In, the part of the swept solid inside the box is cut:
        // the box's walls stand square to the floor, the shift a little
        // off it, so a sliver of the prism lies outside.
        const area = new Vector3();
        const ring = densifiedOuterBoundary(solid.mesh, freeformOf(solid.mesh));
        ring.forEach((a, i) => area.add(a.clone().cross(ring[(i + 1) % ring.length]).multiplyScalar(0.5)));
        expect(Math.abs(out.change - area.length() * d)).toBeLessThan(1e-3 * out.change);
        expect(-inward.change).toBeLessThanOrEqual(out.change);
        expect(-inward.change).toBeGreaterThan(0.98 * out.change);
    }, T);

    it('shifts a trimmed region of a NURBS surface out, and carves under it in', async () => {
        const mesh = notchCut();
        const face = freeformOf(mesh);
        expect(face.surface.kind).toBe('trimmed-patch');
        // The notch's walls stand square to the floor; the facing direction
        // misses them by noise and is put into their planes (`shiftDirection`).
        for (const d of [0.4, -0.4]) {
            const out = await push(mesh.toJSON(), d);
            expect(out.r.ok, `${d}: ${JSON.stringify(out.r.error)}`).toBe(true);
            expect(validateMesh(out.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(Math.sign(out.change)).toBe(Math.sign(d));
            expect([...out.mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-patch')).toHaveLength(1);
        }
    }, T);

    it('pushes a loose NURBS sheet into a slab either way: the shift\'s prism', async () => {
        const { mesh } = nurbsDomeBox(FRAMES[0]);
        const sheet = new HalfEdgeMesh();
        const face = sheet.makeNurbsSurfaceBicubicFace((freeformOf(mesh).surface as { surface: Parameters<HalfEdgeMesh['makeNurbsSurfaceBicubicFace']>[0] }).surface)!;
        const area = new Vector3();
        const ring = densifiedOuterBoundary(sheet, face);
        ring.forEach((a, i) => area.add(a.clone().cross(ring[(i + 1) % ring.length]).multiplyScalar(0.5)));
        for (const d of [0.5, -0.5]) {
            const plan = planOffset(sheet, face, d);
            expect(plan.kind === 'patch-push' && plan.sheet).toBe(true);
            const out = await push(sheet.toJSON(), d);
            expect(out.r.ok, `${d}: ${JSON.stringify(out.r.error)}`).toBe(true);
            expect(validateMesh(out.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(Math.abs(volume(out.mesh) - area.length() * Math.abs(d))).toBeLessThan(1e-3 * area.length() * Math.abs(d));
        }
    }, T);
});
