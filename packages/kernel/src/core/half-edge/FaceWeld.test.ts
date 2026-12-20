/**
 * ADR-108 D8, Layer 4 — faces brought together on commit are welded
 * (`FaceWeld.ts`): a corner onto a corner, a corner onto an edge, an edge
 * onto an edge. Closed solids' corners and edges, and an edge that already
 * has two faces, are left apart.
 *
 * Every case runs the commit imprint (`CommitImprint.imprintCommitted`,
 * which runs the joins first) as one `SnapshotCommand` with the W13 gate
 * armed, in three frames (axis-aligned; skew and off-origin; building
 * scale, tilted and off-origin), and checks validator rules 20, 22 and 23
 * (29 and 31 run by default), undo and redo byte for byte, and a save /
 * load round trip.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadCommitImprint, type CommitImprintImpl, type CommitImprintReport, type CommitImprintSubject } from './CommitImprintCore';
import { addCuboidShell } from './CuboidBuilder';
import { arcFromThreePoints } from '../math/ArcMath';
import { FRAMES, handFace, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
    type MeshPostconditionRefusal,
} from '../commands/MeshPostconditionGate';
import type { EdgeCurve } from './EdgeCurve';
import { facesAroundEdge } from './RadialRingCore';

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
const counts = (m: HalfEdgeMesh) => ({ V: m.vertices.size, E: m.halfEdges.size / 2, F: m.faces.size });

function toLocal(f: Frame, p: Vector3): Vector3 {
    const q = p.clone().sub(f.map(new Vector3()));
    return new Vector3(q.dot(f.dir(v3(1, 0, 0))), q.dot(f.dir(v3(0, 1, 0))), q.dot(f.dir(v3(0, 0, 1)))).divideScalar(f.k);
}

const sheet = (mesh: HalfEdgeMesh, f: Frame, pts: Vector3[], curves?: (EdgeCurve | undefined)[]): Face =>
    handFace(mesh, pts.map((p) => f.map(p)), () => ({ kind: 'planar' }), curves ? { curves: curves as EdgeCurve[] } : {});

/** The vertices at a local point. */
function at(mesh: HalfEdgeMesh, f: Frame, p: Vector3): Vertex[] {
    return [...mesh.vertices.values()].filter((v) => toLocal(f, v.position).distanceTo(p) < 1e-9);
}

/** The faces on either side of the edge between two local points (empty when there is no edge). */
function facesOnEdge(mesh: HalfEdgeMesh, f: Frame, p: Vector3, q: Vector3): number[] {
    const [a] = at(mesh, f, p), [b] = at(mesh, f, q);
    if (!a || !b) return [];
    const out: number[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (h.vertex === b && h.twin!.vertex === a) out.push((h.face ? 1 : 0) + (h.twin!.face ? 1 : 0));
    }
    return out;
}

/** The vertices the subject sheet(s) own. */
const idsOf = (mesh: HalfEdgeMesh, ...faces: Face[]): CommitImprintSubject => ({
    faceIds: faces.map((x) => x.id),
    vertexIds: faces.flatMap((x) => mesh.getFaceVertices(mesh.faces.get(x.id)!).map((v) => v.id)),
});

/**
 * The commit imprint of `subject` as one command, gate armed; then the
 * validator, undo / redo byte for byte, and save / load.
 */
function commit(mesh: HalfEdgeMesh, subject: CommitImprintSubject, sign?: '+1'): CommitImprintReport {
    mesh.fromJSON(mesh.toJSON());
    const cm = new MeshHistory();
    const before = bytes(mesh);
    let report: CommitImprintReport | null = null;
    expect(cm.execute(new SnapshotCommand(mesh, () => { report = impl.imprintCommitted(mesh, subject); }, 'Move'))).toBe(true);
    expect(refusals).toEqual([]);
    expect(validateMesh(mesh, sign, OPTS)).toEqual([]);
    const after = bytes(mesh);
    cm.undo();
    expect(bytes(mesh)).toBe(before);
    cm.redo();
    expect(bytes(mesh)).toBe(after);
    const copy = new HalfEdgeMesh();
    copy.fromJSON(JSON.parse(after));
    expect(bytes(copy)).toBe(after);
    expect(validateMesh(copy, sign, OPTS)).toEqual([]);
    return report!;
}

