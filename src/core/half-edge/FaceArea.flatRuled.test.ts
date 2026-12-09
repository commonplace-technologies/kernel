/**
 * The area of a flat `ruled` face with a curved rail. A D-shaped profile
 * pushed into a prism has caps ruled from an arc to a line (DeepCAD
 * 0041-00410721: a 130° arc). Past a quarter turn the rulings cross, so
 * the surface folds over itself, and the rail route's `∬ |S_u × S_v|`
 * counted the folded part twice: the cap read 7.458e-5 against 7.284e-5
 * (+2.4 %). Its flux, being signed, was right, so the volume was too. Such
 * a face now goes the planar way. So does a `trimmed-rail` region of such
 * a pair, which a Boolean's re-fit makes of the cap: after 0041's Union,
 * its two caps read 2.37 % high the same way.
 *
 * The cap below is 0041's, scaled and placed: an arc of radius `R` about
 * `C` from `P` (50°) to `Q` (180°), then `Q → C`, `C → D` and `D → P` with
 * `D` above `C` level with `P`. Rails: the arc and `C → D`. Its area is the
 * sector less the triangle `C D P`: `R²θ/2 − Px·Py/2`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve, EdgeCurve } from './EdgeCurve';
import { LINE_CURVE } from './EdgeCurve';
import { computeFaceFlux, computeFaceSurfaceArea } from './FaceArea';
import { computeMassProperties } from './MassProperties';
import { handFace } from '../math/CurveSurfaceIntersection.testutil';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';

// The trimmed-rail route's evaluator, so a `trimmed-rail` cap is not
// measured on the viewport's triangles instead.
beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const DEG = Math.PI / 180;

type Kind = 'ruled' | 'trimmed-rail' | 'planar';

interface Placement { name: string; R: number; place: Matrix4 }
const PLACEMENTS: Placement[] = [
    { name: "DeepCAD 0041's size, at the origin", R: 0.009057733225960192, place: new Matrix4() },
    {
        name: 'building scale, tilted and off-origin',
        R: 4.5,
        place: new Matrix4()
            .makeRotationAxis(new Vector3(1, 2, -0.5).normalize(), 0.7)
            .setPosition(310, -145, 62),
    },
];

/** The D cap as a face of `kind`: the arc and `C → D` are its rails
 * (as a `trimmed-rail` region, the whole of that pair: the arc from `P`
 * paired with the segment from `D`). */
function dCap(p: Placement, kind: Kind, sweep = 130 * DEG): { mesh: HalfEdgeMesh; face: Face; exact: number } {
    const { R, place } = p;
    const start = 50 * DEG;
    const at = (x: number, y: number) => new Vector3(x, y, 0).applyMatrix4(place);
    const Pp = [R * Math.cos(start), R * Math.sin(start)];
    const Qp = [R * Math.cos(start + sweep), R * Math.sin(start + sweep)];
    const C = at(0, 0), P = at(Pp[0], Pp[1]), Q = at(Qp[0], Qp[1]), D = at(0, Pp[1]);
    const dir = (v: Vector3) => v.clone().transformDirection(place);
    const arc: ArcCurve = {
        type: 'arc', center: C.clone(), normal: dir(new Vector3(0, 0, 1)), radius: R,
        startAngle: 0, sweepAngle: sweep, refAxis: dir(new Vector3(Math.cos(start), Math.sin(start), 0)),
    };
    const curves: EdgeCurve[] = [arc, LINE_CURVE, LINE_CURVE, LINE_CURVE];
    const mesh = new HalfEdgeMesh();
    const face = handFace(
        mesh, [P, Q, C, D],
        (ring) => (kind === 'planar' ? { kind: 'planar' }
            : kind === 'ruled' ? { kind: 'ruled', railA: ring[0], railB: ring[2] }
                : { kind: 'trimmed-rail', rails: { railA: arc, railB: { type: 'segment', a: D.clone(), b: C.clone() } }, sourceKind: 'ruled' }),
        { curves },
    );
    return { mesh, face, exact: (R * R * sweep) / 2 - (Pp[0] * Pp[1]) / 2 };
}

const rel = (got: number, exact: number) => Math.abs(got - exact) / Math.abs(exact);

describe.each(['ruled', 'trimmed-rail'] as const)('a flat %s D cap whose rulings fold', (kind) => {
    for (const p of PLACEMENTS) {
        it(`${p.name}: its area is the sector less the triangle (it read 2.4 % high)`, () => {
            const { mesh, face, exact } = dCap(p, kind);
            expect(rel(computeFaceSurfaceArea(mesh, face), exact)).toBeLessThan(1e-9);
            expect(rel(computeMassProperties(mesh).area, exact)).toBeLessThan(1e-9);
        });

        it(`${p.name}: its mass properties are the same face's as a planar face`, () => {
            const ruled = dCap(p, kind);
            const flat = dCap(p, 'planar');
            const a = computeMassProperties(ruled.mesh);
            const b = computeMassProperties(flat.mesh);
            const L = p.R;
            for (let i = 0; i < 3; i++) expect(Math.abs(a.areaCentroid![i] - b.areaCentroid![i])).toBeLessThan(1e-9 * L);
            const scale = Math.abs(b.areaInertia![0][0]) + Math.abs(b.areaInertia![1][1]) + Math.abs(b.areaInertia![2][2]);
            for (let i = 0; i < 3; i++) {
                for (let j = 0; j < 3; j++) expect(Math.abs(a.areaInertia![i][j] - b.areaInertia![i][j])).toBeLessThan(1e-9 * scale);
            }
            const o = new Vector3(1, 2, 3).multiplyScalar(L).add(new Vector3().setFromMatrixPosition(p.place));
            const fluxScale = 4 * L * flat.exact;
            expect(Math.abs(computeFaceFlux(ruled.mesh, ruled.face, o) - computeFaceFlux(flat.mesh, flat.face, o))).toBeLessThan(1e-9 * fluxScale);
        });
    }

    // Other sweeps fold too (70° read 14.8 % high); the planar route does
    // not depend on how the rulings run.
    for (const deg of [70, 100, 170]) {
        it(`a ${deg}° cap is the sector less the triangle`, () => {
            const { mesh, face, exact } = dCap(PLACEMENTS[1], kind, deg * DEG);
            expect(rel(computeFaceSurfaceArea(mesh, face), exact)).toBeLessThan(1e-9);
        });
    }
});
