/**
 * ADR-108 K4 — a Boolean on a solid with a grid-kind face (a rational
 * bicubic patch, a NURBS surface, a tangent developable) returns that face
 * on its surface: one `trimmed-patch` face (one `trimmed-rail` face for a
 * tangent developable over a cubic Bézier, which is a rail pair), no flat
 * facets left.
 *
 * Ground truth is each fixture's own independent evaluator (the math
 * substrate's point evaluators, inverted here as a graph over the floor,
 * `GridSolids.testutil`), and volumes by closed form or a quadrature
 * written in the testutil; never the re-fit or the solver that placed the
 * points. Three frames each.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { halfEdgeToMeshGL } from '../half-edge/MeshGLConverter';
import { meshDifference, meshUnion, type BooleanResult } from './MeshBoolean';
import type { TrimmedRailRefitReport } from './TrimmedRailRefit';
import { emptyRefitReport } from './RefitReportStart';
import { tessellateMeshForBsp } from './TessellationGateway';
import {
    FRAMES, bicubicDomeBox, frameBox, nurbsDomeBox, offTop, tangentDevelopableBox, toLocal, volumeUnderTop,
    type Frame, type GridSolid,
} from './GridSolids.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const T = 300_000;

function run(
    op: (a: HalfEdgeMesh, b: HalfEdgeMesh, o: object) => BooleanResult, a: HalfEdgeMesh, b: HalfEdgeMesh,
): { mesh: HalfEdgeMesh; report: TrimmedRailRefitReport } {
    const report = emptyRefitReport();
    const r = op(a, b, { refitCurvedFaces: true, refitReport: report });
    if (!r.ok) throw new Error(`Boolean failed: ${r.reason}`);
    return { mesh: r.mesh, report };
}

const CURVED = new Set(['trimmed-patch', 'trimmed-rail', 'rational-bezier-bicubic-patch', 'nurbs-surface-bicubic', 'tangent-developable']);
const curvedFaces = (mesh: HalfEdgeMesh): Face[] => [...mesh.faces.values()].filter((f) => CURVED.has(f.surface.kind));
/** The curved faces lying on the solid's top (every vertex on it). */
const topFaces = (s: GridSolid, mesh: HalfEdgeMesh): Face[] =>
    curvedFaces(mesh).filter((fc) => mesh.getFaceVertices(fc, 'all').every((v) => offTop(s, v.position) < 1e-6 * s.scale));

/**
 * How many distinct planes the flat faces lie in. A Boolean can leave a
 * flat face in two pieces (a sliver the coplanar merge did not fuse near
 * a corner); the planes are what the solid has.
 */
function flatPlanes(mesh: HalfEdgeMesh, tol: number, minArea: number): number {
    const planes: Array<{ n: Vector3; d: number }> = [];
    for (const f of mesh.faces.values()) {
        if (CURVED.has(f.surface.kind) || computeFaceSurfaceArea(mesh, f) < minArea) continue;
        const pts = mesh.getFaceVertices(f, 'outer').map((v) => v.position);
        const n = new Vector3();
        for (let i = 0; i < pts.length; i++) {
            const a = pts[i], b = pts[(i + 1) % pts.length];
            n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y);
        }
        n.normalize();
        const d = n.dot(pts[0]);
        if (!planes.some((p) => p.n.dot(n) > 1 - 1e-9 && Math.abs(p.d - d) < tol)) planes.push({ n, d });
    }
    return planes.length;
}

/** Soup of the compositor's converter: open directed edges and volume. */
function soupStats(mesh: HalfEdgeMesh): { open: number; volume: number } {
    const soup = halfEdgeToMeshGL(mesh, 1);
    const p = soup.vertProperties, t = soup.triVerts;
    const half = new Map<string, number>();
    let v6 = 0;
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    for (let i = 0; i < t.length; i += 3) {
        a.fromArray(p, 3 * t[i]); b.fromArray(p, 3 * t[i + 1]); c.fromArray(p, 3 * t[i + 2]);
        v6 += a.dot(b.clone().cross(c));
        for (const [x, y] of [[t[i], t[i + 1]], [t[i + 1], t[i + 2]], [t[i + 2], t[i]]]) {
            const rev = `${y}>${x}`;
            if (half.has(rev)) { const n = half.get(rev)! - 1; if (n) half.set(rev, n); else half.delete(rev); }
            else half.set(`${x}>${y}`, (half.get(`${x}>${y}`) ?? 0) + 1);
        }
    }
    return { open: half.size, volume: v6 / 6 };
}

