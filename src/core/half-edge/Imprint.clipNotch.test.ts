/**
 * A curve across a face is clipped to the face: the stretches of it that
 * lie on the face. It was read at 32 even samples, so a notch of the face
 * narrower than a sample's step, crossed between two samples, was missed
 * and the curve kept across it (ABC 00061495 subtract: a box side's
 * section of a fillet's trimmed patch ran across a notch the patch leaves
 * round a small pocket, 1/42 of the section; the pocket's own section
 * curves were then left hanging on the box side). The curve is also read
 * between each two places it meets the face's loops.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { newEntityId } from './EntityId';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { LINE_CURVE } from './EdgeCurve';
import { writeRingFromThreading } from './VertexRing';
import { clipToFacesOf } from './Imprint';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';

beforeAll(async () => {
    await loadCurveIntersectionSolver();
});

const half = (mesh: HalfEdgeMesh, to: Vertex): HalfEdge => {
    const h: HalfEdge = { id: newEntityId(), vertex: to, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: LINE_CURVE };
    mesh.halfEdges.set(h.id, h);
    return h;
};

/** A flat polygon face in z = 0, its corners counter-clockwise about +z. */
function polygon(corners: ReadonlyArray<[number, number]>): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const vs = corners.map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    const n = vs.length;
    const loop = vs.map((_, i) => half(mesh, vs[(i + 1) % n]));
    const twins = vs.map((v) => half(mesh, v));
    loop.forEach((h, i) => {
        h.twin = twins[i]; twins[i].twin = h;
        h.next = loop[(i + 1) % n]; h.prev = loop[(i + n - 1) % n];
        twins[i].next = twins[(i + n - 1) % n]; twins[i].prev = twins[(i + 1) % n];
    });
    vs.forEach((v, i) => { v.halfEdge = loop[i]; });
    const face: Face = { id: newEntityId(), outerLoop: loop[0], innerLoops: [], surface: { kind: 'planar' } } as Face;
    for (const h of loop) h.face = face;
    mesh.faces.set(face.id, face);
    writeRingFromThreading([...loop, ...twins]);
    return { mesh, face };
}

describe('clipping a curve to a face with a narrow notch', () => {
    // (Scales where the notch, 0.015 of the face, is wider than the weld band.)
    for (const k of [1, 0.2, 40]) {
        it(`scale ${k}: a line across a notch narrower than the sample step is cut at the notch`, () => {
            // The unit square with a notch down from the top at x in [0.505, 0.52]:
            // the samples at x = 16/32 and 17/32 straddle it.
            const { mesh, face } = polygon([[0, 0], [1, 0], [1, 1], [0.52, 1], [0.52, 0.4], [0.505, 0.4], [0.505, 1], [0, 1]]
                .map(([x, y]) => [k * x, k * y] as [number, number]));
            const pieces = clipToFacesOf(mesh, { curve: LINE_CURVE, start: new Vector3(0, 0.5 * k, 0), end: new Vector3(k, 0.5 * k, 0) }, [{ mesh, face }]);
            expect(pieces).toHaveLength(2);
            const xs = pieces.map((p) => [p.start.x / k, p.end.x / k].sort((a, b) => a - b)).sort((a, b) => a[0] - b[0]);
            expect(xs[0][0]).toBeCloseTo(0, 3);
            expect(xs[0][1]).toBeCloseTo(0.505, 3);
            expect(xs[1][0]).toBeCloseTo(0.52, 3);
            expect(xs[1][1]).toBeCloseTo(1, 3);
        });
    }
});
