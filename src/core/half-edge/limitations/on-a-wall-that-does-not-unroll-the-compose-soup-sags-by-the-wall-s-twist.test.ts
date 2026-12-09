// Regression for docs/limitations/retired/on-a-wall-that-does-not-unroll-the-compose-soup-sags-by-the-wall-s-twist.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from '../MeshValidator';
import { loadKernel } from '../../kernelLoad';
import { halfEdgeToMeshGL } from '../MeshGLConverter';
import { carveSubRegionThroughHost } from '../SubRegionExtrude';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';
import { FRAMES as GEODESIC_FRAMES, enclosedArea, hyparSheet, twistedTopBox } from '../GeodesicCircle.testutil';
import { geodesicCircleUVAt } from '../GeodesicCircleTrim';
import { RAIL_ACCESS } from '../DevelopedArcTrim';
import { developedArcImplOrNull } from '../DevelopedArcCore';
import { loadRailSweep } from '../../scene/railSweepLoader';

// CLOSED 2026-10-15: a rail-pair face that twists is gridded by its twist
// as well as its rails (`RuledTwistGrid`), and a trimmed face on it splits
// its columns into rows (`triangulateTrimmedByCellOrNull`). The full matrix
// is `MeshGLConverter.twistedWall.test.ts`.
describe('regression: on a wall that does not unroll the compose soup sags by the wall\'s twist (found 2026-10-15) — CLOSED 2026-10-15', () => {
    /** Area of `face`'s triangles in the compose soup. */
    function soupArea(mesh: HalfEdgeMesh, face: Face): number {
        const ids = new Map<string, number>();
        let k = 1;
        for (const f of mesh.faces.values()) ids.set(f.id, k++);
        const gl = halfEdgeToMeshGL(mesh, 0, undefined, ids);
        const id = ids.get(face.id)!;
        const P = (i: number) => new Vector3(gl.vertProperties[3 * i], gl.vertProperties[3 * i + 1], gl.vertProperties[3 * i + 2]);
        let a = 0;
        for (let t = 0; t < gl.triVerts.length / 3; t++) {
            if (gl.faceID![t] !== id) continue;
            const A = P(gl.triVerts[3 * t]), B = P(gl.triVerts[3 * t + 1]), C = P(gl.triVerts[3 * t + 2]);
            a += B.sub(A).cross(C.sub(A)).length() / 2;
        }
        return a;
    }
    function hyparDisc() {
        const w = hyparSheet(GEODESIC_FRAMES[0]);
        const res = imprintDevelopedCircle(w.mesh, w.host, w.center, 0.8);
        const uvs = geodesicCircleUVAt(res.trim as never, w.host, RAIL_ACCESS, Array.from({ length: 256 }, (_, i) => i / 256));
        return { soup: soupArea(w.mesh, res.disc), exact: enclosedArea(w.host, w.center, uvs) };
    }

    it('a disc on the hypar z = xy comes out of the compose converter within 1 % of its area', async () => {
        await loadDevelopedArcEvaluator();
        const { soup, exact } = hyparDisc();
        expect(Math.abs(soup / exact - 1)).toBeLessThan(0.01);
    });

    it('a circle on a twisted box top at building scale is drilled: validator-clean, one more tunnel', async () => {
        await loadDevelopedArcEvaluator();
        await loadKernel(); await loadRailSweep();
        const w = twistedTopBox(GEODESIC_FRAMES[2]);
        const disc = imprintDevelopedCircle(w.mesh, w.host, w.center, 0.8 * GEODESIC_FRAMES[2].k).disc;
        const before = computeEulerPoincareCounts(w.mesh);
        developedArcImplOrNull()!.throughCut.throughCut(w.mesh, disc, (m, corners, depth, curves) =>
            carveSubRegionThroughHost(m, corners, depth, 'model-frame', curves));
        expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(w.mesh).G).toBe(before.G + 1);
    }, 60_000);
});