interface Case {
    name: string;
    make: (f: Frame) => GridSolid;
    /** A tower through the top only (local x0, x1, y0, y1), from z = 1 up; a second one elsewhere. */
    tower: [number, number, number, number];
    tower2: [number, number, number, number];
    /** Flat walls under the top's sides (a tangent developable's two `s`-sides have curved walls). */
    flatWalls: number;
}
const CASES: Case[] = [
    { name: 'bicubic patch', make: (f) => bicubicDomeBox(f), tower: [1.4, 2.3, 0.9, 1.8], tower2: [0.25, 1.15, 0.9, 1.8], flatWalls: 4 },
    { name: 'rational bicubic patch', make: (f) => bicubicDomeBox(f, true), tower: [1.4, 2.3, 0.9, 1.8], tower2: [0.25, 1.15, 0.9, 1.8], flatWalls: 4 },
    { name: 'NURBS surface', make: nurbsDomeBox, tower: [1.4, 2.3, 0.9, 1.8], tower2: [0.25, 1.15, 0.9, 1.8], flatWalls: 4 },
    { name: 'tangent developable', make: tangentDevelopableBox, tower: [3.35, 3.75, 2.1, 2.5], tower2: [3.9, 4.3, 3.0, 3.4], flatWalls: 2 },
];

