/**
 * A plane against a piece of a sphere or ring torus, in closed form
 * (decision, 2026-11-15): the section circles clipped to the face
 * (`PlaneFaceIntersection.solvePlaneFace`), and where the flat face of a
 * face-face pair meets such a circle at a corner (`FaceFaceIntersection`).
 * The shapes and their inversion are `SphereTorusForm.ts`.
 * @internal
 */
import type { Vector3 } from './linear';
import { TOLERANCES } from './KernelTolerances';
import { splitStretch, toFrame, type FaceModel, type PlaneModel } from './CurveSurfaceIntersection';
import { piecePoint, regionContains, type P2, type Region } from './FaceTrimRegion';
import { absorbAlong } from './BoundaryAlong';
import { cornerWindowCuts } from './SectionCornerWindows';
import { shapeDistance, sphereTorusOf, sphereTorusPlaneCircles, sphereTorusUV } from './SphereTorusForm';
import type { PlaneFaceCircle, PlaneFaceContact, PlaneFaceCurve, PlaneFaceEllipse, PlaneFaceIntersection } from './PlaneFaceIntersection';
import { hypot2 } from './hypot';
import * as libm from './fdlibm';

const TWO_PI = 2 * Math.PI;
/** Samples of a circle for the closed-form check and the along-boundary test. */
const CHECK_SAMPLES = 8;
/** A circle's finest sampling in `splitStretch`: corners nearer the plane than one of its steps are looked at again. */
const CORNER_STEP_SAMPLES = 256;

/**
 * The plane `n·P = d`, its incidence band and the model's scale.
 * @internal
 */
export interface SectionPlane {
    n: Vector3;
    d: number;
    tol: number;
    scale: number;
}

/**
 * A circle or ellipse record over `start + s·sweep` (a circle when `U`
 * and `V` are square and equal within the incidence band).
 * @internal
 */
export function ellipseRecord(
    C: Vector3, U: Vector3, V: Vector3, start: number, sweep: number, closed: boolean,
    uvOf: (P: Vector3) => [number, number],
): PlaneFaceEllipse | PlaneFaceCircle {
    const point = (s: number) => {
        const th = start + s * sweep;
        return C.clone().addScaledVector(U, libm.cos(th)).addScaledVector(V, libm.sin(th));
    };
    const lu = U.length(), lv = V.length();
    const round = Math.abs(lu - lv) <= TOLERANCES.railSurfaceIncidenceRel * Math.max(lu, lv) && Math.abs(U.dot(V)) <= TOLERANCES.railSurfaceIncidenceRel * lu * lv;
    const base = {
        center: C, axisU: U, axisV: V, startAngle: start, sweepAngle: sweep,
        point, uv: (s: number) => uvOf(point(s)), tangent: false, closed,
    };
    return round ? { kind: 'circle', ...base, radius: lu } : { kind: 'ellipse', ...base };
}

/**
 * The circles where the plane cuts a grid face that is a piece of a sphere
 * or a ring torus, each clipped to the face's region by the closed-form
 * inversion; `null` when the face is no such piece, the section is no
 * circle (a torus cut aslant), or a sample misses: then the march.
 * @internal
 */
