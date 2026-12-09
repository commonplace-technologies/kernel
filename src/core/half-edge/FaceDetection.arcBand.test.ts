/**
 * A loop with arcs is measured along its arcs (2026-10-04, found by the
 * arc Offset fix). The band between a half-circle and its concentric copy
 * has its four corners on one line, so the corner-only Newell area that
 * `detectFace` used was zero and the loop was dropped as degenerate: no
 * face. Once that passed, the other side of the loop was minted too,
 * because the outer-boundary test read the first face's normal from its
 * (collinear) corners as well. Both now sample the arcs.
 *
 * Three frames (axis-aligned; rotated, tilted and off-origin; building
 * scale); each case closes the loop with a line and with an arc.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import { computeFaceSurfaceArea } from './FaceArea';
import { FRAMES, P, Z, type Frame } from './PlaneResolve.testutil';

const arcIn = (f: Frame, r: number, a0: number, sweep: number): ArcCurve => ({
    type: 'arc',
    center: P(f, 0, 0, 0),
    normal: Z.clone().transformDirection(f.m).normalize(),
    refAxis: new Vector3(1, 0, 0).transformDirection(f.m).normalize(),
    radius: r * f.s,
    startAngle: a0,
    sweepAngle: sweep,
});

describe.each(FRAMES)('detectFace on a loop whose corners are collinear but whose arcs bulge — $name', (f) => {
    const area = 0.5 * Math.PI * (2.5 * 2.5 - 2 * 2) * f.s * f.s;

    it('a half-annulus closed by a straight edge is ONE face, with the sector\'s area', () => {
        const m = new HalfEdgeMesh();
        const a = m.addVertex(P(f, 2, 0, 0));
        const b = m.addVertex(P(f, -2, 0, 0));
        const c = m.addVertex(P(f, 2.5, 0, 0));
        const d = m.addVertex(P(f, -2.5, 0, 0));
        m.makeArcEdge(a, b, arcIn(f, 2, 0, Math.PI));
        m.makeArcEdge(c, d, arcIn(f, 2.5, 0, Math.PI));
        m.makeFaceEdge(b, d);
        m.makeFaceEdge(a, c);
        expect(m.faces.size).toBe(1);
        const face = [...m.faces.values()][0];
        expect(computeFaceSurfaceArea(m, face)).toBeCloseTo(area, 3);
        expect(validateMesh(m)).toEqual([]);
    });

    it('the same band closed by its outer arc is ONE face', () => {
        const m = new HalfEdgeMesh();
        const a = m.addVertex(P(f, 2, 0, 0));
        const b = m.addVertex(P(f, -2, 0, 0));
        const c = m.addVertex(P(f, 2.5, 0, 0));
        const d = m.addVertex(P(f, -2.5, 0, 0));
        m.makeArcEdge(a, b, arcIn(f, 2, 0, Math.PI));
        m.makeFaceEdge(b, d);
        m.makeFaceEdge(a, c);
        m.makeArcEdge(c, d, arcIn(f, 2.5, 0, Math.PI));
        expect(m.faces.size).toBe(1);
        expect(computeFaceSurfaceArea(m, [...m.faces.values()][0])).toBeCloseTo(area, 3);
        expect(validateMesh(m)).toEqual([]);
    });
});
