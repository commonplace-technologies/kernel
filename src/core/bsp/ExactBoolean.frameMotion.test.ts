/**
 * Booleans that changed when their operands were moved (fuzz hunt
 * fb9ff3ce53, `verbs/frame`), each on the operands the hunt's shrunk case
 * built (`ExactBoolean.frameMotion.fixture.json`):
 *
 * - `seamWrap`: a cone frustum less a pushed box whose flat face holds the
 *   cone's base circle. Moved, the cut of that circle's edge ended at a
 *   vertex a hair past the cone's seam, and the piece's last node was
 *   written at angle 0 instead of a full turn
 *   (`SurfaceIntersectionEdge` `slice`), so it ran back round the circle:
 *   the crossing solver found a false overlap, the exact engine refused,
 *   and the fallback's answer was 4% off.
 * - `rulingSeam`: a box cut from a cylinder, less that cylinder. The box
 *   face's edge on the cylinder's wall lies along a ruling of the wall,
 *   which was never imprinted there (`SeamAcrossFace` left every curved
 *   rail face alone), so in some frames its seam had no partner and the
 *   fallback committed a flat shell where the exact engine finds nothing.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { move } from '../../kernel';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { Matrix4 } from '../math/linear';
import fixture from './ExactBoolean.frameMotion.fixture.json';
import { loadExactBooleanEngine, meshDifference } from './MeshBoolean';
import { meshVerbContext } from '../kernelApi';

function load(json: unknown): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    m.fromJSON(json as never);
    return m;
}

const OPTS = { exactFirst: true, refitCurvedFaces: true } as const;

describe('Booleans on moved operands', () => {
    beforeAll(async () => { await loadExactBooleanEngine(); }, 120_000);

    it('cuts a cone whose base circle lies on the other solid exactly in the frame that read past its seam', async () => {
        const [a, b] = [load(fixture.seamWrap.a), load(fixture.seamWrap.b)];
        const here = meshDifference(a.clone(), b.clone(), OPTS);
        expect(here.ok && here.engine?.used).toBe('exact');
        const matrix = new Matrix4().fromArray(fixture.seamWrap.matrix);
        for (const m of [a, b]) expect((await move(meshVerbContext(m), { matrix })).ok).toBe(true);
        const moved = meshDifference(a, b, OPTS);
        expect(moved.ok && moved.engine?.used).toBe('exact');
        if (here.ok && moved.ok) expect(computeSignedVolume(moved.mesh)).toBeCloseTo(computeSignedVolume(here.mesh), 9);
    }, 120_000);

    it('imprints a seam lying along a ruling of the other solid\'s wall, so the exact engine answers', () => {
        const [a, b] = [load(fixture.rulingSeam.a), load(fixture.rulingSeam.b)];
        const r = meshDifference(a, b, { ...OPTS, exactOnly: true });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toBe('empty-result');
    }, 120_000);
});