export function sphereTorusSection(
    m: FaceModel, cx: SectionPlane, near: (P: Vector3) => boolean,
): PlaneFaceIntersection | null {
    const surf = m.surf!;
    const f = sphereTorusOf(surf, m.grid!);
    if (!f) return null;
    const sec = sphereTorusPlaneCircles(f, cx.n, cx.d, cx.tol);
    if (!sec) return null;
    const uvOf = (P: Vector3) => sphereTorusUV(f, P);
    const r = m.region;
    const inRegion = (P: Vector3) => { const q = uvOf(P); return regionContains(r, q[0], q[1]); };
    const curves: PlaneFaceCurve[] = [];
    for (const c of sec.circles) {
        const at = (th: number) => c.center.clone().addScaledVector(c.U, libm.cos(th)).addScaledVector(c.V, libm.sin(th));
        // Check the closed form: on the plane, and on the surface at its own (u, v).
        for (let i = 0; i < CHECK_SAMPLES; i++) {
            const P = at((TWO_PI * i) / CHECK_SAMPLES);
            const [u, v] = uvOf(P);
            const uc = Math.min(surf.u1, Math.max(surf.u0, u)), vc = Math.min(surf.v1, Math.max(surf.v0, v));
            if (!(Math.abs(cx.n.dot(P) - cx.d) <= cx.tol) || !(Math.abs(shapeDistance(f, P)) <= cx.tol)) return null;
            if (uc === u && vc === v && !(surf.point(u, v).distanceTo(P) <= cx.tol)) return null;
        }
        const inside = (s: number) => inRegion(at(TWO_PI * s));
        // Where the circle runs along the face's boundary (a sphere's
        // equator on its octants' edges), which side of the boundary it is
        // is rounding, so the clip finds a stretch's end past a corner
        // only to the tangent merge length, and where depends on the frame
        // (OCCT ZI5 turned and moved off the origin: ends 2e-5 apart, the
        // pieces' measure 1e-4 off). An end that close to a corner of the
        // region lying on the circle is put on that corner.
        const reach = TOLERANCES.curveSurfaceTangentMergeRel * cx.scale / (TWO_PI * c.radius);
        const onCircle: number[] = [];
        const corners: P2[] = [];
        for (const loop of [...(r.outer ? [r.outer] : []), ...r.holes]) {
            if (loop.kind === 'path') for (const piece of loop.pieces) corners.push(piecePoint(piece, 0));
        }
        // With no outer loop the region is the whole domain: its corners.
        const dom = r.domain;
        if (!r.outer && dom) corners.push([dom.x0, dom.y0], [dom.x1, dom.y0], [dom.x1, dom.y1], [dom.x0, dom.y1]);
        for (const q of corners) {
            const K = surf.point(q[0], q[1]);
            const w = K.clone().sub(c.center);
            if (!(Math.abs(cx.n.dot(K) - cx.d) <= cx.tol) || !(Math.abs(w.length() - c.radius) <= cx.tol)) continue;
            const th = libm.atan2(w.dot(c.V), w.dot(c.U)) / TWO_PI;
            onCircle.push(th < 0 ? th + 1 : th);
        }
        const snapToCorner = (x: number): number => {
            let best = x, gap = reach;
            for (const k of onCircle) {
                const sk = k + Math.round(x - k);
                if (Math.abs(sk - x) <= gap) { gap = Math.abs(sk - x); best = sk; }
            }
            return best;
        };
        const pieces = absorbAlong(splitWithCorners(surf, r, cx, c, inside), (s) => inside(s) || near(at(TWO_PI * s)));
        const ins = pieces.filter((p) => p.inside).map((p) => ({ a: p.s0, b: p.s1 }));
        let spans = ins;
        if (ins.length > 1 && ins[0].a === 0 && ins[ins.length - 1].b === 1) {
            // Across the circle's start, the last piece runs on into the first.
            const first = ins[0], last = ins[ins.length - 1];
            spans = [...ins.slice(1, -1), { a: last.a, b: 1 + first.b }];
        }
        spans = spans.map(({ a, b }) => (a === 0 && b === 1 ? { a, b } : { a: snapToCorner(a), b: snapToCorner(b) }));
        for (const { a, b } of spans) {
            const whole = a === 0 && b === 1;
            // A stretch along the face's own boundary (a great circle on a
            // patch line) is on the faces both sides of it: it is given to
            // the one on the plane's front side only, as the march does, so
            // the imprint meets it once. Where the plane touches the surface
            // along it (a torus's crest) both faces are behind the plane: it
            // goes to the face it starts (the line is its `u0` or `v0` side).
            const along = Array.from({ length: CHECK_SAMPLES - 1 }, (_, i) => at(TWO_PI * (a + ((b - a) * (i + 1)) / CHECK_SAMPLES))).every(near);
            if (along && !(c.tangent ? startSide(surf, uvOf(at(TWO_PI * (a + b) / 2)))
                : cx.n.dot(surf.point((surf.u0 + surf.u1) / 2, (surf.v0 + surf.v1) / 2)) - cx.d > 0)) continue;
            // Where the circle only grazes the boundary (tangent to it at a
            // corner), it stays within the band over about `√(tol·r)`: that
            // stretch is a touch, not a curve (the march's merge length).
            if (along && c.radius * TWO_PI * (b - a) <= TOLERANCES.curveSurfaceTangentMergeRel * cx.scale) continue;
            const rec = ellipseRecord(c.center, c.U, c.V, TWO_PI * a, TWO_PI * (b - a), whole, uvOf);
            rec.tangent = c.tangent;
            curves.push(rec);
        }
    }
    const contacts: PlaneFaceContact[] = [];
    for (const P of sec.points) {
        const [u, v] = uvOf(P);
        if (regionContains(r, u, v)) contacts.push({ point: P, u, v, tangent: true });
    }
    return { kind: 'intersection', curves, contacts, coplanar: null, method: 'march', certified: true, unreadableLoops: m.unreadable };
}

