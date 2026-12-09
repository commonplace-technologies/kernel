/**
 * ADR-118 — exact point-in-solid and interior sample points.
 *
 * Classifies points against a cube, a cylinder (ruled wall on arc rails),
 * and a sphere, a torus and a dome made by revolve (rational patch walls),
 * including points on the surface and rays cast exactly through vertices
 * and edges (the classifier must notice and re-cast); and takes interior
 * sample points of a face with a hole, a trimmed patch with a hole, and a
 * ruled wall.
 */
import '../kernel';
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import {
    CLASSIFY_DIRECTIONS, classifyPointInSolid, interiorSamplePoint, shellBoundaryTest, shellClassifier, trimBoundary, type SolidClassification, type SolidSide,
} from './ExactSolidClassify';
import { cylinder, dome, sphere, torus } from './RevolvedSolids.testutil';
import { buildWindowedBox } from './InscribedThroughCut.testutil';
import { FRAMES, L_FOOTPRINT, buildPrism } from './ConcavePrismFixtures.testutil';
import { buildTrimmedBump, bumpPoint } from './TrimmedNurbsFace.testutil';
import { faceModel, intersectCurveFace } from '../math/CurveSurfaceIntersection';
import { loopContains, preparedRegionContains, regionInDomain, type Loop2, type Region } from '../math/FaceTrimRegion';
import { TOLERANCES } from '../math/KernelTolerances';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

function side(r: SolidClassification): SolidSide | string {
    return r.kind === 'classified' ? r.side : `refused: ${r.reason} (${r.message})`;
}

function cube(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: v(0, 0, 0), max: v(2, 2, 2) });
    return mesh;
}

/** Points just inside / outside a closed form, `eps` off its surface. */
const EPS = 1e-5;

describe('classifyPointInSolid — cube', () => {
    const mesh = cube();

    it('classifies points inside, outside, and on', () => {
        expect(side(classifyPointInSolid(mesh, v(1, 1, 1)))).toBe('in');
        expect(side(classifyPointInSolid(mesh, v(0.3, 1.7, 0.2)))).toBe('in');
        expect(side(classifyPointInSolid(mesh, v(3, 1, 1)))).toBe('out');
        expect(side(classifyPointInSolid(mesh, v(1, 1, 2 + EPS)))).toBe('out');
        expect(side(classifyPointInSolid(mesh, v(1, 1, 2 - EPS)))).toBe('in');
        // On a face, an edge, a vertex.
        expect(side(classifyPointInSolid(mesh, v(1, 1, 2)))).toBe('on');
        expect(side(classifyPointInSolid(mesh, v(1, 0, 2)))).toBe('on');
        expect(side(classifyPointInSolid(mesh, v(2, 2, 2)))).toBe('on');
        expect(side(classifyPointInSolid(mesh, v(0.5, 0, 0.7)))).toBe('on');
    });

    it('re-casts a ray that passes exactly through a vertex', () => {
        // From the center along the diagonal: through the corner (2, 2, 2).
        const r = classifyPointInSolid(mesh, v(1, 1, 1), { directions: [v(1, 1, 1), ...CLASSIFY_DIRECTIONS] });
        expect(r.kind === 'classified' && r.side).toBe('in');
        expect(r.kind === 'classified' && r.rays).toBe(2);
        // From outside, through two corners.
        const o = classifyPointInSolid(mesh, v(-1, -1, -1), { directions: [v(1, 1, 1), ...CLASSIFY_DIRECTIONS] });
        expect(o.kind === 'classified' && o.side).toBe('out');
    });

    it('re-casts a ray that passes exactly through an edge', () => {
        // From the center to the midpoint of the edge x = 2, z = 2.
        const r = classifyPointInSolid(mesh, v(1, 1, 1), { directions: [v(1, 0, 1), ...CLASSIFY_DIRECTIONS] });
        expect(r.kind === 'classified' && r.side).toBe('in');
        expect(r.kind === 'classified' && r.rays).toBe(2);
    });
});

