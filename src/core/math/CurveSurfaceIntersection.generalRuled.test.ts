/**
 * ADR-108 D2 — a line against a ruled wall whose rails are not polynomial
 * (arcs, here: an oblique cylinder, which is not a right circular one) is
 * solved by the general curve × surface solve. The sampled ruling equation
 * it replaced could flag a crossing as a touch: a sampled minimum of `|g|`
 * was taken as a candidate touch, polished onto the crossing, and kept its
 * flag. A line through the wall's seam ruling was one such case (the end
 * of the sample range read as the minimum). The crossing is transverse,
 * and the right cylinder's closed form says so too.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { buildMonogonSolid, shearTopRail } from '../half-edge/DevelopedArcTrim.testutil';
import { hasRails } from '../half-edge/FaceSurface';
import { intersectCurveFace } from './CurveSurfaceIntersection';

const SCALES = [1, 1e-3, 40];

function obliqueWall(k: number, shift: number) {
    const { mesh, wall } = buildMonogonSolid({ radius: 2 * k, height: 4 * k });
    if (shift) shearTopRail(wall, new Vector3(), new Vector3(shift * k, 0, 0));
    const s = wall.surface;
    if (!hasRails(s)) throw new Error('no rails');
    return { mesh, wall, a: s.railA.vertex.position.clone(), b: s.railB.vertex.position.clone() };
}

describe('ADR-108 D2 — line × a ruled wall with arc rails: the general solve', () => {
    for (const k of SCALES) {
        it(`a line across the seam ruling crosses it, not touches it (scale ${k})`, () => {
            for (const shift of [0, 0.7]) {
                const { mesh, wall, a, b } = obliqueWall(k, shift);
                const p = a.clone().lerp(b, 0.5);
                const out = new Vector3(p.x - (shift * k) / 2, p.y, 0).normalize();
                const dir = out.add(new Vector3(0.2, 0.3, 0.4)).normalize();
                const r = intersectCurveFace(
                    { type: 'line', start: p.clone().addScaledVector(dir, -1.5 * k), end: p.clone().addScaledVector(dir, 1.5 * k) },
                    wall, { faces: mesh.faces },
                );
                if (r.kind !== 'intersection') throw new Error(r.message);
                expect(r.method).toBe(shift ? 'subdivision' : 'closed-form');
                expect(r.points).toHaveLength(1);
                expect(r.points[0].tangent).toBe(false);
                expect(r.points[0].inside).toBe(true);
                expect(r.points[0].point.distanceTo(p)).toBeLessThan(1e-9 * k);
            }
        });

        it(`a line along a ruling of the oblique wall lies on the face from rail to rail, to the trim's bisection (scale ${k})`, () => {
            const { mesh, wall, a, b } = obliqueWall(k, 0.7);
            // The seam ruling, run on past both rails.
            const d = b.clone().sub(a);
            const r = intersectCurveFace(
                { type: 'line', start: a.clone().addScaledVector(d, -0.25), end: b.clone().addScaledVector(d, 0.25) },
                wall, { faces: mesh.faces },
            );
            if (r.kind !== 'intersection') throw new Error(r.message);
            const inside = r.overlaps.filter((o) => o.inside);
            expect(inside).toHaveLength(1);
            expect(inside[0].t0).toBeCloseTo(0.25 / 1.5, 8);
            expect(inside[0].t1).toBeCloseTo(1.25 / 1.5, 8);
        });
    }
});
