/**
 * Two sheets that cross are joined along the line they share (decision
 * 2026-10-20, "Join them"; ADR-110). The commit imprint
 * (`CommitImprint.imprintCommitted`, step 2) cuts each face along its own
 * copy of the crossing; the copies are then made one:
 *
 * each sheet divided by the other (an X) has one edge there, with four
 * faces round it, paired again by `RadialEdgeOps.addEdgeUse` so each use
 * is one sheet folded onto the other (ADR-110 D3). A crossing that stops
 * inside a sheet is a wire there, and is still kept as a copy per sheet:
 * `limitations/two-sheets-whose-crossing-stops-inside-one-keep-a-copy-each.test.ts`.
 *
 * Every case runs as one `SnapshotCommand` with the postcondition gate
 * armed, in three frames, and checks the validator (radial rings and
 * complex counts included), undo and redo byte for byte, and a save / load
 * round trip.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadCommitImprint, type CommitImprintImpl, type CommitImprintReport } from './CommitImprintCore';
import { FRAMES, handFace, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
    type MeshPostconditionRefusal,
} from '../commands/MeshPostconditionGate';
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

const OPTS = { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true, checkRadialRing: true, checkComplexCounts: true } as const;
const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);
const bytes = (m: HalfEdgeMesh): string => JSON.stringify(m.toJSON());
const counts = (m: HalfEdgeMesh) => ({ V: m.vertices.size, E: m.halfEdges.size / 2, F: m.faces.size });

function toLocal(f: Frame, p: Vector3): Vector3 {
    const q = p.clone().sub(f.map(new Vector3()));
    return new Vector3(q.dot(f.dir(v3(1, 0, 0))), q.dot(f.dir(v3(0, 1, 0))), q.dot(f.dir(v3(0, 0, 1)))).divideScalar(f.k);
}

const sheet = (mesh: HalfEdgeMesh, f: Frame, pts: Vector3[]): Face =>
    handFace(mesh, pts.map((p) => f.map(p)), () => ({ kind: 'planar' }));

function at(mesh: HalfEdgeMesh, f: Frame, p: Vector3): Vertex[] {
    return [...mesh.vertices.values()].filter((v) => toLocal(f, v.position).distanceTo(p) < 1e-9);
}

/** The edges between two local points. */
function edgesBetween(mesh: HalfEdgeMesh, f: Frame, p: Vector3, q: Vector3) {
    const [a] = at(mesh, f, p), [b] = at(mesh, f, q);
    if (!a || !b) return [];
    const out = [];
    const seen = new Set<string>();
    for (const h of mesh.halfEdges.values()) {
        if (h.vertex !== b || h.twin!.vertex !== a || seen.has(h.id)) continue;
        seen.add(h.id);
        out.push(h);
    }
    return out;
}

function commit(mesh: HalfEdgeMesh, s: Face): CommitImprintReport {
    mesh.fromJSON(mesh.toJSON());
    const subject = { faceIds: [s.id], vertexIds: mesh.getFaceVertices(mesh.faces.get(s.id)!).map((v) => v.id) };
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

describe.each(FRAMES)('two sheets that cross are joined along the line they share — $name', (f) => {
    it('each divided by the other: one edge with four faces round it', () => {
        const mesh = new HalfEdgeMesh();
        sheet(mesh, f, [v3(-1, -1, 0), v3(1, -1, 0), v3(1, 1, 0), v3(-1, 1, 0)]);
        const s = sheet(mesh, f, [v3(-1, 0, -1), v3(1, 0, -1), v3(1, 0, 1), v3(-1, 0, 1)]);
        const r = commit(mesh, s);
        expect(r.cutFaces).toBe(2);
        // Thirteen edges, the crossing with two uses (fourteen pairs).
        expect(counts(mesh)).toEqual({ V: 10, E: 14, F: 4 });
        const uses = edgesBetween(mesh, f, v3(-1, 0, 0), v3(1, 0, 0));
        expect(uses).toHaveLength(2);
        expect(new Set(facesAroundEdge(uses[0])).size).toBe(4);
        // D3: each use is one sheet folded onto the other.
        for (const u of uses) expect(new Set([u.face, u.twin!.face]).size).toBe(2);
        expect(new Set(uses.map((u) => u.curve)).size).toBe(1);
    }, T);
});
