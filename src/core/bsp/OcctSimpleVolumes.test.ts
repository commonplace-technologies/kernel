/**
 * Two OCCT `bop*_simple` cases whose results came back with every face
 * curved and every edge placed, but their volume off OCCT's.
 *
 * - `ZE2`: two cylinders of radius 1, height 4, axes crossing at right
 *   angles mid-height. They meet in two ellipses that cross where the
 *   walls touch. The BSP re-fit snapped the corner where the ellipses
 *   cross a facet's error along one branch, so the runs either side held
 *   points of both ellipses and stayed chains of chords: the faces were
 *   cylinders trimmed by chords, the volume 5e-4 off. A GEOMETRY defect:
 *   the measure matched the chorded faces exactly. The corner now goes to
 *   the crossing (`SharedCurveCrossing.ts`) and each run is one ellipse
 *   (`SectionEllipseRun.ts`) or the shared curve.
 * - `ZC5`: a tilted box with its corners cut off by a cylinder (the exact
 *   engine). Its geometry is exact, but the `trimmed-rail` area
 *   extrapolates from two chordings (Richardson), and an ellipse edge's
 *   two chord counts were each rounded up on their own: a short edge was
 *   one chord in both, and kept its whole sliver. A MEASUREMENT defect:
 *   the small cylinder faces 7e-5 of their area over, the volume 2.9e-6
 *   under. The second pass now halves the first's chords
 *   (`TrimmedRailAreaSamples.ts`).
 *
 * References: OpenCASCADE (cadquery-ocp 8.0.1.1.0) on the same operands,
 * and the closed forms where there is one (`16/3`, `16` for the common of
 * the two cylinders).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { loadExactBooleanEngine, meshDifference, meshIntersection, meshUnion, type BooleanResult } from './MeshBoolean';
import { emptyRefitReport } from './RefitReportStart';
import { monogonHost } from './TrimmedRailRefit.testutil';
import fixture from './OcctSimpleVolumes.fixture.json';

const load = (j: unknown): HalfEdgeMesh => { const m = new HalfEdgeMesh(); m.fromJSON(j as never); return m; };

beforeAll(async () => {
    await Promise.all([loadExactBooleanEngine(), loadFaceIntersectionSolver(), loadCurveIntersectionSolver(), loadDevelopedArcEvaluator()]);
});

const rel = (a: number, b: number): number => Math.abs(a - b) / Math.abs(b);

describe('OCCT bop*_simple ZE2: two equal cylinders crossing', () => {
    // `pcylinder b1 1 4; pcylinder b2 1 4; trotate b2 0 0 2 1 0 0 90;
    // … 0 1 0 60; … 0 0 1 120`: b2's axis (cos 30°, sin 30°, 0) through
    // (0, 0, 2). The operands as OCCT wrote them and the STEP reader read
    // them: where each wall's seam lies decides the facets, and with these
    // the BSP puts a vertex where the walls touch. (With other seams it
    // leaves a narrow neck of one wall there instead, a topology the
    // re-fit keeps: the corner is then not one point, and the runs stay
    // chorded.)
    const a = () => load(fixture.a);
    const b = () => load(fixture.b);
    const cases: Array<[string, (x: HalfEdgeMesh, y: HalfEdgeMesh, o: object) => BooleanResult, number, number]> = [
        ['common', meshIntersection, 16 / 3, 16],
        ['cut', meshDifference, 4 * Math.PI - 16 / 3, 10 * Math.PI],
        ['fuse', meshUnion, 8 * Math.PI - 16 / 3, 20 * Math.PI - 16],
    ];
    for (const [name, op, volume, area] of cases) {
        it(`${name}: every face curved, the crossing a vertex, the volume and area exact`, () => {
            const report = emptyRefitReport();
            const r = op(a(), b(), { refitCurvedFaces: true, refitReport: report });
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(report.stillFacetedCount).toBe(0);
            // Both points where the walls touch are vertices of the result.
            for (const x of [new Vector3(0.5, -Math.sqrt(3) / 2, 2), new Vector3(-0.5, Math.sqrt(3) / 2, 2)]) {
                const d = Math.min(...[...r.mesh.vertices.values()].map((v) => v.position.distanceTo(x)));
                expect(d).toBeLessThan(1e-9);
            }
            // No run between the two walls is left a chain of chords (a
            // closed band's own seam ruling, the face on both sides, is
            // straight).
            const walls = [...r.mesh.halfEdges.values()].filter((h) => h.face !== h.twin?.face
                && h.face?.surface.kind === 'trimmed-rail' && h.twin?.face?.surface.kind === 'trimmed-rail');
            expect(walls.length).toBeGreaterThan(0);
            expect(walls.filter((h) => h.curve.type === 'line').length).toBe(0);
            const mp = computeMassProperties(r.mesh);
            expect(rel(mp.volume!, volume)).toBeLessThan(1e-6);
            expect(rel(mp.area!, area)).toBeLessThan(1e-6);
        }, 120_000);
    }
});

describe('OCCT boptuc_simple ZC5: a tilted box less a cylinder', () => {
    it('measures the exact result as OCCT does', () => {
        // `pcylinder b1 1 2; box b2 0 0 -0.2 1.4 1.4 1.4; trotate b2 0 0 -0.2 -1 1 0 -45`.
        const cyl = monogonHost('cyl', { radius: 1, height: 2 }).mesh;
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, -0.2), max: new Vector3(1.4, 1.4, 1.2) });
        const turn = new Matrix4().makeTranslation(0, 0, -0.2)
            .multiply(new Matrix4().makeRotationAxis(new Vector3(-1, 1, 0).normalize(), -Math.PI / 4))
            .multiply(new Matrix4().makeTranslation(0, 0, 0.2));
        bakeRigidTransform(box, turn);
        const r = exactBoolean(box, cyl, 'difference');
        expect(r.kind).not.toBe('refused');
        if (r.kind === 'refused') return;
        const mp = computeMassProperties(r.mesh);
        expect(rel(mp.volume!, 0.13198755190828043)).toBeLessThan(1e-7);
        expect(rel(mp.area!, 3.477966009936881)).toBeLessThan(1e-7);
    }, 120_000);
});
