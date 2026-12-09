/**
 * ADR-106 Phase 5 — the curve two surfaces share can be split, found,
 * snapped to and cut, as a curve.
 *
 * The snaps on it are pinned beside the host's snapping.
 *
 * Phase 2 refused every one of these (`splitEdge` threw; the edge finder,
 * the cutter, the on-edge test and the snaps skipped the edge, since each
 * read its chord). The edge now goes through the general curved-edge
 * framework (`CurvedEdgeOps`): its chart is a parameter, and a split cuts
 * the chart at a point solved on both surfaces.
 *
 * Two scenes, each in three frames (axis-aligned; rotated and off-origin;
 * building scale): the two-face sheet of `SurfaceIntersectionEdge.testutil`
 * (two twisted quads), and two crossed cylinders after a Boolean that
 * keeps both walls curved (Phase 3), whose walls have implicit equations.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { tessellateHalfEdge } from './EdgeTessellation';
import { validateMesh } from './MeshValidator';
import { halfEdgeCurveLength } from './CurvedEdgeGeometry';
import { intersectionSheet, tiltedPlace, type Place } from './SurfaceIntersectionEdge.testutil';
import { projectToRailPair, type RailPairValue } from '../math/RailPairSurface';
import { monogonHost, type RefitHost } from '../bsp/TrimmedRailRefit.testutil';
import { meshDifference } from '../bsp/MeshBoolean';
import { emptyRefitReport } from '../bsp/TrimmedRailRefit';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const T = 120_000;

interface Frame { name: string; k: number; tilt: number; origin: Vector3; place: Place }
const frame = (name: string, k: number, tilt: number, origin: Vector3): Frame =>
    ({ name, k, tilt, origin, place: tiltedPlace(k, tilt, origin) });
const FRAMES: Frame[] = [
    frame('axis-aligned', 1, 0, new Vector3()),
    frame('rotated, off-origin', 1, 0.7, new Vector3(40, -25, 12)),
    frame('building scale, rotated, off-origin', 25, 1.9, new Vector3(300, -200, 40)),
];

const curveEdges = (mesh: HalfEdgeMesh): HalfEdge[] => {
    const seen = new Set<HalfEdge>();
    const out: HalfEdge[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (h.curve.type !== 'surface-intersection' || seen.has(h) || !h.twin) continue;
        seen.add(h);
        seen.add(h.twin);
        out.push(h);
    }
    return out;
};

const polylineLength = (pts: readonly Vector3[]): number =>
    pts.reduce((s, p, i) => (i === 0 ? 0 : s + p.distanceTo(pts[i - 1])), 0);

/** Distance from `p` to the polyline `pts`. */
function toPolyline(p: Vector3, pts: readonly Vector3[]): number {
    let best = Infinity;
    for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const ab = b.clone().sub(a);
        const t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / Math.max(ab.lengthSq(), Number.MIN_VALUE)));
        best = Math.min(best, p.distanceTo(a.clone().addScaledVector(ab, t)));
    }
    return best;
}


