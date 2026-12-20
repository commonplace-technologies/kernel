/**
 * ADR-309 stage 2, vertex–face: the imprint enters each corner it decides
 * on a face of the other operand in the Boolean's coincidence record
 * (`CornerOnFace.ts`), and the classifier reads the record's answer for a
 * vertex instead of asking again (D4): a vertex's "on the other solid's
 * boundary?" is decided once, for every piece at it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { classifyImprintedPieces, imprintSolids } from '../half-edge/SolidImprint';
import { weldOnTest } from '../half-edge/ImprintOnTolerance';
import { withOperandWeld } from './BooleanScale';
import { CoincidenceRecord } from './CoincidenceRecord';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
}, 120_000);

/** A = [0,2]²×[0,1]; B a unit cube turned corner down, its corner `h` above A's top (negative: into it). */
function cornerOnTop(h: number): [HalfEdgeMesh, HalfEdgeMesh] {
    const a = new HalfEdgeMesh();
    addCuboidShell(a, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
    const b = new HalfEdgeMesh();
    addCuboidShell(b, { min: new Vector3(-0.5, -0.5, -0.5), max: new Vector3(0.5, 0.5, 0.5) });
    const q = new Quaternion().setFromUnitVectors(new Vector3(-1, -1, -1).normalize(), new Vector3(0, 0, -1));
    const low = new Vector3(-0.5, -0.5, -0.5).applyQuaternion(q);
    bakeRigidTransform(b, new Matrix4().compose(new Vector3(1 - low.x, 1 - low.y, 1 + h - low.z), q, new Vector3(1, 1, 1)));
    return [a, b];
}

const lowest = (m: HalfEdgeMesh): Vertex => [...m.vertices.values()].reduce((x, y) => (y.position.z < x.position.z ? y : x));

describe('the coincidence record holds vertex–face decisions', () => {
    it('keeps the first face a vertex is judged on, and answers for it', () => {
        const m = new HalfEdgeMesh();
        const v = m.addVertex(new Vector3(0, 0, 1));
        const host = new HalfEdgeMesh();
        addCuboidShell(host, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const [f, g] = [...host.faces.values()];
        const r = new CoincidenceRecord(() => 1e-6);
        expect(r.faceUnder(v)).toBeUndefined();
        r.placeOnFace(v, f);
        r.placeOnFace(v, g);
        expect(r.faceUnder(v)).toBe(f);
        expect(r.isOnBoundary(v, () => false)).toBe(true);
    });

    it('asks once for a vertex it holds no decision on, and keeps the answer', () => {
        const m = new HalfEdgeMesh();
        const v = m.addVertex(new Vector3(0, 0, 0));
        const r = new CoincidenceRecord(() => 1e-6);
        let asked = 0;
        expect(r.isOnBoundary(v, () => { asked++; return false; })).toBe(false);
        expect(r.isOnBoundary(v, () => { asked++; return true; })).toBe(false);
        expect(asked).toBe(1);
    });
});

describe('the imprint enters corners on faces; the classifier reads them', () => {
    for (const k of [-1.1, -0.6, 0, 0.6]) {
        it(`a corner ${k} bands from a face is on it in the record`, () => {
            const [a, b] = cornerOnTop(0);
            const weld = withOperandWeld([a, b], () => activeWeldTolerance());
            const [a2, b2] = cornerOnTop(k * weld);
            const r = withOperandWeld([a2, b2], () => imprintSolids(a2, b2));
            expect(r.kind).toBe('imprinted');
            if (r.kind !== 'imprinted') return;
            const corner = lowest(r.b);
            const face = r.record.faceUnder(corner);
            expect(face).toBeDefined();
            // A's top, or the piece of it the corner stands on: a face of A in the plane z = 1.
            expect(r.a.faces.get(face!.id)).toBe(face);
            expect(r.a.getFaceVertices(face!, 'outer').every((p) => p.position.z === 1)).toBe(true);
            expect(corner.position.z).toBe(1);
            expect(classifyImprintedPieces(r).kind).toBe('classified');
        });
    }

    it('a corner well above the face is not entered', () => {
        const [a, b] = cornerOnTop(0);
        const weld = withOperandWeld([a, b], () => activeWeldTolerance());
        const [a2, b2] = cornerOnTop(20 * weld);
        const r = withOperandWeld([a2, b2], () => imprintSolids(a2, b2));
        expect(r.kind).toBe('imprinted');
        if (r.kind !== 'imprinted') return;
        expect(r.record.faceUnder(lowest(r.b))).toBeUndefined();
    });

    it('the classifier\'s on test reads a vertex through the record', () => {
        const host = new HalfEdgeMesh();
        addCuboidShell(host, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const m = new HalfEdgeMesh();
        const held = m.addVertex(new Vector3(0.5, 0.5, 1 + 1e-3));
        const asked = m.addVertex(new Vector3(0.5, 0.5, 1));
        const record = new CoincidenceRecord(() => 1e-6);
        record.placeOnFace(held, [...host.faces.values()][0]);
        const weld = weldOnTest(1e-6, record);
        // Off the face by far more than the weld, but decided on it: the record's answer stands.
        expect(weld.on(host, held.position)).toBe(false);
        expect(weld.vertex!(host, held)).toBe(true);
        // Asked once: moving it off afterwards does not change its answer.
        expect(weld.vertex!(host, asked)).toBe(true);
        asked.position.z = 2;
        expect(weld.vertex!(host, asked)).toBe(true);
        // Without a record, a vertex is asked by its point each time.
        expect(weldOnTest(1e-6).vertex).toBeUndefined();
    });
});
