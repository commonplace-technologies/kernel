/**
 * Validator rule 31: an arc's or a Bezier's curve starts and ends at its
 * half-edge's vertices.
 *
 * Rule 26 checked this for an ellipse only, so a piece of an arc or a
 * Bezier whose curve ended away from its vertex passed every rule (the
 * stale-edge split an earlier fix removed left exactly that). Each kind is built
 * consistent, then broken one way at a time, in three frames: axis-aligned
 * at the origin; rotated about a skew axis and off the origin; building
 * scale, tilted and off the origin.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { checkCurveEnds, validateMesh } from './MeshValidator';
import {
    normalizeArcBasis,
    type ArcCurve,
    type BezierCurve,
    type BezierGeneralEdgeCurve,
    type RationalBezierCubic,
    type RationalBezierGeneralEdgeCurve,
} from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { FRAMES, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { rewriteEdgeCurve } from './EdgeCurveCopy';

/** Errors rule 31 reports. */
const rule31 = (mesh: HalfEdgeMesh): string[] => validateMesh(mesh).filter((e) => e.includes('does not end at its vertices') || e.includes('end weight'));

function frameArc(f: Frame, sweep: number): ArcCurve {
    return normalizeArcBasis({
        type: 'arc', center: f.map(new Vector3()), normal: f.dir(new Vector3(0, 0, 1)).normalize(), radius: 2 * f.k,
        startAngle: 0.3, sweepAngle: sweep, refAxis: f.dir(new Vector3(1, 0, 0)).normalize(),
    });
}

interface Built { mesh: HalfEdgeMesh; he: HalfEdge }

const openArc = (f: Frame): Built => {
    const mesh = new HalfEdgeMesh();
    const arc = frameArc(f, 2);
    const he = mesh.makeArcEdge(mesh.addVertex(pointOnArc(arc, 0)), mesh.addVertex(pointOnArc(arc, 1)), arc);
    return { mesh, he };
};
const circle = (f: Frame): Built => {
    const mesh = new HalfEdgeMesh();
    const { edge } = mesh.makeCircleEdge(f.map(new Vector3()), 2 * f.k, f.dir(new Vector3(0, 0, 1)).normalize(), f.dir(new Vector3(1, 0, 0)));
    return { mesh, he: edge };
};
const ctrl = (f: Frame, n: number): Vector3[] =>
    Array.from({ length: n + 1 }, (_, i) => f.map(new Vector3(i, i % 2 === 0 ? 0 : 1.5, i === 2 ? 0.4 : 0)));
const cubic = (f: Frame): Built => {
    const mesh = new HalfEdgeMesh();
    const c = ctrl(f, 3);
    const curve: BezierCurve = { type: 'bezier-cubic', controls: c as [Vector3, Vector3, Vector3, Vector3] };
    return { mesh, he: mesh.makeBezierEdge(mesh.addVertex(c[0].clone()), mesh.addVertex(c[3].clone()), curve) };
};
const rationalCubic = (f: Frame): Built => {
    const mesh = new HalfEdgeMesh();
    const c = ctrl(f, 3);
    const curve: RationalBezierCubic = { type: 'rational-bezier-cubic', controls: c as [Vector3, Vector3, Vector3, Vector3], weights: [1, 0.5, 2, 1.5] };
    return { mesh, he: mesh.makeRationalBezierEdge(mesh.addVertex(c[0].clone()), mesh.addVertex(c[3].clone()), curve) };
};
const general = (f: Frame): Built => {
    const mesh = new HalfEdgeMesh();
    const c = ctrl(f, 5);
    const curve: BezierGeneralEdgeCurve = { type: 'bezier-general', controls: c };
    return { mesh, he: mesh.makeBezierGeneralEdge(mesh.addVertex(c[0].clone()), mesh.addVertex(c[5].clone()), curve) };
};
const rationalGeneral = (f: Frame): Built => {
    const mesh = new HalfEdgeMesh();
    const c = ctrl(f, 4);
    const curve: RationalBezierGeneralEdgeCurve = { type: 'rational-bezier-general', controls: c, weights: [2, 1, 0.7, 1, 0.5] };
    return { mesh, he: mesh.makeRationalBezierGeneralEdge(mesh.addVertex(c[0].clone()), mesh.addVertex(c[4].clone()), curve) };
};

/** The curve's first and last control point (a Bezier of any kind). */
const ends = (he: { curve: unknown }): Vector3[] => {
    const c = he.curve as { controls: readonly Vector3[] };
    return [c.controls[0], c.controls[c.controls.length - 1]];
};

