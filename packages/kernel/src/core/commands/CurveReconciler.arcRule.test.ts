/**
 * ADR-124 Q3 (decision 2026-10-29) — an open arc with one end moved
 * keeps its proportion (the angle it sweeps, ADR-091) by default; `Tab`
 * offers keeping its radius or the direction it leaves the end that
 * stayed, when they reach the moved end. In three frames.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { perpendicular } from '../half-edge/DevelopedArcTrim.testutil';
import { arcFromThreePoints, arcTangentAt, pointOnArc } from '../math/ArcMath';
import {
    arcRuleOffers,
    consistentArcs,
    reconcileArcs,
    setCurveReconciliationHandler,
    type ArcRule,
    type CurveReconciliation,
} from './CurveReconciler';

const PLANES = [
    { name: 'XY at the origin', center: new Vector3(), axis: new Vector3(0, 0, 1), R: 5 },
    { name: 'tilted, off-origin', center: new Vector3(13.7, -4.2, 6.9), axis: new Vector3(0.31, -0.52, 0.79).normalize(), R: 5 },
    { name: 'building scale, tilted, off-origin', center: new Vector3(250, -130, 12), axis: new Vector3(-0.4, 0.3, 0.86).normalize(), R: 40 },
];
type Plane = (typeof PLANES)[number];

/** An open arc of `plane`'s circle from 10° to 110°, a wire between `a` and `b`. */
function openArc(plane: Plane) {
    const u = perpendicular(plane.axis);
    const v = new Vector3().crossVectors(plane.axis, u);
    const at = (deg: number, r = plane.R): Vector3 => plane.center.clone()
        .addScaledVector(u, r * Math.cos((deg * Math.PI) / 180))
        .addScaledVector(v, r * Math.sin((deg * Math.PI) / 180));
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(at(10));
    const b = mesh.addVertex(at(110));
    mesh.makeArcEdge(a, b, arcFromThreePoints(at(10), at(60), at(110)));
    return { mesh, a, b, at, scale: plane.R + plane.center.length() };
}

function arcOf(mesh: HalfEdgeMesh, a: Vertex): ArcCurve {
    for (const he of mesh.halfEdges.values()) if (he.vertex.id === a.id) return he.curve as ArcCurve;
    throw new Error('no arc');
}

/** The arc's point at `a`'s end and the direction it leaves `a` in. */
function leavingA(arc: ArcCurve, a: Vector3): Vector3 {
    return pointOnArc(arc, 0).distanceTo(a) < pointOnArc(arc, 1).distanceTo(a)
        ? arcTangentAt(arc, 0)
        : arcTangentAt(arc, 1).negate();
}

/** Move `b` to `to` and reconcile by `rule`; the offers read before the re-fit, and the events. */
function moveEnd(mesh: HalfEdgeMesh, b: Vertex, to: Vector3, rule: ArcRule) {
    const baseline = consistentArcs(mesh);
    mesh.vertices.get(b.id)!.position.copy(to);
    const offers = arcRuleOffers(mesh, baseline);
    const events: CurveReconciliation[] = [];
    setCurveReconciliationHandler((batch) => events.push(...batch));
    try {
        reconcileArcs(mesh, baseline, { notify: true, arcRule: rule });
    } finally {
        setCurveReconciliationHandler(null);
    }
    return { offers, events };
}

function endsGap(arc: ArcCurve, p: Vector3, q: Vector3): number {
    const [s, e] = [pointOnArc(arc, 0), pointOnArc(arc, 1)];
    return Math.min(s.distanceTo(p) + e.distanceTo(q), s.distanceTo(q) + e.distanceTo(p));
}

describe.each(PLANES)('ADR-124 Q3 arc rules — $name', (plane) => {
    it('keep radius: the moved arc keeps its radius, its plane and its bulge side', () => {
        const f = openArc(plane);
        const to = f.at(125, plane.R * 1.2);
        const before = arcOf(f.mesh, f.a);
        const bulge = pointOnArc(before, 0.5).sub(f.at(10));
        const { offers, events } = moveEnd(f.mesh, f.b, to, 'radius');
        expect(offers).toEqual({ radius: true, tangent: true });
        const arc = arcOf(f.mesh, f.a);
        expect(arc.radius / plane.R).toBeCloseTo(1, 12);
        expect(endsGap(arc, f.at(10), to)).toBeLessThan(1e-9 * f.scale);
        expect(Math.abs(arc.normal.dot(plane.axis))).toBeCloseTo(1, 12);
        // Still bulging the way it did: its middle on the same side of the chord.
        const chord = to.clone().sub(f.at(10)).normalize();
        const side = (p: Vector3) => p.clone().sub(f.at(10)).cross(chord).dot(plane.axis);
        expect(Math.sign(side(pointOnArc(arc, 0.5)))).toBe(Math.sign(side(bulge.add(f.at(10)))));
        expect(events[0]).toMatchObject({ action: 'refit', rule: 'same-radius' });
    });

    it('keep tangent: the arc leaves the end that stayed in the same direction', () => {
        const f = openArc(plane);
        const to = f.at(125, plane.R * 1.2);
        const was = leavingA(arcOf(f.mesh, f.a), f.at(10));
        const { events } = moveEnd(f.mesh, f.b, to, 'tangent');
        const arc = arcOf(f.mesh, f.a);
        expect(endsGap(arc, f.at(10), to)).toBeLessThan(1e-9 * f.scale);
        expect(leavingA(arc, f.at(10)).angleTo(was)).toBeLessThan(1e-9);
        expect(events[0]).toMatchObject({ action: 'refit', rule: 'same-tangent' });
    });

    it('keep proportion stays the default', () => {
        const f = openArc(plane);
        const to = f.at(125, plane.R * 1.2);
        const { events } = moveEnd(f.mesh, f.b, to, 'angle');
        expect(Math.abs(arcOf(f.mesh, f.a).sweepAngle)).toBeCloseTo((100 * Math.PI) / 180, 12);
        expect(events[0]).toMatchObject({ action: 'refit', rule: 'same-angle' });
    });

    it('a radius the moved end is out of reach of is not offered, and the arc keeps its proportion', () => {
        const f = openArc(plane);
        const to = f.at(190, plane.R * 1.5);
        const { offers, events } = moveEnd(f.mesh, f.b, to, 'radius');
        expect(offers?.radius).toBe(false);
        expect(Math.abs(arcOf(f.mesh, f.a).sweepAngle)).toBeCloseTo((100 * Math.PI) / 180, 12);
        expect(events[0]).toMatchObject({ rule: 'same-angle' });
    });

    it('nothing to offer when the end slides along the circle, or nothing moved', () => {
        const f = openArc(plane);
        expect(arcRuleOffers(f.mesh, consistentArcs(f.mesh))).toBeNull();
        const { offers } = moveEnd(f.mesh, f.b, f.at(140), 'radius');
        expect(offers).toBeNull();
        expect(arcOf(f.mesh, f.a).radius / plane.R).toBeCloseTo(1, 9);
    });
});
