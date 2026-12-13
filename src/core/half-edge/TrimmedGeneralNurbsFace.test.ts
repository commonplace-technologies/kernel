/**
 * ADR-127 G2 — a trimmed patch on a NURBS surface of degree (3, 5): the
 * same fixture as `TrimmedNurbsFace.test.ts` (a bump trimmed to a square
 * of its domain, a square hole), on a surface the bicubic kind cannot
 * hold. Its edges are the surface's own iso-curves, of degree 3 along u
 * and 5 along v (`bezier-general`), cut by de Casteljau: exact.
 *
 * Truth is the fixture's own surface, by de Casteljau
 * (`TrimmedGeneralNurbsFace.testutil.ts`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { faceFillTriangles } from './FaceFillTriangles';
import { computeFaceSurfaceArea } from './FaceArea';
import type { NurbsSurfaceFaceSurface, TrimmedPatchFaceSurface } from './FaceSurface';
import type { NurbsSurface } from '../math/NurbsSurfaceMath';
import { gridPoint, projectToGrid } from '../math/GridSurface';
import { gridControlPoints } from './TrimmedPatchCore';
import { intersectAndImprint } from './Imprint';
import { handFace } from '../math/CurveSurfaceIntersection.testutil';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { HOLE, SIZE, buildGeneralBump as build, generalBump as bump, generalBumpPoint as pointAt } from './TrimmedGeneralNurbsFace.testutil';
import { setEdgeCurve } from './RadialRingCore';
import { rewriteFaceSurface } from './EdgeCurveCopy';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

function areaByQuadrature(n: NurbsSurface, hole: boolean): number {
    const N = 192, h = 1e-6;
    let sum = 0;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        const u = 0.2 + ((i + 0.5) * 0.6) / N, v = 0.2 + ((j + 0.5) * 0.6) / N;
        if (hole && u > HOLE[0] && u < HOLE[1] && v > HOLE[0] && v < HOLE[1]) continue;
        const su = pointAt(n, u + h, v).sub(pointAt(n, u - h, v)).divideScalar(2 * h);
        const sv = pointAt(n, u, v + h).sub(pointAt(n, u, v - h)).divideScalar(2 * h);
        sum += su.cross(sv).length() * (0.6 / N) ** 2;
    }
    return sum;
}

describe('ADR-127 G2 — a trimmed patch on a degree (3, 5) NURBS surface', () => {
    it('evaluates the surface at its own degree', () => {
        const nurbs = bump();
        const g: NurbsSurfaceFaceSurface = { kind: 'nurbs-surface', surface: nurbs };
        for (const [u, v] of [[0.1, 0.9], [0.5, 0.5], [0.73, 0.21]]) {
            expect(gridPoint(g, u, v).distanceTo(pointAt(nurbs, u, v))).toBeLessThan(1e-12 * SIZE);
            const pr = projectToGrid(g, pointAt(nurbs, u, v));
            expect(pr.dist).toBeLessThan(1e-9 * SIZE);
        }
    });

    it('builds one trimmed-patch face, validator-clean, with a hole', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = build(mesh, true);
        expect(mesh.faces.size).toBe(1);
        expect(face.innerLoops.length).toBe(1);
        expect((face.surface as TrimmedPatchFaceSurface).patch.kind).toBe('nurbs-surface');
        expect(validateMesh(mesh, '+1', { expectClosed: false })).toEqual([]);
    });

    it('save / load is byte-exact and keeps the degrees', () => {
        const mesh = new HalfEdgeMesh();
        build(mesh, true);
        const text = JSON.stringify(mesh.toJSON());
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(text));
        expect(JSON.stringify(loaded.toJSON())).toBe(text);
        const f = [...loaded.faces.values()][0];
        const g = (f.surface as TrimmedPatchFaceSurface).patch;
        expect(g.kind === 'nurbs-surface' && [g.surface.degreeU, g.surface.degreeV]).toEqual([3, 5]);
        expect(validateMesh(loaded, '+1', { expectClosed: false })).toEqual([]);
    });

    it('a malformed surface loads as planar, never throws', () => {
        const mesh = new HalfEdgeMesh();
        build(mesh, false);
        const json = mesh.toJSON() as unknown as { faces: { surface: { patch: { degreeV: number } } }[] };
        json.faces[0].surface.patch.degreeV = 12;
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(json as unknown as Parameters<HalfEdgeMesh['fromJSON']>[0]);
        expect([...loaded.faces.values()][0].surface.kind).toBe('planar');
    });

    it('the fill is on the surface, inside the trim and out of the hole', () => {
        const mesh = new HalfEdgeMesh();
        const { nurbs, face } = build(mesh, true);
        const g = (face.surface as TrimmedPatchFaceSurface).patch;
        const pos = faceFillTriangles(mesh, face)!;
        expect(pos.length).toBeGreaterThan(9 * 20);
        let area = 0;
        for (let i = 0; i < pos.length; i += 9) {
            const t = [0, 3, 6].map((k) => new Vector3(pos[i + k], pos[i + k + 1], pos[i + k + 2]));
            const { u, v } = projectToGrid(g, t[0].clone().add(t[1]).add(t[2]).divideScalar(3));
            expect(u > 0.2 - 1e-9 && u < 0.8 + 1e-9 && v > 0.2 - 1e-9 && v < 0.8 + 1e-9).toBe(true);
            expect(u > HOLE[0] && u < HOLE[1] && v > HOLE[0] && v < HOLE[1]).toBe(false);
            for (const p of t) expect(projectToGrid(g, p).dist).toBeLessThan(1e-9 * SIZE);
            area += t[1].clone().sub(t[0]).cross(t[2].clone().sub(t[0])).length() / 2;
        }
        const truth = areaByQuadrature(nurbs, true);
        expect(Math.abs(area - truth) / truth).toBeLessThan(2e-3);
    });

    it('the area is the surface integral over the trimmed region', () => {
        const mesh = new HalfEdgeMesh();
        const { nurbs, face } = build(mesh, true);
        const truth = areaByQuadrature(nurbs, true);
        expect(Math.abs(computeFaceSurfaceArea(mesh, face) - truth) / truth).toBeLessThan(1e-4);
    });

    it('a transform moves the surface with the vertices and keeps the face valid', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = build(mesh, true);
        const m = new Matrix4().makeRotationZ(0.7).setPosition(3, -2, 5);
        for (const v of mesh.vertices.values()) v.position.applyMatrix4(m);
        for (const he of mesh.halfEdges.values()) {
            if (he.curve.type === 'bezier-general' && he.twin && he.id < he.twin.id) setEdgeCurve(he, { ...he.curve, controls: he.curve.controls.map((c) => c.clone().applyMatrix4(m)) });
        }
        rewriteFaceSurface<TrimmedPatchFaceSurface>(face, (x) => { for (const p of gridControlPoints(x.patch, true)) p.applyMatrix4(m); });
        expect(validateMesh(mesh, '+1', { expectClosed: false })).toEqual([]);
    });

    it('a plate across it cuts it into trimmed patches on the same surface, joined by the exact intersection', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = build(mesh, false);
        // A vertical plate x = 4.4 through the bump, well past it in y and z.
        const x = 4.4;
        const plate = handFace(mesh, [new Vector3(x, -2, -5), new Vector3(x, 12, -5), new Vector3(x, 12, 8), new Vector3(x, -2, 8)], () => ({ kind: 'planar' }));
        const r = intersectAndImprint(mesh, plate, face);
        const onPatch = r.cut.find((c) => c.faceId === face.id)!;
        expect(onPatch.pieces.length).toBe(2);
        for (const piece of onPatch.pieces) {
            expect(piece.surface.kind).toBe('trimmed-patch');
            expect((piece.surface as TrimmedPatchFaceSurface).patch.kind).toBe('nurbs-surface');
        }
        expect(onPatch.edges.length).toBeGreaterThan(0);
        const g = (onPatch.pieces[0].surface as TrimmedPatchFaceSurface).patch;
        for (const he of onPatch.edges) {
            expect(he.curve.type).not.toBe('line');
            expect(Math.abs(he.vertex.position.x - x)).toBeLessThan(1e-9 * SIZE);
            expect(projectToGrid(g, he.vertex.position).dist).toBeLessThan(1e-9 * SIZE);
        }
        expect(validateMesh(mesh, '+1', { expectClosed: false })).toEqual([]);
    });
});
