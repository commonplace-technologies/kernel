/**
 * Validator rule 8e on a curved face with holes: two edges are read by the
 * chords between their ends, and chords can cross where the curves stay
 * apart (ABC 00069286: a cut 46 mm long bows 3 mm past a short one beside
 * it). Such a hit is dropped only where the curves are told apart
 * (`curvesStandApart`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { arcFromThreePoints } from '../math/ArcMath';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { curvesStandApart } from './SelfCrossingLoop';

const at = (x: number, y: number, z = 0) => new Vector3(x, y, z);

describe('two edges whose chords cross', () => {
    const mesh = new HalfEdgeMesh();
    const arc = (a: Vector3, mid: Vector3, b: Vector3): HalfEdge => mesh.makeArcEdge(mesh.addVertex(a), mesh.addVertex(b), arcFromThreePoints(a, mid, b));
    const line = (a: Vector3, b: Vector3): HalfEdge => mesh.makeFaceEdge(mesh.addVertex(a), mesh.addVertex(b));
    // Its chord runs along y = 0; the arc itself is 3 above that in the middle.
    let long: HalfEdge;
    beforeAll(async () => { await loadKernel(); long = arc(at(-10, 0), at(0, 3), at(10, 0)); });

    it('stand apart where the long one bows past the short one', () => {
        expect(curvesStandApart(mesh, long, arc(at(-0.1, -0.5), at(0.1, 0), at(-0.1, 0.5)))).toBe(true);
        expect(curvesStandApart(mesh, line(at(0.5, -0.5), at(0.5, 0.5)), long)).toBe(true);
    });

    it('do not where the curves cross, or come as close as they are drawn', () => {
        expect(curvesStandApart(mesh, long, arc(at(0.3, -0.5), at(0.8, 2), at(0.3, 4)))).toBe(false);
        expect(curvesStandApart(mesh, long, line(at(1, -0.5), at(1, 4)))).toBe(false);
        expect(curvesStandApart(mesh, long, line(at(0, -0.5), at(0, 3 - 1e-7)))).toBe(false);
    });

    it('stand apart where one passes over the other', () => {
        expect(curvesStandApart(mesh, long, line(at(1, -0.5, 1), at(1, 4, 1)))).toBe(true);
    });
});
