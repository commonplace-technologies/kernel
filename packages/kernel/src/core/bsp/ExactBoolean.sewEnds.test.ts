import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import type { ArcCurve, EdgeCurveJSON, RationalBezierCubic } from '../half-edge/EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { hasRails } from '../half-edge/FaceSurface';
import { flatFacePrism } from '../half-edge/ExactCarve';
import { curveEndsOntoMapped, seamLine } from './ExactBooleanSeams';

/** A round prism (three 120° arcs) cut to a prism of ruled walls: their rulings are lines. */
function ruling(): HalfEdge {
    const corners: Vector3[] = [];
    const curves: EdgeCurveJSON[] = [];
    for (let k = 0; k < 3; k++) {
        const a = (2 * Math.PI * k) / 3;
        corners.push(new Vector3(Math.cos(a), Math.sin(a), 0));
        curves.push({ type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 1, startAngle: a, sweepAngle: (2 * Math.PI) / 3, refAxis: [1, 0, 0] });
    }
    const disc = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(disc, corners, curves, 2);
    const cap = [...disc.faces.values()].find((f) => f.outerLoop!.vertex.position.z === 2 && disc.getFaceVertices(f).every((v) => v.position.z === 2))!;
    const prism = flatFacePrism(disc, cap, -1)!;
    const h = [...prism.halfEdges.values()].find((x) => x.curve.type === 'line' && x.face && hasRails(x.face.surface)
        && x.face.surface.railA !== x && x.face.surface.railB !== x);
    return h!;
}

/** A free edge between two points carrying a cubic through `mid1`, `mid2`. */
function bezierEdge(p0: Vector3, p1: Vector3, mid1: Vector3, mid2: Vector3): HalfEdge {
    const m = new HalfEdgeMesh();
    const a = m.addVertex(p0.clone());
    const h = m.makeEdgeVertex(a, p1.clone()).edge;
    const c: RationalBezierCubic = { type: 'rational-bezier-cubic', controls: [p0.clone(), mid1, mid2, p1.clone()], weights: [1, 1, 1, 1] };
    h.curve = c;
    h.twin!.curve = c;
    return h;
}

describe('seamLine: a wall\'s ruling met by a straight curve (ABC 00069438)', () => {
    it('keeps the ruling\'s line where the other half runs straight between the same ends', () => {
        const r = ruling();
        const a = r.twin!.vertex.position, b = r.vertex.position;
        const other = bezierEdge(b, a, b.clone().lerp(a, 1 / 3), b.clone().lerp(a, 2 / 3));
        expect(seamLine(other, r)).toBe(r.curve);
        expect(seamLine(r, other)).toBe(r.curve);
    });

    it('keeps the curve where the other half bows off the line', () => {
        const r = ruling();
        const a = r.twin!.vertex.position, b = r.vertex.position;
        const bow = new Vector3(0, 0, 0).subVectors(a, b).cross(new Vector3(1, 0, 0)).setLength(1e-3);
        const other = bezierEdge(b, a, b.clone().lerp(a, 1 / 3).add(bow), b.clone().lerp(a, 2 / 3).add(bow));
        expect(seamLine(other, r)).toBeNull();
    });

    it('reads nothing on a seam of two free edges', () => {
        const x = bezierEdge(new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(1 / 3, 0, 0), new Vector3(2 / 3, 0, 0));
        const y = bezierEdge(new Vector3(1, 0, 0), new Vector3(0, 0, 0), new Vector3(2 / 3, 0, 0), new Vector3(1 / 3, 0, 0));
        expect(seamLine(x, y)).toBeNull();
    });
});

describe('curveEndsOntoMapped: B\'s Béziers follow its seam vertices onto A\'s', () => {
    const setup = (gap: number) => {
        const h = bezierEdge(new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0.3, 0.2, 0), new Vector3(0.7, 0.2, 0));
        const c = h.curve as RationalBezierCubic;
        const partner = new HalfEdgeMesh().addVertex(new Vector3(1, gap, 0));
        const mapped = (v: Vertex): Vertex => (v === h.vertex ? partner : v);
        return { h, c, partner, mapped };
    };

    it('puts the end control on the partner a rounding off, the twin sharing the new curve', () => {
        const { h, c, partner, mapped } = setup(1.3e-12);
        curveEndsOntoMapped([h, h.twin!], mapped, 1e-9);
        const out = h.curve as RationalBezierCubic;
        expect(out).not.toBe(c);
        expect(out.controls[3].equals(partner.position)).toBe(true);
        expect(out.controls[0].equals(c.controls[0])).toBe(true);
        expect(out.controls[1].equals(c.controls[1])).toBe(true);
        expect(h.twin!.curve).toBe(out);
    });

    it('leaves a curve whose end is past the cap', () => {
        const { h, c, mapped } = setup(1e-6);
        curveEndsOntoMapped([h, h.twin!], mapped, 1e-9);
        expect(h.curve).toBe(c);
    });
});

describe('curveEndsOntoMapped: B\'s arcs follow its seam vertices onto A\'s (ABC 0007 00073076)', () => {
    const setup = (lift: number) => {
        const m = new HalfEdgeMesh();
        const c: ArcCurve = { type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: 1, startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(1, 0, 0) };
        const a = m.addVertex(pointOnArc(c, 0));
        const h = m.makeEdgeVertex(a, pointOnArc(c, 1)).edge;
        h.curve = c;
        h.twin!.curve = c;
        const partner = new HalfEdgeMesh().addVertex(new Vector3(0, 1, lift));
        const mapped = (v: Vertex): Vertex => (v === h.vertex ? partner : v);
        return { h, c, partner, mapped };
    };

    it('puts the arc through the partner a rounding off its plane, the twin sharing it', () => {
        const { h, c, partner, mapped } = setup(5e-10);
        curveEndsOntoMapped([h, h.twin!], mapped, 1e-9);
        const out = h.curve as ArcCurve;
        expect(out).not.toBe(c);
        expect(pointOnArc(out, 1).distanceTo(partner.position)).toBeLessThan(1e-15);
        expect(pointOnArc(out, 0).distanceTo(pointOnArc(c, 0))).toBeLessThan(1e-15);
        expect(h.twin!.curve).toBe(out);
    });

    it('leaves an arc whose end is past the cap', () => {
        const { h, c, mapped } = setup(1e-6);
        curveEndsOntoMapped([h, h.twin!], mapped, 1e-9);
        expect(h.curve).toBe(c);
    });
});
