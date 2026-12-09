/**
 * ADR-108 D8 (ruling 1(b)), Layer 4 — joining on commit: a wire an
 * operation brought across another wire is split at the crossing and the
 * two meet at one vertex; a wire brought into a flat face's plane across
 * its edge lies in the face (or divides it); a vertex brought onto another
 * is welded to it when one of the two carries only wires.
 *
 * Every case runs the commit imprint (`CommitImprint.imprintCommitted`,
 * which runs the join first) as one `SnapshotCommand` with the W13 gate
 * armed, in three frames (axis-aligned; skew and off-origin; building
 * scale, tilted and off-origin), and checks validator rules 20, 22 and 23,
 * undo and redo byte for byte, and a save / load round trip.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadCommitImprint, type CommitImprintImpl, type CommitImprintReport, type CommitImprintSubject } from './CommitImprintCore';
import { addCuboidShell } from './CuboidBuilder';
import { faceRegionWires } from './FaceRegion';
import { FRAMES, handFace, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
// (Loads the arrangement: a loop a weld closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
    type MeshPostconditionRefusal,
} from '../commands/MeshPostconditionGate';

const T = 60_000;
let impl: CommitImprintImpl;
beforeAll(async () => { impl = (await loadCommitImprint()).COMMIT_IMPRINT_IMPL; }, T);

let refusals: MeshPostconditionRefusal[] = [];
beforeEach(() => {
    refusals = [];
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler((r) => { refusals.push(r); });
});
afterEach(() => {
    setMeshPostconditionRefusalHandler(null);
    _resetMeshPostconditionGate();
});

const OPTS = { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true } as const;
const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);
const bytes = (m: HalfEdgeMesh): string => JSON.stringify(m.toJSON());

function toLocal(f: Frame, p: Vector3): Vector3 {
    const q = p.clone().sub(f.map(new Vector3()));
    return new Vector3(q.dot(f.dir(v3(1, 0, 0))), q.dot(f.dir(v3(0, 1, 0))), q.dot(f.dir(v3(0, 0, 1)))).divideScalar(f.k);
}

const counts = (m: HalfEdgeMesh) => ({ V: m.vertices.size, E: m.halfEdges.size / 2, F: m.faces.size });

/** A straight wire between two new vertices (local points in frame `f`). */
function wire(mesh: HalfEdgeMesh, f: Frame, a: Vector3, b: Vector3): HalfEdge {
    return mesh.makeFaceEdge(mesh.addVertex(f.map(a)), mesh.addVertex(f.map(b)));
}

const sheet = (mesh: HalfEdgeMesh, f: Frame, pts: Vector3[]): Face =>
    handFace(mesh, pts.map((p) => f.map(p)), () => ({ kind: 'planar' }));

/** The vertices at a local point. */
function at(mesh: HalfEdgeMesh, f: Frame, p: Vector3): Vertex[] {
    return [...mesh.vertices.values()].filter((v) => toLocal(f, v.position).distanceTo(p) < 1e-9);
}

const degree = (mesh: HalfEdgeMesh, v: Vertex): number => [...mesh.halfEdges.values()].filter((h) => h.vertex === v).length;

/**
 * The commit imprint of `subject` as one command, gate armed; then the
 * validator, undo / redo byte for byte, and save / load.
 */
function commit(mesh: HalfEdgeMesh, subject: CommitImprintSubject): CommitImprintReport {
    // Re-read the mesh from its own saved form (as a document load would):
    // the hand placement above left the spatial index as built.
    mesh.fromJSON(mesh.toJSON());
    const cm = new MeshHistory();
    const before = bytes(mesh);
    let report: CommitImprintReport | null = null;
    expect(cm.execute(new SnapshotCommand(mesh, () => { report = impl.imprintCommitted(mesh, subject); }, 'Move'))).toBe(true);
    expect(refusals).toEqual([]);
    expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    const after = bytes(mesh);
    cm.undo();
    expect(bytes(mesh)).toBe(before);
    cm.redo();
    expect(bytes(mesh)).toBe(after);
    const copy = new HalfEdgeMesh();
    copy.fromJSON(JSON.parse(after));
    expect(bytes(copy)).toBe(after);
    expect(validateMesh(copy, undefined, OPTS)).toEqual([]);
    return report!;
}

const ends = (h: HalfEdge): string[] => [h.vertex.id, h.twin!.vertex.id];

