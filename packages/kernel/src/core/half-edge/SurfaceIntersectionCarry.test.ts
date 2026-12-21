/**
 * Decision (2026-11-16): a flat face bounded by the exact
 * intersection of two rail pairs (a `surface-intersection` edge, ADR-106)
 * is pulled out of its solid exactly, as one bounded by a
 * `patch-intersection` edge is (`PatchIntersectionCarry`): the top edge is
 * the edge's copy with both surfaces translated, and the wall between them
 * is ruled on the two. A `trim-rim` edge is carried the same way.
 *
 * The solid is a frustum with a window cut into a pocket by the exact
 * Boolean: the pocket's two jambs meet the cone in hyperbolas
 * (`surface-intersection` edges). A jamb pulled into the pocket adds the
 * prism it sweeps, `area × d`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { SurfaceIntersectionCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import { computeMassProperties } from './MassProperties';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { computeFaceSurfaceArea } from './FaceArea';
import { raiseRefusal } from './PatchPush';
import { extrudeFaceNormal } from './CurvedSurfaceBuilders';
import { carriedCopy } from './PatchIntersectionCarry';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { tessellateHalfEdge } from './EdgeTessellation';
import { rowSheet } from './RowEdge.testutil';
import { loadExactBooleanEngine, meshDifference } from '../bsp/MeshBoolean';
import { setExactBooleanFirst } from '../bsp/ExactBooleanFlag';
import { localBox, monogonHost } from '../bsp/TrimmedRailRefit.testutil';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { loadKernel } from '../kernelLoad';

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const T = 300_000;

beforeAll(async () => {
    await loadKernel();
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadExactBooleanEngine()]);
    setExactBooleanFirst(true);
}, 120_000);
afterAll(() => setExactBooleanFirst(null));

const isJamb = (m: HalfEdgeMesh, f: Face) =>
    f.surface.kind === 'planar' && m.getFaceHalfEdges(f, 'all').some((h) => h.curve.type === 'surface-intersection');

/** The frustum with its pocket, as JSON, and its jambs' ids. */
function pocketed(): { json: unknown; jambs: string[] } {
    const host = monogonHost('frustum', { radius: 5, height: 8, taper: 0.6 });
    const r = meshDifference(host.mesh, localBox(host, V(-1, 2, 3), V(1, 7, 5)), { refitCurvedFaces: true });
    if (!r.ok) throw new Error(`Boolean failed: ${r.reason}`);
    const jambs = [...r.mesh.faces.values()].filter((f) => isJamb(r.mesh, f)).map((f) => f.id);
    return { json: r.mesh.toJSON(), jambs };
}

describe('Pull a flat face bounded by a surface-intersection edge', () => {
    it('is no longer refused, and sweeps an exact ruled wall to a translated copy of the edge', () => {
        const { json, jambs } = pocketed();
        expect(jambs).toHaveLength(2);
        const impl = surfaceIntersectionImplOrNull()!;
        for (const id of jambs) {
            const mesh = new HalfEdgeMesh();
            mesh.fromJSON(json as Parameters<HalfEdgeMesh['fromJSON']>[0]);
            const jamb = mesh.faces.get(id)!;
            const d = 0.2;
            expect(raiseRefusal(jamb, false)).toBeNull();
            const area = computeFaceSurfaceArea(mesh, jamb);
            const n = extrudeFaceNormal(mesh, jamb);
            const before = computeMassProperties(mesh).volume ?? NaN;
            const base = mesh.getFaceHalfEdges(jamb, 'all').find((h) => h.curve.type === 'surface-intersection')!.curve as SurfaceIntersectionCurve;

            const out: { topFace?: Face } = {};
            mesh.extrudeFace(jamb, d, out);
            // `extrudeFace` alone lays the side walls it sweeps on the walls
            // beside the face, wound against them: rule 20 reads that as a fold
            // (on by default since 2026-11-26). The push joins such walls
            // (`grownFaceLaidOnFace`); this test reads the primitive, so rule 20
            // is off here.
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkCoplanarFold: false })).toEqual([]);
            const added = (computeMassProperties(mesh).volume ?? NaN) - before;
            expect(Math.abs(added - area * d)).toBeLessThan(1e-8 * area * d);

            // The top loop's copy: its own curve, every point the base's moved by `d·n`.
            const copies = mesh.getFaceHalfEdges(out.topFace!, 'all').filter((h) => h.curve.type === 'surface-intersection');
            expect(copies).toHaveLength(1);
            const copy = copies[0].curve as SurfaceIntersectionCurve;
            expect(copy).not.toBe(base);
            const ts = [0, 0.21, 0.5, 0.86, 1];
            const a = impl.pointsAt(base, ts), b = impl.pointsAt(copy, ts);
            for (let i = 0; i < ts.length; i++) expect(b[i].distanceTo(a[i].addScaledVector(n, d))).toBeLessThan(1e-9);

            // Read back from a document.
            const loaded = new HalfEdgeMesh();
            loaded.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
            expect(validateMesh(loaded, '+1', { expectClosed: true, checkCoplanarFold: false })).toEqual([]);
        }
    }, T);
});

describe('carriedCopy of a trim rim', () => {
    it('is its own curve, and moved with its positions it is the rim translated', () => {
        const { mesh, rowEdges } = rowSheet();
        const h = rowEdges[0];
        if (h.curve.type !== 'trim-rim') throw new Error('expected a row edge');
        const by = V(0.3, -1.1, 0.7);
        const moved: Vector3[] = [];
        const copy = carriedCopy(h.curve, moved, []);
        expect(copy).not.toBe(h.curve);
        const at = tessellateHalfEdge(h, 1e-6, mesh);
        for (const p of moved) p.add(by);
        h.curve = copy;
        const after = tessellateHalfEdge(h, 1e-6, mesh);
        expect(after.length).toBe(at.length);
        // The vertices did not move: only the interior is the rim's.
        for (let i = 1; i < at.length - 1; i++) expect(after[i].distanceTo(at[i].clone().add(by))).toBeLessThan(1e-12 * 10);
    });
});
