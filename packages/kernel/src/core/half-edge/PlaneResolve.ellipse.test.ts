/**
 * A cylinder cut slant at one end (ABC 00067046, a drill through a plate
 * at an angle): its wall is a `ruled` band between a circle and an
 * ellipse. Moving the wall changes the radius and keeps the slant cap's
 * plane, so the ellipse scales about its center (`PlaneResolveEllipse`).
 * Moving the slant cap slides the ellipse along the axis, its shape kept;
 * so does moving either cap of a cylinder cut slant at both ends (both
 * rails ellipses, the wall read as the round cylinder they lie on) or of
 * an elliptic cylinder (a hole drawn as an ellipse and pushed), whose own
 * offset is no elliptic cylinder and is refused.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { isArc, type ArcCurve, type EllipseCurve } from './EdgeCurve';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { setEdgeCurve } from './RadialRingCore';
import { PlaneResolveRejection, offsetFaceSet, planPlaneMove, planeMoveSegments } from './PlaneResolve';
import { faceFrame } from './PlaneResolveFrames';
import { ellipseOnCylinder } from './PlaneResolveEllipse';
import { pointOnEllipse } from '../math/EllipseMath';
import { pointOnArc } from '../math/ArcMath';
import { FRAMES, P, round, toLocal, type Frame } from './PlaneResolve.testutil';
import { makeEllipseMonogon } from './EllipseDraw';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';

/** The cap's slope: the top plane is z = 1 + K·x (local). */
const K = Math.tan(Math.PI / 7);
const clean = (m: HalfEdgeMesh) => validateMesh(m, undefined, { checkCoplanarFold: true });
const along = (f: Frame, x: number, y: number, z: number) => P(f, x, y, z).sub(P(f, 0, 0, 0));
const ellipses = (m: HalfEdgeMesh): EllipseCurve[] => {
    const out = new Set<EllipseCurve>();
    for (const he of m.halfEdges.values()) if (he.curve.type === 'ellipse') out.add(he.curve);
    return [...out];
};

/** Cut the rim circle of `m` at height `z` by the plane through its center of slope `k` (z + k·x). */
function slantRim(m: HalfEdgeMesh, f: Frame, z: number, k: number): void {
    const rim = [...m.halfEdges.values()].find((h) => isArc(h.curve) && Math.abs(toLocal(f, h.curve.center).z - z) < 1e-9)!;
    const arc = rim.curve as ArcCurve;
    const start = toLocal(f, pointOnArc(arc, 0));
    const turn = Math.sign(arc.normal.dot(along(f, 0, 0, 1)));
    const e: EllipseCurve = {
        type: 'ellipse', center: arc.center.clone(), axisU: along(f, 1, 0, k), axisV: along(f, 0, 1, 0),
        startAngle: Math.atan2(start.y, start.x), sweepAngle: turn * arc.sweepAngle,
    };
    setEdgeCurve(rim, e);
    rim.vertex.position.copy(pointOnEllipse(e, 1));
}

/** The unit cylinder of `round`, its top cut by the plane z = 1 + K·x. */
function slantRod(f: Frame): HalfEdgeMesh {
    const m = round(f, true);
    slantRim(m, f, 1, K);
    return m;
}

/** The slope of the second cut: the bottom plane is z = J·x (local). */
const J = -Math.tan(Math.PI / 9);

/** The unit cylinder of `round`, cut slant at both ends: top z = 1 + K·x, bottom z = J·x. */
function slantBothRod(f: Frame): HalfEdgeMesh {
    const m = round(f, true);
    slantRim(m, f, 1, K);
    slantRim(m, f, 0, J);
    return m;
}

