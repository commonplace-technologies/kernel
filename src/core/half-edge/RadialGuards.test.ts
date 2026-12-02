/**
 * ADR-110 phase 3 — the readers and guards around an edge with more than
 * one use, on the hand-built fixtures, three frames each:
 *
 * - a line drawn from a corner a fin stands on joins the fan whose sector
 *   it leaves through (§0.2.6), or, through space between two closed
 *   corners, is held as a detached wire (the sanitizer reads a vertex
 *   with one closed fan as closed: the open question phase 2 left);
 * - flipping a fin moves its use's ring member to the other half;
 * - a flange's two halves of each use walk the circle opposite ways
 *   (§0.2.2, `selfLoopArcForward`);
 * - the heal policies, Merge Triangles, the solid-edge Fillet and the Offset wall
 *   do not act across or beside an edge another face stands on (the
 *   phase 3 guards).
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { collectRadialRing, collectVertexFans, edgeStoresRadialRing, setEdgeCurve } from './RadialRingCore';
import { isDetachedWire } from './VertexRing';
import {
    RADIAL_FRAMES, at, addQuadSheet, boxWithFin, boxWithInnerWall, cylinderWithFlange, halfFromTo, joinUse, vertexAt,
} from './RadialFixtures.testutil';
import { selfLoopArcForward } from './EdgeTessellation';
import { PLANAR_POLICY } from './policies/PlanarPolicy';
import { RULED_POLICY } from './policies/RuledPolicy';
import { mergeTriangles } from './MergeTriangles';
import { readSolidFilletEdge } from './SolidEdgeFillet';
import { planOffsetWall } from './OffsetWall';
import { KEF } from './EulerOperators';
import { mergeTrianglePair } from './MergeTrianglePair';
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

const finOf = (mesh: HalfEdgeMesh, upright: HalfEdge): HalfEdge =>
    collectRadialRing(upright, mesh.loopWalkBound(), 'test').find((m) => !m.twin!.face)!;

for (const [frame, f] of Object.entries(RADIAL_FRAMES)) {
    describe(`drawing at a vertex with more than one fan — ${frame}`, () => {
        it('a chord across the fin from the shared corner splits the fin, in the fin\'s fan', () => {
            const { mesh, shared } = boxWithFin(f);
            const hi = shared[0].vertex.position.distanceTo(at(f, 2, 2, 2)) < f.s ? shared[0].vertex : shared[0].twin!.vertex;
            const t = (20 * Math.PI) / 180;
            const foot = vertexAt(mesh, at(f, 2 + 1.2 * Math.cos(t), 2 - 1.2 * Math.sin(t), 0));
            const faces = mesh.faces.size;
            mesh.makeFaceEdge(hi, foot);
            expect(mesh.faces.size).toBe(faces + 1);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
            const fans = collectVertexFans(hi, mesh.loopWalkBound(), 'test');
            const chord = halfFromTo(mesh, hi, foot);
            expect(fans.length).toBe(2);
            expect(fans.find((fan) => fan.includes(chord))!.length).toBe(3);
        });

        it('a wire from the shared corner into the fin joins the fin\'s fan, not the box\'s', () => {
            const { mesh, shared, sheets } = boxWithFin(f);
            const hi = shared[0].vertex.position.distanceTo(at(f, 2, 2, 2)) < f.s ? shared[0].vertex : shared[0].twin!.vertex;
            const t = (20 * Math.PI) / 180;
            const inside = mesh.addVertex(at(f, 2 + 0.6 * Math.cos(t), 2 - 0.6 * Math.sin(t), 1));
            const w = mesh.makeFaceEdge(hi, inside);
            const out = w.twin!.vertex === hi ? w : w.twin!;
            const fan = collectVertexFans(hi, mesh.loopWalkBound(), 'test').find((fn) => fn.includes(out))!;
            expect(fan.some((h) => h.face === sheets[0] || h.twin!.face === sheets[0])).toBe(true);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });

        it('a line through the box from the shared corner to the far corner is a detached wire', () => {
            const { mesh, shared } = boxWithFin(f);
            const hi = shared[0].vertex.position.distanceTo(at(f, 2, 2, 2)) < f.s ? shared[0].vertex : shared[0].twin!.vertex;
            const far = vertexAt(mesh, at(f, 0, 0, 0));
            const h = mesh.makeFaceEdge(hi, far);
            expect(isDetachedWire(h)).toBe(true);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });
    });

    describe(`a fin's own operations — ${frame}`, () => {
        it('flipping the fin moves its use\'s member to the other half', () => {
            const { mesh, shared, sheets } = boxWithFin(f);
            const fin = finOf(mesh, shared[0]);
            const before = collectRadialRing(shared[0], mesh.loopWalkBound(), 'test');
            mesh.reverseFaceWinding(sheets[0]);
            expect(fin.face).toBeNull();
            expect(fin.twin!.face).toBe(sheets[0]);
            const after = collectRadialRing(shared[0], mesh.loopWalkBound(), 'test');
            // A ring of three is in order read either way round.
            expect(new Set(after.map((m) => (m === fin.twin ? fin : m)))).toEqual(new Set(before));
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });
    });

    describe(`deleting an edge in a fan other than the anchor's — ${frame}`, () => {
        it('a fin\'s side edge at the shared corner: its fan is relinked and threaded, the fin\'s face goes', () => {
            const { mesh, shared, sheets } = boxWithFin(f);
            const lo = shared[0].twin!.vertex;
            const t = (20 * Math.PI) / 180;
            const foot = vertexAt(mesh, at(f, 2 + 1.2 * Math.cos(t), 2 - 1.2 * Math.sin(t), 0));
            const side = halfFromTo(mesh, lo, foot);
            mesh.deleteEntities(new Set([sheets[0].id, side.id, side.twin!.id]));
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
            expect([...mesh.halfEdges.values()].some((h) => h.radialNext)).toBe(false);
        });
    });

    describe(`rules 29 and 30 — ${frame}`, () => {
        it('rule 29 reports a ring of four whose members are not in angular order', () => {
            const { mesh, shared } = boxWithFin(f);
            const t = (60 * Math.PI) / 180;
            const lo = vertexAt(mesh, at(f, 2, 2, 0)), hi = vertexAt(mesh, at(f, 2, 2, 2));
            const fin2 = addQuadSheet(mesh, [at(f, 2, 2, 0), at(f, 2, 2, 2), at(f, 2 + 1.2 * Math.cos(t), 2 - 1.2 * Math.sin(t), 2), at(f, 2 + 1.2 * Math.cos(t), 2 - 1.2 * Math.sin(t), 0)]);
            joinUse(mesh, halfFromTo(mesh, lo, hi), halfFromTo(mesh, fin2.vs[0], fin2.vs[1]));
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
            const ring = collectRadialRing(shared[0], mesh.loopWalkBound(), 'test');
            expect(ring.length).toBe(4);
            // Swap the two fins: each use is still one face, so only the
            // angular order is wrong.
            const fins = ring.filter((m) => !m.twin!.face);
            const order = ring.map((m) => (m === fins[0] ? fins[1] : m === fins[1] ? fins[0] : m));
            for (let i = 0; i < order.length; i++) order[i].radialNext = order[(i + 1) % order.length];
            const errors = validateMesh(mesh, undefined, { checkRadialRing: true });
            expect(errors.join('\n')).toMatch(/not in angular order/);
        });

        it('rule 30 reports fans no stored ring joins any more', () => {
            const { mesh, shared } = boxWithFin(f);
            for (const m of collectRadialRing(shared[0], mesh.loopWalkBound(), 'test')) m.radialNext = null;
            const errors = validateMesh(mesh, undefined, { checkComplexCounts: true });
            expect(errors.join('\n')).toMatch(/in no fan reached from their vertex/);
        });

        it('setEdgeCurve gives every use of an edge the one curve', () => {
            const { mesh, rim } = cylinderWithFlange(f);
            const c = { ...(rim.curve as import('./EdgeCurve').ArcCurve) };
            setEdgeCurve(rim, c);
            for (const m of collectRadialRing(rim, mesh.loopWalkBound(), 'test')) {
                expect(m.curve).toBe(c);
                expect(m.twin!.curve).toBe(c);
            }
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });

        it('extruding a box face under two fins re-reads the ring of four in angular order', () => {
            const { mesh, shared } = boxWithFin(f);
            const t = (60 * Math.PI) / 180;
            const lo = vertexAt(mesh, at(f, 2, 2, 0)), hi = vertexAt(mesh, at(f, 2, 2, 2));
            const fin2 = addQuadSheet(mesh, [at(f, 2, 2, 0), at(f, 2, 2, 2), at(f, 2 + 1.2 * Math.cos(t), 2 - 1.2 * Math.sin(t), 2), at(f, 2 + 1.2 * Math.cos(t), 2 - 1.2 * Math.sin(t), 0)]);
            joinUse(mesh, halfFromTo(mesh, lo, hi), halfFromTo(mesh, fin2.vs[0], fin2.vs[1]));
            const xFace = collectRadialRing(shared[0], mesh.loopWalkBound(), 'test').map((m) => m.face!).find((face) =>
                calculateNewellVector(mesh, mesh.getFaceVertices(face)).normalize().dot(f.u) > 0.99)!;
            mesh.extrudeFace(xFace, 0.5 * f.s);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });
    });

    describe(`a flange on a circle rim — ${frame}`, () => {
        it('the two halves of every use walk the circle opposite ways', () => {
            const { mesh, rim } = cylinderWithFlange(f);
            for (const m of collectRadialRing(rim, mesh.loopWalkBound(), 'test')) {
                expect(selfLoopArcForward(m)).not.toBe(selfLoopArcForward(m.twin!));
            }
        });
    });

    describe(`the heal and its relatives hold the edge (Q3) — ${frame}`, () => {
        it('the merge policy refuses to merge the faces either side of an inner wall', () => {
            const { mesh, shared } = boxWithInnerWall(f);
            const h = shared[0];
            const policy = h.face!.surface.kind === 'planar' ? PLANAR_POLICY : RULED_POLICY;
            const r = policy.analyzeEdit(h.face!, { kind: 'merge-faces-across-edge', edge: h } as never, mesh);
            expect(r.permitted).toBe('reject');
        });

        it('killEdge and KEF do not merge the two faces of a use while another face stands on the edge', () => {
            const { mesh, shared } = boxWithInnerWall(f);
            const h = shared[0];
            expect(mesh.killEdge(h)).toBe(false);
            expect(() => KEF(mesh, h.id)).toThrow(/carries another face/);
            expect(mergeTrianglePair(mesh, h.id)).toBeNull();
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });

        it('Merge Triangles does not dissolve an edge another face stands on', () => {
            const mesh = new HalfEdgeMesh();
            const { face, vs } = addQuadSheet(mesh, [at(f, 0, 0, 0), at(f, 2, 0, 0), at(f, 2, 2, 0), at(f, 0, 2, 0)]);
            void face;
            mesh.makeFaceEdge(vs[0], vs[2]);
            const tris = [...mesh.faces.values()];
            expect(tris.length).toBe(2);
            const fin = addQuadSheet(mesh, [at(f, 0, 0, 0), at(f, 2, 2, 0), at(f, 2, 2, 1.5), at(f, 0, 0, 1.5)]);
            joinUse(mesh, halfFromTo(mesh, vs[0], vs[2]), halfFromTo(mesh, fin.vs[0], fin.vs[1]));
            const r = mergeTriangles(mesh, new Set(tris.map((t: Face) => t.id)));
            expect(r.dissolvedEdgeCount).toBe(0);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });

        it('the solid-edge Fillet refuses an edge another face stands on, and one beside a fin\'s corner', () => {
            const { mesh, shared } = boxWithFin(f);
            const boxHalf = collectRadialRing(shared[0], mesh.loopWalkBound(), 'test').find((m) => m.twin!.face)!;
            const r = readSolidFilletEdge(mesh, boxHalf);
            expect(!r.ok && r.reason).toBe('shared-edge');
            const top = boxHalf.next!; // a box edge leaving a corner of the upright
            const r2 = readSolidFilletEdge(mesh, top);
            expect(!r2.ok && r2.reason).toBe('shared-edge');
        });

        it('the Offset wall refuses a face with a fin standing on its edge, naming the fin', () => {
            const { mesh, shared, sheets } = boxWithFin(f);
            const boxFace = collectRadialRing(shared[0], mesh.loopWalkBound(), 'test').find((m) => m.twin!.face)!.face!;
            expect(edgeStoresRadialRing(shared[0])).toBe(true);
            expect(() => planOffsetWall(mesh, [boxFace])).toThrow(/stands on an edge of the selection/);
            try {
                planOffsetWall(mesh, [boxFace]);
            } catch (e) {
                expect((e as { faceIds: string[] }).faceIds).toContain(sheets[0].id);
            }
        });
    });
}
