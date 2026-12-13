/**
 * ADR-110 phase 3 — copy, carry, extrude and bend on the hand-built
 * non-manifold fixtures, each in three frames:
 *
 * - `DuplicateEntities` copies the radial ring with the edge (D7);
 * - `CarryTransform` and the curve reconciler treat a shared curve once
 *   (D6): every use keeps the one object, moved once;
 * - `extrudeFace` leaves the base edge's other use where it was, with the
 *   side wall in the face's place, at its new angle (D7);
 * - `BendResolve` sees every fan around a moved vertex (D7).
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import type { ArcCurve } from './EdgeCurve';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { collectRadialRing, halfEdgesOfEdge, radialEdgeOpsOrNull } from './RadialRingCore';
import {
    RADIAL_FIXTURES, RADIAL_FRAMES, at, boxWithFin, cylinderWithFlange, type RadialFrame,
} from './RadialFixtures.testutil';
import { carryGeometryWithVertices } from './CarryTransform';
import { consistentArcs, reconcileArcs } from '../commands/CurveReconciler';
import { resolveMoveBend } from './BendResolve';
import { calculateNewellVector } from './MeshNormals';

const EVERY_RULE = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
    checkRadialRing: true,
    checkComplexCounts: true,
} as const;

const ops = () => radialEdgeOpsOrNull()!;
const stored = (mesh: HalfEdgeMesh) => [...mesh.halfEdges.values()].filter((h) => h.radialNext).length;

for (const [fixture, build] of Object.entries(RADIAL_FIXTURES)) {
    for (const [frame, f] of Object.entries(RADIAL_FRAMES)) {
        describe(`${fixture} — ${frame}`, () => {
            it('Duplicate copies every radial ring with its edges', () => {
                const { mesh, expected } = build(f);
                const before = stored(mesh);
                mesh.duplicateEntitiesMapped(new Set(mesh.vertices.keys()));
                expect(stored(mesh)).toBe(2 * before);
                expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
                const c = ops().radialCounts(mesh);
                expect([c.V, c.E, c.F, c.b0, c.b2]).toEqual([2 * expected.V, 2 * expected.E, 2 * expected.F, 2, 2 * expected.b2]);
            });

            it('a rigid Move carries a shared curve once; every use holds the one new object', () => {
                const { mesh, shared } = build(f);
                const turn = new Matrix4().makeRotationAxis(f.n, 0.7).setPosition(f.u.clone().multiplyScalar(3 * f.s));
                const curvesBefore = shared.map((h) => h.curve);
                const centers = shared.map((h) => (h.curve.type === 'arc' ? h.curve.center.clone().applyMatrix4(turn) : null));
                for (const v of mesh.vertices.values()) v.position.applyMatrix4(turn);
                carryGeometryWithVertices(mesh, new Set(mesh.vertices.keys()), turn);
                shared.forEach((h, i) => {
                    for (const x of halfEdgesOfEdge(h)) expect(x.curve).toBe(h.curve);
                    if (h.curve.type !== 'line') expect(h.curve).not.toBe(curvesBefore[i]);
                    const c = centers[i];
                    if (c) expect((h.curve as ArcCurve).center.distanceTo(c)).toBeLessThan(1e-9 * Math.max(1, c.length()));
                });
                expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
            });
        });
    }
}

for (const [frame, f] of Object.entries(RADIAL_FRAMES)) {
    describe(`one curve, carried once — ${frame}`, () => {
        it('a cylinder with a flange: the reconciler re-fits the rim once, for every use', () => {
            const { mesh, rim } = cylinderWithFlange(f);
            const baseline = consistentArcs(mesh);
            // Scale the top about the axis: the rim's vertex moves out, the
            // circle does not.
            const top = rim.vertex;
            const center = (rim.curve as ArcCurve).center.clone();
            top.position.sub(center).multiplyScalar(1.25).add(center);
            const events = reconcileArcs(mesh, baseline, { notify: false });
            const rimEvents = events.filter((e) => halfEdgesOfEdge(rim).some((x) => x.id === e.halfEdgeId));
            expect(rimEvents.length).toBe(1);
            for (const x of halfEdgesOfEdge(rim)) expect(x.curve).toBe(rim.curve);
            expect((rim.curve as ArcCurve).radius).toBeCloseTo(1.25 * f.s, 9);
        });
    });

    describe(`extrusion — ${frame}`, () => {
        it('a box with a fin: extruding the box face under the fin leaves the fin on the edge, at its angle', () => {
            const { mesh, shared } = boxWithFin(f);
            const upright = shared[0];
            const ring = collectRadialRing(upright, mesh.loopWalkBound(), 'test');
            const fin = ring.find((m) => !m.twin!.face)!;
            // The box face x = 2 (its normal is +u).
            const xFace = ring.map((m) => m.face!).find((face) => {
                const n = calculateNewellVector(mesh, mesh.getFaceVertices(face)).normalize();
                return n.dot(f.u) > 0.99;
            })!;
            mesh.extrudeFace(xFace, 0.5 * f.s);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
            const after = collectRadialRing(fin, mesh.loopWalkBound(), 'test');
            expect(after.length).toBe(3);
            expect(after).toContain(fin);
            expect(fin.vertex.position.distanceTo(at(f, 2, 2, 0)) * fin.twin!.vertex.position.distanceTo(at(f, 2, 2, 0)))
                .toBeLessThan(1e-9 * f.s * f.s);
        });

        it('a box with a fin: raising the fin into a prism gives its base use a second face', () => {
            const { mesh, sheets, shared } = boxWithFin(f);
            const fin = sheets[0];
            const ring = collectRadialRing(shared[0], mesh.loopWalkBound(), 'test');
            const base = ring.find((m) => m.face === fin)!;
            mesh.extrudeFace(fin, 0.3 * f.s);
            // The fin face became a side wall of the prism, a quad standing
            // on the box's upright, and the base is still a use of it.
            const after = collectRadialRing(base, mesh.loopWalkBound(), 'test');
            expect(after).toContain(base);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });
    });

    describe(`bend — ${frame}`, () => {
        it('a box with a fin: a Move of the shared corner sees the fin\'s fan', () => {
            // Up the upright: the box's three faces and the fin are tested;
            // the top face bends, the others keep their planes.
            const { mesh, shared } = boxWithFin(f);
            const hi = shared[0].vertex;
            const r = resolveMoveBend(mesh, [hi.id], f.n.clone().multiplyScalar(0.2 * f.s), { letItBend: true });
            expect(r.kind).toBe('translate');
            expect(r.counts.bendTests).toBe(4);
            // Across the fin's plane: the fin bends too.
            const across = f.v.clone().multiplyScalar(Math.cos(Math.PI / 9)).addScaledVector(f.u, Math.sin(Math.PI / 9));
            const r2 = resolveMoveBend(mesh, [hi.id], across.multiplyScalar(0.1 * f.s), { letItBend: true });
            const fin = collectRadialRing(shared[0], mesh.loopWalkBound(), 'test').find((m) => !m.twin!.face)!.face!;
            expect(r2.kind === 'translate' ? r2.twistedFaceIds : []).toContain(fin.id);
        });
    });
}

void Vector3;
void (null as unknown as HalfEdge | RadialFrame);
