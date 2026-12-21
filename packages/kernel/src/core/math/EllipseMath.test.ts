/**
 * ADR-107 slice 0 — `EllipseMath` against ground truth that does not come
 * from it: every ellipse here is the image `M·circle` of a circle under a
 * known affine map, so a point is on it exactly when `L⁻¹(q − M·c)` lies in
 * the circle's plane at the circle's radius (the implicit equation in the
 * source frame), and the point at `θ` is `M·(c + R·(cos θ·e₁ + sin θ·e₂))`.
 *
 * Three frames: axis-aligned at the origin; a skewed map (shear and an
 * uneven scale, so `U` and `V` are NOT perpendicular) rotated off the
 * origin; and building scale, tilted, off the origin.
 */
import { describe, it, expect } from 'vitest';
import { Matrix3, Matrix4, Vector3 } from './linear';

import type { EllipseCurve } from '../half-edge/EdgeCurve';
import {
    arcFromRoundEllipse,
    ellipseBoundingBox,
    ellipseCoordinates,
    ellipseDerivative,
    ellipseFromArc,
    ellipseLength,
    ellipseMajorRadius,
    ellipseNormal,
    ellipsePrincipalForm,
    ellipseSectorArea,
    ellipseSectorCentroid,
    ellipseSegmentCount,
    ellipseTangentPointsFrom,
    intersectLineEllipse,
    intersectPlaneEllipse,
    isEllipseCollapsed,
    isEllipseRound,
    nearestPointOnEllipse,
    nearestPointOnEllipseToRay,
    normalizeConic,
    pointOnEllipse,
    reverseEllipse,
    splitEllipseAtParameter,
    tessellateEllipseAdaptive,
} from './EllipseMath';
import { normalizeArcBasis, type ArcCurve } from '../half-edge/EdgeCurve';

interface Frame {
    name: string;
    center: Vector3;
    axis: Vector3;
    R: number;
    /** The map applied to the circle. */
    map: Matrix4;
}

function frameOf(axis: Vector3): [Vector3, Vector3] {
    const e1 = new Vector3(1, 0, 0).cross(axis);
    if (e1.lengthSq() < 1e-6) e1.set(0, 1, 0).cross(axis);
    e1.normalize();
    return [e1, new Vector3().crossVectors(axis, e1)];
}

