/**
 * A wire drawn at the corner of an open shell goes where it lies.
 *
 * At the corner of a box whose top is deleted, the fan is open (the top's
 * sector is the gap) and its faces are not coplanar. The flat-fan sort
 * (`tryOpenBoundaryFanSort`, an earlier fix) declined and the tangent-plane
 * sort ordered a new wire about a plane it does not lie in: a line from the
 * corner across the opening to the middle of a rim edge landed in a side
 * face's sector, the slit pass made it and the whole open rim slits of that
 * face, and nothing capped the opening (F 5, where corner to corner gives
 * 7). `sortNonCoplanarOpenFan` reads the fan's order off the face labels and
 * puts a wire in a face's sector only when it lies in that face's plane
 * inside the sector; otherwise in the gap.
 *
 * The legacy draw path, which is every face off the z = 0 sketch plane.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { faceOfWire } from './FaceRegion.testutil';
import { addPolygonPrismShell } from './CuboidBuilder';
import { FRAMES, type Frame } from './ConcavePrismFixtures.testutil';
import { inFrame } from './InscribedThroughCut.testutil';
import { legacyEraseEdges } from '../controller/EraseController';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

type P = [number, number];

const counts = (mesh: HalfEdgeMesh) => [mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size];
const strict = (mesh: HalfEdgeMesh, closed = false) => validateMesh(mesh, closed ? '+1' : undefined, {
    expectClosed: closed, checkLoopMembership: true, checkRotationClosure: true,
});
/** Half-edges with one face on both sides (what Path Y labeled as a slit). */
const labeled = (mesh: HalfEdgeMesh) => [...mesh.halfEdges.values()].filter((h) => h.face !== null && h.twin?.face === h.face);

/** The four top corners, each with a midpoint on a top edge it is not on. */
const CORNERS: [P, P][] = [
    [[0, 0], [2, 3]], [[4, 0], [0, 1.5]], [[4, 3], [2, 0]], [[0, 3], [4, 1.5]],
    [[0, 0], [4, 1.5]], [[0, 3], [2, 0]],
];