/**
 * The circle's stretches in and out of the region: sampled, then looked at
 * again about each corner the plane passes a hair from (`SectionCornerWindows`).
 */
function splitWithCorners(
    surf: { point: (u: number, v: number) => Vector3 }, r: Region, cx: SectionPlane,
    c: { center: Vector3; U: Vector3; V: Vector3; radius: number }, inside: (s: number) => boolean,
): Array<{ s0: number; s1: number; inside: boolean }> {
    const sampled = splitStretch(0, 1, null, inside);
    const length = TWO_PI * c.radius;
    const nearest = (P: Vector3) => {
        const w = P.clone().sub(c.center);
        const th = libm.atan2(w.dot(c.V), w.dot(c.U));
        return (th < 0 ? th + TWO_PI : th) / TWO_PI;
    };
    const extra = cornerWindowCuts(r, (q) => surf.point(q[0], q[1]), cx.n, cx.d, cx.tol, length, length / CORNER_STEP_SAMPLES, nearest, inside);
    if (extra.length === 0) return sampled;
    const cuts = [...sampled.slice(1).map((p) => p.s0), ...extra];
    return splitStretch(0, 1, cuts, inside);
}

/** Whether `q` is nearer a face's `u0` or `v0` side than any other side of its domain. */
function startSide(s: { u0: number; u1: number; v0: number; v1: number }, q: [number, number]): boolean {
    const du = s.u1 - s.u0, dv = s.v1 - s.v0;
    const d = [(q[0] - s.u0) / du, (s.u1 - q[0]) / du, (q[1] - s.v0) / dv, (s.v1 - q[1]) / dv].map(Math.abs);
    return Math.min(d[0], d[2]) <= Math.min(d[1], d[3]);
}

/**
 * Where a circle meets a corner of the flat face tangent to one of its
 * edges (a sphere's great circle on a box face, tangent to the far edges
 * at their corners: OCCT `bcommon_simple` A2), the clip finds the end only
 * to `√tol`; an end within the tangent merge length `merge` of a corner of
 * `region` lying on the circle is put on that corner, at its own angle.
 * @internal
 */
export function circleCornerEnds(
    region: Region, f: PlaneModel, rec: PlaneFaceCircle, merge: number, tol: number,
): (a: number, b: number) => { a: number; b: number } {
    const corners: P2[] = [];
    for (const loop of [...(region.outer ? [region.outer] : []), ...region.holes]) {
        if (loop.kind === 'path') for (const p of loop.pieces) corners.push(piecePoint(p, 0));
    }
    const c = toFrame(f, rec.center);
    const onCircle = corners.filter((q) => Math.abs(hypot2(q[0] - c[0], q[1] - c[1]) - rec.radius) <= tol);
    const U = rec.axisU.clone().divideScalar(rec.radius), V = rec.axisV.clone().divideScalar(rec.radius);
    const reach = merge / (rec.radius * Math.abs(rec.sweepAngle));
    const snap = (s: number): number => {
        const q = toFrame(f, rec.point(s));
        for (const k of onCircle) {
            if (hypot2(q[0] - k[0], q[1] - k[1]) > merge) continue;
            const P = f.origin.clone().addScaledVector(f.e1, k[0]).addScaledVector(f.e2, k[1]).sub(rec.center);
            const th = libm.atan2(P.dot(V), P.dot(U));
            const s0 = (th - rec.startAngle) / rec.sweepAngle;
            const period = TWO_PI / Math.abs(rec.sweepAngle);
            const sk = s0 + period * Math.round((s - s0) / period);
            if (Math.abs(sk - s) <= reach) return sk;
        }
        return s;
    };
    return (a, b) => ({ a: snap(a), b: snap(b) });
}