describe('classifyPointInSolid — an L prism (concave, so rays from outside start in the box)', () => {
    // The L footprint [0,3]² less [1,3]², height 1.
    const mesh = buildPrism(L_FOOTPRINT, FRAMES[0]);

    it('classifies the notch as out and the arms as in', () => {
        expect(side(classifyPointInSolid(mesh, v(2, 2, 0.5)))).toBe('out');
        expect(side(classifyPointInSolid(mesh, v(2, 0.5, 0.5)))).toBe('in');
        expect(side(classifyPointInSolid(mesh, v(0.5, 2, 0.5)))).toBe('in');
        expect(side(classifyPointInSolid(mesh, v(1, 2, 0.5)))).toBe('on');
        expect(side(classifyPointInSolid(mesh, v(1, 1, 0.5)))).toBe('on');
    });

    it('re-casts a ray through the concave edge and a convex edge', () => {
        // From the notch along the diagonal: through the edge at (1, 1) and the one at (0, 0).
        const r = classifyPointInSolid(mesh, v(2, 2, 0.5), { directions: [v(-1, -1, 0), ...CLASSIFY_DIRECTIONS] });
        expect(r.kind === 'classified' && r.side).toBe('out');
        expect(r.kind === 'classified' && r.rays).toBe(2);
    });

    it('re-casts a ray through a vertex', () => {
        // From the notch to the top corner (1, 1, 1).
        const r = classifyPointInSolid(mesh, v(2, 2, 0.5), { directions: [v(-1, -1, 0.5), ...CLASSIFY_DIRECTIONS] });
        expect(r.kind === 'classified' && r.side).toBe('out');
        expect(r.kind === 'classified' && r.rays).toBe(2);
    });

    it('re-casts a ray lying in a face', () => {
        // Along the top plane z = 1 from the notch: it lies in the top face over x ∈ [0, 1].
        const o = classifyPointInSolid(mesh, v(2, 2, 1), { directions: [v(-1, 0, 0), ...CLASSIFY_DIRECTIONS] });
        expect(o.kind === 'classified' && o.side).toBe('out');
        expect(o.kind === 'classified' && o.rays).toBe(2);
    });
});

describe('classifyPointInSolid — determinism', () => {
    const mesh = cube();

    it('is deterministic', () => {
        const a = classifyPointInSolid(mesh, v(0.4, 0.9, 1.3));
        const b = classifyPointInSolid(mesh, v(0.4, 0.9, 1.3));
        expect(a).toEqual(b);
    });
});

describe('shellClassifier — one read of the shell for many points', () => {
    it('answers as classifyPointInSolid does, point by point, faces kept or not', () => {
        for (const mesh of [cube(), cylinder(1, 2), torus(3, 1)]) {
            const held = shellClassifier(mesh, {}, true);
            const plain = shellClassifier(mesh);
            for (let i = 0; i < 40; i++) {
                // A fixed spread of points through and around the shell.
                const p = v(4.5 * Math.sin(i * 1.7), 4.5 * Math.cos(i * 2.3), 1 + 1.6 * Math.sin(i * 0.9));
                const want = classifyPointInSolid(mesh, p);
                expect(held(p)).toEqual(want);
                expect(plain(p)).toEqual(want);
            }
        }
    });
});

describe('shellBoundaryTest — faces kept or not', () => {
    it('answers the same, point by point', () => {
        for (const mesh of [cube(), cylinder(1, 2), torus(3, 1)]) {
            const held = shellBoundaryTest(mesh, {}, true);
            const plain = shellBoundaryTest(mesh);
            if (typeof held === 'string' || typeof plain === 'string') throw new Error('unreadable shell');
            // Off the shell, and on it (the cylinder's wall and caps, the cube's top).
            const pts = [
                ...Array.from({ length: 40 }, (_, i) => v(4.5 * Math.sin(i * 1.7), 4.5 * Math.cos(i * 2.3), 1 + 1.6 * Math.sin(i * 0.9))),
                v(Math.SQRT1_2, Math.SQRT1_2, 0.4), v(0.3, 0.2, 2), v(0.3, 0.2, 0), v(1, 1, 2), v(2, 1.5, 0.5),
            ];
            for (const p of pts) {
                const want = side(classifyPointInSolid(mesh, p)) === 'on';
                expect(held.on(p)).toBe(want);
                expect(plain.on(p)).toBe(want);
            }
        }
    });
});

