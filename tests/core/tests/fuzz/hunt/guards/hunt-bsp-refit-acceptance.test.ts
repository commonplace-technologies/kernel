// Guard for issue bsp-refit-acceptance (filed by hand from the frame buckets
// fb9ff3ce53 and 4293349a53): the BSP fallback's curved re-fit committed a
// cone frustum less a pushed box 4% off. The region of the frustum's wall
// below the box covers every ruling but touches its bottom rim at one point;
// the re-fit put the band's seam on a ruling its loop crossed, so the face
// read the other part of the band, and the acceptance (1% of the operands'
// volume) let it through. Both the fallback's own answer and the hunt case
// must be clean.
import { beforeAll, expect, it } from 'vitest';
import { move } from '../../../../../../packages/kernel/src/kernel';
import { HalfEdgeMesh } from '../../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { Matrix4 } from '../../../../../../packages/kernel/src/core/math/linear';
import fixture from '../../../../../../packages/kernel/src/core/bsp/ExactBoolean.frameMotion.fixture.json';
import { emptyRefitReport, loadExactBooleanEngine, meshDifference } from '../../../../../../packages/kernel/src/core/bsp/MeshBoolean';
import { expectCleanReplay } from '../guard';
import { meshVerbContext } from '../../../../../../packages/kernel/src/core/kernelApi';

const CASE_SEAM_PINCH: unknown = {"steps":[{"op":"cylinder","root":true,"at":[0,1,1],"radius":5,"height":5,"axis":1,"wedge":0,"jitter":0},{"op":"box","root":true,"at":[0,0,0],"size":[2,5,1],"turn":0,"jitter":1},{"op":"push","face":59,"steps":-3,"reach":0},{"op":"loft","size":[2,0,6],"top":[2,0,0],"turn":0,"circle":true},{"op":"combine","kind":"subtract","a":0,"b":0}]};

function load(json: unknown): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    m.fromJSON(json as never);
    return m;
}

beforeAll(async () => { await loadExactBooleanEngine(); }, 120_000);

it('hunt issue bsp-refit-acceptance: the fallback re-fits the cut frustum exactly, in both frames', async () => {
    const [a, b] = [load(fixture.seamWrap.a), load(fixture.seamWrap.b)];
    const exact = meshDifference(a.clone(), b.clone(), { exactFirst: true, exactOnly: true, refitCurvedFaces: true });
    if (!exact.ok) throw new Error(exact.reason);
    const want = computeSignedVolume(exact.mesh);
    const matrix = new Matrix4().fromArray(fixture.seamWrap.matrix);
    for (const moved of [false, true]) {
        const [p, q] = [a.clone(), b.clone()];
        if (moved) for (const m of [p, q]) expect((await move(meshVerbContext(m), { matrix })).ok).toBe(true);
        const report = emptyRefitReport();
        const r = meshDifference(p, q, { refitCurvedFaces: true, refitReport: report });
        if (!r.ok) throw new Error(r.reason);
        expect(report.stillFacetedCount).toBe(0);
        expect(Math.abs(computeSignedVolume(r.mesh) - want)).toBeLessThan(1e-8 * want);
    }
}, 120_000);

it('hunt issue bsp-refit-acceptance: the hunt case replays clean', async () => {
    await expectCleanReplay('verbs/frame', 'fb9ff3ce53', CASE_SEAM_PINCH);
}, 120_000);
