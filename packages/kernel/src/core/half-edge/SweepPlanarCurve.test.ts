/**
 * ADR-029 — a sweep whose frame turns the profile along a flat ellipse or
 * Bézier (`SweepPlanarCurve.ts`) is exact: each corner's edge the curve's
 * offset in its plane, lifted (a by-value trim rim), each wall ruled
 * between two of them, or flat.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import Module from 'manifold-3d';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { meshFromJSON, meshToJSON } from './HalfEdgeMeshIO';
import { setEdgeCurve } from './RadialRingCore';
import { sweepProfileAlongPath } from './Sweep';
import type { BezierCurve, EdgeCurve, EllipseCurve } from './EdgeCurve';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { railDerivative, railPoint, type RailCurveValue } from '../math/RailPairEval';
import { ellipseLength } from '../math/EllipseMath';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { FrameMode } from './Sweep';
import { developabilityCertificate, isPaperCertificate } from '../analysis/DevelopabilityCertificate';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wasm: any;
beforeAll(async () => {
    const mod = await Module();
    mod.setup();
    wasm = mod;
    await loadDevelopedArcEvaluator();
    // The re-fit loads with the first sweep that records itself; here, up front.
    await import('./SweepReconcile');
});

/** A curved path edge from `a` to `b` in `mesh`, walked from `a`. */
function curveEdge(mesh: HalfEdgeMesh, a: Vector3, b: Vector3, curve: EdgeCurve): HalfEdge {
    const va = [...mesh.vertices.values()].find((v) => v.position.distanceTo(a) < 1e-12) ?? mesh.addVertex(a);
    const vb = [...mesh.vertices.values()].find((v) => v.position.distanceTo(b) < 1e-12) ?? mesh.addVertex(b);
    const he = mesh.makeFaceEdge(va, vb, true);
    setEdgeCurve(he, curve);
    return he.vertex === vb ? he : he.twin!;
}

/** A line path edge from `a` to `b`, walked from `a`. */
function lineEdge(mesh: HalfEdgeMesh, a: Vector3, b: Vector3): HalfEdge {
    const va = [...mesh.vertices.values()].find((v) => v.position.distanceTo(a) < 1e-12) ?? mesh.addVertex(a);
    const vb = [...mesh.vertices.values()].find((v) => v.position.distanceTo(b) < 1e-12) ?? mesh.addVertex(b);
    const he = mesh.makeFaceEdge(va, vb, true);
    return he.vertex === vb ? he : he.twin!;
}

/** The square of half-side `r` about the origin, in the plane `z = 0`. */
function square(mesh: HalfEdgeMesh, r: number): Face {
    const v0 = mesh.addVertex(new Vector3(-r, -r, 0));
    let prev = v0;
    for (const [x, y] of [[r, -r], [r, r], [-r, r]]) prev = mesh.makeEdgeVertex(prev, new Vector3(x, y, 0)).vertex;
    return mesh.makeFaceEdge(prev, v0).face!;
}

/** The quarter ellipse (semi-axes 5 and 3) from (5, 0, 0) to (0, 3, 0). */
const QUARTER: EllipseCurve = {
    type: 'ellipse', center: new Vector3(), axisU: new Vector3(5, 0, 0), axisV: new Vector3(0, 3, 0),
    startAngle: 0, sweepAngle: Math.PI / 2,
};

/** Closed, valid, a soup manifold-3d takes; its volume. */
function solidVolume(mesh: HalfEdgeMesh): number {
    expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    const { Manifold, Mesh } = wasm;
    return Math.abs(new Manifold(new Mesh(halfEdgeToMeshGL(mesh, 1))).volume());
}

/**
 * Distance from `p` to the offset of the flat curve `c` (plane normal `n`)
 * by `a` in its plane, lifted by `b`: the nearest point of the curve, then
 * the offset there (dense samples, then a ternary refine).
 */
function offOffset(c: RailCurveValue, n: Vector3, a: number, b: number, p: Vector3): number {
    const at = (t: number) => {
        const side = railDerivative(c, t).normalize().cross(n);
        const q = railPoint(c, t).addScaledVector(n, b);
        return Math.min(q.clone().addScaledVector(side, a).distanceTo(p), q.clone().addScaledVector(side, -a).distanceTo(p));
    };
    let best = 0;
    for (let i = 1; i <= 400; i++) if (at(i / 400) < at(best / 400)) best = i;
    let lo = Math.max(0, (best - 1) / 400), hi = Math.min(1, (best + 1) / 400);
    for (let it = 0; it < 80; it++) {
        const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
        if (at(m1) < at(m2)) hi = m2; else lo = m1;
    }
    return at((lo + hi) / 2);
}

/**
 * Every point of a rim edge is the curve's offset in its plane (normal
 * `n`) by one distance, lifted by one height: both read at the rim's start.
 */
