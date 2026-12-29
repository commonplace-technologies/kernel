/**
 * ADR-126 D9 H0/H3: an imported shell's edges carry the tolerance the
 * reader measured, where D3 allows one. The solid of
 * `importThreeDm.tolerantTrim.test.ts` (the trimmed bump extruded and
 * capped, its top raised and its trims given a tolerance). And D5 at
 * import (H2): an edge already on both its faces loses its tolerance.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { loadRhino3dm } from './rhino3dmLoad';
import { checkAndBuildThreeDm, readThreeDmFile } from './importThreeDm.testutil';
import { namedAttributes, newThreeDmFile, trimmedBumpBrep, p3 } from './threeDmFixtures.testutil';
import { validateMesh } from '../../kernel/src/core/half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../../kernel/src/core/half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../../kernel/src/core/half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../../kernel/src/core/math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../../kernel/src/core/math/FaceIntersection';
import { HalfEdgeMesh, type HalfEdge } from '../../kernel/src/core/half-edge/HalfEdgeMesh';
import { Matrix4 } from 'three';
import { scaleTolerances } from '../../kernel/src/core/half-edge/EntityTolerance';
import { tightenEdges } from '../../kernel/src/core/half-edge/ToleranceTighten';
import { planOffset } from '../../kernel/src/core/half-edge/OffsetPlan';
import { scaleFor } from '../../kernel/src/core/math/ScaleRelativeTolerance';
import { Vector3 } from 'three';
import { exportPlacements } from '../../kernel-step/src/StepExporter';
import { partArgs, readStepFile, type StepFile, type StepValue } from '../../kernel/src/core/io/StepFile';
import { gridPoint, projectToGrid } from '../../kernel/src/core/math/GridSurface';

/* eslint-disable @typescript-eslint/no-explicit-any -- rhino3dm's runtime API */
let rh: any;
beforeAll(async () => {
    rh = await loadRhino3dm();
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

/** The trims' tolerance, in millimeters (the file's unit): 1.5e-6 m. */
const TRIM_TOL_MM = 1.5e-3;
const TRIM_TOL_M = TRIM_TOL_MM / 1000;
/** Patch walls are slow under load. */
const T = 300_000;

/**
 * The trimmed bump extruded and capped, read from a `.3dm`; its top
 * surface raised by `raiseMm` and its trims given {@link TRIM_TOL_MM}.
 */
async function solid(raiseMm: number): Promise<HalfEdgeMesh> {
    const doc = newThreeDmFile(rh);
    doc.objects.addBrep(trimmedBumpBrep(rh).faces.get(0).createExtrusion(new rh.LineCurve(p3([0, 0, 0]), p3([0, 0, -500])), true), namedAttributes(rh, 'Solid'));
    const read = await readThreeDmFile(doc.toByteArray(), { fileName: 'solid.3dm' });
    const ir = read.checked!.kept!;
    for (const d of ir.definitions) for (const h of d.shells ?? []) for (const f of h.faces) {
        if (!f.trims || !f.surface) continue;
        const top = Math.max(...f.surface.nurbs.controls.map((c) => c[2])) > 100;
        if (top) f.surface.nurbs.controls = f.surface.nurbs.controls.map((c) => [c[0], c[1], c[2] + raiseMm]);
        for (const loop of f.trims) for (const t of loop) t.tolerance = TRIM_TOL_MM;
    }
    const built = checkAndBuildThreeDm(ir, read.absoluteTolerance!, read.stats).built!;
    expect(built.map((b) => [b.status, b.shells, b.facetedShells])).toEqual([['built', 1, undefined]]);
    return built[0].mesh!;
}


const sides = (h: HalfEdge) => [h.face?.surface.kind, h.twin?.face?.surface.kind].sort().join('/');

describe('ADR-126 H0/H3: imported edges carry their measured tolerance', () => {
    it('each edge of the trimmed face takes its trims\' tolerance on both halves; the flat faces\' own edges stay exact', async () => {
        const mesh = await solid(1e-3);
        for (const h of mesh.halfEdges.values()) {
            if (sides(h) === 'planar/trimmed-patch') expect(h.tol).toBe(TRIM_TOL_M);
            else expect(h.tol).toBeUndefined();
        }
        expect([...mesh.vertices.values()].some((v) => v.tol !== undefined)).toBe(false);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    }, T);

    it('saved and loaded, the tolerances come back; scaled, they scale with the solid', async () => {
        const mesh = await solid(1e-3);
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(mesh.toJSON());
        expect([...loaded.halfEdges.values()].filter((h) => h.tol === TRIM_TOL_M)).toHaveLength(16);
        scaleTolerances(loaded, new Matrix4().makeScale(2, 2, 2));
        expect([...loaded.halfEdges.values()].filter((h) => h.tol === 2 * TRIM_TOL_M)).toHaveLength(16);
    }, T);

    it('with its top not raised, each edge lies on both its faces: import tightens it (D5, H2), and the trims keep their own tolerance', async () => {
        const mesh = await solid(0);
        expect([...mesh.halfEdges.values()].filter((h) => h.tol !== undefined)).toEqual([]);
        const trimmed = [...mesh.halfEdges.values()].filter((h) => h.paramTrim);
        expect(trimmed.length).toBeGreaterThan(0);
        for (const h of trimmed) expect(h.paramTrim!.tolerance).toBeCloseTo(TRIM_TOL_M, 12);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    }, T);

    it.each([
        ['is solved again as their exact intersection', 2e-6, true],
        ['stays tolerant where the intersection is outside its tube', 1e-7, false],
    ])('an edge bowed off the patch between ends on both faces %s (D5, second case)', async (_, tol, tightened) => {
        const mesh = await solid(0);
        const diag = scaleFor([...mesh.vertices.values()].map((v) => v.position));
        const h = [...mesh.halfEdges.values()].find((x) => sides(x) === 'planar/trimmed-patch' && x.curve.type === 'line')!;
        // Bow it within the flat face's plane, off the patch, by 1e-3 mm.
        const flat = h.face!.surface.kind === 'planar' ? h : h.twin!;
        const pts = mesh.getFaceHalfEdges(flat.face!, 'outer').map((x) => x.vertex.position);
        const n = new Vector3().subVectors(pts[1], pts[0]).cross(new Vector3().subVectors(pts[2], pts[0])).normalize();
        const [p0, p3] = [h.twin!.vertex.position, h.vertex.position];
        const off = new Vector3().crossVectors(n, new Vector3().subVectors(p3, p0)).normalize().multiplyScalar(1e-6);
        const third = (k: number) => p0.clone().lerp(p3, k / 3).add(off);
        const bowed = { type: 'rational-bezier-cubic' as const, controls: [p0.clone(), third(1), third(2), p3.clone()] as const, weights: [1, 1, 1, 1] as const };
        h.curve = h.twin!.curve = bowed;
        h.tol = h.twin!.tol = tol;
        expect(tightenEdges(mesh, [h], diag) === 0).toBe(tightened);
        expect(h.curve.type).toBe(tightened ? 'patch-intersection' : 'rational-bezier-cubic');
        expect(h.twin!.curve).toBe(h.curve);
        expect([h.tol, h.twin!.tol]).toEqual(tightened ? [undefined, undefined] : [tol, tol]);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const back = new HalfEdgeMesh(); back.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect(validateMesh(back, '+1', { expectClosed: true })).toEqual([]);
        expect([...back.halfEdges.values()].filter((x) => x.curve.type === 'patch-intersection').length).toBe(tightened ? 2 : 0);
        // Pulled out, the flat face grows: `extrudeFace` carries the intersection up (`PatchIntersectionCarry`).
        if (!tightened) return;
        expect(planOffset(mesh, flat.face!, 1e-3)).toMatchObject({ kind: 'grow' });
        mesh.extrudeFace(flat.face!, 1e-3);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    }, T);

    it.each([
        ['before a carve, is solved onto both faces, and its two edges made exact', 2e-6, true, true],
        ['before a carve, stays where it is, with its edges, when the faces meet outside its tube', 1e-7, true, false],
        ['on import, stays where the file put it, with its edges', 2e-6, false, false],
    ])('a vertex splitting an edge, off the patch in the flat face\'s plane, %s (D5, vertex case)', async (_, tol, carve, tightened) => {
        const mesh = await solid(0);
        const diag = scaleFor([...mesh.vertices.values()].map((v) => v.position));
        const h = [...mesh.halfEdges.values()].find((x) => sides(x) === 'planar/trimmed-patch' && x.curve.type === 'line')!;
        const flat = h.face!.surface.kind === 'planar' ? h : h.twin!;
        const patch = (flat.twin!.face!.surface as Extract<NonNullable<typeof flat.face>["surface"], { kind: 'trimmed-patch' }>).patch;
        const pts = mesh.getFaceHalfEdges(flat.face!, 'outer').map((x) => x.vertex.position);
        const n = new Vector3().subVectors(pts[1], pts[0]).cross(new Vector3().subVectors(pts[2], pts[0])).normalize();
        const [p0, p3] = [h.twin!.vertex.position.clone(), h.vertex.position.clone()];
        // Split at the middle, the new vertex moved 3e-7 off the patch within the plane, as an import writes a long edge in pieces.
        const off = new Vector3().crossVectors(n, new Vector3().subVectors(p3, p0)).normalize().multiplyScalar(3e-7);
        const mid = mesh.splitEdge(h, p0.clone().lerp(p3, 0.5));
        mid.position.add(off);
        const halves = [...mesh.halfEdges.values()].filter((x) => x.curve.type === 'line' && (x.vertex === mid || x.twin!.vertex === mid) && x.face === h.face);
        expect(halves).toHaveLength(2);
        for (const x of halves) {
            const [a, b] = [x.twin!.vertex.position, x.vertex.position];
            const third = (k: number) => a.clone().lerp(b, k / 3);
            x.curve = x.twin!.curve = { type: 'rational-bezier-cubic', controls: [a.clone(), third(1), third(2), b.clone()], weights: [1, 1, 1, 1] };
            x.tol = x.twin!.tol = tol;
        }
        expect(projectToGrid(patch, mid.position).dist).toBeGreaterThan(1e-7);
        const written = halves.map((x) => x.curve);
        expect(tightenEdges(mesh, halves, diag, undefined, carve)).toBe(tightened ? 0 : 2);
        expect(projectToGrid(patch, mid.position).dist).toBeLessThan(tightened ? 1e-12 : 1e-7 + 3e-7);
        for (const [i, x] of halves.entries()) {
            // Tightened, each edge is the patch's own line through the solved vertex.
            if (tightened) expect(x.curve).not.toBe(written[i]);
            else expect(x.curve).toBe(written[i]);
            expect([x.tol, x.twin!.tol]).toEqual(tightened ? [undefined, undefined] : [tol, tol]);
        }
        if (tightened) expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    }, T);

    it('written as STEP, each tolerant edge carries its trim on the patch as a PCURVE, run the way the edge does (D8)', async () => {
        const mesh = await solid(1e-3);
        const patches = [...mesh.faces.values()].flatMap((f) => (f.surface.kind === 'trimmed-patch' ? [f.surface.patch] : []));
        const tolerantEdges = [...mesh.halfEdges.values()].filter((h) => h.tol !== undefined && h.face?.surface.kind === 'trimmed-patch');
        const r = exportPlacements([{ mesh, world: new Matrix4() }], { projectName: 'Test', author: '', timestamp: new Date(0) });
        expect(r.summary.pcurves).toBe(tolerantEdges.length);
        expect(r.summary.tolerant).toBe(1);

        const file = readStepFile(r.text);
        const ref = (v: StepValue) => (v.k === 'ref' ? file.get(v.id)! : undefined);
        const point = (f: StepFile, v: StepValue): number[] => {
            const e = f.get((v as { id: number }).id)!;
            const coords = partArgs(e, 'CARTESIAN_POINT')![1] as { readonly items: readonly { v: number }[] };
            return coords.items.map((c) => c.v);
        };
        const curves = file.ofType('EDGE_CURVE').filter((e) => ref(e.args[3])?.type === 'SURFACE_CURVE');
        expect(curves).toHaveLength(tolerantEdges.length);
        for (const e of curves) {
            const ends = [e.args[1], e.args[2]].map((v) => new Vector3().fromArray(point(file, ref(v)!.args[1])));
            const sc = ref(e.args[3])!;
            const [pc] = (sc.args[2] as { readonly items: readonly StepValue[] }).items.map((v) => ref(v)!);
            const rep = ref(pc.args[2])!;
            const bs = ref((rep.args[1] as { readonly items: readonly StepValue[] }).items[0])!;
            const ctrl = ((partArgs(bs, 'B_SPLINE_CURVE') ?? partArgs(bs, 'B_SPLINE_CURVE_WITH_KNOTS')!.slice(1))[1] as { readonly items: readonly StepValue[] }).items;
            const uv = [ctrl[0], ctrl[ctrl.length - 1]].map((v) => point(file, v));
            // On one of the patches, each end of the trim at its end of the edge.
            const off = Math.min(...patches.map((g) => Math.max(...uv.map(([u, v], i) => gridPoint(g, u, v).distanceTo(ends[i])))));
            expect(off).toBeLessThan(10 * TRIM_TOL_M);
        }
    }, T);
});