/** `x ↦ pivot + L (x − pivot) + shift`. */
function affineAbout(pivot: Vector3, L: Matrix3, shift = new Vector3()): Matrix4 {
    const e = L.elements;
    const lin = new Matrix4().set(e[0], e[3], e[6], 0, e[1], e[4], e[7], 0, e[2], e[5], e[8], 0, 0, 0, 0, 1);
    return new Matrix4().makeTranslation(pivot.x + shift.x, pivot.y + shift.y, pivot.z + shift.z)
        .multiply(lin)
        .multiply(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
}

/** Stretch by `k` along unit `d`. */
function stretch(d: Vector3, k: number): Matrix3 {
    const m = k - 1;
    return new Matrix3().set(
        1 + m * d.x * d.x, m * d.x * d.y, m * d.x * d.z,
        m * d.y * d.x, 1 + m * d.y * d.y, m * d.y * d.z,
        m * d.z * d.x, m * d.z * d.y, 1 + m * d.z * d.z,
    );
}

const AX2 = new Vector3(0.31, -0.52, 0.79).normalize();
const AX3 = new Vector3(-0.4, 0.3, 0.86).normalize();

const FRAMES: Frame[] = [
    {
        name: 'axis-aligned, at the origin',
        center: new Vector3(), axis: new Vector3(0, 0, 1), R: 5,
        map: affineAbout(new Vector3(), stretch(new Vector3(1, 0, 0), 2)),
    },
    {
        name: 'skewed (shear + uneven scale), rotated, off-origin',
        center: new Vector3(13.7, -4.2, 6.9), axis: AX2, R: 2,
        map: (() => {
            const [e1, e2] = frameOf(AX2);
            // Shear e1 along e2, then stretch along a direction between them.
            const shear = new Matrix3().identity();
            const sh = new Matrix4().makeBasis(e1, e2, AX2);
            const shInv = sh.clone().invert();
            const local = new Matrix4().set(1, 0, 0, 0, 0.7, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
            const s4 = sh.clone().multiply(local).multiply(shInv);
            shear.setFromMatrix4(s4);
            const st = stretch(e1.clone().add(e2.clone().multiplyScalar(0.4)).normalize(), 1.8);
            return affineAbout(new Vector3(13.7, -4.2, 6.9), st.multiply(shear), new Vector3(2, -1, 0.5));
        })(),
    },
    {
        name: 'building scale, tilted, off-origin',
        center: new Vector3(250, -130, 12), axis: AX3, R: 40,
        map: affineAbout(new Vector3(250, -130, 12), stretch(frameOf(AX3)[0], 0.35)),
    },
];

/** The circle as an arc, and the ellipse the map makes of it (built by hand). */
function fixture(f: Frame, start = 0.3, sweep = 2 * Math.PI) {
    const [e1] = frameOf(f.axis);
    const arc: ArcCurve = normalizeArcBasis({
        type: 'arc', center: f.center.clone(), normal: f.axis.clone(), radius: f.R,
        startAngle: start, sweepAngle: sweep, refAxis: e1,
    });
    const circleAt = (th: number) => {
        const b = new Vector3().crossVectors(arc.normal, arc.refAxis);
        return arc.center.clone().addScaledVector(arc.refAxis, f.R * Math.cos(th)).addScaledVector(b, f.R * Math.sin(th));
    };
    const L = new Matrix3().setFromMatrix4(f.map);
    const Linv = L.clone().invert();
    const mc = f.center.clone().applyMatrix4(f.map);
    const e = ellipseFromArc(arc);
    const ell: EllipseCurve = {
        ...e,
        center: e.center.clone().applyMatrix4(f.map),
        axisU: e.axisU.clone().applyMatrix3(L),
        axisV: e.axisV.clone().applyMatrix3(L),
    };
    /** The implicit equation: residual of `q` in world units (≈ distance from the curve). */
    const residual = (q: Vector3): number => {
        const back = q.clone().sub(mc).applyMatrix3(Linv);
        const h = back.dot(arc.normal);
        const r = Math.hypot(back.dot(arc.refAxis), back.dot(new Vector3().crossVectors(arc.normal, arc.refAxis)));
        return Math.hypot(h, r - f.R) * ellipseMajorRadius(ell) / f.R;
    };
    const truth = (th: number) => circleAt(th).applyMatrix4(f.map);
    const scale = f.R * 4 + f.center.length();
    return { arc, ell, residual, truth, scale };
}

describe('EllipseMath (ADR-107 slice 0)', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            it('evaluation is the image of the circle at the same θ; the derivative is its tangent', () => {
                const { ell, truth, residual, scale } = fixture(f);
                for (const t of [0, 0.1, 0.37, 0.5, 0.81, 1]) {
                    const th = ell.startAngle + t * ell.sweepAngle;
                    expect(pointOnEllipse(ell, t).distanceTo(truth(th))).toBeLessThan(1e-12 * scale);
                    expect(residual(pointOnEllipse(ell, t))).toBeLessThan(1e-12 * scale);
                    const h = 1e-6;
                    const fd = pointOnEllipse(ell, t + h).sub(pointOnEllipse(ell, t - h)).divideScalar(2 * h);
                    expect(ellipseDerivative(ell, t).distanceTo(fd)).toBeLessThan(1e-6 * fd.length() + 1e-9 * scale);
                }
                // The normal is ⟂ to the plane the points span.
                const n = ellipseNormal(ell)!;
                const a = pointOnEllipse(ell, 0.1).sub(ell.center), b = pointOnEllipse(ell, 0.6).sub(ell.center);
                expect(Math.abs(n.dot(a)) + Math.abs(n.dot(b))).toBeLessThan(1e-12 * scale);
            });

            it('the principal form: a ⟂ b, the same curve, and a, b are the extreme distances from the center', () => {
                const { ell } = fixture(f);
                const pf = ellipsePrincipalForm(ell);
                expect(Math.abs(pf.major.dot(pf.minor))).toBeLessThan(1e-12 * pf.a * pf.a);
                expect(pf.a).toBeGreaterThanOrEqual(pf.b);
                let dmax = 0, dmin = Infinity;
                for (let i = 0; i < 20000; i++) {
                    const d = pointOnEllipse(ell, i / 20000).distanceTo(ell.center);
                    dmax = Math.max(dmax, d);
                    dmin = Math.min(dmin, d);
                }
                expect(pf.a).toBeCloseTo(dmax, 6);
                expect(pf.b).toBeCloseTo(dmin, 6);
                expect(ellipseMajorRadius(ell)).toBeCloseTo(pf.a, 10);
                // θ − φ in the principal pair reads the same point.
                for (const t of [0.2, 0.7]) {
                    const th = ell.startAngle + t * ell.sweepAngle - pf.phi;
                    const p = ell.center.clone().addScaledVector(pf.major, Math.cos(th)).addScaledVector(pf.minor, Math.sin(th));
                    expect(p.distanceTo(pointOnEllipse(ell, t))).toBeLessThan(1e-9 * pf.a);
                }
            });

            it('tessellation stays within the deviation asked for, and every sample is on the curve', () => {
                const { ell, residual, scale } = fixture(f);
                for (const dev of [0.005, 0.05 * f.R]) {
                    const pts = tessellateEllipseAdaptive(ell, dev);
                    expect(pts.length).toBe(ellipseSegmentCount(ell, dev) + 1);
                    for (const p of pts) expect(residual(p)).toBeLessThan(1e-12 * scale);
                    // Worst sag of each chord (dense check of the arc between samples).
                    const n = pts.length - 1;
                    let worst = 0;
                    for (let i = 0; i < n; i++) {
                        const a = pts[i], b = pts[i + 1];
                        const ab = b.clone().sub(a);
                        for (let k = 1; k < 8; k++) {
                            const q = pointOnEllipse(ell, (i + k / 8) / n).sub(a);
                            const along = q.dot(ab) / ab.lengthSq();
                            worst = Math.max(worst, q.sub(ab.clone().multiplyScalar(along)).length());
                        }
                    }
                    expect(worst).toBeLessThanOrEqual(dev * (1 + 1e-9));
                }
                // Cost: the count is the circle's at the major radius, no more.
                const a = ellipseMajorRadius(ell);
                expect(ellipseSegmentCount(ell, 0.005)).toBe(Math.ceil(2 * Math.PI / (2 * Math.acos(1 - 0.005 / a))));
            });

            it('the bounding box holds every point and is touched on each side', () => {
                for (const sweep of [2 * Math.PI, 2.1, -4]) {
                    const { ell } = fixture(f, 0.3, sweep);
                    const box = ellipseBoundingBox(ell);
                    const lo = new Vector3(Infinity, Infinity, Infinity), hi = lo.clone().negate();
                    for (let i = 0; i <= 40000; i++) {
                        const p = pointOnEllipse(ell, i / 40000);
                        lo.min(p);
                        hi.max(p);
                    }
                    const tol = 1e-12 * (f.center.length() + 4 * f.R);
                    for (let k = 0; k < 3; k++) {
                        expect(box.min.getComponent(k)).toBeLessThanOrEqual(lo.getComponent(k) + tol);
                        expect(box.max.getComponent(k)).toBeGreaterThanOrEqual(hi.getComponent(k) - tol);
                        expect(lo.getComponent(k) - box.min.getComponent(k)).toBeLessThan(1e-6 * f.R);
                        expect(box.max.getComponent(k) - hi.getComponent(k)).toBeLessThan(1e-6 * f.R);
                    }
                }
            });

            it('sector area and centroid are those of the dense polygon from the center', () => {
                for (const sweep of [2 * Math.PI, 1.3]) {
                    const { ell } = fixture(f, 0.3, sweep);
                    const n = 20000;
                    const pts = [ell.center.clone()];
                    for (let i = 0; i <= n; i++) pts.push(pointOnEllipse(ell, i / n));
                    const nrm = ellipseNormal(ell)!;
                    let area = 0;
                    const c = new Vector3();
                    for (let i = 1; i < pts.length - 1; i++) {
                        const tri = new Vector3().crossVectors(pts[i].clone().sub(pts[0]), pts[i + 1].clone().sub(pts[0])).dot(nrm) / 2;
                        area += tri;
                        c.addScaledVector(pts[0].clone().add(pts[i]).add(pts[i + 1]).divideScalar(3), tri);
                    }
                    c.divideScalar(area);
                    expect(ellipseSectorArea(ell)).toBeCloseTo(Math.abs(area), Math.max(0, 6 - Math.log10(f.R * f.R)));
                    expect(ellipseSectorCentroid(ell).distanceTo(c)).toBeLessThan(1e-6 * f.R);
                }
                const { ell } = fixture(f);
                const pf = ellipsePrincipalForm(ell);
                expect(ellipseSectorArea(ell)).toBeCloseTo(Math.PI * pf.a * pf.b, 8);
            });

            it('split and reverse are exact: the same C, U, V; the pieces cover the parent', () => {
                const { ell } = fixture(f, 0.3, 4.4);
                const [first, second] = splitEllipseAtParameter(ell, 0.37);
                for (const s of [0, 0.4, 1]) {
                    expect(pointOnEllipse(first, s).distanceTo(pointOnEllipse(ell, 0.37 * s))).toBeLessThan(1e-12 * f.R);
                    expect(pointOnEllipse(second, s).distanceTo(pointOnEllipse(ell, 0.37 + 0.63 * s))).toBeLessThan(1e-12 * f.R);
                    expect(pointOnEllipse(reverseEllipse(ell), s).distanceTo(pointOnEllipse(ell, 1 - s))).toBeLessThan(1e-12 * f.R);
                }
                expect(first.axisU.equals(ell.axisU) && second.axisV.equals(ell.axisV) && first.center.equals(ell.center)).toBe(true);
            });

            it('a line in the plane crosses at its two roots; a tangent line touches once; a line across the plane at its piercing', () => {
                const { ell, residual } = fixture(f, 0, 2 * Math.PI);
                const n = ellipseNormal(ell)!;
                const tol = 1e-9 * (f.R + f.center.length());
                // Through the center, along U + 0.3V: two hits, both on the curve and the line.
                const dir = ell.axisU.clone().add(ell.axisV.clone().multiplyScalar(0.3)).multiplyScalar(2);
                const a = ell.center.clone().sub(dir), b = ell.center.clone().add(dir);
                const hits = intersectLineEllipse(a, b, ell, tol);
                expect(hits.length).toBe(2);
                for (const h of hits) {
                    expect(residual(h.point)).toBeLessThan(1e-9 * f.R);
                    expect(h.point.distanceTo(a.clone().lerp(b, h.tLine))).toBeLessThan(1e-12 * (f.R + f.center.length()));
                    expect(h.point.distanceTo(pointOnEllipse(ell, h.tEllipse))).toBeLessThan(1e-9 * f.R);
                }
                // Tangent at θ = 1.1: one contact, at that point.
                const p = pointOnEllipse(ell, 1.1 / (2 * Math.PI));
                const tan = ellipseDerivative(ell, 1.1 / (2 * Math.PI)).normalize().multiplyScalar(f.R);
                const touch = intersectLineEllipse(p.clone().sub(tan), p.clone().add(tan), ell, tol);
                expect(touch.length).toBe(1);
                expect(touch[0].point.distanceTo(p)).toBeLessThan(1e-4 * f.R);
                // Clear of the curve in the plane: none.
                const out = p.clone().addScaledVector(p.clone().sub(ell.center), 0.2);
                expect(intersectLineEllipse(out.clone().sub(tan), out.clone().add(tan), ell, tol)).toEqual([]);
                // Across the plane through a curve point: one hit there; parallel above it: none.
                const q = pointOnEllipse(ell, 0.6);
                const cross = intersectLineEllipse(q.clone().addScaledVector(n, -f.R), q.clone().addScaledVector(n, 2 * f.R), ell, tol);
                expect(cross.length).toBe(1);
                expect(cross[0].point.distanceTo(q)).toBeLessThan(1e-9 * (f.R + f.center.length()));
                const above = intersectLineEllipse(a.clone().addScaledVector(n, f.R), b.clone().addScaledVector(n, f.R), ell, tol);
                expect(above).toEqual([]);
            });

            it('a plane cuts the curve at its closed-form roots', () => {
                const { ell } = fixture(f, 0, 2 * Math.PI);
                const nrm = ellipseNormal(ell)!;
                const pn = ell.axisU.clone().normalize().add(nrm.clone().multiplyScalar(0.5)).normalize();
                const d = pn.dot(ell.center) + 0.3 * f.R;
                const roots = intersectPlaneEllipse(ell, pn, d, 1e-9 * f.R) as number[];
                expect(roots.length).toBe(2);
                for (const t of roots) expect(Math.abs(pn.dot(pointOnEllipse(ell, t)) - d)).toBeLessThan(1e-9 * (f.R + f.center.length()));
                expect(intersectPlaneEllipse(ell, nrm, nrm.dot(ell.center), 1e-9 * f.R)).toBe('in-plane');
            });

            it('tangent points from a point in the plane: the line to each is along the curve there', () => {
                const { ell } = fixture(f, 0, 2 * Math.PI);
                const p = ell.center.clone().addScaledVector(ell.axisU, 1.7).addScaledVector(ell.axisV, 0.9);
                const ts = ellipseTangentPointsFrom(ell, p);
                expect(ts.length).toBe(2);
                for (const t of ts) {
                    const toP = p.clone().sub(pointOnEllipse(ell, t)).normalize();
                    const tan = ellipseDerivative(ell, t).normalize();
                    expect(new Vector3().crossVectors(toP, tan).length()).toBeLessThan(1e-9);
                }
            });

            it('the nearest point agrees with a brute-force search; the nearest point to a ray too', () => {
                const { ell } = fixture(f, 0.3, 4.4);
                const n = ellipseNormal(ell)!;
                const brute = (dist: (p: Vector3) => number) => {
                    let best = Infinity;
                    for (let i = 0; i <= 200000; i++) best = Math.min(best, dist(pointOnEllipse(ell, i / 200000)));
                    return best;
                };
                for (const q of [
                    ell.center.clone().addScaledVector(ell.axisU, 1.3).addScaledVector(n, 0.4 * f.R),
                    ell.center.clone().addScaledVector(ell.axisV, 0.2),
                    ell.center.clone().addScaledVector(ell.axisU, -2),
                ]) {
                    const near = nearestPointOnEllipse(ell, q);
                    expect(near.distance).toBeLessThanOrEqual(brute((p) => p.distanceTo(q)) + 1e-9 * f.R);
                }
                const origin = ell.center.clone().addScaledVector(n, 3 * f.R).addScaledVector(ell.axisU, 0.8);
                const dir = n.clone().negate().add(ell.axisV.clone().normalize().multiplyScalar(0.2));
                const rayDist = (p: Vector3) => {
                    const w = p.clone().sub(origin);
                    const dd = dir.clone().normalize();
                    return w.addScaledVector(dd, -Math.max(0, w.dot(dd))).length();
                };
                const r = nearestPointOnEllipseToRay(ell, origin, dir);
                expect(r.distance).toBeLessThanOrEqual(brute(rayDist) + 1e-9 * f.R);
            });

            it('length: quadrature agrees with a Richardson-extrapolated chord sum, and is not π(a + b)', () => {
                for (const sweep of [2 * Math.PI, 1.9]) {
                    const { ell } = fixture(f, 0.3, sweep);
                    const chordSum = (n: number) => {
                        let s = 0;
                        let prev = pointOnEllipse(ell, 0);
                        for (let i = 1; i <= n; i++) {
                            const p = pointOnEllipse(ell, i / n);
                            s += p.distanceTo(prev);
                            prev = p;
                        }
                        return s;
                    };
                    const fine = chordSum(40000), coarse = chordSum(20000);
                    const ref = fine + (fine - coarse) / 3;
                    expect(Math.abs(ellipseLength(ell) - ref)).toBeLessThan(1e-9 * ref);
                    // Partial lengths add up.
                    expect(ellipseLength(ell, 0, 0.4) + ellipseLength(ell, 0.4, 1)).toBeCloseTo(ellipseLength(ell), 9);
                }
                const { ell } = fixture(f);
                const pf = ellipsePrincipalForm(ell);
                expect(Math.abs(ellipseLength(ell) - Math.PI * (pf.a + pf.b))).toBeGreaterThan(1e-4 * pf.a);
            });
        });
    }

    it('ADR-107 D5: an arc made an ellipse and back is the same arc; a non-round ellipse stays', () => {
        const arc: ArcCurve = normalizeArcBasis({
            type: 'arc', center: new Vector3(1, 2, 3), normal: AX2.clone(), radius: 3,
            startAngle: 0.4, sweepAngle: -2.2, refAxis: frameOf(AX2)[0],
        });
        const e = ellipseFromArc(arc);
        expect(isEllipseRound(e)).toBe(true);
        const back = normalizeConic(e) as ArcCurve;
        expect(back.type).toBe('arc');
        expect(back.radius).toBeCloseTo(3, 14);
        expect(back.startAngle).toBe(arc.startAngle);
        expect(back.sweepAngle).toBe(arc.sweepAngle);
        expect(back.normal.distanceTo(arc.normal)).toBeLessThan(1e-15);
        expect(back.refAxis.distanceTo(arc.refAxis)).toBeLessThan(1e-15);
        const { ell } = fixture(FRAMES[1]);
        expect(normalizeConic(ell)).toBe(ell);
        expect(arcFromRoundEllipse(ell)).toBeNull();
    });

    it('a collapsed ellipse is recognized: no normal, no coordinates', () => {
        const e: EllipseCurve = {
            type: 'ellipse', center: new Vector3(), axisU: new Vector3(2, 0, 0), axisV: new Vector3(3, 0, 0),
            startAngle: 0, sweepAngle: 2 * Math.PI,
        };
        expect(isEllipseCollapsed(e)).toBe(true);
        expect(ellipseNormal(e)).toBeNull();
        expect(ellipseCoordinates(e, new Vector3(1, 0, 0))).toBeNull();
    });

    it('a long, skewed ellipse reads its own points back at their angles', () => {
        // A plane 1.9e-7 rad off a radius-1.25 cylinder's axis: the ellipse
        // is 1.3e7 across, its semi-diameters skewed (fuzz hunt d51db0e2ea).
        const e: EllipseCurve = {
            type: 'ellipse', center: new Vector3(1.5, 5285472.350568072, 3),
            axisU: new Vector3(0, 6606836.230678336, 1.25), axisV: new Vector3(1.25, 0.7216878364870319, 0),
            startAngle: 2.498091544796509, sweepAngle: 1.651573375838211e-7,
        };
        for (const theta of [2.498091544796509, 2.4980916, 2.498091710953847]) {
            const p = e.center.clone().addScaledVector(e.axisU, Math.cos(theta)).addScaledVector(e.axisV, Math.sin(theta));
            const q = ellipseCoordinates(e, p)!;
            expect(Math.abs(Math.atan2(q.y, q.x) - theta)).toBeLessThan(1e-13);
            expect(Math.abs(Math.hypot(q.x, q.y) - 1)).toBeLessThan(1e-12);
        }
    });
});
