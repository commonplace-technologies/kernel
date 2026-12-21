/**
 * ADR-026 §G — what a re-fitted result can then be used for: general
 * (tilted) cuts, save / load, picking, a second Boolean, a rigid move;
 * and what still falls back to the faceted band. The live composer taking
 * it as a solid is tested beside that composer, in the host app.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { raycastFace } from '../half-edge/RuledSurface';
import { analyzeEditOnFace as analyzeEdit } from '../half-edge/FaceKindInvariantPolicy';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { meshDifference } from './MeshBoolean';
import { tessellateMeshForBsp } from './TessellationGateway';
import { buildBspTree, classifyPointAgainstBspTree } from './BspTree';
import type { TrimmedRailRefitReport } from './TrimmedRailRefit';
import {
    monogonHost, localBox, refit, expectOnSurface, openSoupEdges, cylinderAreaInBox,
} from './TrimmedRailRefit.testutil';

const T = 120_000;
beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const cylinder = () => monogonHost('cylinder', { radius: 5, height: 8 });
const TILTED = new Matrix4().makeRotationAxis(new Vector3(1, 0.4, 0.2).normalize(), 0.45);
/** A notch through the top rim, clear of the seam: a `trimmed-rail` wall. */
const RIM_MIN = new Vector3(-1.5, 3, 4.8), RIM_MAX = new Vector3(1.5, 7, 10.4);

describe('ADR-026 §G — a cutter that follows neither a ruling nor a section', () => {
    it('a tilted cuboid cuts the wall in four ellipses (ADR-106 Q4), every vertex on the surface', () => {
        const host = cylinder();
        const box = localBox(host, new Vector3(-1.5, 3, 2), new Vector3(1.5, 7, 6), TILTED);
        const { mesh, faceted, report } = refit(host, box);
        expect(report.bailed).toEqual([]);
        expectOnSurface(host, mesh, faceted, 0, report);
        const wall = mesh.faces.get(report.refitted[0].faceId)!;
        // Each cutter face's plane cuts the cylinder in an ellipse: one
        // edge per face, not the Boolean's chain of chords.
        const rim = mesh.getFaceHalfEdges(wall, 0);
        expect(rim.map((h) => h.curve.type)).toEqual(['ellipse', 'ellipse', 'ellipse', 'ellipse']);
        // … and the cutter's faces stayed flat: each vertex moved WITHIN them.
        for (const face of mesh.faces.values()) {
            if (face === wall || face.surface.kind === 'trimmed-rail') continue;
            const verts = mesh.getFaceVertices(face, 'outer').map((v) => v.position);
            if (verts.length < 4) continue;
            const n = new Vector3();
            for (let i = 0; i < verts.length; i++) {
                const a = verts[i], b = verts[(i + 1) % verts.length];
                n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y);
            }
            n.normalize();
            for (const p of verts) expect(Math.abs(n.dot(p.clone().sub(verts[0])))).toBeLessThan(1e-9 * host.scale);
        }
        expect(report.maxSnap).toBeGreaterThan(1e-5);
        expect(report.maxSnap).toBeLessThan(2e-3 * host.radius);
    }, T);

    it('a tilted cuboid through the rim gives a trimmed-rail face', () => {
        const host = cylinder();
        const { mesh, faceted, report } = refit(host, localBox(host, RIM_MIN, RIM_MAX, TILTED));
        expect(report.refitted.map((r) => r.kind)).toEqual(['trimmed-rail']);
        expectOnSurface(host, mesh, faceted, 0, report);
    }, T);
});