function expectOffset(h: HalfEdge, c: RailCurveValue, n: Vector3): void {
    const rim = h.curve as RailCurveValue;
    const p0 = railPoint(rim, 0);
    // The curve point the rim starts beside: nearest of the curve's two ends.
    const c0 = [railPoint(c, 0), railPoint(c, 1)].reduce((x, y) => (x.distanceTo(p0) <= y.distanceTo(p0) ? x : y));
    const d = p0.clone().sub(c0);
    const b = d.dot(n);
    const a = d.addScaledVector(n, -b).length();
    for (const t of [0.1, 0.35, 0.5, 0.8, 1]) expect(offOffset(c, n, a, b, railPoint(rim, t))).toBeLessThan(1e-9);
}

const rimEdges = (mesh: HalfEdgeMesh) => {
    const seen = new Set<EdgeCurve>();
    return [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'trim-rim' && !seen.has(h.curve) && seen.add(h.curve));
};

describe('ADR-029 — a turning frame along a flat curve is exact', () => {
    it.each<[FrameMode | undefined]>([['rotation-minimizing'], ['parallel-transport'], ['fixed-up'], [undefined]])(
        'a square along a quarter ellipse (%s): four walls, each corner\'s edge the ellipse\'s offset',
        (frameMode) => {
            const mesh = new HalfEdgeMesh();
            const paths = new HalfEdgeMesh();
            const face = square(mesh, 0.5);
            const path = curveEdge(paths, new Vector3(5, 0, 0), new Vector3(0, 3, 0), QUARTER);
            const res = sweepProfileAlongPath(mesh, face, [path], frameMode ? { frameMode } : undefined);
            expect(res.sideFaces).toHaveLength(4);
            expect(res.sideFaces.map((f) => f.surface.kind).sort()).toEqual(['planar', 'planar', 'trimmed-rail', 'trimmed-rail']);
            const rims = rimEdges(mesh);
            expect(rims).toHaveLength(4);
            for (const h of rims) {
                expectOffset(h, QUARTER, new Vector3(0, 0, 1));
                expect(Math.abs(Math.abs(railPoint(h.curve as RailCurveValue, 0.5).z) - 0.5)).toBeLessThan(1e-9);
            }
            // Every wall is paper (an offset row pair of one general cylinder, or flat).
            for (const f of res.sideFaces) expect(isPaperCertificate(developabilityCertificate(mesh, f))).toBe(true);
            // Pappus: the profile's center rides the path, so the volume is its area times the path's length.
            const v = ellipseLength(QUARTER);
            expect(Math.abs(solidVolume(mesh) - v) / v).toBeLessThan(2e-3);
        },
    );

    it('a line, a tangent ellipse and a tangent line: one exact solid, the straight runs flat walls', () => {
        const mesh = new HalfEdgeMesh();
            const paths = new HalfEdgeMesh();
        const face = square(mesh, 0.5);
        // In: along +y to (5, 0, 0)… the quarter leaves (5, 0, 0) going +y; out along −x from (0, 3, 0).
        const path = [
            lineEdge(paths, new Vector3(5, -2, 0), new Vector3(5, 0, 0)),
            curveEdge(paths, new Vector3(5, 0, 0), new Vector3(0, 3, 0), QUARTER),
            lineEdge(paths, new Vector3(0, 3, 0), new Vector3(-2, 3, 0)),
        ];
        const res = sweepProfileAlongPath(mesh, face, path, { frameMode: 'rotation-minimizing' });
        expect(res.sideFaces).toHaveLength(12);
        expect(rimEdges(mesh)).toHaveLength(4);
        const v = 4 + ellipseLength(QUARTER);
        expect(Math.abs(solidVolume(mesh) - v) / v).toBeLessThan(2e-3);
    });

    it('a closed path of four quarter ellipses: a closed ring, no caps', () => {
        const mesh = new HalfEdgeMesh();
        const paths = new HalfEdgeMesh();
        const face = square(mesh, 0.5);
        const q = (k: number): EllipseCurve => ({ ...QUARTER, startAngle: (k * Math.PI) / 2 });
        const at = (k: number) => new Vector3(5 * Math.cos((k * Math.PI) / 2), 3 * Math.sin((k * Math.PI) / 2), 0);
        const path = [0, 1, 2, 3].map((k) => curveEdge(paths, at(k), at(k + 1), q(k)));
        const res = sweepProfileAlongPath(mesh, face, path, { frameMode: 'rotation-minimizing' });
        expect(res.startCap).toBeNull();
        expect(res.finalCap).toBeNull();
        expect(rimEdges(mesh).length).toBe(16);
        const v = 4 * ellipseLength(QUARTER);
        expect(Math.abs(solidVolume(mesh) - v) / v).toBeLessThan(2e-3);
    });

    it('a flat Bézier in a tilted plane: exact under rotation-minimizing; refused under fixed-up (as before)', () => {
        const tilt = new Vector3(0, 1, 1).normalize();
        const along = new Vector3(1, 0, 0);
        const up = tilt.clone().cross(along);
        const P = (x: number, y: number) => along.clone().multiplyScalar(x).addScaledVector(up, y);
        const bez: BezierCurve = { type: 'bezier-cubic', controls: [P(0, 0), P(2, 0), P(4, 1), P(4, 3)] };
        const run = (frameMode: FrameMode) => {
            const mesh = new HalfEdgeMesh();
            const paths = new HalfEdgeMesh();
            const face = square(mesh, 0.3);
            const path = curveEdge(paths, bez.controls[0].clone(), bez.controls[3].clone(), bez);
            sweepProfileAlongPath(mesh, face, [path], { frameMode });
            return mesh;
        };
        const mesh = run('rotation-minimizing');
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect(rimEdges(mesh)).toHaveLength(4);
        for (const h of rimEdges(mesh)) expectOffset(h, bez, tilt);
        expect(() => run('fixed-up')).toThrow(/bezier-cubic/);
    });

    it('a curved profile along an ellipse stays on the chords (no exact form)', () => {
        const mesh = new HalfEdgeMesh();
            const paths = new HalfEdgeMesh();
        const face = mesh.makeCircleEdge(new Vector3(), 0.4, new Vector3(0, 0, 1)).face;
        const path = curveEdge(paths, new Vector3(5, 0, 0), new Vector3(0, 3, 0), QUARTER);
        sweepProfileAlongPath(mesh, face, [path], { frameMode: 'rotation-minimizing' });
        expect(rimEdges(mesh)).toHaveLength(0);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('save and load byte for byte; undo restores the path and profile', () => {
        const mesh = new HalfEdgeMesh();
            const paths = new HalfEdgeMesh();
        const face = square(mesh, 0.5);
        const path = curveEdge(paths, new Vector3(5, 0, 0), new Vector3(0, 3, 0), QUARTER);
        const before = JSON.stringify(meshToJSON(mesh));
        const cmds = new MeshHistory();
        expect(cmds.execute(new SnapshotCommand(mesh, () => { sweepProfileAlongPath(mesh, face, [path], { frameMode: 'rotation-minimizing' }); }, 'Sweep'))).toBe(true);
        const after = JSON.stringify(meshToJSON(mesh));
        const back = new HalfEdgeMesh();
        meshFromJSON(back, JSON.parse(after));
        expect(JSON.stringify(meshToJSON(back))).toBe(after);
        expect(validateMesh(back, undefined, { expectClosed: true })).toEqual([]);
        cmds.undo();
        expect(JSON.stringify(meshToJSON(mesh))).toBe(before);
    });

    it.each(['rotation-minimizing', 'translation'] as const)('records itself (%s); the start profile scaled re-fits every ring, edge and wall', (frameMode) => {
        const mesh = new HalfEdgeMesh();
        const paths = new HalfEdgeMesh();
        const face = square(mesh, 0.5);
        // Rising for the translation sweep, which needs the path to cross the profile's plane.
        const curve: EllipseCurve = frameMode === 'translation'
            ? { type: 'ellipse', center: new Vector3(5, 0, 0), axisU: new Vector3(-5, 0, 0), axisV: new Vector3(0, 0, 3), startAngle: 0, sweepAngle: Math.PI / 3 }
            : QUARTER;
        const end = railPoint(curve, 1);
        const path = curveEdge(paths, railPoint(curve, 0), end, curve);
        const cmds = new MeshHistory();
        expect(cmds.execute(new SnapshotCommand(mesh, () => { sweepProfileAlongPath(mesh, face, [path], { frameMode }); }, 'Sweep'))).toBe(true);
        expect(mesh.records.sweeps.size).toBe(1);
        const [id, rec] = [...mesh.records.sweeps][0];
        expect(rec.runs).toEqual([frameMode === 'translation' ? 'track' : 'offset']);
        const json = JSON.stringify(meshToJSON(mesh));
        const back = new HalfEdgeMesh();
        meshFromJSON(back, JSON.parse(json));
        expect(back.records.sweeps.get(id)?.runs).toEqual(rec.runs);
        // Scale the start profile about its center.
        const ring = rec.rings[0].map((vid) => mesh.vertices.get(vid)!);
        const c = ring.reduce((acc, v) => acc.add(v.position), new Vector3()).divideScalar(ring.length);
        expect(cmds.execute(new SnapshotCommand(mesh, () => { for (const v of ring) v.position.sub(c).multiplyScalar(0.6).add(c); }, 'Scale'))).toBe(true);
        expect(mesh.records.sweeps.has(id)).toBe(true);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        // The far profile followed: its corners 0.3 from the path's end.
        const far = rec.rings[rec.rings.length - 1].map((vid) => mesh.vertices.get(vid)!.position);
        for (const p of far) expect(Math.abs(p.distanceTo(end) - 0.3 * Math.SQRT2)).toBeLessThan(1e-9);
        if (frameMode === 'rotation-minimizing') for (const h of rimEdges(mesh)) expectOffset(h, QUARTER, new Vector3(0, 0, 1));
        cmds.undo();
        expect(JSON.stringify(meshToJSON(mesh))).toBe(json);
    });
});
