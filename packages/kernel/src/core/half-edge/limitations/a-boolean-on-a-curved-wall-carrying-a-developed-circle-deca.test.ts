// Regression for docs/limitations/retired/a-boolean-on-a-curved-wall-carrying-a-developed-circle-deca.md
import { describe, it, expect, beforeAll } from 'vitest';
import { tessellateMeshForBsp } from '../../bsp/TessellationGateway';
import { cylinderWall } from '../../bsp/TessellationGateway.hostPatch.testutil';
import { loadHostPatchImpl } from '../HostPatchCore';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';

// ─────────────────────────────────────────────────────────────────────
// A Boolean on a curved wall carrying a developed-circle
// decal (ADR-026 4c-4) was ~140× slower than on the plain wall, because
// the holed strip was earcut whole and then clipped column by column:
// 4,546 BSP polygons vs 252. CLOSED 2026-09-24 by per-column
// triangulation (`RuledStripColumnTrim.triangulateTrimmedByColumn`): columns
// clear of the ring stay the untrimmed strip's two triangles. 404
// polygons now. COUNT-based, never wall-clock (perf-gate discipline).
describe('regression: a decal-bearing curved wall tessellates to ~18× the BSP polygons of the plain wall — CLOSED 2026-09-24', () => {
    beforeAll(async () => { await loadHostPatchImpl(); });
    function counts(): { plain: number; decal: number; wall: number } {
        const plain = cylinderWall('plain', 5, 8);
        const decal = cylinderWall('decal', 5, 8);
        imprintDevelopedCircle(decal.mesh, decal.host, [0.3, 0.5], 1.5);
        const decalPolys = tessellateMeshForBsp(decal.mesh, 'A');
        return {
            plain: tessellateMeshForBsp(plain.mesh, 'A').length,
            decal: decalPolys.length,
            wall: decalPolys.filter((p) => p.sourceFace?.faceId === decal.host.id).length,
        };
    }

    it('keeps the decal operand within 4× the plain wall\'s polygon count', () => {
        const { plain, decal } = counts();
        expect(decal).toBeLessThanOrEqual(4 * plain);
    });

    it('the decal is still really there: the operand is larger than the plain wall', () => {
        // Guards the close against a regression to the untrimmed strip
        // (which would also be "cheap"): the holed wall alone is more
        // than the plain wall's 128 strip triangles.
        const { plain, decal, wall } = counts();
        expect(decal).toBeGreaterThan(plain);
        expect(wall).toBeGreaterThan(128);
    });
});