describe('classifyPointInSolid — solids with curved faces', () => {
    it('a cylinder (ruled wall on arc rails)', () => {
        const mesh = cylinder(1, 2);
        expect(side(classifyPointInSolid(mesh, v(0, 0, 1)))).toBe('in');
        expect(side(classifyPointInSolid(mesh, v(1 - EPS, 0, 1)))).toBe('in');
        expect(side(classifyPointInSolid(mesh, v(1 + EPS, 0, 1)))).toBe('out');
        // Inside the box, outside the circle.
        expect(side(classifyPointInSolid(mesh, v(0.8, 0.8, 1)))).toBe('out');
        expect(side(classifyPointInSolid(mesh, v(Math.SQRT1_2, Math.SQRT1_2, 0.4)))).toBe('on');
        expect(side(classifyPointInSolid(mesh, v(0.3, 0.2, 2)))).toBe('on');
        // On the rim (an arc edge) and on a seam edge of the wall.
        expect(side(classifyPointInSolid(mesh, v(0, 1, 2)))).toBe('on');
        expect(side(classifyPointInSolid(mesh, v(1, 0, 1.3)))).toBe('on');
    });

    it('a cylinder: a ray through a rim vertex, and one tangent to the wall', () => {
        const mesh = cylinder(1, 2);
        // From the axis to the rim vertex (1, 0, 2).
        const b = classifyPointInSolid(mesh, v(0, 0, 1), { directions: [v(1, 0, 1), ...CLASSIFY_DIRECTIONS] });
        expect(b.kind === 'classified' && b.side).toBe('in');
        expect(b.kind === 'classified' && b.rays).toBe(2);
        // From a corner of the box outside the wall, tangent to it at 45°
        // (off every seam): the touch is not a crossing.
        const T = v(Math.SQRT1_2, Math.SQRT1_2, 1);
        const d = v(1, -1, 0).normalize();
        const c = classifyPointInSolid(mesh, T.clone().addScaledVector(d, -0.3), { directions: [d, ...CLASSIFY_DIRECTIONS] });
        expect(c.kind === 'classified' && c.side).toBe('out');
        expect(c.kind === 'classified' && c.rays).toBe(2);
    });

    it('a sphere (revolved patches)', () => {
        const mesh = sphere(2);
        expect(side(classifyPointInSolid(mesh, v(0, 0, 0)))).toBe('in');
        expect(side(classifyPointInSolid(mesh, v(0.3, -0.5, 1.1)))).toBe('in');
        const d = v(1, 2, 2).normalize();
        expect(side(classifyPointInSolid(mesh, d.clone().multiplyScalar(2 - EPS)))).toBe('in');
        expect(side(classifyPointInSolid(mesh, d.clone().multiplyScalar(2 + EPS)))).toBe('out');
        expect(side(classifyPointInSolid(mesh, d.clone().multiplyScalar(2)))).toBe('on');
        // Inside the box, outside the ball.
        expect(side(classifyPointInSolid(mesh, v(1.5, 1.5, 1.5)))).toBe('out');
        // The poles.
        expect(side(classifyPointInSolid(mesh, v(0, 0, 2)))).toBe('on');
        expect(side(classifyPointInSolid(mesh, v(0, 0, 2 - EPS)))).toBe('in');
    });

    it('a sphere: a ray through the pole, one along a seam, one tangent', () => {
        const mesh = sphere(2);
        const a = classifyPointInSolid(mesh, v(0, 0, 0), { directions: [v(0, 0, 1), ...CLASSIFY_DIRECTIONS] });
        expect(a.kind === 'classified' && a.side).toBe('in');
        expect(a.kind === 'classified' && a.rays).toBe(2);
        // Through the seam meridian at (2, 0, 0) in the equator plane.
        const b = classifyPointInSolid(mesh, v(0, 0, 0), { directions: [v(1, 0, 0), ...CLASSIFY_DIRECTIONS] });
        expect(b.kind === 'classified' && b.side).toBe('in');
        expect(b.kind === 'classified' && b.rays).toBe(2);
        // From a corner of the box, tangent to the ball inside a patch.
        const T = v(0.3, 0.5, 0.6).normalize().multiplyScalar(2);
        const d = v(1, 0, -0.5).normalize();
        const c = classifyPointInSolid(mesh, T.clone().addScaledVector(d, -1), { directions: [d, ...CLASSIFY_DIRECTIONS] });
        expect(side(c)).toBe('out');
    });

    it('a torus (revolved patches, genus 1)', () => {
        const mesh = torus(3, 1);
        expect(side(classifyPointInSolid(mesh, v(3, 0, 0)))).toBe('in');
        expect(side(classifyPointInSolid(mesh, v(-2.1, 2.1, 0.2)))).toBe('in');
        // The hole and the middle.
        expect(side(classifyPointInSolid(mesh, v(0, 0, 0)))).toBe('out');
        expect(side(classifyPointInSolid(mesh, v(1.5, 0.2, 0)))).toBe('out');
        expect(side(classifyPointInSolid(mesh, v(3, 0, 1 - EPS)))).toBe('in');
        expect(side(classifyPointInSolid(mesh, v(3, 0, 1 + EPS)))).toBe('out');
        expect(side(classifyPointInSolid(mesh, v(0, 4, 0)))).toBe('on');
        expect(side(classifyPointInSolid(mesh, v(0, 2, 0)))).toBe('on');
        // From the center along x: through the inner and outer equator
        // vertices on the seam (2, 0, 0) and (4, 0, 0).
        const a = classifyPointInSolid(mesh, v(0, 0, 0), { directions: [v(1, 0, 0), ...CLASSIFY_DIRECTIONS] });
        expect(a.kind === 'classified' && a.side).toBe('out');
        expect(a.kind === 'classified' && a.rays).toBe(2);
        // From inside the tube, tangent to the inner equator (an edge circle) at 45°.
        const T = v(Math.SQRT2, Math.SQRT2, 0);
        const d = v(1, -1, 0).normalize();
        const b = classifyPointInSolid(mesh, T.clone().addScaledVector(d, -1), { directions: [d, ...CLASSIFY_DIRECTIONS] });
        expect(b.kind === 'classified' && b.side).toBe('in');
        expect(b.kind === 'classified' && b.rays).toBe(2);
    });

    it('a dome (a hemisphere on its base disc)', () => {
        const mesh = dome(2);
        expect(side(classifyPointInSolid(mesh, v(0, 0, 1)))).toBe('in');
        expect(side(classifyPointInSolid(mesh, v(0.5, 0.5, EPS)))).toBe('in');
        expect(side(classifyPointInSolid(mesh, v(0.5, 0.5, -EPS)))).toBe('out');
        expect(side(classifyPointInSolid(mesh, v(1.6, 1.6, 0.5)))).toBe('out');
        expect(side(classifyPointInSolid(mesh, v(0.5, 0.5, 0)))).toBe('on');
        expect(side(classifyPointInSolid(mesh, v(2, 0, 0)))).toBe('on');
        expect(side(classifyPointInSolid(mesh, v(0, 0, 2)))).toBe('on');
        // Up the axis through the apex vertex.
        const a = classifyPointInSolid(mesh, v(0, 0, 1), { directions: [v(0, 0, 1), ...CLASSIFY_DIRECTIONS] });
        expect(a.kind === 'classified' && a.side).toBe('in');
        expect(a.kind === 'classified' && a.rays).toBe(2);
        // From a corner of the box along the base plane: it lies in the base face.
        const b = classifyPointInSolid(mesh, v(-1.9, 1.9, 0), { directions: [v(1, 0, 0), ...CLASSIFY_DIRECTIONS] });
        expect(b.kind === 'classified' && b.side).toBe('out');
        expect(b.kind === 'classified' && b.rays).toBe(2);
        // From the apex's side, tangent to the dome inside a patch.
        const T = v(0.3, 0.5, 0.6).normalize().multiplyScalar(2);
        const d = v(1, 0, -0.5).normalize();
        const c = classifyPointInSolid(mesh, T.clone().addScaledVector(d, -1), { directions: [d, ...CLASSIFY_DIRECTIONS] });
        expect(side(c)).toBe('out');
    });

    it('agrees with a grid of closed-form tests on every solid', () => {
        const cases: Array<{ mesh: HalfEdgeMesh; inside: (p: Vector3) => number; box: number }> = [
            { mesh: cylinder(1, 2), inside: (p) => Math.min(1 - Math.hypot(p.x, p.y), p.z, 2 - p.z), box: 2.5 },
            { mesh: sphere(2), inside: (p) => 2 - p.length(), box: 2.5 },
            { mesh: torus(3, 1), inside: (p) => 1 - Math.hypot(Math.hypot(p.x, p.y) - 3, p.z), box: 4.5 },
            { mesh: dome(2), inside: (p) => Math.min(2 - p.length(), p.z), box: 2.5 },
        ];
        for (const c of cases) {
            let checked = 0;
            for (let i = 0; i < 5; i++) {
                for (let j = 0; j < 5; j++) {
                    for (let k = 0; k < 5; k++) {
                        // An off-lattice grid, so points are not on the surface.
                        const p = v(-c.box + (2 * c.box * (i + 0.37)) / 5, -c.box + (2 * c.box * (j + 0.61)) / 5, -c.box + (2 * c.box * (k + 0.53)) / 5);
                        const s = c.inside(p);
                        if (Math.abs(s) < 1e-3) continue;
                        expect(side(classifyPointInSolid(c.mesh, p)), `${p.toArray()}`).toBe(s > 0 ? 'in' : 'out');
                        checked++;
                    }
                }
            }
            expect(checked).toBeGreaterThan(100);
        }
    });

    it('refuses rather than guess when no direction is clean', () => {
        const mesh = cube();
        const r = classifyPointInSolid(mesh, v(1, 1, 1), { directions: [v(1, 1, 1), v(1, 0, 1)] });
        expect(r.kind === 'refused' && r.reason).toBe('no-clean-ray');
    });
});

