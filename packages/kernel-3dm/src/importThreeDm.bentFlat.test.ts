/**
 * A face on a surface the file calls flat, within its tolerance, whose
 * edges stray off one plane by more than float precision, is read as a
 * NURBS face, not flattened. Flattened, it would be bent; and a file's one
 * tolerance can be raised far past a small body's size by another body's
 * loose edges, as the openNURBS disk brake's is once written (#1614).
 */
import { beforeAll, expect, it } from 'vitest';
import { loadRhino3dm } from './rhino3dmLoad';
import { importThreeDm } from './importThreeDm.testutil';
import { cp4, namedAttributes } from './threeDmFixtures.testutil';
import { loadDevelopedArcEvaluator } from '../../kernel/src/core/half-edge/DevelopedArcCore';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let rh: any;
beforeAll(async () => { rh = await loadRhino3dm(); await loadDevelopedArcEvaluator(); });

/** A 3,000 mm square patch, bicubic, one corner raised `lift` mm, in a file of tolerance `tol` mm. */
async function liftedCorner(lift: number, tol: number) {
    const ns = rh.NurbsSurface.create(3, false, 4, 4, 4, 4);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) ns.points.setPoint(i, j, cp4([i * 1000, j * 1000, i === 3 && j === 3 ? lift : 0]));
    [0, 0, 0, 1, 1, 1].forEach((k, i) => { ns.knotsU.set(i, k); ns.knotsV.set(i, k); });
    const doc = new rh.File3dm();
    doc.settings.modelUnitSystem = rh.UnitSystem.Millimeters;
    doc.settings.modelAbsoluteTolerance = tol;
    doc.objects.addSurface(ns, namedAttributes(rh, 'Patch'));
    return importThreeDm(doc.toByteArray(), { fileName: 'patch.3dm' });
}

it('reads a face the file calls flat, but whose edges are bent off one plane, as a NURBS face', async () => {
    // Within the file's 0.1 mm the surface is flat (isPlanar), but its two edges at the raised corner leave the plane.
    const r = await liftedCorner(0.08, 0.1);
    expect(r.stage).toBe('built');
    expect(r.stats!.planarFaces).toBe(0);
    expect(r.stats!.exactNurbs).toBe(1);
});

it('still reads a face whose edges lie in one plane as flat', async () => {
    const r = await liftedCorner(0, 0.1);
    expect(r.stage).toBe('built');
    expect(r.stats!.planarFaces).toBe(1);
});
