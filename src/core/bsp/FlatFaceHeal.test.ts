/**
 * Bake's flat-face pass on exact results (`unifyFlatFaces`): flat faces
 * come out `planar`, faces on one plane that share an edge come out one
 * face, and faces on different planes keep their edge (DeepCAD 0057).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { unifyFlatFaces, withFlatFacesUnified } from './FlatFaceHeal';

beforeAll(async () => {
    await Promise.all([
        loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(),
    ]);
});

const prism = (corners: number[][], depth: number): HalfEdgeMesh => {
    const m = new HalfEdgeMesh();
    addPolygonPrismShell(m, corners.map(([x, y]) => new Vector3(x, y, 0)), depth);
    return m;
};

const kinds = (m: HalfEdgeMesh): string[] => [...new Set([...m.faces.values()].map((f) => f.surface.kind))].sort();

describe('unifyFlatFaces', () => {
    it('a sketch with a point part-way along an edge: its two walls on one plane become one (DeepCAD 0032, 0084)', () => {
        // The pentagon's edge y = 0 runs through (1, 0): two walls on one plane.
        const a = prism([[0, 0], [1, 0], [2, 0], [2, 1], [0, 1]], 1);
        const b = new HalfEdgeMesh();
        addCuboidShell(b, { min: new Vector3(1.5, 0.25, 0.5), max: new Vector3(3, 0.75, 1.5) });
        const r = exactBoolean(a, b, 'union');
        expect(r.kind).toBe('exact');
        if (r.kind !== 'exact') return;
        const wallsAtY0 = (m: HalfEdgeMesh) => [...m.faces.values()].filter((f) => {
            const vs = m.getFaceVertices(f);
            return vs.every((p) => Math.abs(p.position.y) < 1e-12);
        }).length;
        expect(wallsAtY0(r.mesh)).toBe(2);
        expect(kinds(r.mesh)).toContain('ruled');
        const volume = computeSignedVolume(r.mesh);

        const out = withFlatFacesUnified(r.mesh);
        expect(out).not.toBe(r.mesh);
        expect(validateMesh(out, '+1', { expectClosed: true })).toEqual([]);
        expect(wallsAtY0(out)).toBe(1);
        expect(kinds(out)).toEqual(['planar']);
        expect(out.faces.size).toBe(r.mesh.faces.size - 1);
        // The point along the edge goes with the wall between.
        expect([...out.vertices.values()].some((p) => p.position.x === 1 && p.position.y === 0)).toBe(false);
        expect(Math.abs(computeSignedVolume(out) - volume)).toBeLessThan(1e-12);
        // The result as the engine gave it is not changed.
        expect(wallsAtY0(r.mesh)).toBe(2);
    });

    it('walls 0.28° apart keep their edge (DeepCAD 0057)', () => {
        const [x0, x1, x2, y0, y1, y2] = [-0.0617005, 0.01555053, 0.06621517, -0.07537253, -0.0347405, -0.07562335];
        const depth = 0.0762;
        const r = exactBoolean(prism([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], depth), prism([[x1, y0], [x2, y2], [x1, y1]], depth), 'union');
        expect(r.kind).toBe('exact');
        if (r.kind !== 'exact') return;
        expect(r.mesh.faces.size).toBe(7);
        const { merged } = unifyFlatFaces(r.mesh);
        expect(merged).toBe(0);
        expect(r.mesh.faces.size).toBe(7);
        expect(kinds(r.mesh)).toEqual(['planar']);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('leaves a warped face ruled', () => {
        const m = prism([[0, 0], [1, 0], [1, 1], [0, 1]], 1);
        const g = [...m.faces.values()].find((x) => x.surface.kind === 'ruled' && m.getFaceVertices(x).length === 4)!;
        // Move one corner off the face's plane: the quad is a twisted ruled face (ADR-003).
        m.getFaceVertices(g)[0].position.add(new Vector3(0.01, 0.013, 0.017));
        unifyFlatFaces(m);
        expect(g.surface.kind).toBe('ruled');
    });
});
