/**
 * ADR-091 band 4 — the exact sweep follows its profile. A ring edited
 * directly re-fits the others, and the curves and walls between them are
 * re-derived: a circle swept along a rounded path stays cylinders and
 * torus pieces at the new radius. See `SweepExactRefit.ts`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { LINE_CURVE, type ArcCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import { sweepProfileAlongPath } from './Sweep';
import { captureSweeps, reconcileSweeps } from './SweepRecord';
import { stationMap } from './SweepReconcile';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

function soupVolume(mesh: HalfEdgeMesh): number {
    const g = halfEdgeToMeshGL(mesh, 0);
    const p = g.vertProperties, np = g.numProp, t = g.triVerts;
    let v = 0;
    for (let i = 0; i < t.length; i += 3) {
        const a = t[i] * np, b = t[i + 1] * np, c = t[i + 2] * np;
        v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
            - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
            + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
    }
    return v;
}

/** A closed path in z = 0 round `corners` (counter-clockwise), each corner rounded to `r` (0: sharp). */
function roundedPath(corners: [number, number][], r: number): HalfEdge[] {
    const mesh = new HalfEdgeMesh();
    const n = corners.length;
    const pts = corners.map(([x, y]) => new Vector3(x, y, 0));
    const verts: { in: Vector3; out: Vector3; arc: ArcCurve | null }[] = [];
    for (let i = 0; i < n; i++) {
        const p = pts[i];
        const a = pts[(i + n - 1) % n].clone().sub(p).normalize();
        const b = pts[(i + 1) % n].clone().sub(p).normalize();
        if (r === 0) { verts.push({ in: p.clone(), out: p.clone(), arc: null }); continue; }
        const cin = p.clone().addScaledVector(a, r);
        const cout = p.clone().addScaledVector(b, r);
        const center = p.clone().addScaledVector(a, r).addScaledVector(b, r);
        const ref = cin.clone().sub(center).normalize();
        verts.push({ in: cin, out: cout, arc: { type: 'arc', center, normal: new Vector3(0, 0, 1), radius: r, startAngle: 0, sweepAngle: Math.PI / 2, refAxis: ref } });
    }
    const path: HalfEdge[] = [];
    const vIn = verts.map((v) => mesh.addVertex(v.in));
    const vOut = verts.map((v, i) => (v.arc ? mesh.addVertex(v.out) : vIn[i]));
    const directed = (he: HalfEdge, to: Vector3) => (he.vertex.position.distanceTo(to) < 1e-12 ? he : he.twin!);
    for (let i = 0; i < n; i++) {
        const v = verts[i];
        if (v.arc) path.push(directed(mesh.makeArcEdge(vIn[i], vOut[i], v.arc), v.out));
        const j = (i + 1) % n;
        path.push(directed(mesh.makeFaceEdge(vOut[i], vIn[j], true), verts[j].in));
    }
    return path;
}

/** An open path: along +x to (5, 0), a quarter turn of radius 2 to (7, 2), up +y to (7, 6). */
function bendPath(): HalfEdge[] {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(0, 0, 0));
    const b = mesh.addVertex(new Vector3(5, 0, 0));
    const c = mesh.addVertex(new Vector3(7, 2, 0));
    const d = mesh.addVertex(new Vector3(7, 6, 0));
    const directed = (he: HalfEdge, to: Vector3) => (he.vertex.position.distanceTo(to) < 1e-12 ? he : he.twin!);
    return [
        directed(mesh.makeFaceEdge(a, b, true), b.position),
        directed(mesh.makeArcEdge(b, c, {
            type: 'arc', center: new Vector3(5, 2, 0), normal: new Vector3(0, 0, 1), radius: 2,
            startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(0, -1, 0),
        }), c.position),
        directed(mesh.makeFaceEdge(c, d, true), d.position),
    ];
}

/** Distance from `p` to the bend path's center line. */
function bendDistance(p: Vector3): number {
    if (p.x <= 5) return Math.hypot(p.y, p.z);
    if (p.y >= 2) return Math.hypot(p.x - 7, p.z);
    return Math.hypot(Math.hypot(p.x - 5, p.y - 2) - 2, p.z);
}

const RECT: [number, number][] = [[0, 0], [8, 0], [8, 5], [0, 5]];

function disc(mesh: HalfEdgeMesh, at: Vector3, r: number): Face {
    return mesh.makeCircleEdge(at, r, new Vector3(1, 0, 0)).face;
}

function sweptExact(path: HalfEdge[], profile: (mesh: HalfEdgeMesh) => Face) {
    const mesh = new HalfEdgeMesh();
    const face = profile(mesh);
    const cmds = new MeshHistory();
    cmds.execute(new SnapshotCommand(mesh, () => { sweepProfileAlongPath(mesh, face, path); }, 'Sweep'));
    expect(mesh.records.sweeps.size).toBe(1);
    const [id, rec] = [...mesh.records.sweeps][0];
    return { mesh, cmds, id, rec };
}

