/**
 * The monogon rail pairing — which of rail B's two parameterizations pairs
 * with rail A on a wall between two self-loop rails (a cylinder or frustum
 * raised from a circle).
 *
 * The endpoints cannot decide it (both rails are one vertex), so
 * `invertRuledBilinear` (`projectPointToRuledUV`) and
 * `RuledSurface.resolveRailBFlip` (`normalAt`) sample both pairings at
 * `u = 0.25` and keep the closer one. They compared **xy** distances,
 * which is right only for a Z-up axis: a tilted cylinder's ruling has an
 * xy component `h·|axis_xy|`, and the diagonal pairing's chord
 * `2R·e + h·axis` can be shorter in xy — on 169 of 400 scattered axes the
 * heuristic chose the TWISTED pairing, so an on-wall point inverted with
 * a residual of order `R` and `normalAt` read a hyperboloid. Found by
 * ADR-026 slice 4c-S, whose relocated seam put the tilted test fixture in
 * that zone (its BSP soup opened with 256 null twins). The distance is
 * now full 3D: the matching pairing is `h` (a frustum's slant), the
 * diagonal one `√((R_A + R_B)² + h²)`, shorter at every axis and seam.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { projectPointToRuledUV } from './PointLocation';
import { normalAt } from './RuledSurface';
import { hasRails } from './FaceSurface';
import type { ArcCurve } from './EdgeCurve';

/** Scattered unit vectors (a golden-angle spiral over the sphere). */
function axes(n: number): Vector3[] {
    const out: Vector3[] = [];
    for (let i = 0; i < n; i++) {
        const th = Math.acos(1 - 2 * ((i * 0.618) % 1));
        const ph = i * 2.39996;
        out.push(new Vector3(Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)));
    }
    return out;
}

describe('monogon rail pairing — the shortest ruling, at every axis', () => {
    for (const scale of [1, 0.6]) {
        it(`${scale === 1 ? 'cylinders' : 'frustums'}: on-wall points invert with ~0 residual on 60 axes`, () => {
            let worst = 0;
            for (const axis of axes(60)) {
                const { wall } = buildMonogonSolid({ axis, radius: 5, height: 8, scale, center: new Vector3(1, -2, 3) });
                for (const [u, v] of [[0.2, 0.3], [0.6, 0.7], [0.85, 0.5]]) {
                    const uv = projectPointToRuledUV(surfaceAt(wall, u, v), wall);
                    worst = Math.max(worst, uv ? Math.sqrt(uv.distSq) : Infinity);
                }
            }
            expect(worst).toBeLessThan(1e-6);
        });
    }

    it('normalAt is radial (the true cylinder normal) on 60 axes', () => {
        let worst = 0;
        for (const axis of axes(60)) {
            const { mesh, wall } = buildMonogonSolid({ axis, radius: 5, height: 8 });
            if (!hasRails(wall.surface)) throw new Error('rails');
            const arc = wall.surface.railA.curve as ArcCurve;
            for (const [u, v] of [[0.2, 0.3], [0.6, 0.7]]) {
                const p = surfaceAt(wall, u, v);
                const radial = p.clone().sub(arc.center);
                radial.addScaledVector(arc.normal, -radial.dot(arc.normal)).normalize();
                worst = Math.max(worst, 1 - Math.abs(normalAt(mesh, wall, u, v).dot(radial)));
            }
        }
        expect(worst).toBeLessThan(1e-9);
    });
});
