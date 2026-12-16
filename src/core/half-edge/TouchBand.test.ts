/**
 * `TouchBand`: the readers every validator rule widens a touching
 * decision by, and the rules that read them answering one question one
 * way. An arc's end (rule 31) and an ellipse's (rule 39) off a vertex
 * whose band comes from another edge at it, or from a glued seam there,
 * are judged alike; before the readers were one, both read only the
 * vertex's own tolerance and their own edge's, while the on-face rules
 * (21(b), 27(b)) read the vertex's edges' too.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { normalizeArcBasis } from './EdgeCurve';
import { carryGeometryWithVertices } from './CarryTransform';
import { checkCurveEnds, checkEllipseEdges } from './MeshValidator';
import type { ParametricTrimCurve } from './ParametricTrim';
import {
    chordCheckBand, edgeCheckBand, edgeTolerance, largestEdgeTolerance, vertexBand, vertexCheckBand, vertexTolerance, vertexTube,
} from './TouchBand';

/** A trim whose only read here is its tolerance. */
const trim = (tolerance: number): ParametricTrimCurve => ({ type: 'parametric-rational-bezier-cubic', pieces: [], tolerance });

/** A star of three wires from one vertex. */
function star(): { mesh: HalfEdgeMesh; v: Vertex; arms: HalfEdge[] } {
    const mesh = new HalfEdgeMesh();
    const v = mesh.addVertex(new Vector3(0, 0, 0));
    const arms = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].map((p) => mesh.makeEdgeVertex(v, p).edge);
    return { mesh, v, arms };
}

/**
 * A wire quarter arc from `a` to `b` (radius 5), or the quarter ellipse
 * it becomes scaled 3 by 1, with `b` then moved `off` along z, and a
 * line wire from `b` on to `c`.
 */
function offEnd(kind: 'arc' | 'ellipse', off: number): { b: Vertex; onward: HalfEdge; mesh: HalfEdgeMesh; check: () => string[] } {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(5, 0, 0));
    const b = mesh.addVertex(new Vector3(0, 5, 0));
    const he = mesh.makeArcEdge(a, b, normalizeArcBasis({
        type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: 5,
        startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(1, 0, 0),
    }));
    if (kind === 'ellipse') {
        const m = new Matrix4().makeScale(3, 1, 1);
        a.position.applyMatrix4(m);
        b.position.applyMatrix4(m);
        carryGeometryWithVertices(mesh, new Set([a.id, b.id]), m);
    }
    expect(he.curve.type).toBe(kind);
    const check = (): string[] => (kind === 'arc' ? checkCurveEnds(mesh) : checkEllipseEdges(mesh));
    expect(check()).toEqual([]);
    const onward = mesh.makeEdgeVertex(b, b.position.clone().add(new Vector3(0, 1, 0))).edge;
    b.position.z += off;
    return { b, onward, mesh, check };
}

describe('TouchBand readers', () => {
    it('a vertex\'s tolerance is never below its edges\' (ADR-126 D2)', () => {
        const { v, arms } = star();
        expect(vertexTolerance(v)).toBe(0);
        arms[1].tol = arms[1].twin!.tol = 2e-6;
        expect(edgeTolerance(arms[1])).toBe(2e-6);
        expect(largestEdgeTolerance(v)).toBe(2e-6);
        expect(vertexTolerance(v)).toBe(2e-6);
        v.tol = 5e-6;
        expect(vertexTolerance(v)).toBe(5e-6);
    });

    it('a vertex stands in twice its widest trim tube, its own or lent, plus its tolerance', () => {
        const { v, arms } = star();
        arms[0].twin!.paramTrim = trim(1e-6);
        v.tol = 3e-6;
        expect(vertexTube(v)).toBe(1e-6);
        expect(vertexBand(v)).toBeCloseTo(2e-6 + 3e-6, 18);
        const lent = new Map([[v, 4e-6]]);
        expect(vertexTube(v, lent)).toBe(4e-6);
        expect(vertexBand(v, lent)).toBeCloseTo(8e-6 + 3e-6, 18);
    });

    it('the validator\'s band reads a glued seam\'s gap as a tolerance; the imprint\'s does not', () => {
        const { v, arms } = star();
        arms[2].glued = arms[2].twin!.glued = 7e-6;
        expect(vertexBand(v)).toBe(0);
        expect(vertexCheckBand(v)).toBe(7e-6);
        v.tol = 9e-6;
        expect(vertexCheckBand(v)).toBe(9e-6);
    });

    it('an edge\'s band is its tolerance or this half\'s trim tube, never wider than either end\'s', () => {
        const { v, arms } = star();
        const h = arms[0];
        expect(edgeCheckBand(h)).toBe(0);
        h.paramTrim = trim(3e-6);
        expect(edgeCheckBand(h)).toBe(3e-6);
        expect(edgeCheckBand(h.twin!)).toBe(0);
        h.tol = h.twin!.tol = 5e-6;
        expect(edgeCheckBand(h)).toBe(5e-6);
        for (const end of [v, h.vertex]) expect(vertexCheckBand(end)).toBeGreaterThanOrEqual(edgeCheckBand(h));
    });

    it('a chord reads its edge\'s band, and at a corner the corner\'s', () => {
        const { v, arms } = star();
        // A loop of two halves, v → x → v, points [v, mid, x, mid'].
        const loop = [arms[0], arms[0].twin!];
        const starts = [0, 2];
        arms[0].tol = arms[0].twin!.tol = 1e-6;
        v.tol = 4e-6;
        expect(chordCheckBand(loop, starts, 1, 4)).toBeCloseTo(vertexCheckBand(arms[0].vertex), 18); // mid → x: x's corner
        expect(chordCheckBand(loop, starts, 3, 4)).toBe(4e-6); // mid' → v: v's corner
    });
});

describe('rules 31 and 39 read one band at a curve\'s end', () => {
    for (const kind of ['arc', 'ellipse'] as const) {
        it(`${kind}: an end off its vertex passes within another edge's tolerance there`, () => {
            const { onward, check } = offEnd(kind, 4.5e-6);
            expect(check().join()).toMatch(/not at its vertices|does not end at its vertices/);
            onward.tol = onward.twin!.tol = 9e-6;
            expect(check()).toEqual([]);
        });

        it(`${kind}: or within a glued seam's gap there`, () => {
            const { onward, check } = offEnd(kind, 4.5e-6);
            onward.glued = onward.twin!.glued = 9e-6;
            expect(check()).toEqual([]);
        });

        it(`${kind}: past the band is still reported`, () => {
            const { onward, check } = offEnd(kind, 4.5e-6);
            onward.tol = onward.twin!.tol = 4.5e-7;
            expect(check().join()).toMatch(/not at its vertices|does not end at its vertices/);
        });
    }
});