describe.each(FRAMES)('joining on commit — $name', (f) => {
    it('a wire moved across another wire: both are split where they cross, and meet at one vertex there', () => {
        const mesh = new HalfEdgeMesh();
        wire(mesh, f, v3(-1, 0, 0), v3(1, 0, 0));
        const moved = wire(mesh, f, v3(0.3, -1, 0), v3(0.3, 2, 0));
        const r = commit(mesh, { vertexIds: ends(moved) });
        expect(r.joins).toBe(1);
        expect(counts(mesh)).toEqual({ V: 5, E: 4, F: 0 });
        const [x] = at(mesh, f, v3(0.3, 0, 0));
        expect(x).toBeDefined();
        expect(degree(mesh, x)).toBe(4);
    }, T);

    it('a Bézier wire moved so its ends land on two corners of a sheet, arching out of its plane: welded to both as a wire (ADR-108 K7)', () => {
        const mesh = new HalfEdgeMesh();
        const face = sheet(mesh, f, [v3(0, 0, 0), v3(4, 0, 0), v3(4, 4, 0), v3(0, 4, 0)]);
        const a = mesh.addVertex(f.map(v3(0, 0, 0))), b = mesh.addVertex(f.map(v3(4, 4, 0)));
        const moved = mesh.makeBezierEdge(a, b, {
            type: 'bezier-cubic',
            controls: [v3(0, 0, 0), v3(1, 1, 3), v3(3, 3, 3), v3(4, 4, 0)].map((p) => f.map(p)) as [Vector3, Vector3, Vector3, Vector3],
        });
        const r = commit(mesh, { vertexIds: ends(moved) });
        expect(r.joins).toBe(2);
        expect(counts(mesh)).toEqual({ V: 4, E: 5, F: 1 });
        expect(mesh.faces.has(face.id)).toBe(true);
        expect(mesh.getFaceHalfEdges(mesh.faces.get(face.id)!)).toHaveLength(4);
        const [c0] = at(mesh, f, v3(0, 0, 0)), [c2] = at(mesh, f, v3(4, 4, 0));
        const arch = mesh.findHalfEdge(c0, c2)!;
        expect(arch.curve.type).toBe('bezier-cubic');
        expect(arch.face).toBeNull();
        expect(arch.twin!.face).toBeNull();
    }, T);

    it('a Bézier wire moved onto two corners of a sheet, in its plane and crossing its edges: split there, the stretch inside divides it (ADR-108 K7)', () => {
        const mesh = new HalfEdgeMesh();
        sheet(mesh, f, [v3(0, 0, 0), v3(4, 0, 0), v3(4, 4, 0), v3(0, 4, 0)]);
        // y(t) < 0 just after (0, 0) and > 4 just before (4, 4).
        const ctrl = [v3(0, 0, 0), v3(2, -3, 0), v3(2, 7, 0), v3(4, 4, 0)];
        const a = mesh.addVertex(f.map(ctrl[0])), b = mesh.addVertex(f.map(ctrl[3]));
        const moved = mesh.makeBezierEdge(a, b, {
            type: 'bezier-cubic', controls: ctrl.map((p) => f.map(p)) as [Vector3, Vector3, Vector3, Vector3],
        });
        const r = commit(mesh, { vertexIds: ends(moved) });
        expect(r.joins).toBeGreaterThanOrEqual(2);
        // The sheet in two, and the two lobes the curve closes outside its
        // edges, as drawing the curve there makes them (ADR-080 W23: filled
        // from the arrangement once both welds are made).
        expect(counts(mesh)).toEqual({ V: 6, E: 9, F: 4 });
        // The crossings with y = 0 and y = 4, from the curve's Bernstein form.
        const y = (t: number) => -9 * t * (1 - t) ** 2 + 21 * t * t * (1 - t) + 4 * t ** 3;
        const x = (t: number) => 6 * t * (1 - t) ** 2 + 6 * t * t * (1 - t) + 4 * t ** 3;
        const root = (g: (t: number) => number, lo: number, hi: number) => {
            for (let k = 0; k < 200; k++) { const m = 0.5 * (lo + hi); if (g(lo) * g(m) <= 0) hi = m; else lo = m; }
            return 0.5 * (lo + hi);
        };
        const t0 = root(y, 0.01, 0.6), t1 = root((t) => y(t) - 4, 0.4, 0.99);
        expect(at(mesh, f, v3(x(t0), 0, 0))).toHaveLength(1);
        expect(at(mesh, f, v3(x(t1), 4, 0))).toHaveLength(1);
    }, T);

    it('a wire moved so it ends on the middle of another: that one is split there, and the two meet', () => {
        const mesh = new HalfEdgeMesh();
        wire(mesh, f, v3(-1, 0, 0), v3(1, 0, 0));
        const moved = wire(mesh, f, v3(0.25, 0, 0), v3(0.25, 1, 0));
        commit(mesh, { vertexIds: ends(moved) });
        expect(counts(mesh)).toEqual({ V: 4, E: 3, F: 0 });
        expect(degree(mesh, at(mesh, f, v3(0.25, 0, 0))[0])).toBe(3);
    }, T);

    it('a wire moved so its end lands on another\'s end: the two vertices are one', () => {
        const mesh = new HalfEdgeMesh();
        wire(mesh, f, v3(-1, 0, 0), v3(1, 0, 0));
        const moved = wire(mesh, f, v3(1, 0, 0), v3(1.5, 1, 0));
        commit(mesh, { vertexIds: ends(moved) });
        expect(counts(mesh)).toEqual({ V: 3, E: 2, F: 0 });
        expect(at(mesh, f, v3(1, 0, 0))).toHaveLength(1);
    }, T);

    it('a wire moved to close a triangle of wires: the triangle is a face, as drawing it would make', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(f.map(v3(0, 0, 0))), b = mesh.addVertex(f.map(v3(2, 0, 0))), c = mesh.addVertex(f.map(v3(0, 2, 0)));
        mesh.makeFaceEdge(a, b);
        mesh.makeFaceEdge(a, c);
        const moved = wire(mesh, f, v3(2, 0, 0), v3(0, 2, 0));
        commit(mesh, { vertexIds: ends(moved) });
        expect(counts(mesh)).toEqual({ V: 3, E: 3, F: 1 });
    }, T);

    it('a wire moved into a sheet\'s plane across its edge: the edge is split there, and the wire lies in the sheet', () => {
        const mesh = new HalfEdgeMesh();
        const s = sheet(mesh, f, [v3(-2, -2, 0), v3(2, -2, 0), v3(2, 2, 0), v3(-2, 2, 0)]);
        const moved = wire(mesh, f, v3(-3, 0.5, 0), v3(0.5, 0.5, 0));
        commit(mesh, { vertexIds: ends(moved) });
        // The sheet's edge and the wire are each split at (−2, 0.5), welded there.
        expect(counts(mesh)).toEqual({ V: 7, E: 7, F: 1 });
        // (The command re-read the mesh: the face by its id.)
        const wires = faceRegionWires(mesh, mesh.faces.get(s.id)!);
        expect(wires.size).toBe(2); // the inner piece, both halves
        expect(mesh.faces.get(s.id)!.innerLoops).toHaveLength(0);
        const inner = [...wires][0];
        for (const v of [inner.vertex, inner.twin!.vertex]) {
            const q = toLocal(f, v.position);
            expect(Math.abs(q.y - 0.5)).toBeLessThan(1e-9);
            expect([-2, 0.5].some((x) => Math.abs(q.x - x) < 1e-9)).toBe(true);
        }
    }, T);

    it('a wire moved into a sheet\'s plane right across it: the sheet is divided', () => {
        const mesh = new HalfEdgeMesh();
        sheet(mesh, f, [v3(-2, -2, 0), v3(2, -2, 0), v3(2, 2, 0), v3(-2, 2, 0)]);
        const moved = wire(mesh, f, v3(-3, 0.5, 0), v3(3, 0.5, 0));
        commit(mesh, { vertexIds: ends(moved) });
        expect(counts(mesh).F).toBe(2);
    }, T);

    it('a sheet moved so its corner lands on a wire\'s end: the wire hangs off the corner', () => {
        const mesh = new HalfEdgeMesh();
        const w = wire(mesh, f, v3(2, 2, 0), v3(3, 3, 1));
        const s = sheet(mesh, f, [v3(-2, -2, 0), v3(2, -2, 0), v3(2, 2, 0), v3(-2, 2, 0)]);
        commit(mesh, { faceIds: [s.id], vertexIds: mesh.getFaceVertices(s).map((v) => v.id) });
        void w;
        expect(counts(mesh)).toEqual({ V: 5, E: 5, F: 1 });
        expect(degree(mesh, at(mesh, f, v3(2, 2, 0))[0])).toBe(3);
    }, T);

    it('two sheets\' corners on each other are welded (a pinch, FaceWeld.ts); a wire across a box\'s edge out of its faces\' planes is not joined', () => {
        const mesh = new HalfEdgeMesh();
        sheet(mesh, f, [v3(-2, -2, 0), v3(0, -2, 0), v3(0, 0, 0), v3(-2, 0, 0)]);
        const s2 = sheet(mesh, f, [v3(0, 0, 0), v3(2, 0, 0), v3(2, 2, 0), v3(0, 2, 0)]);
        const before0 = counts(mesh);
        commit(mesh, { faceIds: [s2.id], vertexIds: mesh.getFaceVertices(s2).map((v) => v.id) });
        expect(counts(mesh)).toEqual({ ...before0, V: before0.V - 1 });
        expect(at(mesh, f, v3(0, 0, 0))).toHaveLength(1);

        const m2 = new HalfEdgeMesh();
        const before = new Set(m2.vertices.keys());
        addCuboidShell(m2, { min: v3(-1, -1, -1), max: v3(1, 1, 1) });
        for (const v of m2.vertices.values()) if (!before.has(v.id)) v.position.copy(f.map(v.position));
        // Through the box's edge x = 1, y = 1, slanting out of both faces there.
        const moved = wire(m2, f, v3(0.5, 1.5, -0.5), v3(1.5, 0.5, 0.5));
        const boxEdges = (): number => [...m2.halfEdges.values()].filter((h) => h.face).length;
        commit(m2, { vertexIds: ends(moved) });
        // The box is as it was: no edge of it split, no vertex of it welded
        // to the wire (the wire may be split where it touches the box, K2).
        expect(m2.faces.size).toBe(6);
        expect(boxEdges()).toBe(24);
        for (const v of at(m2, f, v3(1, 1, 0))) expect(degree(m2, v)).toBe(2);
    }, T);
});
