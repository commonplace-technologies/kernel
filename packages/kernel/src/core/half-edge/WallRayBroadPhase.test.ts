/**
 * The wall-distance broad phase (`WallRayBroadPhase`) never changes the
 * answer: on solids with every kind of face it bounds (flat, ruled,
 * Bézier walls, a `trimmed-rail` region, bicubic and NURBS patches whole
 * and trimmed) and one it does not (a tangent developable), the nearest
 * hit of a ray walked nearest-box-first, stopping past the best hit, is
 * the nearest hit of every face picked.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Box3, Ray, Vector3 } from '../math/linear';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { raycastFace } from './RuledSurface';
import { maxInwardOffset } from './OffsetPlan';
import { offsetFaceNormal } from './OffsetFaceBoundary';
import { faceSurfaceBoxes, walkWallCandidates, wallCandidates } from './WallRayBroadPhase';
import { FRAMES, bicubicDomeBox, frameBox, nurbsDomeBox, tangentDevelopableBox } from '../bsp/GridSolids.testutil';
import { bezierWallPrism } from '../bsp/BezierWallSolids.testutil';
import { localBox, monogonHost, refit } from '../bsp/TrimmedRailRefit.testutil';
import { meshDifference } from '../bsp/MeshBoolean';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const T = 120_000;

/** A small seeded generator, so a failure reproduces. */
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function fixtures(): { name: string; mesh: HalfEdgeMesh }[] {
    const f = FRAMES[0];
    const cylinder = monogonHost('cylinder', { radius: 5, height: 8 });
    const notched = meshDifference(nurbsDomeBox(f).mesh, frameBox(f, new Vector3(3.2, 1, 1), new Vector3(5, 2, 12)), { refitCurvedFaces: true });
    if (!notched.ok) throw new Error('notch failed');
    return [
        { name: 'cylinder', mesh: cylinder.mesh },
        { name: 'notched cylinder (trimmed-rail)', mesh: refit(cylinder, localBox(cylinder, new Vector3(-1.5, 3, 4.8), new Vector3(1.5, 7, 10.4))).mesh },
        { name: 'bicubic dome', mesh: bicubicDomeBox(f).mesh },
        { name: 'rational bicubic dome', mesh: bicubicDomeBox(FRAMES[1], true).mesh },
        { name: 'NURBS dome', mesh: nurbsDomeBox(f).mesh },
        { name: 'notched NURBS dome (trimmed-patch)', mesh: notched.mesh },
        { name: 'tangent developable', mesh: tangentDevelopableBox(f).mesh },
        { name: 'rational Bézier wall', mesh: bezierWallPrism(f, 'rational-bezier-cubic').mesh },
        { name: 'general Bézier wall', mesh: bezierWallPrism(FRAMES[1], 'bezier-general').mesh },
    ];
}

/** The nearest hit of `ray` over every face: brute force, and walked nearest box first. */
function nearest(mesh: HalfEdgeMesh, ray: Ray): { brute: number; walked: number; picks: number } {
    const hit = new Vector3();
    let brute = Infinity;
    for (const face of mesh.faces.values()) {
        const verts = mesh.getFaceVertices(face, 'outer');
        if (verts.length === 0) continue;
        if (raycastFace(face, verts, ray, hit)) brute = Math.min(brute, hit.distanceTo(ray.origin));
    }
    // A face nobody is pushing: every face is a candidate.
    const walls = wallCandidates(mesh, { id: '' } as never);
    let walked = Infinity, picks = 0;
    walkWallCandidates(walls, ray, null, ({ face, verts }, enter) => {
        if (enter > walked) return false;
        picks++;
        if (raycastFace(face, verts, ray, hit)) walked = Math.min(walked, hit.distanceTo(ray.origin));
        return true;
    });
    return { brute, walked, picks };
}

describe('Wall-ray broad phase', () => {
    it('bounds every kind of face it knows, and only those', () => {
        const kinds = new Map<string, boolean>();
        for (const { mesh } of fixtures()) {
            for (const face of mesh.faces.values()) kinds.set(face.surface.kind, faceSurfaceBoxes(face) !== null || (kinds.get(face.surface.kind) ?? false));
        }
        expect(kinds.get('planar')).toBe(true);
        expect(kinds.get('ruled')).toBe(true);
        expect(kinds.get('trimmed-rail')).toBe(true);
        expect(kinds.get('rational-bezier-bicubic-patch')).toBe(true);
        expect(kinds.get('nurbs-surface-bicubic')).toBe(true);
        expect(kinds.get('trimmed-patch')).toBe(true);
        expect(kinds.get('tangent-developable')).toBe(false);
    }, T);

    it('finds the same nearest hit as picking every face', () => {
        const next = rng(7);
        for (const { name, mesh } of fixtures()) {
            const bounds = new Box3();
            for (const v of mesh.vertices.values()) bounds.expandByPoint(v.position);
            const size = bounds.getSize(new Vector3()).length();
            const center = bounds.getCenter(new Vector3());
            let hits = 0;
            for (let i = 0; i < 150; i++) {
                const o = new Vector3(next() - 0.5, next() - 0.5, next() - 0.5).multiplyScalar(1.2 * size).add(center);
                // Half the rays aimed through the middle, so most of them hit.
                const d = i % 2 === 0
                    ? center.clone().add(new Vector3(next() - 0.5, next() - 0.5, next() - 0.5).multiplyScalar(0.3 * size)).sub(o)
                    : new Vector3(next() - 0.5, next() - 0.5, next() - 0.5);
                if (!(d.lengthSq() > 0)) continue;
                const ray = new Ray(o, d.normalize());
                const r = nearest(mesh, ray);
                expect(r.walked, `${name}, ray ${i}`).toBe(r.brute);
                if (r.brute < Infinity) hits++;
            }
            expect(hits, name).toBeGreaterThan(30);
        }
    }, T);
    it('a wall distance asked only within a bound gives the same capped answer (a cutter\'s lift)', () => {
        for (const { name, mesh } of fixtures()) {
            for (const face of mesh.faces.values()) {
                const n = offsetFaceNormal(mesh, face);
                if (!(n.lengthSq() > 0)) continue;
                n.normalize();
                for (const outward of [false, true]) {
                    const dir = outward ? n.clone().negate() : n;
                    const full = maxInwardOffset(mesh, face, dir);
                    for (const margin of [0.05, 0.5, 2]) {
                        const capped = maxInwardOffset(mesh, face, dir, 2 * margin);
                        expect(Math.min(margin, 0.5 * capped), `${name} ${face.id} ${outward} ${margin}`).toBe(Math.min(margin, 0.5 * full));
                    }
                }
            }
        }
    }, T);
});
