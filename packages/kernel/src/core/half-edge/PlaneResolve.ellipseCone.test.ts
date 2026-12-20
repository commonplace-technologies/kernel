/**
 * A right cone cut slant at one end (a countersink through a tilted plate):
 * its wall is a `ruled` band between a circle and an ellipse, the cone's
 * section by the flat cap. The wall reads as the cone (`ellipseOnCone`),
 * and both moves keep the section an exact ellipse (`PlaneResolveEllipse`):
 * the cap moving takes it by the homothety about the apex; the wall moving
 * (its offset, the cone with its apex moved along the axis) by that and
 * the apex's run. It used to read as no cone, and both moves were refused.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { isArc, type ArcCurve, type EllipseCurve } from './EdgeCurve';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { setEdgeCurve } from './RadialRingCore';
import { offsetFaceSet, planPlaneMove } from './PlaneResolve';
import { faceFrame } from './PlaneResolveFrames';
import { ellipseOnCone } from './PlaneResolveEllipse';
import { pointOnEllipse, pointToEllipseAngle } from '../math/EllipseMath';
import { planeSectionEllipse } from '../math/PlaneRailSection';
import { FRAMES, P, round, toLocal, type Frame } from './PlaneResolve.testutil';

/** The cap's slope: the top plane is z = 1 + K·x (local). */
const K = Math.tan(Math.PI / 7);
/** The cone: radius 1 at z = 0, ½ at z = 1, its apex at z = 2 (local). */
const radiusAt = (z: number) => 1 - z / 2;
const clean = (m: HalfEdgeMesh) => validateMesh(m, undefined, { checkCoplanarFold: true });
const along = (f: Frame, x: number, y: number, z: number) => P(f, x, y, z).sub(P(f, 0, 0, 0));
const wallOf = (m: HalfEdgeMesh): Face => [...m.faces.values()].find((x) => x.surface.kind === 'ruled')!;
const ellipseOf = (m: HalfEdgeMesh): EllipseCurve => [...m.halfEdges.values()].map((h) => h.curve).find((c): c is EllipseCurve => c.type === 'ellipse')!;
const capOf = (m: HalfEdgeMesh): Face => [...m.faces.values()].find((x) => {
    const hes = m.getFaceHalfEdges(x, 'all');
    return hes.length === 1 && hes[0].curve.type === 'ellipse';
})!;

/** The frustum of `round`, its top cut by the plane z = 1 + K·x: the top rim is the cone's section. */
function slantCone(f: Frame): HalfEdgeMesh {
    const m = round(f, true, 0.5);
    const wall = wallOf(m);
    const { railA, railB } = wall.surface as Extract<Face['surface'], { kind: 'ruled' }>;
    const [base, top] = Math.abs(toLocal(f, (railA.curve as ArcCurve).center).z) < 1e-9 ? [railA, railB] : [railB, railA];
    const arc = top.curve as ArcCurve;
    const sec = planeSectionEllipse({ railA: railA.curve as ArcCurve, railB: railB.curve as ArcCurve }, P(f, 0, 0, 1), along(f, -K, 0, 1));
    if (sec.kind !== 'ellipse') throw new Error(sec.reason);
    // The seam: the ruling from the base's vertex to the apex, met by the plane.
    const b0 = toLocal(f, base.vertex.position);
    const s = (1 + K * b0.x) / (2 + K * b0.x);
    const seam = P(f, b0.x * (1 - s), b0.y * (1 - s), 2 * s);
    const turn = Math.sign(arc.normal.dot(along(f, 0, 0, 1))) * Math.sign(arc.sweepAngle);
    const { center, axisU, axisV } = sec.ellipse;
    const flip = Math.sign(new Vector3().crossVectors(axisU, axisV).dot(along(f, 0, 0, 1))) !== turn;
    const e: EllipseCurve = { type: 'ellipse', center, axisU, axisV: flip ? axisV.clone().negate() : axisV, startAngle: 0, sweepAngle: 2 * Math.PI };
    e.startAngle = pointToEllipseAngle(e, seam);
    setEdgeCurve(top, e);
    top.vertex.position.copy(pointOnEllipse(e, 0));
    return m;
}

/** Every point of `e` on the cone of radius `r0 − z/2` and on the plane z = h + K·x (local). */
function expectSection(f: Frame, e: EllipseCurve, r0: number, h: number): void {
    for (let i = 0; i < 32; i++) {
        const l = toLocal(f, pointOnEllipse(e, i / 32));
        expect(Math.hypot(l.x, l.y)).toBeCloseTo(r0 - l.z / 2, 9);
        expect(l.z).toBeCloseTo(h + K * l.x, 9);
    }
}

describe.each(FRAMES)('a slant-cut cone wall — $name', (f) => {
    it('reads as a cone, the ellipse on it', () => {
        const m = slantCone(f);
        expect(clean(m)).toEqual([]);
        const frame = faceFrame(m, wallOf(m));
        expect(frame?.kind).toBe('cone');
        expect(frame?.kind === 'cone' && frame.slope).toBeCloseTo(-0.5, 9);
        const e = ellipseOf(m);
        const base = [...m.halfEdges.values()].map((h) => h.curve).find(isArc)!;
        const seam = pointOnEllipse(e, 0);
        expect(ellipseOnCone(e, base, seam)?.radius).toBeCloseTo(radiusAt(toLocal(f, seam).z) * f.s, 9);
        // An ellipse off the cone is not read as on it.
        expect(ellipseOnCone({ ...e, axisV: e.axisV.clone().multiplyScalar(1.01) }, base, seam)).toBeNull();
    });

    it.each([0.2, -0.3])('moving the cap by %s moves the ellipse to the moved plane\'s section', (d) => {
        const m = slantCone(f);
        const cap = capOf(m);
        expect(planPlaneMove(m, new Map([[cap.id, 1]])).ellipses).toHaveLength(1);
        offsetFaceSet(m, [cap], d * f.s);
        expect(clean(m)).toEqual([]);
        // The cap moves d along its unit normal: its plane rises d·√(1 + K²) on the axis.
        expectSection(f, ellipseOf(m), 1, 1 + d * Math.hypot(1, K));
    });

    it.each([0.1, -0.15])('moving the wall by %s keeps the cap: the ellipse is the offset cone\'s section', (d) => {
        const m = slantCone(f);
        const before = computeSignedVolume(m);
        offsetFaceSet(m, [wallOf(m)], d * f.s);
        expect(clean(m)).toEqual([]);
        // The cone offset by d: its radius at each height grows by d·√(1 + ¼).
        expectSection(f, ellipseOf(m), 1 + d * Math.hypot(1, 0.5), 1);
        expect(Math.sign(computeSignedVolume(m) - before)).toBe(Math.sign(d));
    });
});
