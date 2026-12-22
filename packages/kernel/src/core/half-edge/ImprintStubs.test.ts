/**
 * A straight wire a cut left inside a face, lying along an edge a later
 * cut made through the wire's free end, is that edge twice: it is taken
 * out before the seams are paired (ABC 00062695, 00064735, 00075934).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { LINE_CURVE, type ArcCurve } from './EdgeCurve';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { imprint } from './Imprint';
import { removeEdgeCopies, removeStubs } from './ImprintStubs';
import { isDetachedWire } from './VertexRing';
import { validateMesh } from './MeshValidator';
import { setFlatImprintRoute } from '../arrangement/ImprintArrangement';

// The flat-face imprint through the arrangement (plan 080 P5) leaves no
// wire copy; the per-stretch cut, still used on curved faces, can. These
// fixtures build the copy with it.
let route = true;
beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
    route = setFlatImprintRoute(false);
});
afterAll(() => { setFlatImprintRoute(route); });

const V = (x: number, y: number, z = 0) => new Vector3(x, y, z);
const TOL = 1e-7;

function square(k: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const pts = [V(0, 0), V(k, 0), V(k, k), V(0, k)];
    const vs = [mesh.addVertex(pts[0])];
    for (let i = 1; i < pts.length; i++) vs.push(mesh.makeEdgeVertex(vs[i - 1], pts[i]).vertex);
    mesh.makeFaceEdge(vs[vs.length - 1], vs[0]);
    return mesh;
}

const cut = (mesh: HalfEdgeMesh, a: Vector3, b: Vector3, tol = TOL) => imprint(mesh, [{ curve: LINE_CURVE, start: a, end: b }], [...mesh.faces.values()], { tol });
const wires = (mesh: HalfEdgeMesh) => [...mesh.halfEdges.values()].filter(isDetachedWire);

describe('removeStubs: a straight wire along an edge made through its free end', () => {
    for (const k of [1, 1e-2, 100]) {
        it(`is taken out, with its free end (scale ${k})`, () => {
            const mesh = square(k);
            // A wire from the outline to a free end inside the face.
            cut(mesh, V(0.5 * k, 0), V(0.5 * k, 0.6 * k), TOL * k);
            expect(wires(mesh).length).toBe(2);
            // The face cut across along the wire, then across the wire's end.
            cut(mesh, V(0.5 * k, 0), V(0.5 * k, k), TOL * k);
            cut(mesh, V(0, 0.6 * k), V(k, 0.6 * k), TOL * k);
            // The wire is still there beside the edge, its free end a second vertex.
            expect(wires(mesh).length).toBe(2);
            const faces = mesh.faces.size, vertices = mesh.vertices.size;
            expect(removeStubs(mesh, TOL * k)).toBe(1);
            expect(wires(mesh)).toEqual([]);
            expect(mesh.faces.size).toBe(faces);
            expect(mesh.vertices.size).toBe(vertices - 1);
            expect(validateMesh(mesh)).toEqual([]);
        });
    }

    it('is taken out by removeEdgeCopies alone, after the seams are refined (ABC 0007 00073076)', () => {
        const mesh = square(1);
        cut(mesh, V(0.5, 0), V(0.5, 0.6));
        cut(mesh, V(0.5, 0), V(0.5, 1));
        cut(mesh, V(0, 0.6), V(1, 0.6));
        const faces = mesh.faces.size;
        expect(removeEdgeCopies(mesh, TOL)).toBe(1);
        expect(wires(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(faces);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('leaves a wire whose end meets another wire', () => {
        const mesh = square(1);
        cut(mesh, V(0.5, 0), V(0.5, 0.6));
        cut(mesh, V(0.5, 0.6), V(0.3, 0.8));
        cut(mesh, V(0.5, 0), V(0.5, 1));
        cut(mesh, V(0, 0.6), V(1, 0.6));
        const before = wires(mesh).length;
        removeStubs(mesh, TOL);
        expect(wires(mesh).length).toBe(before);
    });
});

describe('removeEdgeCopies: a curved wire along an edge made through its free end', () => {
    // ABC 0007-00077510: a cutter's rim arc cut as a wire inside a flat
    // face, then again as part of a longer arc across it.
    const C = V(-1, 0.5), R = Math.hypot(1.5, 0.5), A0 = Math.atan2(-0.5, 1.5);
    const arc = (sweep: number): ArcCurve => ({
        type: 'arc', center: C.clone(), normal: V(0, 0, 1), radius: R, startAngle: 0, sweepAngle: sweep,
        refAxis: V(Math.cos(A0), Math.sin(A0), 0),
    });
    const at = (angle: number) => V(C.x + R * Math.cos(angle), C.y + R * Math.sin(angle));
    const cutArc = (mesh: HalfEdgeMesh, sweep: number) =>
        imprint(mesh, [{ curve: arc(sweep), start: at(A0), end: at(A0 + sweep) }], [...mesh.faces.values()], { tol: TOL });

    it('is taken out, with its free end', () => {
        const mesh = square(1);
        cutArc(mesh, -A0);
        expect(wires(mesh).length).toBe(2);
        cutArc(mesh, -2 * A0);
        cut(mesh, V(0, 0.5), V(1, 0.5));
        expect(wires(mesh).length).toBe(2);
        const faces = mesh.faces.size;
        expect(removeEdgeCopies(mesh, TOL)).toBe(1);
        expect(wires(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(faces);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('leaves a wire beside an arc it does not follow', () => {
        const mesh = square(1);
        cut(mesh, V(0.5, 0), V(0.5 + R - 1.5, 0.5)); // a straight chord to the arc's middle
        cutArc(mesh, -2 * A0);
        cut(mesh, V(0, 0.5), V(1, 0.5));
        expect(removeEdgeCopies(mesh, TOL)).toBe(0);
    });
});