describe('a wire drawn at the corner of an open shell goes where it lies', () => {
    for (const frame of FRAMES) {
        const at = (x: number, y: number, z: number) => inFrame(frame, x, y, z);
        const tol = 1e-6 * frame.scale;

        /** A 4 × 3 × 2 box with its top deleted. */
        const openBox = () => {
            const mesh = new HalfEdgeMesh();
            addPolygonPrismShell(mesh, [at(0, 0, 0), at(4, 0, 0), at(4, 3, 0), at(0, 3, 0)], 2 * frame.scale);
            const top = topFaces(mesh, frame);
            expect(top).toHaveLength(1);
            mesh.deleteEntities(new Set([top[0].id]));
            return mesh;
        };
        const corner = (mesh: HalfEdgeMesh, p: P) => mesh.findVertexAt(at(p[0], p[1], 2), tol)!;
        /** A vertex in the middle of a top edge, as the Line tool makes one when it snaps there. */
        const midpoint = (mesh: HalfEdgeMesh, p: P): Vertex => {
            // A short cut ACROSS the edge, so the edge is split where it crosses.
            const along = p[0] === 0 || p[0] === 4 ? [0.5, 0] : [0, 0.5];
            return mesh.splitEdgesBySegment(
                at(p[0] - along[0], p[1] - along[1], 2), at(p[0] + along[0], p[1] + along[1], 2))[0];
        };
        const capAreas = (mesh: HalfEdgeMesh) => topFaces(mesh, frame)
            .map((f) => loopArea(mesh, f) / frame.scale ** 2).sort((a, b) => a - b);

        describe(frame.name, () => {
            it('a line from a corner to the middle of a rim edge caps the opening, either way round', () => {
                for (const [c, m] of CORNERS) for (const fromCorner of [true, false]) {
                    const mesh = openBox();
                    const vc = corner(mesh, c);
                    const vm = midpoint(mesh, m);
                    if (fromCorner) sketchDrawSegment(mesh, vc, vm);
                    else sketchDrawSegment(mesh, vm, vc);

                    const label = `${c} ${fromCorner ? '→' : '←'} ${m}`;
                    expect(counts(mesh), label).toEqual([9, 14, 7]);
                    expect(labeled(mesh), label).toHaveLength(0);
                    expect(strict(mesh, true), label).toEqual([]);
                    const areas = capAreas(mesh);
                    expect(areas, label).toHaveLength(2);
                    expect(areas[0] + areas[1], label).toBeCloseTo(12, 9);
                }
            });

            it('erasing that line merges the two caps into one top', () => {
                const mesh = openBox();
                const vc = corner(mesh, [0, 0]);
                const vm = midpoint(mesh, [2, 3]);
                sketchDrawSegment(mesh, vc, vm);
                legacyEraseEdges(mesh, new Set([mesh.findHalfEdge(vc, vm)!.id]));
                // The midpoint heals away with the line.
                expect(counts(mesh)).toEqual([8, 12, 6]);
                expect(strict(mesh, true)).toEqual([]);
                expect(capAreas(mesh)).toHaveLength(1);
                expect(capAreas(mesh)[0]).toBeCloseTo(12, 9);
            });

            it('two lines from one corner across the opening cap it with three faces', () => {
                const mesh = openBox();
                const vc = corner(mesh, [0, 0]);
                const m1 = midpoint(mesh, [2, 3]);
                const m2 = midpoint(mesh, [4, 1.5]);
                sketchDrawSegment(mesh, vc, m1);
                sketchDrawSegment(mesh, vc, m2);
                expect(counts(mesh)).toEqual([10, 16, 8]);
                expect(labeled(mesh)).toHaveLength(0);
                expect(strict(mesh, true)).toEqual([]);
                const areas = capAreas(mesh);
                expect(areas).toHaveLength(3);
                expect(areas[0] + areas[1] + areas[2]).toBeCloseTo(12, 9);
            });

            it('a line from a corner to a point inside the opening stays a free wire', () => {
                const mesh = openBox();
                const tip = mesh.addVertex(at(1.5, 1, 2));
                sketchDrawSegment(mesh, corner(mesh, [0, 0]), tip);
                expect(counts(mesh)).toEqual([9, 13, 5]);
                expect(labeled(mesh)).toHaveLength(0);
                expect(strict(mesh)).toEqual([]);
                const wire = mesh.findHalfEdge(corner(mesh, [0, 0]), tip)!;
                expect(wire.face).toBeNull();
                expect(wire.twin!.face).toBeNull();
            });

            it('a line from a corner into a side face lies in that face', () => {
                const mesh = openBox();
                const tip = mesh.addVertex(at(1.5, 0, 1));
                sketchDrawSegment(mesh, corner(mesh, [0, 0]), tip);
                expect(counts(mesh)).toEqual([9, 13, 5]);
                expect(strict(mesh)).toEqual([]);
                const wire = mesh.findHalfEdge(corner(mesh, [0, 0]), tip)!;
                // ADR-109 phase 4: a wire lying in the face (read off the rings).
                const host = faceOfWire(mesh, wire);
                expect(host).not.toBeNull();
                // The face it is in is the side face it lies in (y = 0).
                const side = mesh.getFaceVertices(host!, 'outer').map((v) => v.position);
                const y = (p: Vector3) => p.clone().applyMatrix4(frame.matrix.clone().invert()).y / frame.scale;
                for (const p of side) expect(y(p)).toBeCloseTo(0, 9);
            });

            it('control: corner to corner caps the opening with two triangles', () => {
                const mesh = openBox();
                sketchDrawSegment(mesh, corner(mesh, [0, 0]), corner(mesh, [4, 3]));
                expect(counts(mesh)).toEqual([8, 13, 7]);
                expect(strict(mesh, true)).toEqual([]);
                const areas = capAreas(mesh);
                expect(areas[0]).toBeCloseTo(6, 9);
                expect(areas[1]).toBeCloseTo(6, 9);
            });
        });
    }
});

/** The faces whose every vertex is on the box's top (local z = 2). */
function topFaces(mesh: HalfEdgeMesh, frame: Frame): Face[] {
    const inv = frame.matrix.clone().invert();
    const z = (p: Vector3) => p.clone().applyMatrix4(inv).z / frame.scale;
    return [...mesh.faces.values()].filter((f) =>
        mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(z(v.position) - 2) < 1e-9));
}

/** Area a face's outer loop encloses. */
function loopArea(mesh: HalfEdgeMesh, f: Face): number {
    const ps = mesh.getFaceVertices(f, 'outer').map((v) => v.position);
    const sum = new Vector3();
    for (let i = 0; i < ps.length; i++) sum.add(new Vector3().crossVectors(ps[i], ps[(i + 1) % ps.length]));
    return sum.length() / 2;
}
