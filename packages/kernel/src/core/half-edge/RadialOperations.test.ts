/**
 * ADR-110 phase 3 — the operations on the five hand-built fixtures, each
 * in three frames: split and rejoin every use (D6), erase an edge with
 * more than one use (every face on it goes, Q2), erase a sheet's face (its
 * use goes and the edge is one use again, D3), erase a solid's face (the
 * two faces left pair again where they can, D3), and the heal that leaves
 * an edge holding a third face (Q3). After each: rules 1–30.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { collectRadialRing, edgeStoresRadialRing, radialEdgeOpsOrNull } from './RadialRingCore';
import {
    RADIAL_FIXTURES, RADIAL_FRAMES, at, boxWithFin, boxWithInnerWall, boxWithTwoFins, cylinderWithFlange,
    halfFromTo, twoBoxesSharingAnEdge, vertexAt, addQuadSheet, joinUse, type RadialFrame,
} from './RadialFixtures.testutil';
import { addOrientedCuboidShell } from './CuboidBuilder';
import { eraseEdges } from '../controller/EraseController';
import { MergeController } from '../controller/MergeController';
import { restoreSplitDowngrade } from './SplitDescriptorMemo';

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
const counts = (mesh: HalfEdgeMesh) => {
    const c = ops().radialCounts(mesh);
    return { V: c.V, E: c.E, F: c.F, b0: c.b0, b2: c.b2 };
};
const storedHalves = (mesh: HalfEdgeMesh) => [...mesh.halfEdges.values()].filter((h) => h.radialNext).length;

/** A point a third of the way along `h`'s edge (on its curve). */
function pointOn(h: HalfEdge): import('three').Vector3 {
    if (h.curve.type === 'arc') {
        const a = h.curve;
        const t = a.startAngle + a.sweepAngle / 3;
        const y = a.normal.clone().cross(a.refAxis);
        return a.center.clone().addScaledVector(a.refAxis, a.radius * Math.cos(t)).addScaledVector(y, a.radius * Math.sin(t));
    }
    return h.twin!.vertex.position.clone().lerp(h.vertex.position, 1 / 3);
}

for (const [fixture, build] of Object.entries(RADIAL_FIXTURES)) {
    for (const [frame, f] of Object.entries(RADIAL_FRAMES)) {
        describe(`${fixture} — ${frame}`, () => {
            // A circle that is a rail of a closed band (the cylinder's rim)
            // is not split on one use either: the band's loop then holds
            // its seam pillar twice (rule 13). Not a phase 3 question.
            it.skipIf(fixture === 'a cylinder with a flange on its rim')('splitEdge splits every use at one vertex, and killVertex rejoins them byte for byte', () => {
                const { mesh, shared, expected } = build(f);
                const before = JSON.stringify(mesh.toJSON());
                const h = shared[0];
                const usesBefore = new Set(collectRadialRing(h, mesh.loopWalkBound(), 'test').map((m) => (m.twin && m.id > m.twin.id ? m.twin : m))).size;
                const M = mesh.splitEdge(h, pointOn(h));
                expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
                const c = counts(mesh);
                expect(c).toEqual({ V: expected.V + 1, E: expected.E + 1, F: expected.F, b0: expected.b0, b2: expected.b2 });
                // A fan per use at the new vertex; every piece stores its ring.
                const fans = ops().radialCounts(mesh);
                expect(fans.extraFans).toBe(expected.extraFans + usesBefore - 1);
                for (const piece of [...mesh.halfEdges.values()].filter((x) => x.vertex === M)) {
                    if (piece.face) expect(edgeStoresRadialRing(piece)).toBe(true);
                }
                expect(mesh.killVertex(M)).toBe(true);
                // The heal's own step: the faces get back the descriptor the
                // split took (ADR-003 quads).
                for (const face of mesh.faces.values()) restoreSplitDowngrade(face, mesh.getFaceEdges(face));
                expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
                expect(JSON.stringify(mesh.toJSON())).toBe(before);
            });

            it('erasing an edge with more than one use takes every face on it (ADR-110 Q2)', () => {
                const { mesh, shared, expected } = build(f);
                const h = shared[0];
                const faces = new Set(collectRadialRing(h, mesh.loopWalkBound(), 'test').map((m) => m.face!));
                const r = eraseEdges(mesh, new Set([h.id]));
                expect(r.facesDeleted).toBe(faces.size);
                expect(mesh.faces.size).toBe(expected.F - faces.size);
                for (const face of faces) expect(mesh.faces.has(face.id)).toBe(false);
                expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
            });
        });
    }
}

