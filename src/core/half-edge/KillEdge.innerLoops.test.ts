/**
 * killEdge (KEF) keeps every loop of the two faces it merges.
 *
 * `killEdge(edge)` joins the loops on either side of `edge` and deletes
 * `edge.twin.face`. It walked and relabeled only the JOINED cycle, so:
 *
 *  - the dying face's holes were dropped: their half-edges went on naming
 *    the deleted face, and a pane in such a hole was left lying on the
 *    merged face with no hole under it;
 *  - when the edge was on a hole's RING — a pane and its host, the usual
 *    way to get two faces sharing an edge across a hole — the joined cycle
 *    (the pane's outline and the ring, run together) became the
 *    survivor's outline, and the host's outline was dropped. Erasing one
 *    edge of a rectangle drawn on a face (the legacy erase path, which is
 *    every face off the z = 0 sketch plane) deleted the face: F 2 → 1, the
 *    survivor a zero-area out-and-back, the outline naming a dead face.
 *
 * Every rule up to 22 passed both (rule 22 skips a face that is not in
 * the mesh); rule 23 (face liveness, opt-in) reports them.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { KEF } from './EulerOperators';
import { addCuboidShell } from './CuboidBuilder';
import { rebuildFaceRegion } from './FaceRegion';
import { isDetachedWire } from './VertexRing';
import { legacyEraseEdges } from '../controller/EraseController';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { faceHasDoubleSidedEdge } from './MeshKill';

type P = [number, number];
type At = (x: number, y: number) => Vector3;
interface Frame { name: string; at: At; scale: number }

const tilted = (scale: number, o: Vector3): At => {
    const u = new Vector3(0.62, 0.71, 0.33).normalize();
    const n = u.clone().cross(new Vector3(-0.4, 0.2, 0.9)).normalize();
    const v = n.clone().cross(u).normalize();
    return (x, y) => o.clone().addScaledVector(u, x * scale).addScaledVector(v, y * scale);
};

const FRAMES: Frame[] = [
    { name: 'z = 1 plane', at: (x, y) => new Vector3(x, y, 1), scale: 1 },
    { name: 'tilted, off-origin plane', at: tilted(1, new Vector3(13.75, -6.25, 4.5)), scale: 1 },
    { name: 'tilted, off-origin, building scale', at: tilted(40, new Vector3(1375, -625, 450)), scale: 40 },
];

const counts = (mesh: HalfEdgeMesh) => [mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size];
const strict = (mesh: HalfEdgeMesh) => validateMesh(mesh, undefined, {
    checkLoopMembership: true, checkFaceLiveness: true, checkRotationClosure: true,
});
const freeWires = (mesh: HalfEdgeMesh) =>
    [...mesh.halfEdges.values()].filter((h) => !h.face && h.twin && !h.twin.face).length / 2;

describe('killEdge keeps every loop of the faces it merges', () => {
    for (const frame of FRAMES) {
        const { at, scale } = frame;
        const tol = 1e-6 * at(6, 3).distanceTo(at(0, 0));
        const pt = (p: P) => at(p[0], p[1]);
        const vertex = (mesh: HalfEdgeMesh, p: P) => mesh.findVertexAt(pt(p), tol) ?? mesh.addVertex(pt(p));
        const ring = (mesh: HalfEdgeMesh, ps: P[]) => {
            for (let i = 0; i < ps.length; i++) {
                sketchDrawSegment(mesh, vertex(mesh, ps[i]), vertex(mesh, ps[(i + 1) % ps.length]));
            }
        };
        const halfEdge = (mesh: HalfEdgeMesh, a: P, b: P) => {
            const he = mesh.findHalfEdge(mesh.findVertexAt(pt(a), tol)!, mesh.findVertexAt(pt(b), tol)!);
            expect(he, `an edge ${a} → ${b}`).toBeTruthy();
            return he!;
        };
        /** Area of a face's outer loop minus its holes, in fixture units. */
        const area = (mesh: HalfEdgeMesh, f: Face) => {
            const loop = (k?: number) => {
                const ps = mesh.getFaceHalfEdges(f, k).map((h) => h.vertex.position);
                const sum = new Vector3();
                for (let i = 0; i < ps.length; i++) sum.add(new Vector3().crossVectors(ps[i], ps[(i + 1) % ps.length]));
                return sum.length() / 2 / (scale * scale);
            };
            let a = loop();
            for (let k = 0; k < f.innerLoops.length; k++) a -= loop(k);
            return a;
        };
        const expectAreas = (mesh: HalfEdgeMesh, want: number[], label: string) => {
            const got = [...mesh.faces.values()].map((f) => area(mesh, f)).sort((x, y) => x - y);
            expect(got.length, label).toBe(want.length);
            got.forEach((a, i) => expect(a, label).toBeCloseTo(want[i], 9));
        };

        const OUTLINE: P[] = [[0, 0], [4, 0], [4, 3], [0, 3]];
        const PANE: P[] = [[2, 1], [3, 1], [3, 2], [2, 2]];

        describe(frame.name, () => {
            it('erasing one edge of a rectangle drawn on a face leaves the face and three loose edges', () => {
                for (let i = 0; i < 4; i++) for (const side of ['pane', 'host'] as const) {
                    const [a, b] = [PANE[i], PANE[(i + 1) % 4]];
                    const mesh = new HalfEdgeMesh();
                    ring(mesh, OUTLINE);
                    ring(mesh, PANE);
                    expect(counts(mesh)).toEqual([8, 8, 2]);
                    const he = halfEdge(mesh, a, b);
                    // Kill from the pane's half or from the host's.
                    const onPane = he.face!.innerLoops.length === 0;
                    const pick = (side === 'pane') === onPane ? he : he.twin!;

                    expect(mesh.killEdge(pick)).toBe(true);

                    const label = `edge ${a} → ${b}, killed from the ${side}`;
                    expect(counts(mesh), label).toEqual([8, 7, 1]);
                    expect(strict(mesh), label).toEqual([]);
                    expectAreas(mesh, [12], label);
                    // ADR-109 phase 4: `killEdge` leaves the pane's other three
                    // edges with the face on both sides; the caller done
                    // merging (the eraser, the coplanar merge) re-derives the
                    // face from its region, and they become wires, detached.
                    const face = [...mesh.faces.values()][0];
                    expect(faceHasDoubleSidedEdge(mesh, face), label).toBe(true);
                    rebuildFaceRegion(mesh, face);
                    expect(counts(mesh), label).toEqual([8, 7, 1]);
                    expect(strict(mesh), label).toEqual([]);
                    expectAreas(mesh, [12], label);
                    expect(freeWires(mesh), label).toBe(3);
                    expect([...mesh.halfEdges.values()].filter((h) => !h.face && !h.twin?.face).every(isDetachedWire), label).toBe(true);
                }
            });

            it('a pane divided in two: erasing an edge of one half leaves the other half as the hole', () => {
                const mesh = new HalfEdgeMesh();
                ring(mesh, OUTLINE);
                ring(mesh, [[1, 1], [2, 1], [3, 1], [3, 2], [2, 2], [1, 2]]);
                sketchDrawSegment(mesh, vertex(mesh, [2, 1]), vertex(mesh, [2, 2]));
                expect(counts(mesh)).toEqual([10, 11, 3]);
                expectAreas(mesh, [1, 1, 10], 'before');

                expect(mesh.killEdge(halfEdge(mesh, [1, 1], [2, 1]))).toBe(true);

                expect(counts(mesh)).toEqual([10, 10, 2]);
                expect(strict(mesh)).toEqual([]);
                expectAreas(mesh, [1, 11], 'after');
            });

            it('merging two faces keeps the dying face\'s hole', () => {
                for (const paneIn of [0, 1]) for (const killFrom of [0, 1]) {
                    const mesh = new HalfEdgeMesh();
                    ring(mesh, [[0, 0], [3, 0], [6, 0], [6, 3], [3, 3], [0, 3]]);
                    sketchDrawSegment(mesh, vertex(mesh, [3, 0]), vertex(mesh, [3, 3]));
                    const x0 = paneIn ? 4 : 1;
                    ring(mesh, [[x0, 1], [x0 + 1, 1], [x0 + 1, 2], [x0, 2]]);
                    expect(counts(mesh)).toEqual([10, 11, 3]);
                    const he = halfEdge(mesh, [3, 0], [3, 3]);

                    expect(mesh.killEdge(killFrom ? he.twin! : he)).toBe(true);

                    const label = `pane in half ${paneIn}, killed from side ${killFrom}`;
                    expect(counts(mesh), label).toEqual([10, 10, 2]);
                    expect(strict(mesh), label).toEqual([]);
                    expectAreas(mesh, [1, 17], label);
                }
            });

            it('KEF (the Euler operator) on a pane edge passes its postcondition', () => {
                const mesh = new HalfEdgeMesh();
                ring(mesh, OUTLINE);
                ring(mesh, PANE);
                const { survivingFace } = KEF(mesh, halfEdge(mesh, [2, 1], [3, 1]).id);
                expect(mesh.faces.has(survivingFace.id)).toBe(true);
                expect(strict(mesh)).toEqual([]);
            });
        });
    }

    it('erasing one edge of a rectangle drawn on a cuboid top: the top stays, the solid stays closed', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 3, 2) });
        const at = (p: P) => new Vector3(p[0], p[1], 2);
        const v = (p: P) => mesh.findVertexAt(at(p), 1e-6) ?? mesh.addVertex(at(p));
        const pane: P[] = [[2, 1], [3, 1], [3, 2], [2, 2]];
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, v(pane[i]), v(pane[(i + 1) % 4]));
        expect(counts(mesh)).toEqual([12, 16, 7]);

        const result = legacyEraseEdges(mesh, new Set([mesh.findHalfEdge(v([2, 1]), v([3, 1]))!.id]));

        expect(result.facesMerged).toBe(1);
        expect(counts(mesh)).toEqual([12, 15, 6]);
        expect(validateMesh(mesh, '+1', { checkFaceLiveness: true, checkLoopMembership: true })).toEqual([]);
        expect(freeWires(mesh)).toBe(3);
    });
});
