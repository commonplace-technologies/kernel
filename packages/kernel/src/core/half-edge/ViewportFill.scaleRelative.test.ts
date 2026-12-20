/**
 * ADR-083 Phase 2, Wave 1 — the viewport's two raw-Newell gates are
 * Family 5's deriver on their operand's own extent, `1e-12` at unit extent
 * as before:
 *
 *  - `tessellateRuledFace`'s strip orientation check (the corners'
 *    `|Newell|²`): under the absolute floor a wall under ~5e-7 in area was
 *    never checked. No authoring gesture makes a strip wound against its
 *    face's corners (a self-loop-railed wall, where the sampler picks the
 *    sense, has collinear corners), so this is a guard: a small wall's
 *    strip faces as the unit one does;
 *  - `faceFillTriangles`' Newell fallback for a monogon / digon with no
 *    conic edge (compared with the UNSQUARED `zeroVectorLength`): a small
 *    lens fell back to the +z normal and filled with nothing.
 */
// The edit lane, registered at load: this file builds meshes as it is collected (its first-paint rule).
import '../kernel';
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { isRuledSurface } from './FaceSurface';
import { tessellateRuledFace } from './RuledSurface';
import { faceFillTriangles } from './FaceFillTriangles';
import { setEdgeCurve } from './RadialRingCore';
// Fixtures built at module scope extrude: register the builders first.
import './CurvedSurfaceBuilders';

/** A half-disk digon (radius `r`) raised by `h`; its curved wall. */
function halfBarrelWall(r: number, h: number): Face {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(-r, 0, 0));
    const v2 = mesh.addVertex(new Vector3(r, 0, 0));
    mesh.makeFaceEdge(v1, v2);
    mesh.makeArcEdge(v1, v2, {
        type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: r,
        startAngle: Math.PI, sweepAngle: -Math.PI, refAxis: new Vector3(1, 0, 0),
    }, false, true);
    const digon = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === 2)!;
    mesh.extrudeFace(digon, h);
    const wall = [...mesh.faces.values()].find((f) => isRuledSurface(f.surface))!;
    return wall;
}

/**
 * A digon in the plane x = 0 with no conic edge: a half-disk (chord from
 * (0, 0, 0) to (0, 0, `len`), arc bulging `bulge` in y), its arc's
 * descriptor then swapped for a cubic Bézier between the same ends (the
 * authoring tools do not close a digon on a Bézier).
 */
function bezierLens(len: number, bulge: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(0, 0, 0));
    const b = mesh.addVertex(new Vector3(0, 0, len));
    mesh.makeFaceEdge(a, b);
    const arc = mesh.makeArcEdge(a, b, {
        type: 'arc', center: new Vector3(0, 0, len / 2), normal: new Vector3(1, 0, 0), radius: len / 2,
        startAngle: Math.PI, sweepAngle: Math.PI, refAxis: new Vector3(0, 0, 1),
    }, false, true);
    const face = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === 2);
    if (!face) throw new Error('test setup: no digon face');
    setEdgeCurve(arc, {
        type: 'bezier-cubic',
        controls: [new Vector3(0, 0, 0), new Vector3(0, bulge, len / 3), new Vector3(0, bulge, (2 * len) / 3), new Vector3(0, 0, len)],
    });
    return { mesh, face };
}

/** The unit normal of the first triangle of a flat position buffer. */
function firstNormal(p: ArrayLike<number>): Vector3 {
    const a = new Vector3(p[0], p[1], p[2]);
    const b = new Vector3(p[3], p[4], p[5]);
    const c = new Vector3(p[6], p[7], p[8]);
    return b.sub(a).cross(c.sub(a)).normalize();
}

const unitStrip = tessellateRuledFace(halfBarrelWall(0.25, 0.25), 1e-3)!;
const unitLens = bezierLens(0.3, 0.15);
const unitFill = faceFillTriangles(unitLens.mesh, unitLens.face, 1e-3)!;

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('the viewport fill at %s scale behaves as at unit scale', (_label, s) => {
    it('a small wall strip faces the way the unit one does', () => {
        const strip = tessellateRuledFace(halfBarrelWall(0.25 * s, 0.25 * s), 1e-3 * s)!;
        expect(strip.reversed).toBe(unitStrip.reversed);
        expect(firstNormal(strip.positions).dot(firstNormal(unitStrip.positions))).toBeCloseTo(1, 6);
    });

    it('a small Bézier lens fills in its own plane', () => {
        const { mesh, face } = bezierLens(0.3 * s, 0.15 * s);
        const fill = faceFillTriangles(mesh, face, 1e-3 * s)!;
        expect(unitFill.length).toBeGreaterThan(0);
        expect(fill).not.toBeNull();
        expect(fill.length).toBe(unitFill.length);
    });
});
