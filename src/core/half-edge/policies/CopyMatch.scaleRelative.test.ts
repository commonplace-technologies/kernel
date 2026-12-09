/**
 * ADR-083 Phase 2, Wave 2 — the face-kind policies match a vertex to the
 * control it was copied from within `copyMatchTolerance(scaleFor(net))`,
 * 1e-12 at unit extent (the absolute `zeroVectorLength` they used).
 *
 * Before: a vertex a few millionths of a 2 mm net off its control still
 * matched, and one carrying ordinary float noise on a 100 m net (5e-11
 * there is 5e-13 of the net) no longer did.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import type { BezierCurve } from '../EdgeCurve';
import { analyzeEditOnFace } from '../FaceKindInvariantPolicy';
import type { NurbsSurfaceBicubic } from '../../math/NurbsSurfaceMath';

const MATCH = 0.5e-12; // of the net's extent: a copy
const MISS = 5e-12; // of the net's extent: not a copy

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('policy control matches at %s scale behave as at unit scale', (_label, s) => {
    const o = new Vector3(3, -2, 1).multiplyScalar(s);
    const p = (x: number, y: number, z: number) => new Vector3(x, y, z).multiplyScalar(s).add(o);

    describe('tangent-developable: a vertex at a directrix control', () => {
        const build = () => {
            const mesh = new HalfEdgeMesh();
            const directrix: BezierCurve = {
                type: 'bezier-cubic',
                controls: [p(0, 0, 0), p(1, 1, 0.3), p(2, 1, 0.7), p(3, 0, 1)],
            };
            const face = mesh.makeTangentDevelopableFace(directrix, [0.2, 1.0])!;
            return { mesh, face, c: directrix.controls };
        };
        // Moving P1 onto P0 collapses c′(0): rejected only if the vertex IS P1.
        const moveOntoP0 = (off: number) => {
            const { mesh, face, c } = build();
            const v = mesh.addVertex(c[1].clone().add(new Vector3(off * s, 0, 0)));
            return analyzeEditOnFace(face, { kind: 'translate-vertex', vertex: v, delta: c[0].clone().sub(c[1]) }, mesh).permitted;
        };
        it('a copy is the control', () => expect(moveOntoP0(MATCH)).toBe('reject'));
        it('a point beside it is not', () => expect(moveOntoP0(MISS)).toBe('permit'));
    });

    describe('developable-bezier: a rail end vertex', () => {
        const residualMove = (off: number) => {
            const mesh = new HalfEdgeMesh();
            const a: BezierCurve = { type: 'bezier-cubic', controls: [p(0, 0, 0), p(1, 2, 0), p(2, 2, 0), p(3, 0, 0)] };
            const lift = new Vector3(0, 0, s);
            const b: BezierCurve = { type: 'bezier-cubic', controls: a.controls.map((c) => c.clone().add(lift)) as BezierCurve['controls'] };
            const va0 = mesh.addVertex(a.controls[0].clone());
            const railA = mesh.makeBezierEdge(va0, mesh.addVertex(a.controls[3].clone()), a);
            const railB = mesh.makeBezierEdge(mesh.addVertex(b.controls[3].clone()), mesh.addVertex(b.controls[0].clone()), b);
            const face = mesh.makeDevelopableBezierFace(railA, railB)!;
            va0.position.add(new Vector3(off * s, 0, 0));
            // Lifting rail A's start alone twists the ladder: only if the vertex is that control.
            return analyzeEditOnFace(face, { kind: 'translate-vertex', vertex: va0, delta: new Vector3(0, 0.5 * s, 0.5 * s) }, mesh).permitted;
        };
        it('a copy moves the control', () => expect(residualMove(MATCH)).not.toBe('permit'));
        it('a point beside it does not', () => expect(residualMove(MISS)).toBe('permit'));
    });

    describe('nurbs-surface-bicubic: a boundary corner vertex', () => {
        const explain = (off: number) => {
            const controls: Vector3[] = [];
            for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(p(i, j, 0));
            const surface: NurbsSurfaceBicubic = {
                degreeU: 3, degreeV: 3, controls, weights: controls.map(() => 1), countU: 4, countV: 4,
                knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
            };
            const mesh = new HalfEdgeMesh();
            const face = mesh.makeNurbsSurfaceBicubicFace(surface)!;
            const v = face.outerLoop!.vertex;
            v.position.add(new Vector3(off * s, 0, 0));
            return analyzeEditOnFace(face, { kind: 'translate-vertex', vertex: v, delta: new Vector3(0, 0, s) }, mesh).userExplanation;
        };
        it('a copy is a corner', () => expect(explain(MATCH)).toMatch(/^Corner/));
        it('a point beside it is not', () => expect(explain(MISS)).toMatch(/^Non-corner/));
    });
});
