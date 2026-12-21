// Regression for docs/limitations/retired/the-viewport-strip-and-the-bsp-gateway-draw-a-twisted-wall-one-row-deep.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { tessellateMeshForBsp } from '../../bsp/TessellationGateway';
import { FRAMES as GEODESIC_FRAMES, hyparSheet } from '../GeodesicCircle.testutil';
import { tessellateRuledFace } from '../RuledSurface';
import { registerRuledGrid, ruledGridOrNull } from '../../math/RuledStripTrim';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { deviationOfSurface } from '../RenderDeviation';

// ---------------------------------------------------------------------------
// The viewport strip and the BSP gateway drew a twisted wall one row deep
// (found 2026-10-15, with the compose converter's close above) — CLOSED
// 2026-10-15
// ---------------------------------------------------------------------------
// CLOSED: the viewport's `tessellateRuledFace` cuts a wall that does not
// unroll into rows by the compose converter's planner (`RuledTwistGrid`,
// once its lazy chunk has registered it), and the BSP gateway cuts its strip
// into rows at its own columns (`planRuledRows`), publishing the row points
// on the rulings for the faces across them. The two former `it.fails` are
// `it`; the passing half now pins the viewport's fallback before the planner
// loads. Full matrices: `RuledSurface.twistedRows.test.ts`,
// `TessellationGateway.twistedRows.test.ts`.
describe('regression: the viewport strip and the BSP gateway draw a twisted wall one row deep (found 2026-10-15) — CLOSED 2026-10-15', () => {
    /** The farthest a triangle's centroid or edge midpoint is off `z = x·y`. */
    function worst(w: ReturnType<typeof hyparSheet>, tris: Vector3[][]): number {
        let off = 0;
        for (const [a, b, c] of tris) {
            for (const m of [
                a.clone().add(b).add(c).divideScalar(3), a.clone().add(b).multiplyScalar(0.5),
                b.clone().add(c).multiplyScalar(0.5), c.clone().add(a).multiplyScalar(0.5),
            ]) off = Math.max(off, w.offSurface(m));
        }
        return off;
    }
    function viewport(w: ReturnType<typeof hyparSheet>): Vector3[][] {
        const P = tessellateRuledFace(w.host)!.positions;
        const out: Vector3[][] = [];
        for (let t = 0; t < P.length; t += 9) {
            out.push([0, 3, 6].map((k) => new Vector3(P[t + k], P[t + k + 1], P[t + k + 2])));
        }
        return out;
    }
    const bsp = (w: ReturnType<typeof hyparSheet>) => tessellateMeshForBsp(w.mesh, 'A').map((p) => [...p.vertices]);

    it('before the twist planner loads, the viewport strip is one row deep (0.57 off the hypar), as it was', async () => {
        await loadDevelopedArcEvaluator();
        const planner = ruledGridOrNull();
        registerRuledGrid(null);
        try {
            const w = hyparSheet(GEODESIC_FRAMES[0]);
            expect(worst(w, viewport(w))).toBeGreaterThan(0.5);
        } finally {
            registerRuledGrid(planner);
        }
    });

    it('draws the hypar within the render deviation in the viewport', async () => {
        await loadDevelopedArcEvaluator();
        const w = hyparSheet(GEODESIC_FRAMES[0]);
        expect(worst(w, viewport(w))).toBeLessThan(1.05 * deviationOfSurface(w.host));
    });

    it('hands the BSP the hypar within the render deviation', () => {
        const w = hyparSheet(GEODESIC_FRAMES[0]);
        // The BSP's rows hold the wall's own render deviation (1e-3 × its
        // size, decision 2026-10-21).
        expect(worst(w, bsp(w))).toBeLessThan(1.05 * deviationOfSurface(w.host));
    });
});
