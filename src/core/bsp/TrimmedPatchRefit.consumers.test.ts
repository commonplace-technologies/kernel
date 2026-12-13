/**
 * ADR-108 K4 — what a re-fitted grid-kind face can be used for after the
 * Boolean: save / load, its area, its fill, picking, a rigid move, the
 * ADR-043 policy, validator rules 27 (`trimmed-patch`) and 28
 * (`patch-intersection`), and splitting one of its exact seams.
 *
 * The solid is each fixture with a tower subtracted from its top, so the
 * top is one `trimmed-patch` face with a hole whose four edges are the
 * curves the top shares with the tower's walls. Truth is the fixture's own
 * inverse (`offTop`) and a quadrature of the top's graph area written here.
 * Three frames.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { faceFillTriangles } from '../half-edge/FaceFillTriangles';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { raycastFace } from '../half-edge/RuledSurface';
import { analyzeEditOnFace as analyzeEdit } from '../half-edge/FaceKindInvariantPolicy';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { meshDifference } from './MeshBoolean';
import {
    FRAMES, bicubicDomeBox, frameBox, gauss2, nurbsDomeBox, offTop, toLocal, type Frame, type GridSolid,
} from './GridSolids.testutil';
import { OWN_SIZE_DEVIATION } from '../half-edge/RenderDeviation';
import { rewriteEdgeCurve } from '../half-edge/EdgeCurveCopy';
import { setEdgeCurve } from '../half-edge/RadialRingCore';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const T = 300_000;
const TOWER: [number, number, number, number] = [1.4, 2.3, 0.9, 1.8];
const L = 4, W = 3;

const CASES: Array<[string, (f: Frame) => GridSolid]> = [
    ['bicubic patch', (f) => bicubicDomeBox(f)],
    ['rational bicubic patch', (f) => bicubicDomeBox(f, true)],
    ['NURBS surface', nurbsDomeBox],
];

function build(s: GridSolid, f: Frame): { mesh: HalfEdgeMesh; top: Face } {
    const box = frameBox(f, new Vector3(TOWER[0], TOWER[2], 1), new Vector3(TOWER[1], TOWER[3], 12));
    const r = meshDifference(s.mesh, box, { refitCurvedFaces: true });
    if (!r.ok) throw new Error(`Boolean failed: ${r.reason}`);
    const top = [...r.mesh.faces.values()].filter((x) => x.surface.kind === 'trimmed-patch');
    expect(top.length).toBe(1);
    return { mesh: r.mesh, top: top[0] };
}

/** The top's graph area over `[x0, x1] × [y0, y1]` (local units), by 2 × 2 composite Gauss over its slopes. */
function graphArea(s: GridSolid, x0: number, x1: number, y0: number, y1: number): number {
    const h = 1e-5;
    const z = (x: number, y: number) => s.topZ(x, y, 1e-3)!;
    let sum = 0;
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
        const a0 = x0 + (i * (x1 - x0)) / 2, a1 = x0 + ((i + 1) * (x1 - x0)) / 2;
        const b0 = y0 + (j * (y1 - y0)) / 2, b1 = y0 + ((j + 1) * (y1 - y0)) / 2;
        sum += gauss2(([a, b]) => {
            const x = a0 + a * (a1 - a0), y = b0 + b * (b1 - b0);
            const zx = (z(x + h, y) - z(x - h, y)) / (2 * h), zy = (z(x, y + h) - z(x, y - h)) / (2 * h);
            return Math.sqrt(1 + zx * zx + zy * zy) * (a1 - a0) * (b1 - b0);
        });
    }
    return sum * s.frame.k ** 2;
}