/** An axis-aligned box in frame `f`; with `open`, its top face deleted. */
function box(mesh: HalfEdgeMesh, f: Frame, min: Vector3, max: Vector3, open = false): void {
    const before = new Set(mesh.vertices.keys());
    const faces = addCuboidShell(mesh, { min, max });
    for (const v of mesh.vertices.values()) if (!before.has(v.id)) v.position.copy(f.map(v.position));
    if (open) {
        const top = faces.find((x) => mesh.getFaceVertices(x).every((v) => Math.abs(toLocal(f, v.position).z - max.z) < 1e-9))!;
        mesh.deleteEntities(new Set([top.id]));
    }
}

/** Whether every edge has a face on both halves. */
const closed = (m: HalfEdgeMesh): boolean => [...m.halfEdges.values()].every((h) => !!h.face);

describe.each(FRAMES)('faces brought together are welded on commit — $name', (f) => {
    it('a sheet\'s corner onto another sheet\'s corner: one vertex, two fans (a pinch)', () => {
        const mesh = new HalfEdgeMesh();
        sheet(mesh, f, [v3(-2, -2, 0), v3(0, -2, 0), v3(0, 0, 0), v3(-2, 0, 0)]);
        const s = sheet(mesh, f, [v3(0, 0, 0), v3(2, 0, 1), v3(2, 2, 1), v3(0, 2, 0)]);
        const r = commit(mesh, idsOf(mesh, s));
        expect(r.joins).toBe(1);
        expect(counts(mesh)).toEqual({ V: 7, E: 8, F: 2 });
        const [o] = at(mesh, f, v3(0, 0, 0));
        expect(at(mesh, f, v3(0, 0, 0))).toHaveLength(1);
        expect([...mesh.halfEdges.values()].filter((h) => h.vertex === o)).toHaveLength(4);
        for (const face of mesh.faces.values()) expect(mesh.getFaceVertices(face)).toHaveLength(4);
    }, T);

    it('two sheets edge to edge in one plane: they share the edge, a face on each half', () => {
        const mesh = new HalfEdgeMesh();
        sheet(mesh, f, [v3(-2, 0, 0), v3(0, 0, 0), v3(0, 2, 0), v3(-2, 2, 0)]);
        const s = sheet(mesh, f, [v3(0, 0, 0), v3(3, 0, 0), v3(3, 2, 0), v3(0, 2, 0)]);
        commit(mesh, idsOf(mesh, s));
        expect(counts(mesh)).toEqual({ V: 6, E: 7, F: 2 });
        expect(facesOnEdge(mesh, f, v3(0, 0, 0), v3(0, 2, 0))).toEqual([2]);
    }, T);

    it('a sheet stood on another\'s edge (a fold): they share the edge', () => {
        const mesh = new HalfEdgeMesh();
        sheet(mesh, f, [v3(-2, 0, 0), v3(0, 0, 0), v3(0, 2, 0), v3(-2, 2, 0)]);
        const s = sheet(mesh, f, [v3(0, 0, 0), v3(0, 0, 3), v3(0, 2, 3), v3(0, 2, 0)].reverse());
        commit(mesh, idsOf(mesh, s));
        expect(counts(mesh)).toEqual({ V: 6, E: 7, F: 2 });
        expect(facesOnEdge(mesh, f, v3(0, 0, 0), v3(0, 2, 0))).toEqual([2]);
    }, T);

    it('a sheet whose edge lies along part of another\'s edge: that edge is split at its ends, and the overlap shared', () => {
        const mesh = new HalfEdgeMesh();
        sheet(mesh, f, [v3(-2, -1, 0), v3(0, -1, 0), v3(0, 3, 0), v3(-2, 3, 0)]);
        const s = sheet(mesh, f, [v3(0, 0, 0), v3(2, 0, 0), v3(2, 2, 0), v3(0, 2, 0)]);
        commit(mesh, idsOf(mesh, s));
        // The long sheet: 4 corners + 2 splits; the short one shares 2.
        expect(counts(mesh)).toEqual({ V: 8, E: 9, F: 2 });
        expect(facesOnEdge(mesh, f, v3(0, 0, 0), v3(0, 2, 0))).toEqual([2]);
        expect(facesOnEdge(mesh, f, v3(0, -1, 0), v3(0, 0, 0))).toEqual([1]);
    }, T);

    it('a sheet\'s corner onto the middle of another\'s edge: the edge is split there, and the corner welded to it', () => {
        const mesh = new HalfEdgeMesh();
        sheet(mesh, f, [v3(-2, -2, 0), v3(0, -2, 0), v3(0, 2, 0), v3(-2, 2, 0)]);
        const s = sheet(mesh, f, [v3(0, 0.5, 0), v3(2, -1, 0), v3(3, 1, 0), v3(1, 2, 0)]);
        commit(mesh, idsOf(mesh, s));
        expect(counts(mesh)).toEqual({ V: 8, E: 9, F: 2 });
        expect(at(mesh, f, v3(0, 0.5, 0))).toHaveLength(1);
    }, T);

    it('a sheet moved so its edge passes through another\'s corner: its edge is split there, and the two meet', () => {
        const mesh = new HalfEdgeMesh();
        const keep = sheet(mesh, f, [v3(0, 0, 0), v3(-2, -1, 0), v3(-2, 1, 0)].reverse());
        const s = sheet(mesh, f, [v3(0, -2, 0), v3(2, -2, 0), v3(2, 2, 0), v3(0, 2, 0)]);
        commit(mesh, idsOf(mesh, s));
        expect(counts(mesh)).toEqual({ V: 7, E: 8, F: 2 });
        expect(at(mesh, f, v3(0, 0, 0))).toHaveLength(1);
        void keep;
    }, T);

    it.each([false, true])('a lid onto an open box (lid turned over first: %s): the box is closed', (turned) => {
        const mesh = new HalfEdgeMesh();
        box(mesh, f, v3(0, 0, 0), v3(2, 3, 1.5), true);
        const ring = [v3(0, 0, 1.5), v3(2, 0, 1.5), v3(2, 3, 1.5), v3(0, 3, 1.5)];
        const lid = sheet(mesh, f, turned ? ring.slice().reverse() : ring);
        const r = commit(mesh, idsOf(mesh, lid), '+1');
        expect(counts(mesh)).toEqual({ V: 8, E: 12, F: 6 });
        expect(closed(mesh)).toBe(true);
        expect(r.joins).toBe(4);
    }, T);

    it('two half-discs diameter to diameter: one disc with a seam', () => {
        const mesh = new HalfEdgeMesh();
        const arc = (a: Vector3, m: Vector3, b: Vector3) => arcFromThreePoints(f.map(a), f.map(m), f.map(b));
        sheet(mesh, f, [v3(-1, 0, 0), v3(1, 0, 0)], [undefined, arc(v3(1, 0, 0), v3(0, 1, 0), v3(-1, 0, 0))]);
        const s = sheet(mesh, f, [v3(1, 0, 0), v3(-1, 0, 0)], [undefined, arc(v3(-1, 0, 0), v3(0, -1, 0), v3(1, 0, 0))]);
        commit(mesh, idsOf(mesh, s));
        expect(counts(mesh)).toEqual({ V: 2, E: 3, F: 2 });
        expect(facesOnEdge(mesh, f, v3(-1, 0, 0), v3(1, 0, 0)).sort()).toEqual([1, 1, 2]);
    }, T);

    it('two sheets meeting along an arc: one arc edge', () => {
        const mesh = new HalfEdgeMesh();
        const arc = (a: Vector3, m: Vector3, b: Vector3) => arcFromThreePoints(f.map(a), f.map(m), f.map(b));
        const r2 = Math.SQRT1_2;
        // A half-disc; and a sheet beyond its arc, bounded by the same arc.
        sheet(mesh, f, [v3(-1, 0, 0), v3(1, 0, 0)], [undefined, arc(v3(1, 0, 0), v3(r2, r2, 0), v3(-1, 0, 0))]);
        const s = sheet(mesh, f, [v3(-1, 0, 0), v3(-2, 0, 0), v3(-2, 2, 0), v3(2, 2, 0), v3(2, 0, 0), v3(1, 0, 0)],
            [undefined, undefined, undefined, undefined, undefined, arc(v3(1, 0, 0), v3(r2, r2, 0), v3(-1, 0, 0))]);
        commit(mesh, idsOf(mesh, s));
        expect(counts(mesh)).toEqual({ V: 6, E: 7, F: 2 });
        expect(facesOnEdge(mesh, f, v3(1, 0, 0), v3(-1, 0, 0)).sort()).toEqual([1, 2]);
    }, T);

    it('not welded: two closed boxes corner to corner (ADR-110 ruling 5), a sheet on a box\'s corner, two corners of one sheet; a sheet on a box\'s edge is joined by the ADR-110 phase 4 landing instead', () => {
        const m1 = new HalfEdgeMesh();
        box(m1, f, v3(-2, -2, -2), v3(0, 0, 0));
        box(m1, f, v3(0, 0, 0), v3(2, 2, 2));
        const moved = [...m1.vertices.values()].filter((v) => toLocal(f, v.position).x >= -1e-9 && toLocal(f, v.position).y >= -1e-9 && toLocal(f, v.position).z >= -1e-9);
        // The second box: every vertex at x, y, z ≥ 0 but the first box's corner.
        const firstCorner = at(m1, f, v3(0, 0, 0));
        expect(firstCorner).toHaveLength(2);
        commit(m1, { vertexIds: moved.filter((v) => v !== firstCorner[0]).map((v) => v.id) });
        expect(counts(m1)).toEqual({ V: 16, E: 24, F: 12 });

        const m2 = new HalfEdgeMesh();
        box(m2, f, v3(-2, -2, -2), v3(0, 0, 0));
        const s2 = sheet(m2, f, [v3(0, 0, 0), v3(2, 0, 0), v3(2, 2, 0), v3(0, 2, 0)]);
        commit(m2, idsOf(m2, s2));
        expect(counts(m2)).toEqual({ V: 12, E: 16, F: 7 });

        const m3 = new HalfEdgeMesh();
        box(m3, f, v3(-2, -2, -2), v3(0, 0, 0));
        // Standing on the box's top edge x = 0, y ∈ [−2, 0]: a third face on
        // that edge. The weld leaves it (the edge has no free side); the
        // commit imprint's ADR-110 phase 4 landing (`landSheetEdges`) then
        // joins the sheet's edge to it as a new use.
        const s3 = sheet(m3, f, [v3(0, -2, 0), v3(0, 0, 0), v3(0, 0, 2), v3(0, -2, 2)]);
        commit(m3, idsOf(m3, s3));
        expect(counts(m3)).toMatchObject({ V: 10, F: 7 });
        const [e0] = at(m3, f, v3(0, -2, 0)), [e1] = at(m3, f, v3(0, 0, 0));
        const along = [...m3.halfEdges.values()].find((h) => h.vertex === e1 && h.twin!.vertex === e0)!;
        expect(facesAroundEdge(along)).toHaveLength(3);

        const m4 = new HalfEdgeMesh();
        // A C-shaped sheet; its mouth's upper corner brought onto the lower.
        const s4 = sheet(m4, f, [v3(0, 0, 0), v3(3, 0, 0), v3(3, 3, 0), v3(0, 3, 0), v3(0, 2, 0), v3(2, 2, 0), v3(2, 1, 0), v3(0, 1, 0)]);
        const [p0] = at(m4, f, v3(0, 2, 0));
        p0.position.copy(f.map(v3(0, 1, 0)));
        const before4 = counts(m4);
        commit(m4, { vertexIds: [p0.id], faceIds: [s4.id] });
        expect(counts(m4)).toEqual(before4);
    }, T);

    it('not welded: a sheet lying on another along a shared edge (an overlap, ADR-108 D3, not a fold)', () => {
        const mesh = new HalfEdgeMesh();
        sheet(mesh, f, [v3(0, 0, 0), v3(2, 0, 0), v3(2, 2, 0), v3(0, 2, 0)]);
        // On the first sheet's left half, sharing its edge x = 0 and both its corners there.
        const s = sheet(mesh, f, [v3(0, 0, 0), v3(1, 0, 0), v3(1, 2, 0), v3(0, 2, 0)]);
        commit(mesh, idsOf(mesh, s));
        expect(at(mesh, f, v3(0, 0, 0)).length).toBeGreaterThanOrEqual(2);
        expect(at(mesh, f, v3(0, 2, 0)).length).toBeGreaterThanOrEqual(2);
    }, T);

    it('not welded: a two-face sheet whose edge runs the same way as the one it meets (it is not turned over)', () => {
        const mesh = new HalfEdgeMesh();
        sheet(mesh, f, [v3(-2, 0, 0), v3(0, 0, 0), v3(0, 2, 0), v3(-2, 2, 0)]);
        // Wound so its edge on x = 0 runs (0, 0) → (0, 2), as the first sheet's does.
        const a = sheet(mesh, f, [v3(0, 0, 0), v3(0, 2, 0), v3(2, 2, 0), v3(4, 2, 0), v3(4, 0, 0), v3(2, 0, 0)]);
        const [c0] = at(mesh, f, v3(2, 0, 0)).filter((v) => mesh.getFaceVertices(a).includes(v));
        const [c1] = at(mesh, f, v3(2, 2, 0)).filter((v) => mesh.getFaceVertices(a).includes(v));
        mesh.makeFaceEdge(c0, c1);
        const two = [...mesh.faces.values()].filter((x) => mesh.getFaceVertices(x).some((v) => toLocal(f, v.position).x > 1e-9));
        expect(two).toHaveLength(2);
        const before = counts(mesh);
        commit(mesh, idsOf(mesh, ...two));
        expect(counts(mesh)).toEqual(before);
    }, T);
});
