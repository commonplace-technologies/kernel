/**
 * The plane move beside a flat face that carries a Bézier edge (NIST
 * CTC 04: a hole wall beside a floor with Bézier slots). The face is
 * still its plane, so a wall away from the Bézier slides; a move that
 * would carry a Bézier's end is refused, since nothing re-fits it.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { BezierCurve } from './EdgeCurve';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { PlaneResolveRejection, offsetFaceSet } from './PlaneResolve';
import { faceFrame } from './PlaneResolveFrames';
import { FRAMES, P, toLocal, type Frame } from './PlaneResolve.testutil';
import './CurvedSurfaceBuilders';

const clean = (m: HalfEdgeMesh) => validateMesh(m, undefined, { checkCoplanarFold: true });

/**
 * A prism of height 1 on the outline (0,0) (2,0) (2,1) (1,1.5), back to
 * (0,1) along a Bézier, then down to the start: its two caps each carry
 * the Bézier.
 */
function prismWithBezier(f: Frame): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const [a, b, c, d, e] = [[0, 0], [2, 0], [2, 1], [1, 1.5], [0, 1]].map(([x, y]) => m.addVertex(P(f, x, y, 0)));
    m.makeFaceEdge(a, b);
    m.makeFaceEdge(b, c);
    m.makeFaceEdge(c, d);
    const curve: BezierCurve = { type: 'bezier-cubic', controls: [P(f, 1, 1.5, 0), P(f, 0.7, 1.6, 0), P(f, 0.2, 1.4, 0), P(f, 0, 1, 0)] };
    m.makeBezierEdge(d, e, curve);
    m.makeFaceEdge(e, a);
    const base = [...m.faces.values()][0];
    const bottom = base.outerLoop!.twin!;
    m.extrudeFace(base, f.s);
    closeBottomFromNullFaceLoop(m, bottom);
    if (computeSignedVolume(m) < 0) throw new Error('fixture wound inside out');
    return m;
}

/** The face whose every corner lies on local `x = 2` (the wall away from the Bézier). */
const wallAtX2 = (m: HalfEdgeMesh, f: Frame): Face => [...m.faces.values()].find((face) =>
    m.getFaceVertices(face, 'outer').every((v) => Math.abs(toLocal(f, v.position).x - 2) < 1e-9))!;
/** The face whose every corner lies at local height `z`. */
const capAt = (m: HalfEdgeMesh, f: Frame, z: number): Face => [...m.faces.values()].find((face) =>
    m.getFaceVertices(face, 'outer').every((v) => Math.abs(toLocal(f, v.position).z - z) < 1e-9))!;

describe.each(FRAMES)('plane move beside a Bézier on a flat face — $name', (f) => {
    it('a cap carrying the Bézier reads as its plane', () => {
        const m = prismWithBezier(f);
        expect(clean(m)).toEqual([]);
        for (const z of [0, 1]) {
            const frame = faceFrame(m, capAt(m, f, z));
            expect(frame?.kind).toBe('plane');
            const n = (frame as { normal: Vector3 }).normal;
            expect(Math.abs(n.dot(new Vector3(0, 0, 1).transformDirection(f.m)))).toBeCloseTo(1, 9);
        }
    });

    it('the wall away from the Bézier slides; the Bézier stays as it was', () => {
        const m = prismWithBezier(f);
        const before = computeSignedVolume(m);
        const bezier = [...m.halfEdges.values()].find((h) => h.curve.type === 'bezier-cubic')!.curve as BezierCurve;
        const controls = bezier.controls.map((p) => p.clone());
        const wall = wallAtX2(m, f);
        offsetFaceSet(m, [wall], 0.5 * f.s);
        expect(clean(m)).toEqual([]);
        for (const v of m.getFaceVertices(wall, 'outer')) {
            expect(toLocal(f, v.position).x).toBeCloseTo(2.5, 9);
        }
        bezier.controls.forEach((p, k) => expect(p.distanceTo(controls[k])).toBe(0));
        // The slanted side (2,1)–(1,1.5) holds its plane, so the corner
        // slides down it to (2.5, 0.75): the cap grows by the trapezoid
        // ½ · (1 + 0.75) · 0.5, the solid by that times its height 1.
        // (The Bézier wall's volume is sampled: off the origin it is good
        // to a few parts in a million.)
        expect((computeSignedVolume(m) - before) / f.s ** 3).toBeCloseTo(0.4375, 4);
    });

    it('a cap moving carries the Bézier\'s ends: refused, not left behind', () => {
        const m = prismWithBezier(f);
        let err: unknown;
        try {
            offsetFaceSet(m, [capAt(m, f, 1)], 0.5 * f.s);
        } catch (e) {
            err = e;
        }
        expect(err).toBeInstanceOf(PlaneResolveRejection);
        expect((err as PlaneResolveRejection).reason).toBe('curved-neighbor');
        expect(clean(m)).toEqual([]);
    });
});
