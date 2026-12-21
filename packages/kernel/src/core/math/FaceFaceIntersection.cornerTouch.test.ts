/**
 * ADR-108 K3 — a section through a corner of a face is a point, not a
 * curve.
 *
 * A flat sheet S (the unit square of a frame's plane) and a flat quad F
 * crossing S's plane along a line that meets S only at one of its
 * corners, leaning `φ` from S. The faces meet at the corner: there is no
 * curve. Before the fix the clip's two cuts at the corner differed by
 * rounding, and about a third of these cells came back with one curve a
 * few ulps long (NIST FTC 10's push met the same on a flat face against a
 * trimmed-patch face: one plane-section curve 3e-17 long). K3.1 alone
 * (F's plane through S) left the same point record.
 *
 * Control: the same quad moved to cross S through its middle meets it
 * along the whole chord.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { RADIAL_FRAMES, addQuadSheet, at, type RadialFrame } from '../half-edge/RadialFixtures.testutil';
import { faceFaceCurvesNow } from './FaceFaceIntersection';
import { intersectPlaneFace, type PlaneInput } from './PlaneFaceIntersection';

const DEG = Math.PI / 180;
const CORNERS: Array<{ c: [number, number]; base: number }> = [
    { c: [0, 0], base: 90 }, { c: [1, 0], base: 180 }, { c: [1, 1], base: 270 }, { c: [0, 1], base: 0 },
];

/** S, and F through `c` along direction `a` (radians), leaning `φ`. */
function build(f: RadialFrame, c: [number, number], a: number, phi: number): { S: Face; F: Face; plane: PlaneInput } {
    const mesh = new HalfEdgeMesh();
    const S = addQuadSheet(mesh, [at(f, 0, 0, 0), at(f, 1, 0, 0), at(f, 1, 1, 0), at(f, 0, 1, 0)]).face;
    const d = [Math.cos(a), Math.sin(a)], m = [-d[1], d[0]];
    const k = [Math.cos(phi) * m[0], Math.cos(phi) * m[1], Math.sin(phi)];
    const h = 0.7, L = 2;
    const P = [c[0] - L * d[0], c[1] - L * d[1]], Q = [c[0] + L * d[0], c[1] + L * d[1]];
    const pts = [
        at(f, P[0] - h * k[0], P[1] - h * k[1], -h * k[2]), at(f, Q[0] - h * k[0], Q[1] - h * k[1], -h * k[2]),
        at(f, Q[0] + h * k[0], Q[1] + h * k[1], h * k[2]), at(f, P[0] + h * k[0], P[1] + h * k[1], h * k[2]),
    ];
    const F = addQuadSheet(mesh, pts).face;
    // F's plane: through the corner c, square to F's two directions.
    const plane = { point: at(f, c[0], c[1], 0), normal: pts[1].clone().sub(pts[0]).cross(pts[3].clone().sub(pts[0])) };
    return { S, F, plane };
}

describe.each(Object.entries(RADIAL_FRAMES))('%s', (_, f) => {
    it('a line through only a corner of the square meets it at no curve', () => {
        const stray: string[] = [];
        for (const { c, base } of CORNERS) {
            // Directions strictly between the square's two edges at c, outside it.
            for (let t = 4; t < 180; t += 8) {
                for (const phi of [30, 90, 150]) {
                    const { S, F, plane } = build(f, c, (base + t / 2) * DEG, phi * DEG);
                    for (const [A, B, label] of [[S, F, 'S×F'], [F, S, 'F×S']] as const) {
                        const res = faceFaceCurvesNow(A, B);
                        if (res.kind !== 'intersection') throw new Error(res.message);
                        if (res.curves.length > 0) stray.push(`${label} corner ${c} t=${t} φ=${phi}`);
                    }
                    const k31 = intersectPlaneFace(plane, S);
                    if (k31.kind !== 'intersection') throw new Error(k31.message);
                    if (k31.curves.length > 0) stray.push(`K3.1 corner ${c} t=${t} φ=${phi}`);
                }
            }
        }
        expect(stray).toEqual([]);
    });

    it('control: a line through the middle meets it along the whole chord', () => {
        for (const t of [10, 45, 80]) {
            for (const phi of [30, 90, 150]) {
                const a = t * DEG;
                const { S, F } = build(f, [0.5, 0.5], a, phi * DEG);
                const res = faceFaceCurvesNow(S, F);
                if (res.kind !== 'intersection') throw new Error(res.message);
                expect(res.curves).toHaveLength(1);
                // The chord of the unit square through its center at angle a.
                const chord = 1 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
                expect(res.curves[0].point(0).distanceTo(res.curves[0].point(1))).toBeCloseTo(chord * f.s, 9);
            }
        }
    });
});
