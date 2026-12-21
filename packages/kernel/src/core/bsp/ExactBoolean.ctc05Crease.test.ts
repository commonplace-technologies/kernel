/**
 * NIST CTC 05, the corpus's box subtract (the cutter's ±x faces at
 * x = 0.16415 and −0.14310), exact. It was refused three ways in turn:
 *
 * - `imprint:unpartnered`. The cutter's +x face crosses a tolerant edge
 *   (a 5e-6 tube, ADR-041(b)) where a plane meets a fillet at a shallow
 *   crease. The cut on the fillet starts in the tube 5.3e-6 short of the
 *   edge and meets it there; that stretch, read as a cut, made a digon
 *   and a zero-width spike in the plane. A stretch inside an edge's tube
 *   is along the edge (`Imprint.onLoops`).
 * - `imprint:invalid`, rule 27(b). Both cutter faces cross fillets whose
 *   boundary edges, read from STEP as Bézier curves, stand 1e-9 off their
 *   patch: the vertex split into such an edge stands off as the edge
 *   does, against a band of 1.25e-10. It records the standoff as its own
 *   tolerance (`SplitVertexOffPatch`, ADR-126 D8).
 * - `imprint:invalid` again: the cut on the fillet (a `patch-intersection`)
 *   ends on that vertex within its tolerance, on both operands: the end
 *   test reads the vertex's tolerance, and the cutter's vertex borrows
 *   its partner's (`SolidImprint.lendSeamTubes`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Vector3 } from '../math/linear';
import { readStepBodies } from '../io/generated-import/stepBodies';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import '../half-edge/CurvedSurfaceBuilders';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { withOperandWeld } from './BooleanScale';
import { exactBoolean } from './ExactBoolean';
import { meshOf } from '../half-edge/ModelTable';

/** The corpus files kept in the repository (`test-models/cases/files`). */
const REPO_FILES = 'test-models/cases/files';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
}, 60_000);

/** The corpus's cutter: the part's box, cut short in x at both ends. */
const CUTTER = {
    min: [-0.14310449206969064, -0.17361477576513154, -0.10092721416555127],
    max: [0.1641515295506865, 0.19914910134733552, 0.26010920644002106],
} as const;

/** The same cut's volume, by OpenCASCADE. */
const OCCT_CUT_VOLUME = 0.004880417194949177;

describe('NIST CTC 05 box subtract', () => {
    it('is exact, valid, and of the volume OpenCASCADE makes', async () => {
        const file = 'public/nist/nist_ctc_05_asme1_rd.stp';
        const r = await readStepBodies(new Uint8Array(readFileSync(`${REPO_FILES}/${file}`)));
        if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
        const solids = r.bodies.map((b) => meshOf(b.model))
            .filter((m) => [...m.halfEdges.values()].every((h) => h.face && h.twin?.face));
        expect(solids.length).toBe(1);
        const part = solids[0];
        const cutter = new HalfEdgeMesh();
        addCuboidShell(cutter, { min: new Vector3(...CUTTER.min), max: new Vector3(...CUTTER.max) });
        for (const f of cutter.faces.values()) f.surface = { kind: 'planar' };

        const res = withOperandWeld([part, cutter], () => exactBoolean(part, cutter, 'difference'));
        expect(res.kind === 'refused' ? `${res.stage}:${res.reason} ${res.message.slice(0, 200)}` : res.kind).toBe('exact');
        if (res.kind === 'refused') return;
        expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
        // OpenCASCADE (cadquery-ocp 8.0.1.1.0): the file's solid, scaled to meters, cut by the same box.
        expect(Math.abs((computeMassProperties(res.mesh).volume ?? NaN) / OCCT_CUT_VOLUME - 1)).toBeLessThan(1e-6);
    }, 400_000);
});