describe('ADR-026 §G — a trimmed-rail face downstream', () => {
    const build = () => {
        const host = cylinder();
        const { mesh, report } = refit(host, localBox(host, RIM_MIN, RIM_MAX));
        const wall = mesh.faces.get(report.refitted[0].faceId)!;
        expect(wall.surface.kind).toBe('trimmed-rail');
        return { host, mesh, wall };
    };

    it('save / load: the rails travel by value, and the JSON is a fixed point', () => {
        const { host, mesh, wall } = build();
        const json = mesh.toJSON();
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(JSON.stringify(json)));
        expect(validateMesh(loaded, '+1', { expectClosed: true })).toEqual([]);
        const again = loaded.faces.get(wall.id)!;
        expect(again.surface.kind).toBe('trimmed-rail');
        expect(computeFaceSurfaceArea(loaded, again)).toBeCloseTo(computeFaceSurfaceArea(mesh, wall), 9);
        expect(JSON.stringify(loaded.toJSON())).toBe(JSON.stringify(json));
        const exact = 2 * Math.PI * 5 * 8 - cylinderAreaInBox(host, RIM_MIN, RIM_MAX);
        expect(Math.abs(computeFaceSurfaceArea(loaded, again) - exact) / exact).toBeLessThan(1e-5);
    }, T);

    it('pick: a ray meets the wall on the cylinder, and passes through the notch', () => {
        const { host, mesh, wall } = build();
        const verts = mesh.getFaceVertices(wall, 'outer');
        const hit = new Vector3();
        // Below the notch, from outside along −y: the near side of the wall.
        expect(raycastFace(wall, verts, new Ray(new Vector3(0, 20, 2), new Vector3(0, -1, 0)), hit)).toBe(true);
        expect(hit.y).toBeGreaterThan(0);
        expect(Math.abs(host.offWall(hit))).toBeLessThan(1.5 * 0.005);
        // Through the notch: the wall is not there, so the hit is the FAR side.
        expect(raycastFace(wall, verts, new Ray(new Vector3(0, 20, 7), new Vector3(0, -1, 0)), hit)).toBe(true);
        expect(hit.y).toBeLessThan(0);
        // Above the solid: nothing.
        expect(raycastFace(wall, verts, new Ray(new Vector3(0, 20, 9), new Vector3(0, -1, 0)), hit)).toBe(false);
    }, T);

    it('a re-fitted FRUSTUM is a sound BSP operand: no wall facet faces into the solid, and it cuts again (slice 4)', () => {
        // On a cone each column's flat facet is a trapezoid, and a thin
        // triangle that is counter-clockwise in (u, v) can be clockwise in
        // space. One such needle, beside the notch's corner, faced into
        // the solid: the soup still closed, the BSP tree read the whole
        // notch as solid, and a second Boolean came back open.
        const host = monogonHost('frustum', { radius: 5, height: 8, taper: 0.6 });
        const { mesh } = refit(host, localBox(host, new Vector3(-1.5, 2, 4), new Vector3(1.5, 10, 10.4)));
        const polys = tessellateMeshForBsp(mesh, 'A');
        const tree = buildBspTree(polys)!;
        // Inside the notch (void) and beside it (solid), clear of the wall.
        for (const [x, y, z, want] of [
            [0.3, 2.4, 6, 'out'], [-1.2, 2.2, 4.5, 'out'], [1.4, 2.05, 7.5, 'out'],
            [0.3, 1.6, 6, 'in'], [-1.8, 2.4, 6, 'in'], [0.3, 2.4, 3.6, 'in'],
        ] as const) {
            expect(classifyPointAgainstBspTree(new Vector3(x, y, z), tree)).toBe(want);
        }
        // Every wall facet's normal has an outward radial part.
        for (const q of polys) {
            if (q.sourceFace?.sourceKind !== 'ruled') continue;
            const c = q.vertices.reduce((s, v) => s.add(v), new Vector3()).divideScalar(q.vertices.length);
            expect(q.normal.dot(new Vector3(c.x, c.y, 0).normalize())).toBeGreaterThan(0);
        }
        const second = localBox(host, new Vector3(-1.5, -10, 5), new Vector3(1.5, -2, 10.4));
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
        const r = meshDifference(mesh, second, { refitCurvedFaces: true, refitReport: report });
        if (!r.ok) throw new Error(`second Boolean failed: ${r.detail}`);
        expect(report.bailed).toEqual([]);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect([...r.mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail').length).toBe(1);
        expect(openSoupEdges(r.mesh)).toBe(0);
    }, T);

    it('a second Boolean takes the trimmed-rail wall as an operand and re-fits it again', () => {
        const { host, mesh } = build();
        const second = localBox(host, new Vector3(-7, -1.2, 1), new Vector3(-3, 1.2, 3.5));
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
        const r = meshDifference(mesh, second, { refitCurvedFaces: true, refitReport: report });
        const faceted = meshDifference(mesh, second);
        if (!r.ok || !faceted.ok) throw new Error('second Boolean failed');
        expect(report.bailed).toEqual([]);
        expectOnSurface(host, r.mesh, faceted.mesh, 0, report);
        const wall = r.mesh.faces.get(report.refitted[0].faceId)!;
        expect(wall.surface.kind).toBe('trimmed-rail');
        expect(wall.innerLoops.length).toBe(1);
    }, T);

    it('a rigid move carries the rails with the vertices', () => {
        const { mesh, wall } = build();
        const area = computeFaceSurfaceArea(mesh, wall);
        const m = new Matrix4().makeRotationAxis(new Vector3(0.3, -0.5, 0.8).normalize(), 1.1).setPosition(40, -25, 12);
        bakeRigidTransform(mesh, m);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const moved = [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-rail')!;
        expect(computeFaceSurfaceArea(mesh, moved)).toBeCloseTo(area, 7);
    }, T);

    it('ADR-043: a boundary vertex cannot be dragged off the surface', () => {
        const { mesh, wall } = build();
        const vertex = wall.outerLoop!.vertex;
        const verdict = analyzeEdit(wall, { kind: 'translate-vertex', vertex, delta: new Vector3(0, 0, 0.5) }, mesh);
        expect(verdict.permitted).toBe('reject');
        expect(verdict.brokenInvariants[0].invariant).toBe('rail-surface-incidence');
        expect(analyzeEdit(wall, { kind: 'translate-vertex', vertex, delta: new Vector3() }, mesh).permitted).toBe('permit');
    }, T);

    it('rule 21 refuses a boundary vertex lifted off the surface, and a reversed loop', () => {
        const { mesh, wall } = build();
        const v = wall.outerLoop!.vertex;
        const keep = v.position.clone();
        v.position.addScaledVector(keep.clone().setZ(0).normalize(), 0.01);
        expect(validateMesh(mesh).some((e) => e.includes('trimmed-rail boundary vertex'))).toBe(true);
        v.position.copy(keep);
        expect(validateMesh(mesh)).toEqual([]);
        if (wall.surface.kind !== 'trimmed-rail') throw new Error('kind');
        const rails = wall.surface.rails;
        wall.surface = { ...wall.surface, rails: { railA: rails.railB, railB: rails.railA } };
        expect(validateMesh(mesh).some((e) => e.includes('not counter-clockwise in (u, v)'))).toBe(true);
    }, T);
});

