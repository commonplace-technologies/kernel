/**
 * The area of a `trimmed-rail` piece bounded by cut curves
 * (`surface-intersection`). The area integrates the true surface over a
 * `(u, v)` tiling whose sides are the boundary's chords, twice, and
 * extrapolates (Richardson). A cut curve is chorded from its chart nodes,
 * which alone may hold both passes' deviations: the second pass repeated
 * the first and the error stayed (OCCT `bopcut_simple/ZH3`: the cone band
 * 3e-4 over, the cut's area and volume outside OCCT's to 1e-6).
 *
 * The operands are OCCT's: the box [0, 4]³ less the frustum about
 * (x, y) = (−2, 2) whose radius is 5 − z / 4 from z = 0 to 4. What is
 * left of the cone is the band between the walls y = 0 and y = 4.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeFaceMoments } from './FaceArea';
import { M_AREA } from './SurfaceMoments';
import { computeMassProperties } from './MassProperties';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactBooleanEngine } from '../bsp/MeshBoolean';
import fixture from './TrimmedRail.cutCurveArea.fixture.json';

const load = (j: unknown) => { const m = new HalfEdgeMesh(); m.fromJSON(j as never); return m; };

/** `∫₀⁴ 2·min(acos(2/r), asin(2/r))·r·√(1 + 1/16) dz`, r = 5 − z/4, by Gauss–Legendre on [0, 4]. */
function bandArea(): number {
    const r = (z: number) => 5 - z / 4;
    const f = (z: number) => 2 * Math.min(Math.acos(2 / r(z)), Math.asin(2 / r(z))) * r(z) * Math.sqrt(1 + 1 / 16);
    // The integrand's kink (acos = asin at r = 2√2) is outside [0, 4] (r ≥ 4).
    const x = [-0.906179845938664, -0.538469310105683, 0, 0.538469310105683, 0.906179845938664];
    const w = [0.236926885056189, 0.478628670499366, 0.568888888888889, 0.478628670499366, 0.236926885056189];
    let s = 0;
    for (let p = 0; p < 64; p++) {
        const a = (4 * p) / 64, b = (4 * (p + 1)) / 64;
        for (let k = 0; k < 5; k++) s += ((b - a) / 2) * w[k] * f((a + b) / 2 + ((b - a) / 2) * x[k]);
    }
    return s;
}

describe('trimmed-rail area along cut curves', () => {
    beforeAll(async () => {
        await Promise.all([loadExactBooleanEngine(), loadFaceIntersectionSolver(), loadCurveIntersectionSolver(), loadDevelopedArcEvaluator()]);
    });

    it('the cone band left by a box cut has its closed-form area, and the cut matches OCCT', () => {
        const r = exactBoolean(load(fixture.box), load(fixture.frustum), 'difference');
        expect(r.kind).not.toBe('refused');
        if (r.kind === 'refused') return;
        const band = [...r.mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-rail')!;
        const area = computeFaceMoments(r.mesh, band, new Vector3())[M_AREA];
        expect(Math.abs(area - bandArea()) / bandArea()).toBeLessThan(1e-8);
        // OCCT's (cadquery-ocp 8.0.1.1.0) cut of the same operands.
        const mp = computeMassProperties(r.mesh);
        expect(Math.abs(mp.volume! - 26.458078057788924) / 26.458078057788924).toBeLessThan(1e-8);
        expect(Math.abs(mp.area! - 62.11242740828974) / 62.11242740828974).toBeLessThan(1e-8);
    }, 120_000);
});
