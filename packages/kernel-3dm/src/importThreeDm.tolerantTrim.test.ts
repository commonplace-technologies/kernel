/**
 * The one tolerant entity the kernel has (ADR-041 amendment 2026-10-20):
 * an imported trimmed NURBS face's half-edge carries its trim curve and
 * the tolerance the reader measured (`paramTrim.tolerance`). Here that
 * tolerance is wider than the patch band (1e-9 of the patch's size): the
 * solid of `importThreeDm.trimmedConsumers.test.ts`, its top surface
 * raised by a thousandth of a millimeter (a tenth of the file's
 * tolerance), so each of its edges strays from it by that much, and each
 * trim says so.
 *
 * A split edge keeps its trim, cut where the new vertex is, each piece
 * with the trim's tolerance. Before, `splitEdge` dropped it: the new
 * vertex was then judged at the patch band (validator rule 27(b)) and
 * failed, and an exact Boolean's result lost the trims of the edges it
 * split. The tolerance never grows. A cut across the straying edge ends
 * at a vertex on it; the other solid's vertex there becomes that vertex
 * when the result is sewn, so it is judged by the edge's tube too (owner
 * ruling 2026-11-13, amending ADR-041(b); it used to refuse).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { loadRhino3dm } from './rhino3dmLoad';
import { Vector3 } from 'three';
import { checkAndBuildThreeDm, readThreeDmFile } from './importThreeDm.testutil';
import { namedAttributes, newThreeDmFile, trimmedBumpBrep, p3 } from './threeDmFixtures.testutil';
import { computeSignedVolume, validateMesh } from '../../kernel/src/core/half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../../kernel/src/core/half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../../kernel/src/core/half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../../kernel/src/core/math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../../kernel/src/core/math/FaceIntersection';
import { HalfEdgeMesh } from '../../kernel/src/core/half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../../kernel/src/core/half-edge/CuboidBuilder';
import { exactBoolean } from '../../kernel/src/core/bsp/ExactBoolean';
import { meshDifference } from '../../kernel/src/core/bsp/MeshBoolean';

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

const trimmed = (m: HalfEdgeMesh) => [...m.halfEdges.values()].filter((h) => h.paramTrim);

/** A 2 × 2 m tower over one corner of the 3 m square top: 1 × 1 m of it inside. */
function tower(): HalfEdgeMesh {
    const box = new HalfEdgeMesh();
    addCuboidShell(box, { min: new Vector3(2, 2, -1), max: new Vector3(4, 4, 3) });
    return box;
}

describe('a trimmed face whose edges stray from its surface within their trims\' tolerance', () => {
    it('splitEdge keeps each half\'s trim and its tolerance, and the face still validates', async () => {
        const mesh = await solid(1e-3);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const he = trimmed(mesh).find((h) => h.face?.surface.kind === 'trimmed-patch' && h.vertex.position.z > -0.25)!;
        const mid = he.twin!.vertex.position.clone().lerp(he.vertex.position, 0.5);
        const M = mesh.splitEdge(he, mid);
        const halves = [...mesh.halfEdges.values()].filter((h) => (h.vertex === M || h.twin?.vertex === M) && h.face === he.face);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(halves).toHaveLength(2);
        for (const h of halves) expect(h.paramTrim?.tolerance).toBe(TRIM_TOL_M);
    }, T);

    it('the exact Boolean (ADR-118) keeps the trims of the edges it splits', async () => {
        const mesh = await solid(0);
        expect(trimmed(mesh)).toHaveLength(8);
        const r = exactBoolean(mesh, tower(), 'difference');
        if (r.kind !== 'exact') throw new Error(`${r.stage}/${r.reason}: ${r.message}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(4, 4);
        // Two edges of each trimmed face were split at the tower and their
        // corner pieces cut away; the pieces kept still carry their trims.
        const kept = trimmed(r.mesh);
        expect(kept).toHaveLength(8);
        for (const h of kept) expect(h.paramTrim!.tolerance).toBe(TRIM_TOL_M);
    }, T);

    it('a cut across a straying edge ends at a vertex on that edge, judged by its tube (ADR-041(b), amended 2026-11-13)', async () => {
        // Before the amendment the exact Boolean refused this cut: the
        // cutter's new vertex would have had to take the edge's tolerance.
        // It is the vertex on the edge once the result is sewn, so it holds
        // the edge's tube, and no tube grows.
        const mesh = await solid(1e-3);
        const r = exactBoolean(mesh, tower(), 'difference');
        if (r.kind !== 'exact') throw new Error(`${r.stage}/${r.reason}: ${r.message}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(4, 2);
        for (const h of trimmed(r.mesh)) expect(h.paramTrim!.tolerance).toBe(TRIM_TOL_M);
        // The BSP fallback still agrees.
        const d = meshDifference(mesh, tower());
        if (!d.ok) throw new Error(d.detail);
        expect(computeSignedVolume(d.mesh)).toBeCloseTo(computeSignedVolume(r.mesh), 2);
    }, T);
});