/** An elliptic rod: semi-axes 2 (x) and 1 (y), z = 0 to 1. */
function ellipticRod(f: Frame): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const { face } = makeEllipseMonogon(m, {
        type: 'ellipse', center: P(f, 0, 0, 0), axisU: along(f, 2, 0, 0), axisV: along(f, 0, 1, 0), startAngle: 0, sweepAngle: 2 * Math.PI,
    });
    const bottom = face.outerLoop!.twin!;
    m.extrudeFace(face, f.s);
    closeBottomFromNullFaceLoop(m, bottom);
    return m;
}

/** The flat face whose every vertex is at local height `z` along the slope `k` (z + k·x). */
const capAt = (m: HalfEdgeMesh, f: Frame, z: number, k: number): Face => [...m.faces.values()].find((face) =>
    face.surface.kind !== 'ruled' || m.getFaceHalfEdges(face, 'all').length === 1
        ? m.getFaceVertices(face, 'all').every((v) => { const l = toLocal(f, v.position); return Math.abs(l.z - z - k * l.x) < 1e-9; })
        : false)!;

/** The wall: the ruled face between the circle and the ellipse. */
const wallOf = (m: HalfEdgeMesh): Face => [...m.faces.values()].find((face) => face.surface.kind === 'ruled')!;

describe.each(FRAMES)('a slant-cut cylinder wall — $name', (f) => {
    it('reads as a cylinder, the ellipse on it', () => {
        const m = slantRod(f);
        expect(clean(m)).toEqual([]);
        const wall = wallOf(m);
        expect(faceFrame(m, wall)?.kind).toBe('cone');
        const [e] = ellipses(m);
        const circle = [...m.halfEdges.values()].map((h) => h.curve).find(isArc)!;
        expect(ellipseOnCylinder(e, circle)?.radius).toBeCloseTo(f.s, 9);
        // An ellipse off the cylinder is not read as on it.
        expect(ellipseOnCylinder({ ...e, axisV: e.axisV.clone().multiplyScalar(1.01) }, circle)).toBeNull();
    });

    it.each([0.3, -0.4])('moving the wall by %s scales the ellipse and keeps the cap', (d) => {
        const m = slantRod(f);
        const before = computeSignedVolume(m);
        const wall = wallOf(m);
        const plan = planPlaneMove(m, new Map([[wall.id, 1]]));
        expect(plan.ellipses).toHaveLength(1);
        expect(plan.min!.t / f.s).toBeCloseTo(-1, 5); // the ellipse and circle shrink to nothing together
        expect(planeMoveSegments(m, plan, d * f.s).length).toBeGreaterThan(0);
        offsetFaceSet(m, [wall], d * f.s);
        expect(clean(m)).toEqual([]);
        const [e] = ellipses(m);
        const s = 1 + d;
        expect(e.axisU.length()).toBeCloseTo(s * Math.hypot(1, K) * f.s, 9);
        expect(e.axisV.length()).toBeCloseTo(s * f.s, 9);
        for (const v of m.vertices.values()) {
            const l = toLocal(f, v.position);
            expect(Math.hypot(l.x, l.y)).toBeCloseTo(s, 9);
            if (l.z > 0.5) expect(l.z).toBeCloseTo(1 + K * l.x, 9);
        }
        // Volume π r² times the axis length at the center, which stays 1.
        expect(computeSignedVolume(m) / before).toBeCloseTo(s * s, 2);
    });

    it('stops short of shrinking the ellipse to nothing', () => {
        const m = slantRod(f);
        const wall = wallOf(m);
        expect(() => offsetFaceSet(m, [wall], -1.2 * f.s)).toThrow(PlaneResolveRejection);
    });
});

