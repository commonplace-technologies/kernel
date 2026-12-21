/**
 * The region an Offset of a piece of a curved wall swept, by copy
 * (`SweptRegionCopy`): a decal's bump and a window's, out and in.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { tessellateHalfEdge } from './EdgeTessellation';
import { sweptRegionByCopy } from './SweptRegionCopy';
import { surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';
import { tagWindowPanesAsHostPatch } from './WindowPaneHostPatch';
import { computeFaceSurfaceArea } from './FaceArea';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const R = 5, H = 8, r = 1.2;

function bumped(d: number): { before: HalfEdgeMesh; after: HalfEdgeMesh } {
    const { mesh, wall } = buildMonogonSolid({ radius: R, height: H });
    const { disc } = imprintDevelopedCircle(mesh, wall, [0.4, 0.5], r);
    const before = mesh.clone();
    const out: { topFace?: Face } = {};
    mesh.extrudeFace(disc, d, out);
    return { before, after: mesh };
}

describe('sweptRegionByCopy — a decal bump on a cylinder', () => {
    for (const d of [0.8, -0.6]) {
        it(`d = ${d}: a closed solid, every face on its surface, the volume between the wall and the offset`, () => {
            const { before, after } = bumped(d);
            const region = sweptRegionByCopy(after, before)!;
            expect(region).not.toBeNull();
            expect(validateMesh(region, '+1', { expectClosed: true, checkLoopMembership: true })).toEqual([]);
            const kinds = [...region.faces.values()].map((f) => f.surface.kind).sort();
            expect(kinds).toEqual(['trimmed-rail', 'trimmed-rail', 'trimmed-rail']);
            const want = Math.PI * r * r * (Math.abs(d) + Math.sign(d) * d * d / (2 * R));
            expect(computeSignedVolume(region)).toBeCloseTo(want, 2);
            // Every edge point on the wall (ρ = R) or on its offset (ρ = R + d).
            for (const h of region.halfEdges.values()) {
                for (const p of tessellateHalfEdge(h, 1e-3, region)) {
                    const rho = Math.hypot(p.x, p.y);
                    const onOne = Math.min(Math.abs(rho - R), Math.abs(rho - R - d));
                    if (h.curve.type !== 'line') expect(onOne).toBeLessThan(1e-9 * H);
                }
            }
            void Vector3;
        });
    }
});

function windowBumped(d: number): { before: HalfEdgeMesh; after: HalfEdgeMesh; paneArea: number } {
    const { mesh, wall } = buildMonogonSolid({ radius: R, height: H });
    const corners = [[0.3, 0.3], [0.45, 0.3], [0.45, 0.7], [0.3, 0.7]].map(([u, v]) => mesh.addVertex(surfaceAt(wall, u, v)));
    const had = new Set(mesh.faces.keys());
    for (let i = 0; i < 4; i++) {
        for (const he of sketchDrawSegment(mesh, corners[i], corners[(i + 1) % 4])) retagEdgeAsSurfaceTrim(mesh, he, mesh.faces.get(wall.id)!);
    }
    const pane = [...mesh.faces.values()].find((f) => !had.has(f.id))!;
    tagWindowPanesAsHostPatch(mesh, mesh.faces.get(wall.id)!, [pane]);
    const paneArea = computeFaceSurfaceArea(mesh, pane);
    const before = mesh.clone();
    const out: { topFace?: Face } = {};
    mesh.extrudeFace(pane, d, out);
    return { before, after: mesh, paneArea };
}

describe('sweptRegionByCopy — a window bump on a cylinder', () => {
    for (const d of [0.8, -0.6]) {
        it(`d = ${d}: a closed solid whose base is the pane, on the wall`, () => {
            const { before, after, paneArea } = windowBumped(d);
            const region = sweptRegionByCopy(after, before)!;
            expect(region).not.toBeNull();
            expect(validateMesh(region, '+1', { expectClosed: true, checkLoopMembership: true })).toEqual([]);
            expect(computeSignedVolume(region)).toBeGreaterThan(0);
            const base = [...region.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail');
            expect(base).toHaveLength(1);
            expect(computeFaceSurfaceArea(region, base[0])).toBeCloseTo(paneArea, 7);
            for (const h of region.getFaceHalfEdges(base[0])) {
                for (const p of tessellateHalfEdge(h, 1e-3, region)) expect(Math.abs(Math.hypot(p.x, p.y) - R)).toBeLessThan(1e-9 * H);
            }
        });
    }
});