describe.each(FRAMES)('ADR-108 K4 — a trimmed-patch face after the Boolean — $name', (f) => {
    describe.each(CASES)('%s', (_, make) => {
        const exact = (s: GridSolid) => 1e-9 * (s.scale + f.map(new Vector3()).length());

        it('save / load: the surface travels by value, the seams stay exact, and the JSON is a fixed point', () => {
            const s = make(f);
            const { mesh, top } = build(s, f);
            const json = mesh.toJSON();
            const loaded = new HalfEdgeMesh();
            loaded.fromJSON(JSON.parse(JSON.stringify(json)));
            expect(validateMesh(loaded, '+1', { expectClosed: true })).toEqual([]);
            const again = loaded.faces.get(top.id)!;
            expect(again.surface.kind).toBe('trimmed-patch');
            const kinds = (m: HalfEdgeMesh, fc: Face) => m.getFaceHalfEdges(fc, 0).map((h) => h.curve.type);
            expect(kinds(loaded, again)).toEqual(kinds(mesh, top));
            expect(computeFaceSurfaceArea(loaded, again)).toBeCloseTo(computeFaceSurfaceArea(mesh, top), 9);
            expect(JSON.stringify(loaded.toJSON())).toBe(JSON.stringify(json));
        }, T);

        it('area: the top\'s surface area less the hole, against a quadrature of its graph', () => {
            const s = make(f);
            const { mesh, top } = build(s, f);
            const truth = graphArea(s, 0, L, 0, W) - graphArea(s, TOWER[0], TOWER[1], TOWER[2], TOWER[3]);
            expect(Math.abs(computeFaceSurfaceArea(mesh, top) - truth) / truth).toBeLessThan(1e-4);
        }, T);

        it('fill: every fill point is on the top, and nothing is drawn in the hole', () => {
            const s = make(f);
            const { mesh, top } = build(s, f);
            const fill = faceFillTriangles(mesh, top, OWN_SIZE_DEVIATION)!;
            expect(fill.length).toBeGreaterThan(0);
            for (let i = 0; i < fill.length; i += 3) {
                expect(offTop(s, new Vector3(fill[i], fill[i + 1], fill[i + 2]), 1e-6)).toBeLessThan(10 * exact(s));
            }
            const margin = 1e-3;
            for (let i = 0; i < fill.length; i += 9) {
                const c = new Vector3(fill[i] + fill[i + 3] + fill[i + 6], fill[i + 1] + fill[i + 4] + fill[i + 7], fill[i + 2] + fill[i + 5] + fill[i + 8]).divideScalar(3);
                const l = toLocal(f, c);
                const inHole = l.x > TOWER[0] + margin && l.x < TOWER[1] - margin && l.y > TOWER[2] + margin && l.y < TOWER[3] - margin;
                expect(inHole).toBe(false);
            }
        }, T);

        it('pick: a ray from above meets the top on its surface, and passes through the hole', () => {
            const s = make(f);
            const { mesh, top } = build(s, f);
            const verts = mesh.getFaceVertices(top, 'outer');
            const down = f.dir(new Vector3(0, 0, -1));
            const hit = new Vector3();
            expect(raycastFace(top, verts, new Ray(f.map(new Vector3(0.7, 0.6, 20)), down), hit)).toBe(true);
            expect(offTop(s, hit)).toBeLessThan(1e-6 * s.scale);
            const mid = new Vector3((TOWER[0] + TOWER[1]) / 2, (TOWER[2] + TOWER[3]) / 2, 20);
            expect(raycastFace(top, verts, new Ray(f.map(mid), down), hit)).toBe(false);
            expect(raycastFace(top, verts, new Ray(f.map(new Vector3(L + 1, 1, 20)), down), hit)).toBe(false);
        }, T);

        it('a rigid move carries the surface and the seams with the vertices', () => {
            const s = make(f);
            const { mesh, top } = build(s, f);
            const area = computeFaceSurfaceArea(mesh, top);
            const m = new Matrix4().makeRotationAxis(new Vector3(0.3, -0.5, 0.8).normalize(), 1.1).setPosition(40, -25, 12);
            bakeRigidTransform(mesh, m);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeFaceSurfaceArea(mesh, mesh.faces.get(top.id)!) / area).toBeCloseTo(1, 7);
        }, T);

        it('ADR-043: a boundary vertex cannot be dragged off the surface', () => {
            const s = make(f);
            const { mesh, top } = build(s, f);
            const vertex = top.outerLoop!.vertex;
            const lift = f.dir(new Vector3(0, 0, 0.5));
            const verdict = analyzeEdit(top, { kind: 'translate-vertex', vertex, delta: lift }, mesh);
            expect(verdict.permitted).toBe('reject');
            expect(verdict.brokenInvariants[0].invariant).toBe('patch-surface-incidence');
            expect(analyzeEdit(top, { kind: 'translate-vertex', vertex, delta: new Vector3() }, mesh).permitted).toBe('permit');
        }, T);

        it('rule 27 refuses a boundary vertex lifted off the surface; rule 28 a seam node off its surfaces', () => {
            const s = make(f);
            const { mesh, top } = build(s, f);
            const v = top.outerLoop!.vertex;
            const keep = v.position.clone();
            v.position.add(f.dir(new Vector3(0, 0, 0.01)));
            expect(validateMesh(mesh).some((e) => e.includes('trimmed-patch boundary vertex'))).toBe(true);
            v.position.copy(keep);
            expect(validateMesh(mesh)).toEqual([]);
            const seam = mesh.getFaceHalfEdges(top, 0).find((h) => h.curve.type === 'patch-intersection');
            if (!seam || seam.curve.type !== 'patch-intersection') throw new Error('no patch-intersection seam on the hole');
            const was = seam.curve;
            rewriteEdgeCurve<typeof was>(seam, (c) => { c.points[1].add(f.dir(new Vector3(0, 0, 0.01))); });
            expect(validateMesh(mesh).some((e) => e.includes('patch-intersection node'))).toBe(true);
            setEdgeCurve(seam, was);
            expect(validateMesh(mesh)).toEqual([]);
        }, T);

        it('a seam split at a point of it is two exact seams', () => {
            const s = make(f);
            const { mesh, top } = build(s, f);
            const seams = mesh.getFaceHalfEdges(top, 0).filter((h) => h.curve.type === 'patch-intersection');
            expect(seams.length).toBe(4);
            const h = seams[0];
            const pts = tessellateHalfEdge(h, 1e-3 * s.scale, mesh);
            const at = pts[Math.floor(pts.length / 2)].clone();
            const before = mesh.getFaceHalfEdges(top, 0).length;
            mesh.splitEdge(h, at);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const hole = mesh.getFaceHalfEdges(mesh.faces.get(top.id)!, 0);
            expect(hole.length).toBe(before + 1);
            expect(hole.filter((x) => x.curve.type === 'patch-intersection').length).toBe(seams.length + 1);
            for (const x of hole) for (const p of tessellateHalfEdge(x, 1e-3 * s.scale, mesh)) {
                expect(offTop(s, p)).toBeLessThan(10 * exact(s));
            }
        }, T);
    });
});