describe.each(FRAMES)('an ellipse slides along its wall with its cap — $name', (f) => {
    it.each([0.3, -0.4])('moving the slant cap by %s slides the ellipse along the axis, its shape kept', (d) => {
        const m = slantRod(f);
        const before = computeSignedVolume(m);
        const cap = capAt(m, f, 1, K);
        const plan = planPlaneMove(m, new Map([[cap.id, 1]]));
        expect(plan.ellipses).toHaveLength(1);
        offsetFaceSet(m, [cap], d * f.s);
        expect(clean(m)).toEqual([]);
        const [e] = ellipses(m);
        // The cap moves d along its unit normal, so it rises d·√(1 + K²) on the axis.
        const rise = d * Math.hypot(1, K);
        expect(toLocal(f, e.center).z).toBeCloseTo(1 + rise, 9);
        expect(e.axisU.length()).toBeCloseTo(Math.hypot(1, K) * f.s, 9);
        expect(e.axisV.length()).toBeCloseTo(f.s, 9);
        for (const v of m.vertices.values()) {
            const l = toLocal(f, v.position);
            expect(Math.hypot(l.x, l.y)).toBeCloseTo(1, 9);
            if (l.z > 0.5) expect(l.z).toBeCloseTo(1 + rise + K * l.x, 9);
        }
        expect(computeSignedVolume(m) / before).toBeCloseTo(1 + rise, 2);
    });

    it('a cylinder cut slant at both ends reads as round: its wall scales both ellipses, each cap slides its own', () => {
        const m = slantBothRod(f);
        expect(clean(m)).toEqual([]);
        const wall = wallOf(m);
        expect(faceFrame(m, wall)?.kind).toBe('cone');
        // The caps' planes meet at x = −1/(K − J) ≈ −1.183: grown to that radius, they cross (#859).
        offsetFaceSet(m, [wall], 0.15 * f.s);
        expect(clean(m)).toEqual([]);
        for (const e of ellipses(m)) expect(e.axisV.length()).toBeCloseTo(1.15 * f.s, 9);
        offsetFaceSet(m, [capAt(m, f, 0, J)], 0.1 * f.s);
        expect(clean(m)).toEqual([]);
        const low = ellipses(m).find((e) => toLocal(f, e.center).z < 0.5)!;
        expect(toLocal(f, low.center).z).toBeCloseTo(-0.1 * Math.hypot(1, J), 9);
        for (const v of m.vertices.values()) expect(Math.hypot(toLocal(f, v.position).x, toLocal(f, v.position).y)).toBeCloseTo(1.15, 9);
    });

    it('a cylinder cut slant at both ends: its wall stops short of growing until the caps cross (#859)', () => {
        const m = slantBothRod(f);
        const wall = wallOf(m);
        const limit = planPlaneMove(m, new Map([[wall.id, 1]])).max;
        expect(limit?.reason).toBe('walls-meet');
        expect(limit!.t / f.s).toBeCloseTo(1 / (K - J) - 1, 2);
        expect(() => offsetFaceSet(m, [wall], 0.25 * f.s)).toThrow(PlaneResolveRejection);
    });

    it.each([0.3, -0.4])('an elliptic cylinder holds while a cap moves by %s; its rim slides along it', (d) => {
        const m = ellipticRod(f);
        expect(clean(m)).toEqual([]);
        const wall = wallOf(m);
        expect(faceFrame(m, wall)?.kind).toBe('prism');
        const before = computeSignedVolume(m);
        offsetFaceSet(m, [capAt(m, f, 1, 0)], d * f.s);
        expect(clean(m)).toEqual([]);
        const top = ellipses(m).find((e) => toLocal(f, e.center).z > 0.5)!;
        expect(toLocal(f, top.center).z).toBeCloseTo(1 + d, 9);
        expect(top.axisU.length()).toBeCloseTo(2 * f.s, 9);
        expect(top.axisV.length()).toBeCloseTo(f.s, 9);
        expect(computeSignedVolume(m) / before).toBeCloseTo(1 + d, 2);
    });

    it('an elliptic cylinder is not offset: its parallel curve is no ellipse', () => {
        const m = ellipticRod(f);
        expect(() => planPlaneMove(m, new Map([[wallOf(m).id, 1]]))).toThrow(/elliptic wall/);
    });
});