describe.each(FRAMES)('splitting the sheet\'s shared curve — $name', (frame) => {
    const offA = (s: { s1: RailPairValue }, p: Vector3): number => projectToRailPair(s.s1, p).dist;
    const offB = (s: { s2: RailPairValue }, p: Vector3): number => projectToRailPair(s.s2, p).dist;
    const scale = 6 * frame.k + frame.place(0, 0, 0).length();
    const exact = 1e-9 * scale;

    it('splitEdge cuts it in two curves on both surfaces; the vertex is on the curve even when asked off it', () => {
        const sheet = intersectionSheet(frame.place);
        const { mesh, edge } = sheet;
        const before = tessellateHalfEdge(edge, 1e-4 * frame.k, mesh);
        const length = halfEdgeCurveLength(edge, mesh);
        const V = mesh.vertices.size, E = mesh.halfEdges.size;
        // A point of the drawn curve, 37% along, nudged off it.
        const target = before[Math.floor(before.length * 0.37)].clone();
        const nudge = new Vector3(1, -2, 0.5).normalize().multiplyScalar(1e-7 * scale);
        const m = mesh.splitEdge(edge, target.clone().add(nudge));
        expect(mesh.vertices.size).toBe(V + 1);
        expect(mesh.halfEdges.size).toBe(E + 2);
        expect(validateMesh(mesh)).toEqual([]);
        // The new vertex is ON both surfaces, not where it was asked.
        expect(offA(sheet, m.position)).toBeLessThan(exact);
        expect(offB(sheet, m.position)).toBeLessThan(exact);
        expect(m.position.distanceTo(target)).toBeLessThan(1e-3 * frame.k);
        const pieces = curveEdges(mesh);
        expect(pieces).toHaveLength(2);
        for (const h of pieces) {
            expect(h.twin!.curve).toBe(h.curve);
            for (const p of tessellateHalfEdge(h, 1e-4 * frame.k, mesh)) {
                expect(offA(sheet, p)).toBeLessThan(exact);
                expect(offB(sheet, p)).toBeLessThan(exact);
                // On the curve the edge was.
                expect(toPolyline(p, before)).toBeLessThan(2e-4 * frame.k);
            }
        }
        // The two pieces make up the curve.
        const sum = pieces.reduce((s, h) => s + halfEdgeCurveLength(h, mesh), 0);
        expect(Math.abs(sum - length)).toBeLessThan(1e-6 * length);
    });

    it('the edge finder finds it at a point of its curve, and not at its chord\'s middle', () => {
        const { mesh, edge } = intersectionSheet(frame.place);
        const pts = tessellateHalfEdge(edge, 1e-4 * frame.k, mesh);
        const onCurve = pts[Math.floor(pts.length / 2)];
        const chordMid = edge.twin!.vertex.position.clone().add(edge.vertex.position).multiplyScalar(0.5);
        const sag = toPolyline(chordMid, pts);
        // The fixture really bows: the chord's middle is off the curve.
        expect(sag).toBeGreaterThan(1e-3 * frame.k);
        const tol = sag / 4;
        const found = mesh.findEdgeAtPoint(onCurve, tol);
        expect(found === edge || found === edge.twin).toBe(true);
        const atChord = mesh.findEdgeAtPoint(chordMid, tol);
        expect(atChord === edge || atChord === edge.twin).toBe(false);
    });

    it('a segment through a point of the curve splits the edge there', () => {
        const sheet = intersectionSheet(frame.place);
        const { mesh, edge } = sheet;
        const pts = tessellateHalfEdge(edge, 1e-4 * frame.k, mesh);
        const p = pts[Math.floor(pts.length * 0.6)];
        const across = new Vector3(0.3, 1, -0.4).normalize().multiplyScalar(0.5 * frame.k);
        const hits = mesh.splitEdgesBySegment(p.clone().sub(across), p.clone().add(across));
        expect(hits).toHaveLength(1);
        expect(hits[0].position.distanceTo(p)).toBeLessThan(1e-3 * frame.k);
        expect(offA(sheet, hits[0].position)).toBeLessThan(exact);
        expect(offB(sheet, hits[0].position)).toBeLessThan(exact);
        expect(curveEdges(mesh)).toHaveLength(2);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe.each(FRAMES)('splitting a curve a Boolean left between two cylinders — $name', (frame) => {
    const spin = new Vector3(1, 2, 3).normalize();
    const { tilt, origin } = frame;
    const D = (x: number, y: number, z: number) => new Vector3(x, y, z).applyAxisAngle(spin, tilt);
    const P = (x: number, y: number, z: number) => D(x, y, z).multiplyScalar(frame.k).add(origin);
    const scale = 16 * frame.k + origin.length();
    const exact = 1e-9 * scale;
    const big = (): RefitHost => monogonHost('big', { radius: 5 * frame.k, height: 8 * frame.k, center: P(0, 0, 0), axis: D(0, 0, 1) });
    const small = (): RefitHost => monogonHost('small', { radius: 1.5 * frame.k, height: 16 * frame.k, center: P(-8, 0.4, 4.2), axis: D(1, 0, 0) });

    it('every intersection edge splits at its middle onto both analytic walls; the solid stays valid', () => {
        const a = big(), b = small();
        const report = emptyRefitReport();
        const r = meshDifference(a.mesh, b.mesh, { refitCurvedFaces: true, refitReport: report });
        if (!r.ok) throw new Error(`Boolean failed: ${r.reason}`);
        const mesh = r.mesh;
        const edges = curveEdges(mesh);
        expect(edges.length).toBeGreaterThanOrEqual(4);
        for (const h of edges) {
            const pts = tessellateHalfEdge(h, 1e-4 * frame.k, mesh);
            const v = mesh.splitEdge(h, pts[Math.floor(pts.length / 2)]);
            expect(Math.abs(a.offWall(v.position))).toBeLessThan(exact);
            expect(Math.abs(b.offWall(v.position))).toBeLessThan(exact);
        }
        expect(curveEdges(mesh)).toHaveLength(2 * edges.length);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        for (const h of curveEdges(mesh)) {
            for (const p of tessellateHalfEdge(h, 1e-4 * frame.k, mesh)) {
                expect(Math.abs(a.offWall(p))).toBeLessThan(exact);
                expect(Math.abs(b.offWall(p))).toBeLessThan(exact);
            }
        }
        const total = (m: HalfEdgeMesh) => curveEdges(m).reduce((s, h) => s + polylineLength(tessellateHalfEdge(h, 1e-4 * frame.k, m)), 0);
        // The analytic length of the two closed curves is not needed: the
        // split curves are the same curves, so the total does not change.
        const fresh = meshDifference(big().mesh, small().mesh, { refitCurvedFaces: true, refitReport: emptyRefitReport() });
        if (!fresh.ok) throw new Error('Boolean failed');
        expect(Math.abs(total(mesh) - total(fresh.mesh))).toBeLessThan(1e-5 * total(fresh.mesh));
    }, T);
});
