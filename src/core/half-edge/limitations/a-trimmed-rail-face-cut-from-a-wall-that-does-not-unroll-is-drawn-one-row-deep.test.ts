// Regression for docs/limitations/retired/a-trimmed-rail-face-cut-from-a-wall-that-does-not-unroll-is-drawn-one-row-deep.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { addCuboidShell } from '../CuboidBuilder';
import { meshDifference } from '../../bsp/MeshBoolean';
import { tessellateMeshForBsp } from '../../bsp/TessellationGateway';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { faceFillTriangles } from '../FaceFillTriangles';
import { OWN_SIZE_DEVIATION } from '../RenderDeviation';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

// ---------------------------------------------------------------------------
// A trimmed-rail face cut from a wall that does not unroll was drawn one row
// deep (found 2026-10-15, closing the entry above) — CLOSED 2026-10-15
// ---------------------------------------------------------------------------
// A Boolean with the curved re-fit gives a twisted wall cut through its rim
// back as ONE `trimmed-rail` face (ADR-026 §G, ADR-106). Its three
// tessellators — the viewport fill (`TrimmedRail.fill`), the compose
// converter and the BSP gateway (`pushTrimmedRailFace`) — triangulated it per
// `u`-column of its by-value rail pair, one row per column, so on a twisted
// surface they sagged by the twist the rail-pair strips no longer do.
// CLOSED: the `trimmed-rail` frame is cut into rows by `RuledTwistGrid`
// (`TrimmedRail.planRailFrame`), its rims are split at them for the faces
// across (`splitLoopRim`), and the region is triangulated in cells
// (`triangulateOnFrame`). The former `it.fails` is `it`; the passing half,
// which pinned 0.06 and 0.09, now asserts the BSP soup. Full matrix:
// `TrimmedRail.twistedRows.test.ts`.
describe('regression: a trimmed-rail face cut from a wall that does not unroll is drawn one row deep (found 2026-10-15) — CLOSED 2026-10-15', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); });
    /** An 8 × 8 × 6 box whose top corner (4, 4, 6) is lifted by 4, a corner
     * block cut out of it under the re-fit: the top is the bilinear
     * patch `z = 6 + (x + 4)(y + 4)/16`, now a `trimmed-rail` face. */
    function cutTop() {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(-4, -4, 0), max: new Vector3(4, 4, 6) });
        for (const v of mesh.vertices.values()) if (v.position.x > 3 && v.position.y > 3 && v.position.z > 5) v.position.z += 4;
        const cutter = new HalfEdgeMesh();
        addCuboidShell(cutter, { min: new Vector3(-5, -5, -1), max: new Vector3(-2, -2, 20) });
        const r = meshDifference(mesh, cutter, { refitCurvedFaces: true });
        if (!r.ok) throw new Error('cutTop: the Boolean failed');
        const top = [...r.mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-rail');
        if (!top) throw new Error('cutTop: no trimmed-rail top');
        return { mesh: r.mesh, top };
    }
    /** Distance from `z = 6 + (x + 4)(y + 4)/16`, by its gradient. */
    const off = (p: Vector3) => {
        const gx = (p.y + 4) / 16, gy = (p.x + 4) / 16;
        return Math.abs(p.z - 6 - ((p.x + 4) * (p.y + 4)) / 16) / Math.sqrt(1 + gx * gx + gy * gy);
    };
    const worstOf = (P: ArrayLike<number>) => {
        let w = 0;
        for (let t = 0; t + 8 < P.length; t += 9) {
            const [a, b, c] = [0, 3, 6].map((k) => new Vector3(P[t + k], P[t + k + 1], P[t + k + 2]));
            w = Math.max(w, off(a.add(b).add(c).divideScalar(3)));
        }
        return w;
    };
    const fill = () => { const { mesh, top } = cutTop(); return worstOf(faceFillTriangles(mesh, top, OWN_SIZE_DEVIATION)!); };
    const bsp = () => {
        const { mesh, top } = cutTop();
        return worstOf(tessellateMeshForBsp(mesh, 'A').filter((p) => p.sourceFace?.faceId === top.id)
            .flatMap((p) => p.vertices.flatMap((v) => [v.x, v.y, v.z])));
    };

    it('hands the BSP the cut twisted top within the render deviation (triangle centroids; 0.09 before)', () => {
        expect(bsp()).toBeLessThan(1.05 * CHORD_5MM);
    }, 120_000);

    it('fills the cut twisted top within the render deviation (0.06 before)', () => {
        expect(fill()).toBeLessThan(1.05 * CHORD_5MM);
    }, 120_000);
});