describe.each(FRAMES)('rule 31 — a curve ends at its own vertices — $name', (f: Frame) => {
    const KINDS: Array<[string, (f: Frame) => Built]> = [
        ['an open arc', openArc], ['a circle (a self-loop)', circle], ['a cubic Bezier', cubic],
        ['a rational cubic Bezier', rationalCubic], ['a general-degree Bezier', general],
        ['a rational general-degree Bezier', rationalGeneral],
    ];

    it.each(KINDS)('%s, as built, passes', (_n, build) => {
        const { mesh } = build(f);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it.each(KINDS)('%s, its twin walking it backward, passes (the direction is read per half-edge)', (_n, build) => {
        const { mesh, he } = build(f);
        // The twin reads the same curve object the other way round.
        expect(checkCurveEnds(mesh)).toEqual([]);
        expect(he.twin!.curve).toBe(he.curve);
    });

    it('an arc whose center moved off its ends is reported', () => {
        const { mesh, he } = openArc(f);
        rewriteEdgeCurve<ArcCurve>(he, (c) => { c.center.add(f.dir(new Vector3(0.01, 0, 0))); });
        expect(rule31(mesh)).toHaveLength(1);
    });

    it('an arc with ONE end off its vertex is reported', () => {
        const { mesh, he } = openArc(f);
        // The sweep of the piece the first split left, on the whole edge.
        rewriteEdgeCurve<ArcCurve>(he, (c) => { c.sweepAngle *= 0.6; });
        expect(rule31(mesh)).toHaveLength(1);
    });

    it('a circle whose radius changed is reported: its start and end are both its one vertex', () => {
        const { mesh, he } = circle(f);
        rewriteEdgeCurve<ArcCurve>(he, (c) => { c.radius *= 1.001; });
        expect(rule31(mesh)).toHaveLength(1);
    });

    it('a circle turned about its center is reported, though its start and end still coincide', () => {
        const { mesh, he } = circle(f);
        rewriteEdgeCurve<ArcCurve>(he, (c) => { c.startAngle += 0.01; });
        expect(rule31(mesh)).toHaveLength(1);
    });

    it.each(KINDS.slice(2))('%s with its first or its last control point moved is reported', (_n, build) => {
        for (const which of [0, 1]) {
            const { mesh, he } = build(f);
            rewriteEdgeCurve(he, (c) => { ends({ curve: c })[which].add(f.dir(new Vector3(0, 0, 1e-5))); });
            expect(rule31(mesh)).toHaveLength(1);
        }
    });

    it.each(KINDS.slice(2))('%s with an interior control point moved is not reported', (_n, build) => {
        const { mesh, he } = build(f);
        rewriteEdgeCurve(he, (c) => { (c as { controls: readonly Vector3[] }).controls[1].add(f.dir(new Vector3(0, 0, 0.3))); });
        expect(rule31(mesh)).toEqual([]);
    });

    it('a rational Bezier with a zero end weight has no end point, and is reported', () => {
        const { mesh, he } = rationalCubic(f);
        rewriteEdgeCurve(he, (c) => { (c as RationalBezierCubic as unknown as { weights: number[] }).weights[3] = 0; });
        expect(rule31(mesh)).toHaveLength(1);
    });

    it('a gap within the coincidence band (a few ulps of the coordinates) is not reported', () => {
        const { mesh, he } = cubic(f);
        rewriteEdgeCurve(he, (c) => {
            const p = ends({ curve: c })[1];
            p.set(p.x * (1 + 4 * Number.EPSILON), p.y, p.z);
        });
        expect(rule31(mesh)).toEqual([]);
    });

    it('a piece split the old way (the second point cut on the piece the first split left) is refused', () => {
        // Both ends of a short chord named ONE edge; the first
        // split left that half-edge holding the piece from its origin to
        // the new vertex, and the second point was cut on it anyway. The
        // cut was clamped to that piece's span with the vertex left at the
        // point, which rule 31 reported; since fuzz hunt bucket 1f6a46c440
        // `splitEdge` puts its vertex on the curve, so a point past the
        // piece's end is refused, with the mesh untouched.
        const { mesh, he } = openArc(f);
        const arc = he.curve as ArcCurve;
        const [p, q] = [0.3, 0.33].map((t) => pointOnArc(arc, t));
        const v1 = mesh.splitEdge(he, p);
        // `he` now holds the piece from its origin to v1, and q is past v1.
        expect(he.vertex).toBe(v1);
        expect(validateMesh(mesh)).toEqual([]);
        const before = JSON.stringify(mesh.toJSON());
        expect(() => mesh.splitEdge(he, q)).toThrow(/past the ends/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});

describe.each(FRAMES)('rule 31 at a tolerant end (ADR-126 D4) — $name', (f: Frame) => {
    /** A cubic whose end vertex sits `off` from the curve's end. */
    const offEnd = (off: number): Built => {
        const built = cubic(f);
        built.he.vertex.position.add(f.dir(new Vector3(0, 0, 1)).normalize().multiplyScalar(off));
        return built;
    };

    it('an end off its vertex within the edge\'s tolerance passes', () => {
        const { mesh, he } = offEnd(1e-4 * f.k);
        expect(checkCurveEnds(mesh)).toHaveLength(1);
        he.tol = he.twin!.tol = 2e-4 * f.k;
        expect(checkCurveEnds(mesh)).toEqual([]);
    });

    it('or within its vertex\'s own tolerance', () => {
        const { mesh, he } = offEnd(1e-4 * f.k);
        he.vertex.tol = 2e-4 * f.k;
        expect(checkCurveEnds(mesh)).toEqual([]);
    });

    it('past the tolerance is still reported', () => {
        const { mesh, he } = offEnd(1e-4 * f.k);
        he.tol = he.twin!.tol = 1e-5 * f.k;
        expect(checkCurveEnds(mesh)).toHaveLength(1);
    });
});