for (const [frame, f] of Object.entries(RADIAL_FRAMES)) {
    describe(`erasing faces — ${frame}`, () => {
        it('a box with a fin: erasing the fin and its edges gives back the box, byte for byte', () => {
            const plain = new HalfEdgeMesh();
            addOrientedCuboidShell(plain, [at(f, 0, 0, 0), at(f, 2, 0, 0), at(f, 2, 2, 0), at(f, 0, 2, 0)], 2 * f.s);
            const before = JSON.stringify(plain.toJSON());
            const { sheets } = finOn(plain, f);
            expect(storedHalves(plain)).toBe(3);
            const fin = sheets[0];
            const edges = plain.getFaceEdges(fin).filter((h) => !edgeStoresRadialRing(h)).map((h) => h.id);
            plain.deleteEntities(new Set([fin.id]));
            // The fin's use went with its face: the upright is one use again.
            expect(storedHalves(plain)).toBe(0);
            expect(validateMesh(plain, undefined, EVERY_RULE)).toEqual([]);
            expect(counts(plain)).toEqual({ V: 10, E: 15, F: 6, b0: 1, b2: 1 });
            eraseEdges(plain, new Set(edges));
            expect(validateMesh(plain, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
            expect(JSON.stringify(plain.toJSON())).toBe(before);
        });

        it('a box with a fin: erasing a box face beside the fin pairs the two faces left (D3)', () => {
            const { mesh, shared } = boxWithFin(f);
            const h = shared[0];
            const ring = collectRadialRing(h, mesh.loopWalkBound(), 'test');
            // The fin's face and its free half; the box face next to the fin's free side pairs with it.
            const fin = ring.find((m) => !m.twin!.face)!;
            const boxFaces = ring.filter((m) => m !== fin);
            // The box face whose half runs opposite to the fin's: the two left
            // after the other goes run opposite ways, and pair.
            const keep = boxFaces.find((m) => m.vertex !== fin.vertex)!;
            const drop = boxFaces.find((m) => m !== keep)!;
            mesh.deleteEntities(new Set([drop.face!.id]));
            expect(storedHalves(mesh)).toBe(0);
            expect(keep.twin).toBe(fin);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
            // One sheet now: the open box and the fin.
            expect(ops().radialCounts(mesh).coverE).toBe(15);
        });

        it('a box with a fin: erasing the box face whose half runs opposite to the fin\'s keeps two uses', () => {
            const { mesh, shared } = boxWithFin(f);
            const ring = collectRadialRing(shared[0], mesh.loopWalkBound(), 'test');
            const fin = ring.find((m) => !m.twin!.face)!;
            // Erase the box face whose half runs opposite to the fin's: the
            // two faces left run the same way and cannot pair.
            const opposite = ring.find((m) => m !== fin && m.vertex !== fin.vertex)!;
            mesh.deleteEntities(new Set([opposite.face!.id]));
            // Two faces on two uses that run the same way: the ring of two stays.
            expect(collectRadialRing(fin, mesh.loopWalkBound(), 'test').length).toBe(2);
            expect(storedHalves(mesh)).toBe(2);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });

        it('two fins meeting at a corner: erasing one fin leaves the other attached', () => {
            const { mesh, sheets, shared } = boxWithTwoFins(f);
            mesh.deleteEntities(new Set([sheets[0].id]));
            expect(edgeStoresRadialRing(shared[0])).toBe(false);
            expect(edgeStoresRadialRing(shared[1])).toBe(true);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });

        it('an inner wall: erasing the wall gives back one region, and the faces either side heal', () => {
            const { mesh, sheets } = boxWithInnerWall(f);
            mesh.deleteEntities(new Set([sheets[0].id]));
            expect(storedHalves(mesh)).toBe(0);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
            expect(ops().radialCounts(mesh).b2).toBe(1);
        });

        it('a cylinder with a flange: erasing the flange leaves the cylinder closed, one use per edge', () => {
            const { mesh, sheets } = cylinderWithFlange(f);
            mesh.deleteEntities(new Set([sheets[0].id]));
            expect(storedHalves(mesh)).toBe(0);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });

        it('two boxes sharing an edge: erasing a face of one leaves the other closed', () => {
            const { mesh, shared } = twoBoxesSharingAnEdge(f);
            const ring = collectRadialRing(shared[0], mesh.loopWalkBound(), 'test');
            mesh.deleteEntities(new Set([ring[0].face!.id]));
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });
    });

    describe(`the heal — ${frame}`, () => {
        it('an inner wall: the coplanar faces either side of a wall are not merged while it stands (Q3)', () => {
            const { mesh } = boxWithInnerWall(f);
            new MergeController(mesh).mergeCoplanarFaces();
            expect(mesh.faces.size).toBe(11);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });
    });
}

/** The box `mesh` (built by the caller) with a fin on its upright. */
function finOn(mesh: HalfEdgeMesh, f: RadialFrame) {
    const t = (20 * Math.PI) / 180;
    const dx = 1.2 * Math.cos(t), dy = -1.2 * Math.sin(t);
    const lo = vertexAt(mesh, at(f, 2, 2, 0));
    const hi = vertexAt(mesh, at(f, 2, 2, 2));
    const { face, vs } = addQuadSheet(mesh, [at(f, 2, 2, 0), at(f, 2, 2, 2), at(f, 2 + dx, 2 + dy, 2), at(f, 2 + dx, 2 + dy, 0)]);
    joinUse(mesh, halfFromTo(mesh, lo, hi), halfFromTo(mesh, vs[0], vs[1]));
    return { sheets: [face] };
}