describe.each(FRAMES)('ADR-108 K4 — a grid-kind face through a Boolean stays on its surface — $name', (f) => {
    describe.each(CASES)('$name', ({ make, tower, tower2, flatWalls }) => {
        const exact = (s: GridSolid) => 1e-9 * (s.scale + f.map(new Vector3()).length());

        function expectOnTop(s: GridSolid, mesh: HalfEdgeMesh): void {
            // The faces on the top: curved, every vertex on it (a tangent
            // developable's walls are curved too, and leave the top).
            const faces = curvedFaces(mesh).filter((fc) => mesh.getFaceVertices(fc, 'all').every((v) => offTop(s, v.position) < 1e-6 * s.scale));
            expect(faces.length).toBe(1);
            const face = faces[0];
            for (const v of mesh.getFaceVertices(face, 'all')) expect(offTop(s, v.position)).toBeLessThan(exact(s));
            // Every edge that is a curve (a side of the patch, restored) lies
            // on the top all along; a chord across it only at its ends.
            for (const h of mesh.getFaceHalfEdges(face, 'all')) {
                if (h.curve.type === 'line') continue;
                for (const p of tessellateHalfEdge(h, 1e-3 * s.scale, mesh)) expect(offTop(s, p)).toBeLessThan(10 * exact(s));
            }
        }

        it('difference with a tower: the top is one holed face on its surface; nothing faceted', () => {
            const s = make(f);
            const box = frameBox(f, new Vector3(tower[0], tower[2], 1), new Vector3(tower[1], tower[3], 12));
            const { mesh, report } = run(meshDifference, s.mesh, box);
            expect(report.bailed).toEqual([]);
            expect(report.stillFacetedCount).toBe(0);
            expect(report.curvedFacetCount).toBeGreaterThan(20);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            // Floor, four walls, the top with a hole, the pocket's four walls and floor.
            expect(mesh.faces.size).toBe(11);
            expectOnTop(s, mesh);
            const top = topFaces(s, mesh)[0];
            expect(top.innerLoops.length).toBe(1);
            // The hole is the curve the top shares with each tower wall, one
            // exact edge a wall (ADR-108 D6): on the top and in the wall's plane.
            const hole = mesh.getFaceHalfEdges(top, 0);
            expect(hole.length).toBe(4);
            const exact = 1e-9 * (s.scale + f.map(new Vector3()).length());
            for (const h of hole) {
                expect(['patch-intersection', 'surface-intersection']).toContain(h.curve.type);
                for (const p of tessellateHalfEdge(h, 1e-3 * s.scale, mesh)) {
                    expect(offTop(s, p)).toBeLessThan(10 * exact);
                    const l = toLocal(f, p);
                    const inWall = Math.min(Math.abs(l.x - tower[0]), Math.abs(l.x - tower[1]), Math.abs(l.y - tower[2]), Math.abs(l.y - tower[3]));
                    expect(inWall * f.k).toBeLessThan(10 * exact);
                }
            }
            const truth = s.volume - volumeUnderTop(s, tower[0], tower[1], tower[2], tower[3], 1);
            expect(Math.abs(computeSignedVolume(mesh) - truth) / truth).toBeLessThan(3e-3);
            // The compositor reads it back watertight, at the same volume.
            const soup = soupStats(mesh);
            expect(soup.open).toBe(0);
            expect(Math.abs(soup.volume - truth) / truth).toBeLessThan(3e-3);
        }, T);

        it('union with a tower: the top keeps its hole round the tower; nothing faceted', () => {
            const s = make(f);
            const box = frameBox(f, new Vector3(tower[0], tower[2], 1), new Vector3(tower[1], tower[3], 12));
            const { mesh, report } = run(meshUnion, s.mesh, box);
            expect(report.bailed).toEqual([]);
            expect(report.stillFacetedCount).toBe(0);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            // Floor, four walls, the top with a hole, the tower's four walls
            // and top (a tower wall can come back in two pieces).
            expect(mesh.faces.size).toBeGreaterThanOrEqual(11);
            expect(mesh.faces.size).toBeLessThanOrEqual(12);
            // Floor, the flat walls, the tower's four walls and top.
            // (A sliver the coplanar merge left at a tower corner is not a plane.)
            expect(flatPlanes(mesh, 1e-6 * (s.scale + f.map(new Vector3()).length()), (s.scale / 100) ** 2)).toBe(1 + flatWalls + 5);
            expectOnTop(s, mesh);
            const towerVolume = (tower[1] - tower[0]) * (tower[3] - tower[2]) * 11 * f.k ** 3;
            const truth = s.volume + towerVolume - volumeUnderTop(s, tower[0], tower[1], tower[2], tower[3], 1);
            expect(Math.abs(computeSignedVolume(mesh) - truth) / truth).toBeLessThan(3e-3);
        }, T);

        it('a second Boolean on the result re-fits again (the face goes back through the gateway)', () => {
            const s = make(f);
            const first = run(meshDifference, s.mesh, frameBox(f, new Vector3(tower[0], tower[2], 1), new Vector3(tower[1], tower[3], 12)));
            const second = run(meshDifference, first.mesh,
                frameBox(f, new Vector3(tower2[0], tower2[2], 1.2), new Vector3(tower2[1], tower2[3], 12)));
            expect(second.report.bailed).toEqual([]);
            expect(second.report.stillFacetedCount).toBe(0);
            expect(validateMesh(second.mesh, '+1', { expectClosed: true })).toEqual([]);
            expectOnTop(s, second.mesh);
            expect(topFaces(s, second.mesh)[0].innerLoops.length).toBe(2);
            const truth = s.volume - volumeUnderTop(s, tower[0], tower[1], tower[2], tower[3], 1)
                - volumeUnderTop(s, tower2[0], tower2[1], tower2[2], tower2[3], 1.2);
            expect(Math.abs(computeSignedVolume(second.mesh) - truth) / truth).toBeLessThan(3e-3);
        }, T);
    });

    describe.each(CASES.slice(0, 3))('$name — a corner notch cuts the top\'s sides', ({ make }) => {
        it('the sides left are the patch\'s own boundary curves; the cuts are on the top', () => {
            const s = make(f);
            const box = frameBox(f, new Vector3(2.5, 1.8, 1), new Vector3(5, 4, 12));
            const { mesh, report } = run(meshDifference, s.mesh, box);
            expect(report.bailed).toEqual([]);
            expect(report.stillFacetedCount).toBe(0);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(mesh.faces.size).toBe(9);
            const face = topFaces(s, mesh)[0];
            expect(face.surface.kind).toBe('trimmed-patch');
            const exact = 1e-9 * (s.scale + f.map(new Vector3()).length());
            const sides = mesh.getFaceHalfEdges(face, 'outer').filter((h) => h.curve.type === 'rational-bezier-cubic');
            expect(sides.length).toBeGreaterThanOrEqual(4);
            for (const h of sides) for (const p of tessellateHalfEdge(h, 1e-3 * s.scale, mesh)) expect(offTop(s, p)).toBeLessThan(10 * exact);
            for (const v of mesh.getFaceVertices(face, 'all')) expect(offTop(s, v.position)).toBeLessThan(exact);
            // The notch's cut vertices lie in the box's planes too.
            const inPlane = mesh.getFaceVertices(face, 'all').filter((v) => {
                const l = toLocal(f, v.position);
                return Math.abs(l.x - 2.5) < 1e-9 * 8 || Math.abs(l.y - 1.8) < 1e-9 * 8;
            });
            expect(inPlane.length).toBeGreaterThanOrEqual(2);
            const truth = s.volume - volumeUnderTop(s, 2.5, 4, 1.8, 3, 1);
            expect(Math.abs(computeSignedVolume(mesh) - truth) / truth).toBeLessThan(3e-3);
        }, T);
    });
});

describe('ADR-108 K4 — cost by counts', () => {
    it('a grid-kind top goes to the BSP as at most 2·24² cell triangles plus its rim', () => {
        for (const make of [bicubicDomeBox, nurbsDomeBox]) {
            const s = make(FRAMES[0]);
            const polys = tessellateMeshForBsp(s.mesh, 'A');
            const top = polys.filter((p) => p.sourceFace?.faceId === s.grid[0].id);
            expect(top.length).toBeGreaterThan(0);
            expect(top.length).toBeLessThanOrEqual(2 * 24 * 24 + 200);
        }
    });
});