/** Scale ring `k` about its center by `f`, its vertices and its curves (a Scale of a face). */
function scaleRing(mesh: HalfEdgeMesh, ring: readonly string[], f: number): void {
    const verts = ring.map((vid) => mesh.vertices.get(vid)!);
    const c = verts.reduce((s, v) => s.add(v.position), new Vector3()).divideScalar(verts.length);
    for (const v of verts) v.position.sub(c).multiplyScalar(f).add(c);
}

/** Is every ring the placed copy of ring 0? */
function isSweep(mesh: HalfEdgeMesh, id: string): boolean {
    const rec = mesh.records.sweeps.get(id)!;
    const at = (vid: string) => mesh.vertices.get(vid)!.position;
    return rec.rings.every((ring, k) => {
        const m = stationMap(rec, k, 0);
        return ring.every((vid, i) => at(rec.rings[0][i]).clone().applyMatrix4(m).distanceTo(at(vid)) < 1e-6);
    });
}

// Each test builds an exact sweep and runs edits through the command seam
// (snapshot, validation, tessellation): seconds each, past the default.
describe('ADR-091 band 4 — the exact sweep follows its profile', { timeout: 30_000 }, () => {
    it('records its strips: a circle along a rounded rectangle has arc and line runs, one per ring', () => {
        const { rec } = sweptExact(roundedPath(RECT, 1.5), (m) => disc(m, new Vector3(5, -3, 2), 0.4));
        expect(rec.runs).toBeDefined();
        expect(rec.runs).toHaveLength(rec.rings.length);
        expect(rec.runs!.includes('arc')).toBe(true);
        expect(rec.runs!.includes('line')).toBe(true);
    });

    it('one ring of a closed tube scaled: every ring, rim and wall follows, still a torus-and-cylinder tube', () => {
        const { mesh, cmds, id, rec } = sweptExact(roundedPath(RECT, 1.5), (m) => disc(m, new Vector3(5, -3, 2), 0.4));
        // A ring at the start of an arc strip, so both kinds of strip re-derive from it.
        const k = rec.runs!.indexOf('arc');
        cmds.execute(new SnapshotCommand(mesh, () => { scaleRing(mesh, rec.rings[k], 1.5); }, 'Scale'));
        expect(mesh.records.sweeps.has(id)).toBe(true);
        expect(isSweep(mesh, id)).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect([...mesh.faces.values()].every((f) => f.surface.kind !== 'planar')).toBe(true);
        // Every tessellated point sits 0.6 from the path's center line.
        const g = halfEdgeToMeshGL(mesh, 0);
        let worst = 0;
        for (let i = 0; i < g.vertProperties.length; i += g.numProp) {
            const [x, y, z] = [g.vertProperties[i], g.vertProperties[i + 1], g.vertProperties[i + 2]];
            const dx = Math.max(1.5 - x, 0, x - 6.5), dy = Math.max(1.5 - y, 0, y - 3.5);
            worst = Math.max(worst, Math.abs(Math.hypot(Math.hypot(dx, dy) - 1.5, z) - 0.6));
        }
        expect(worst).toBeLessThan(1e-6);
    });

    it('the start cap of an open bend scaled: the tube and its end cap follow, exact along the arc', () => {
        const { mesh, cmds, id, rec } = sweptExact(bendPath(), (m) => disc(m, new Vector3(0, 0, 0), 0.5));
        expect(rec.runs).toEqual(expect.arrayContaining(['line', 'arc']));
        expect(rec.runs).toHaveLength(rec.rings.length - 1);
        const before = soupVolume(mesh);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        cmds.execute(new SnapshotCommand(mesh, () => { scaleRing(mesh, rec.rings[0], 0.6); }, 'Scale'));
        expect(mesh.records.sweeps.has(id)).toBe(true);
        expect(isSweep(mesh, id)).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const g = halfEdgeToMeshGL(mesh, 0);
        let worst = 0;
        for (let i = 0; i < g.vertProperties.length; i += g.numProp) {
            const p = new Vector3(g.vertProperties[i], g.vertProperties[i + 1], g.vertProperties[i + 2]);
            // The caps are discs: inside the radius, not on it.
            if (Math.abs(p.x) < 1e-9 || Math.abs(p.y - 6) < 1e-9) { worst = Math.max(worst, bendDistance(p) - 0.3); continue; }
            worst = Math.max(worst, Math.abs(bendDistance(p) - 0.3));
        }
        expect(worst).toBeLessThan(1e-6);
        expect(Math.abs(soupVolume(mesh) / (before * 0.36) - 1)).toBeLessThan(1e-2);
    });

    it('a circle along a sharp rectangle, one ring scaled: the miter ellipses re-derive, Pappus volume', () => {
        const path = roundedPath(RECT, 0);
        const { mesh, cmds, id, rec } = sweptExact(path, (m) => disc(m, new Vector3(5, -3, 2), 0.4));
        const before = soupVolume(mesh);
        cmds.execute(new SnapshotCommand(mesh, () => { scaleRing(mesh, rec.rings[1], 1.25); }, 'Scale'));
        expect(mesh.records.sweeps.has(id)).toBe(true);
        expect(isSweep(mesh, id)).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect([...mesh.halfEdges.values()].some((h) => h.curve.type === 'ellipse')).toBe(true);
        expect(Math.abs(soupVolume(mesh) / (before * 1.25 ** 2) - 1)).toBeLessThan(1e-2);
    });

    it('a molding swept round the rectangle with quarter-turn corners, scaled at one ring: its patches re-derive', () => {
        const { mesh, cmds, id, rec } = sweptExact(roundedPath(RECT, 1.5), (mesh) => {
            const p = (y: number, z: number) => new Vector3(0, y, z);
            const v0 = mesh.addVertex(p(0, 0));
            const v1 = mesh.makeEdgeVertex(v0, p(0.6, 0)).vertex;
            const v2 = mesh.makeEdgeVertex(v1, p(0.6, 0.3)).vertex;
            const v3 = mesh.addVertex(p(0.3, 0.6));
            mesh.makeArcEdge(v2, v3, {
                type: 'arc', center: p(0.3, 0.3), normal: new Vector3(1, 0, 0), radius: 0.3,
                startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(0, 1, 0),
            });
            const v4 = mesh.makeEdgeVertex(v3, p(0, 0.6)).vertex;
            return mesh.makeFaceEdge(v4, v0).face!;
        });
        const patchesBefore = [...mesh.faces.values()].filter((f) => f.surface.kind === 'rational-bezier-bicubic-patch').length;
        expect(patchesBefore).toBeGreaterThan(0);
        // The whole molding scaled at one ring: every corner and the round with it.
        cmds.execute(new SnapshotCommand(mesh, () => { scaleRing(mesh, rec.rings[0], 1.2); }, 'Scale'));
        expect(mesh.records.sweeps.has(id)).toBe(true);
        expect(isSweep(mesh, id)).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'rational-bezier-bicubic-patch')).toHaveLength(patchesBefore);
    });

    it('a ring curve made straight: no station carries it, so it demotes and changes nothing', () => {
        const { mesh, id, rec } = sweptExact(bendPath(), (m) => disc(m, new Vector3(0, 0, 0), 0.5));
        const baseline = captureSweeps(mesh);
        const a = mesh.vertices.get(rec.rings[0][0])!;
        const b = mesh.vertices.get(rec.rings[0][1])!;
        const h = mesh.findHalfEdge(a, b) ?? mesh.findHalfEdge(b, a)!;
        h.curve = LINE_CURVE;
        h.twin!.curve = LINE_CURVE;
        a.position.multiplyScalar(1.01);
        const far = mesh.vertices.get(rec.rings[rec.rings.length - 1][0])!.position.clone();
        expect(reconcileSweeps(mesh, baseline)).toEqual([{ id, outcome: 'demoted', reason: 'curve-not-refit' }]);
        expect(mesh.records.sweeps.has(id)).toBe(false);
        expect(mesh.vertices.get(rec.rings[rec.rings.length - 1][0])!.position.equals(far)).toBe(true);
    });

    it('two rings edited differently: demoted; undo brings the record back', () => {
        const { mesh, cmds, id, rec } = sweptExact(bendPath(), (m) => disc(m, new Vector3(0, 0, 0), 0.5));
        cmds.execute(new SnapshotCommand(mesh, () => {
            scaleRing(mesh, rec.rings[0], 0.8);
            scaleRing(mesh, rec.rings[rec.rings.length - 1], 1.2);
        }, 'Scale'));
        expect(mesh.records.sweeps.has(id)).toBe(false);
        cmds.undo();
        expect(mesh.records.sweeps.get(id)?.runs).toEqual(rec.runs);
    });

    it('saves and loads its runs; a record with malformed runs loads none', () => {
        const { mesh, id } = sweptExact(bendPath(), (m) => disc(m, new Vector3(0, 0, 0), 0.5));
        const json = mesh.toJSON();
        const copy = new HalfEdgeMesh();
        copy.fromJSON(JSON.parse(JSON.stringify(json)));
        expect(copy.records.sweeps.get(id)?.runs).toEqual(mesh.records.sweeps.get(id)!.runs);
        const bad = JSON.parse(JSON.stringify(json));
        bad.sweeps[0].runs = ['line', 'spiral'];
        const reload = new HalfEdgeMesh();
        reload.fromJSON(bad);
        expect(reload.records.sweeps.size).toBe(0);
    });
});