/** Is `p` on `face`'s exact surface and inside its trimmed region (a short segment through it along `n` pierces it inside)? */
function piercesInside(face: Face, p: Vector3, mesh: HalfEdgeMesh): boolean {
    for (const n of [v(0, 0, 1), v(1, 0, 0), v(0, 1, 0), v(0.3, 0.5, 0.8)]) {
        const res = intersectCurveFace({ type: 'line', start: p.clone().addScaledVector(n, -1e-3), end: p.clone().addScaledVector(n, 1e-3) }, face, { faces: mesh.faces });
        if (res.kind !== 'intersection' || res.overlaps.length) continue;
        const hit = res.points.find((q) => q.point.distanceTo(p) < 1e-9);
        if (hit) return hit.inside;
    }
    return false;
}

describe('interiorSamplePoint', () => {
    it('a planar face with a hole: on the plane, inside, clear of the window', () => {
        const mesh = new HalfEdgeMesh();
        const { cap } = buildWindowedBox(mesh, FRAMES[0]);
        const s = interiorSamplePoint(cap, { faces: mesh.faces });
        expect(s.kind).toBe('sample');
        if (s.kind !== 'sample') return;
        expect(s.space).toBe('plane');
        // The cap is z = 1 over [0, 3]², the window [1.2, 1.8] × [0.3, 0.7].
        const p = s.point.clone().applyMatrix4(FRAMES[0].matrix.clone().invert()).divideScalar(FRAMES[0].scale);
        expect(Math.abs(p.z - 1)).toBeLessThan(1e-9);
        const inWindow = p.x > 1.2 && p.x < 1.8 && p.y > 0.3 && p.y < 0.7;
        expect(inWindow).toBe(false);
        expect(p.x).toBeGreaterThan(0);
        expect(p.x).toBeLessThan(3);
        expect(p.y).toBeGreaterThan(0);
        expect(p.y).toBeLessThan(3);
        // Clear of every loop by a good margin (the best is ~0.9 of the box).
        expect(s.clearance).toBeGreaterThan(0.5 * FRAMES[0].scale);
        expect(piercesInside(cap, s.point, mesh)).toBe(true);
    });

    it('every frame of the windowed box', () => {
        for (const frame of FRAMES) {
            const mesh = new HalfEdgeMesh();
            const { cap, pane } = buildWindowedBox(mesh, frame);
            for (const face of [cap, pane]) {
                const s = interiorSamplePoint(face, { faces: mesh.faces });
                expect(s.kind).toBe('sample');
                if (s.kind === 'sample') expect(piercesInside(face, s.point, mesh)).toBe(true);
            }
        }
    });

    it('a trimmed patch piece with a hole: on the surface, inside, clear of the hole', () => {
        const mesh = new HalfEdgeMesh();
        const b = buildTrimmedBump(mesh, { lo: 0.2, hi: 0.8, hole: [0.4, 0.6] });
        const face = [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-patch')!;
        const s = interiorSamplePoint(face, { faces: mesh.faces });
        expect(s.kind).toBe('sample');
        if (s.kind !== 'sample') return;
        expect(s.space).toBe('uv');
        const [u, w] = s.at;
        // In the frame [0.2, 0.8]² minus the hole [0.4, 0.6]².
        expect(u > 0.2 && u < 0.8 && w > 0.2 && w < 0.8).toBe(true);
        expect(u > 0.4 && u < 0.6 && w > 0.4 && w < 0.6).toBe(false);
        expect(s.point.distanceTo(bumpPoint(b.nurbs, u, w))).toBeLessThan(1e-9);
        expect(s.clearance).toBeGreaterThan(0);
        expect(piercesInside(face, s.point, mesh)).toBe(true);
    });

    it('the walls of revolved solids (ruled and patch)', () => {
        for (const mesh of [cylinder(1, 2), sphere(2), torus(3, 1), dome(2)]) {
            for (const face of mesh.faces.values()) {
                const s = interiorSamplePoint(face, { faces: mesh.faces });
                expect(s.kind, `${face.surface.kind}`).toBe('sample');
                if (s.kind !== 'sample') continue;
                // On the solid's boundary, and inside the face.
                const c = classifyPointInSolid(mesh, s.point);
                expect(side(c)).toBe('on');
                expect(piercesInside(face, s.point, mesh), face.surface.kind).toBe(true);
            }
        }
    });

    it('a ruled cylinder wall: on the cylinder, away from its rims', () => {
        const mesh = cylinder(1, 2);
        const walls = [...mesh.faces.values()].filter((f) => f.surface.kind !== 'planar');
        expect(walls.length).toBeGreaterThan(0);
        for (const wall of walls) {
            const s = interiorSamplePoint(wall, { faces: mesh.faces });
            expect(s.kind).toBe('sample');
            if (s.kind !== 'sample') continue;
            expect(Math.abs(Math.hypot(s.point.x, s.point.y) - 1)).toBeLessThan(1e-9);
            expect(s.point.z).toBeGreaterThan(0.2);
            expect(s.point.z).toBeLessThan(1.8);
            // The clearance is the distance to the rims or less (the
            // wall's own side edges may be nearer), never more.
            expect(s.clearance).toBeLessThanOrEqual(Math.min(s.point.z, 2 - s.point.z) + 1e-9);
        }
    });

    it('the clearance is the distance to the nearest loop, measured, not marched', () => {
        // The cap is z = 1 over [0, 3]², the window [1.2, 1.8] × [0.3, 0.7]:
        // the reported clearance is the exact distance from the sample to
        // the nearer of the two loops (in world units, through the frame's
        // scale), so a sliver's clearance is never overstated.
        const distToBox = (x: number, y: number, x0: number, x1: number, y0: number, y1: number, inside: boolean) => {
            if (inside) return Math.min(x - x0, x1 - x, y - y0, y1 - y);
            const dx = Math.max(x0 - x, 0, x - x1), dy = Math.max(y0 - y, 0, y - y1);
            return Math.hypot(dx, dy);
        };
        for (const frame of FRAMES) {
            const mesh = new HalfEdgeMesh();
            const { cap } = buildWindowedBox(mesh, frame);
            const s = interiorSamplePoint(cap, { faces: mesh.faces });
            expect(s.kind).toBe('sample');
            if (s.kind !== 'sample') continue;
            const p = s.point.clone().applyMatrix4(frame.matrix.clone().invert()).divideScalar(frame.scale);
            const d = Math.min(
                distToBox(p.x, p.y, 0, 3, 0, 3, true),
                distToBox(p.x, p.y, 1.2, 1.8, 0.3, 0.7, false),
            ) * frame.scale;
            expect(Math.abs(s.clearance - d)).toBeLessThan(1e-9 * frame.scale);
        }
    });
});

describe('trimBoundary: the boundary the interior-sample search measures', () => {
    it('a rational side that runs off through infinity does not sink the clearance elsewhere (NIST FTC 06 rd)', () => {
        // Weights 1, -1, 1: W(s) = (1 - 2s)², zero at s = 1/2, where the
        // side runs off through infinity. Its chords out there stray far
        // from the curve; before, the boundary carried one sag for all
        // its chords, so every candidate's clearance went below zero and
        // the piece had "no interior".
        const region: Region = {
            outer: {
                kind: 'path',
                pieces: [
                    { kind: 'bez', h: [[0, 0, 1], [-0.5, -1, -1], [1, 0, 1]], a: [0, 0], b: [1, 0] },
                    { kind: 'seg', a: [1, 0], b: [0, 0] },
                ],
            },
            holes: [],
            domain: null,
            period: null,
        };
        const b = trimBoundary(region)!;
        // Just below the straight side, far from where the curve runs off.
        expect(b.clearance(0.5, -0.05)).toBeGreaterThan(0.04);
        expect(b.clearance(0.5, -0.05)).toBeLessThanOrEqual(0.05 + 1e-12);
    });

    it('a smooth rational side: the clearance is the distance to the arc, less a small sag', () => {
        // A quarter of the unit circle as a rational quadratic.
        const w = Math.SQRT1_2;
        const region: Region = {
            outer: {
                kind: 'path',
                pieces: [
                    { kind: 'bez', h: [[1, 0, 1], [w, w, w], [0, 1, 1]], a: [1, 0], b: [0, 1] },
                    { kind: 'seg', a: [0, 1], b: [0, 0] },
                    { kind: 'seg', a: [0, 0], b: [1, 0] },
                ],
            },
            holes: [],
            domain: null,
            period: null,
        };
        const b = trimBoundary(region)!;
        // At (0.6, 0.6): 1 − 0.6√2 ≈ 0.1515 to the arc, 0.6 to the sides.
        const c = b.clearance(0.6, 0.6);
        expect(c).toBeLessThanOrEqual(1 - 0.6 * Math.SQRT2 + 1e-12);
        expect(c).toBeGreaterThan(1 - 0.6 * Math.SQRT2 - 3e-3);
    });
});

/**
 * Containment read piece by piece, every piece solved, as `regionContains`
 * read it before it went through the prepared form: the reference the
 * pruned reading must agree with.
 */
function plainContains(r: Region, x: number, y: number): boolean {
    if (!regionInDomain(r, x, y, TOLERANCES.railSurfaceParam)) return false;
    const inLoop = (l: Loop2) => r.period === null
        ? loopContains(l, x, y)
        : loopContains(l, x, y) || loopContains(l, x - r.period, y) || loopContains(l, x + r.period, y);
    if (r.outer && !inLoop(r.outer)) return false;
    return !r.holes.some(inLoop);
}

describe('preparedRegionContains (ADR-118 slice 5): the same answers as every piece read', () => {
    /** Every answer on a grid over the box, and on each loop vertex's own lines. */
    function agree(region: Region, box: { x0: number; x1: number; y0: number; y1: number }): number {
        const contains = preparedRegionContains(region);
        const xs: number[] = [], ys: number[] = [];
        const n = 41;
        for (let i = 0; i <= n; i++) {
            xs.push(box.x0 + ((box.x1 - box.x0) * i) / n);
            ys.push(box.y0 + ((box.y1 - box.y0) * i) / n);
        }
        // The vertices' own coordinates: a ray through a vertex.
        for (const l of [region.outer, ...region.holes]) {
            if (!l || l.kind !== 'path') continue;
            for (const p of l.pieces) { xs.push(p.a[0]); ys.push(p.a[1]); }
        }
        let checked = 0;
        for (const x of xs) {
            for (const y of ys) {
                expect(contains(x, y)).toBe(plainContains(region, x, y));
                checked++;
            }
        }
        return checked;
    }

    it('on a square with a circular hole and a rational Bezier side', () => {
        const region: Region = {
            outer: { kind: 'path', pieces: [
                { kind: 'seg', a: [0, 0], b: [4, 0] },
                { kind: 'bez', h: [[4, 0, 1], [5.5 * 0.7, 2 * 0.7, 0.7], [4, 4, 1]], a: [4, 0], b: [4, 4] },
                { kind: 'seg', a: [4, 4], b: [0, 4] },
                { kind: 'seg', a: [0, 4], b: [0, 0] },
            ] },
            holes: [{ kind: 'path', pieces: [
                { kind: 'arc', c: [2, 2], r: 1, a0: 0, sweep: Math.PI, a: [3, 2], b: [1, 2] },
                { kind: 'arc', c: [2, 2], r: 1, a0: Math.PI, sweep: Math.PI, a: [1, 2], b: [3, 2] },
            ] }],
            domain: null,
            period: null,
        };
        expect(agree(region, { x0: -1, x1: 6, y0: -1, y1: 5 })).toBeGreaterThan(1000);
    });

    it('on the faces of a cylinder, a sphere, a torus and a windowed box (fn pieces and periodic bands included)', () => {
        const meshes = [cylinder(0.5, 2), sphere(1), torus(2, 0.5)];
        const windowed = new HalfEdgeMesh();
        buildWindowedBox(windowed, FRAMES[0]);
        meshes.push(windowed);
        let faces = 0;
        for (const mesh of meshes) {
            for (const f of mesh.faces.values()) {
                const m = faceModel(f, { faces: mesh.faces });
                if (typeof m === 'string') continue;
                const r = m.region;
                const box = r.domain ?? (() => {
                    const pts = [r.outer, ...r.holes].flatMap((l) => (l && l.kind === 'path' ? l.pieces.flatMap((p) => [p.a, p.b]) : []));
                    const X = pts.map((p) => p[0]), Y = pts.map((p) => p[1]);
                    return { x0: Math.min(...X) - 0.5, x1: Math.max(...X) + 0.5, y0: Math.min(...Y) - 0.5, y1: Math.max(...Y) + 0.5 };
                })();
                agree(r, box);
                faces++;
            }
        }
        expect(faces).toBeGreaterThan(8);
    }, 120_000);
});
