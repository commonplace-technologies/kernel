/**
 * ADR-108 K2.2 — a face pick lands ON the face's true surface, and respects
 * holes in every face kind.
 *
 * `raycastFace` used to intersect a curved face's tessellation, so the
 * reported point sat on a chord (measured against `intersectCurveFace`:
 * 4.96e-3 on an R = 2 cylinder, 5.74e-2 on a twisted quad, 9.65e-3 on a
 * bicubic patch), and a ray through a hole in a bicubic patch or a NURBS face
 * reported a hit on the face. It now asks `intersectCurveFace` with a ray
 * (`ExactFacePick.ts`).
 *
 * Ground truth is never the solver under test: each ray is aimed through a
 * point of the face's material computed by an independent production
 * evaluator (the rail samplers, the tangent-developable and rational-patch
 * evaluators, the NURBS decomposition — `CurveSurfaceIntersection.testutil`),
 * and each hit is checked against that point and, where the surface has one,
 * its implicit equation: the plane equation, the distance from a cylinder's
 * axis, the cone's half-angle. Three frames: axis-aligned, rotated about a
 * skew axis off the origin, building scale.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { loadHostPatchImpl } from './HostPatchCore';
import { raycastFace } from './RuledSurface';
import { cylinderWall } from '../bsp/TessellationGateway.hostPatch.testutil';
import {
    FRAMES, SURFACES, bicubicPatch, cone, cylinder, handFace, handRing, hostPatch, nurbs, planarDisc,
    type Fixture, type Frame,
} from '../math/CurveSurfaceIntersection.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

/**
 * A ray from well outside the face, into its material, through its target
 * point (not along the normal). It comes from the front (`+n`) side, except
 * on the tangent-developable fixture, whose surface curls round to a second
 * sheet a few hundredths of the scale in front of the target: from that side
 * the first point the ray meets is on that sheet, so it comes from behind.
 */
function rayThroughTarget(fx: Fixture): Ray {
    const { p, n } = fx.target;
    const side = fx.name === 'tangent developable' ? 1 : -1;
    const dir = n.clone().multiplyScalar(side).add(new Vector3(0.13, -0.07, 0.05)).normalize();
    return new Ray(p.clone().addScaledVector(dir, -3 * fx.scale), dir);
}

/** What a pick of the whole mesh returns: the nearest face hit. */
function pick(mesh: HalfEdgeMesh, ray: Ray): { face: Face; point: Vector3 } | null {
    let best: { face: Face; point: Vector3; t: number } | null = null;
    for (const face of mesh.faces.values()) {
        const out = new Vector3();
        if (!raycastFace(face, mesh.getFaceVertices(face), ray, out)) continue;
        const t = out.distanceTo(ray.origin);
        if (!best || t < best.t) best = { face, point: out, t };
    }
    return best;
}

/** The cylinder / cone fixtures' axis (`CurveSurfaceIntersection.testutil`: base at the frame origin, axis +Z). */
function axisOf(f: Frame): { base: Vector3; axis: Vector3 } {
    return { base: f.map(new Vector3()), axis: f.dir(new Vector3(0, 0, 1)) };
}

// ─── Every face kind lands on its true surface ───────────────────────

describe('ADR-108 K2.2 — a pick lands on the true surface, every face kind, three frames', () => {
    for (const f of FRAMES) {
        for (const s of SURFACES) {
            it(`[${f.name}] ${s.name}`, () => {
                const fx = s.make(f);
                const out = new Vector3();
                expect(raycastFace(fx.face, fx.mesh.getFaceVertices(fx.face), rayThroughTarget(fx), out)).toBe(true);
                // The ray was aimed through S(u₀, v₀), evaluated independently.
                expect(out.distanceTo(fx.target.p)).toBeLessThan(1e-9 * fx.scale);
                // And the point satisfies the surface's own equation.
                if (fx.implicit) expect(fx.implicit(out)).toBeLessThan(1e-9 * fx.scale);
            });
        }

        it(`[${f.name}] a cylinder hit is at distance R from the axis`, () => {
            const fx = cylinder(f);
            const R = 2 * f.k;
            const { base, axis } = axisOf(f);
            for (const [du, dv] of [[0, 0], [0.11, 0.2], [-0.07, -0.3], [0.31, 0.37]]) {
                const at = fx.at!(0.3 + du, 0.45 + dv);
                const ray = new Ray(at.clone().addScaledVector(fx.target.n, 2 * fx.scale).addScaledVector(axis, 0.3 * fx.scale), new Vector3());
                ray.direction.copy(at).sub(ray.origin).normalize();
                const out = new Vector3();
                expect(raycastFace(fx.face, fx.mesh.getFaceVertices(fx.face), ray, out)).toBe(true);
                const q = out.clone().sub(base);
                const rho = q.addScaledVector(axis, -q.dot(axis)).length();
                expect(Math.abs(rho - R)).toBeLessThan(1e-12 * fx.scale * 1e3);
            }
        });

        it(`[${f.name}] a ray running down a cylinder's ruling meets the wall where it enters it (the rim)`, () => {
            const fx = cylinder(f);
            const { axis } = axisOf(f);
            const top = fx.at!(0.3, 1), bottom = fx.at!(0.3, 0);
            const ray = new Ray(top.clone().addScaledVector(axis, 2 * f.k), axis.clone().negate());
            const out = new Vector3();
            expect(raycastFace(fx.face, fx.mesh.getFaceVertices(fx.face), ray, out)).toBe(true);
            expect(out.distanceTo(top)).toBeLessThan(1e-9 * fx.scale);
            expect(out.distanceTo(bottom)).toBeGreaterThan(fx.scale / 2);
            // Cast FROM the rim along the ruling (a wall-depth probe from a
            // cap's boundary): the ray starts in the wall, it never reaches it.
            expect(raycastFace(fx.face, fx.mesh.getFaceVertices(fx.face), new Ray(top.clone(), axis.clone().negate()), out)).toBe(false);
        });

        it(`[${f.name}] a ray down a ruling writes nothing to the console (in the browser there is no process.stdout)`, () => {
            const fx = cylinder(f);
            const { axis } = axisOf(f);
            const top = fx.at!(0.3, 1);
            const ray = new Ray(top.clone().addScaledVector(axis, 2 * f.k), axis.clone().negate());
            const write = process.stdout.write;
            // What the browser does with a write to a stdout it does not have.
            process.stdout.write = (() => { throw new ReferenceError('process is not defined'); }) as typeof write;
            try {
                expect(raycastFace(fx.face, fx.mesh.getFaceVertices(fx.face), ray, new Vector3())).toBe(true);
            } finally {
                process.stdout.write = write;
            }
        });

        it(`[${f.name}] a cone hit is on the cone: its angle to the axis, seen from the apex, is the half-angle`, () => {
            const fx = cone(f);
            // Frustum R = 2 → 1 over H = 4 (scaled): apex at height 8, tan(α) = 1/4.
            const { base, axis } = axisOf(f);
            const apex = base.clone().addScaledVector(axis, 8 * f.k);
            const halfAngle = Math.atan(1 / 4);
            const out = new Vector3();
            expect(raycastFace(fx.face, fx.mesh.getFaceVertices(fx.face), rayThroughTarget(fx), out)).toBe(true);
            const toHit = out.clone().sub(apex);
            const angle = toHit.angleTo(axis.clone().negate());
            expect(Math.abs(angle - halfAngle)).toBeLessThan(1e-12);
        });

        it(`[${f.name}] a planar disc picks exactly on its rim, by the circle, not its chords`, () => {
            const fx = planarDisc(f);
            const R = 2.5 * f.k;
            const o = f.map(new Vector3());
            const n = f.dir(new Vector3(0, 0, 1));
            const ex = f.dir(new Vector3(1, 0, 0)), ey = f.dir(new Vector3(0, 1, 0));
            // Just inside the true circle, at many angles: a chord of the
            // pick's old densification passes inside some of these.
            let hits = 0;
            const N = 360;
            for (let i = 0; i < N; i++) {
                const a = (2 * Math.PI * (i + 0.5)) / N;
                const p = o.clone().addScaledVector(ex, (1 - 1e-6) * R * Math.cos(a)).addScaledVector(ey, (1 - 1e-6) * R * Math.sin(a));
                const out = new Vector3();
                if (raycastFace(fx.face, fx.mesh.getFaceVertices(fx.face), new Ray(p.clone().addScaledVector(n, R), n.clone().negate()), out)) {
                    hits++;
                    expect(Math.abs(out.clone().sub(o).dot(n))).toBeLessThan(1e-12 * R * 1e3);
                }
                // Just outside: never.
                const q = o.clone().addScaledVector(ex, (1 + 1e-6) * R * Math.cos(a)).addScaledVector(ey, (1 + 1e-6) * R * Math.sin(a));
                expect(raycastFace(fx.face, fx.mesh.getFaceVertices(fx.face), new Ray(q.clone().addScaledVector(n, R), n.clone().negate()), out)).toBe(false);
            }
            expect(hits).toBe(N);
        });
    }
});

// ─── A planar face with a round hole: trimmed by the circle ───────────

describe('ADR-108 K2.2 — a round hole in a flat face is trimmed by its circle, not its chords', () => {
    for (const f of FRAMES) {
        for (const kind of ['planar', 'ruled (flat ADR-003 quad)'] as const) {
            it(`[${f.name}] ${kind}`, () => {
                const mesh = new HalfEdgeMesh();
                const P = (x: number, y: number) => f.map(new Vector3(x, y, 0));
                const n = f.dir(new Vector3(0, 0, 1));
                const ex = f.dir(new Vector3(1, 0, 0)), ey = f.dir(new Vector3(0, 1, 0));
                const face = handFace(mesh, [P(-3, -3), P(3, -3), P(3, 3), P(-3, 3)],
                    (ring) => (kind === 'planar' ? { kind: 'planar' } : { kind: 'ruled', railA: ring[0], railB: ring[2] }));
                const o = P(0.4, -0.3), r = 1.3 * f.k;
                const circle: ArcCurve = {
                    type: 'arc', center: o.clone(), normal: n.clone().negate(), refAxis: ex.clone(),
                    radius: r, startAngle: 0, sweepAngle: 2 * Math.PI,
                };
                const hole = handRing(mesh, [o.clone().addScaledVector(ex, r)], [circle]);
                mesh.punchHole(face, hole[0]);
                const N = 360;
                for (let i = 0; i < N; i++) {
                    const a = (2 * Math.PI * (i + 0.5)) / N;
                    const at = (k: number) => o.clone().addScaledVector(ex, k * r * Math.cos(a)).addScaledVector(ey, k * r * Math.sin(a));
                    const ray = (q: Vector3) => new Ray(q.clone().addScaledVector(n, 2 * f.k), n.clone().negate());
                    const out = new Vector3();
                    // Just inside the circle: in the hole.
                    expect(raycastFace(face, mesh.getFaceVertices(face), ray(at(1 - 1e-6)), out)).toBe(false);
                    // Just outside it: the face, on its plane.
                    expect(raycastFace(face, mesh.getFaceVertices(face), ray(at(1 + 1e-6)), out)).toBe(true);
                    expect(out.distanceTo(at(1 + 1e-6))).toBeLessThan(1e-9 * f.k);
                }
            });
        }
    }
});

// ─── Holes ───────────────────────────────────────────────────────────

describe('ADR-108 K2.2 — a ray through a hole misses the face and hits what is behind it', () => {
    for (const f of FRAMES) {
        for (const make of [bicubicPatch, nurbs]) {
            it(`[${f.name}] ${make(f).name} with a hole, a plane behind it`, () => {
                const fx = make(f);
                const at = fx.at!;
                const [u0, u1, v0, v1] = make === nurbs ? [0.3, 0.7, 0.35, 0.65] : [0.35, 0.55, 0.4, 0.6];
                const hole = handRing(fx.mesh, [at(u0, v0), at(u0, v1), at(u1, v1), at(u1, v0)]);
                fx.mesh.punchHole(fx.face, hole[0]);
                const um = (u0 + u1) / 2, vm = (v0 + v1) / 2;
                const q = at(um, vm);
                const h = 1e-5;
                const n = at(um + h, vm).sub(at(um - h, vm)).cross(at(um, vm + h).sub(at(um, vm - h))).normalize();
                // A plane square across the ray, 2·scale behind the hole.
                const e1 = (Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)).cross(n).normalize();
                const e2 = n.clone().cross(e1);
                const c = q.clone().addScaledVector(n, -2 * fx.scale);
                const L = fx.scale;
                const P = (a: number, b: number) => c.clone().addScaledVector(e1, a * L).addScaledVector(e2, b * L);
                const behind = handFace(fx.mesh, [P(-1, -1), P(1, -1), P(1, 1), P(-1, 1)], () => ({ kind: 'planar' }));

                const ray = new Ray(q.clone().addScaledVector(n, 2 * fx.scale), n.clone().negate());
                const out = new Vector3();
                // The holed face: no hit.
                expect(raycastFace(fx.face, fx.mesh.getFaceVertices(fx.face), ray, out)).toBe(false);
                // The pick: the plane behind, exactly where the ray meets it.
                const best = pick(fx.mesh, ray);
                expect(best?.face).toBe(behind);
                expect(best!.point.distanceTo(c)).toBeLessThan(1e-9 * fx.scale);

                // Beside the hole: the face, on its true surface.
                const r = at(u1 + 0.1, vm);
                const nr = at(u1 + 0.1 + h, vm).sub(at(u1 + 0.1 - h, vm)).cross(at(u1 + 0.1, vm + h).sub(at(u1 + 0.1, vm - h))).normalize();
                const beside = new Ray(r.clone().addScaledVector(nr, 2 * fx.scale), nr.clone().negate());
                expect(raycastFace(fx.face, fx.mesh.getFaceVertices(fx.face), beside, out)).toBe(true);
                expect(out.distanceTo(r)).toBeLessThan(1e-9 * fx.scale);
            });
        }

        it(`[${f.name}] through a decal on a cylinder wall: the wall's far side, at distance R from the axis`, () => {
            const fx = hostPatch(f);
            const wall = fx.wall;
            const R = 2 * f.k;
            const { base, axis } = axisOf(f);
            const p = fx.target.p; // the decal's center, on the wall
            const radial = p.clone().sub(base);
            radial.addScaledVector(axis, -radial.dot(axis)).normalize();
            const ray = new Ray(p.clone().addScaledVector(radial, 3 * R), radial.clone().negate());
            const out = new Vector3();
            expect(raycastFace(wall, fx.mesh.getFaceVertices(wall), ray, out)).toBe(true);
            // The far side, diametrically opposite, on the true circle.
            const far = p.clone().addScaledVector(radial, -2 * R);
            expect(out.distanceTo(far)).toBeLessThan(1e-9 * fx.scale);
            // The decal itself takes the near hit, on the wall's surface.
            expect(raycastFace(fx.face, fx.mesh.getFaceVertices(fx.face), ray, out)).toBe(true);
            expect(out.distanceTo(p)).toBeLessThan(1e-9 * fx.scale);
        });
    }

    it('a window of line edges in a cylinder wall: through it the far side, beside it the near side, both exactly on the wall', () => {
        const R = 5, H = 8;
        const w = cylinderWall('monogon cylinder', R, H);
        const mesh = w.mesh;
        const on = (t: number, z: number) => new Vector3(R * Math.cos(t), R * Math.sin(t), z);
        const [t0, t1] = [Math.PI / 4, Math.PI / 2];
        const corners = [on(t0, 3), on(t1, 3), on(t1, 5), on(t0, 5)];
        const before = new Set(mesh.faces.keys());
        const first = mesh.addVertex(corners[0]);
        let prev = first;
        for (let i = 1; i < 4; i++) prev = mesh.makeEdgeVertex(prev, corners[i]).vertex;
        mesh.makeFaceEdge(prev, first);
        const wall = mesh.faces.get(w.host.id)!;
        if (wall.innerLoops.length === 0) {
            const pane = [...mesh.faces.values()].find((f) => !before.has(f.id))!;
            mesh.punchHole(wall, pane.outerLoop!.twin!);
        }
        expect(wall.innerLoops.length).toBe(1);
        const mid = (t0 + t1) / 2;
        const d = new Vector3(Math.cos(mid), Math.sin(mid), 0);
        const out = new Vector3();
        expect(raycastFace(wall, mesh.getFaceVertices(wall), new Ray(d.clone().multiplyScalar(20).setZ(4), d.clone().negate()), out)).toBe(true);
        expect(out.distanceTo(d.clone().multiplyScalar(-R).setZ(4))).toBeLessThan(1e-9 * R);
        expect(raycastFace(wall, mesh.getFaceVertices(wall), new Ray(d.clone().multiplyScalar(20).setZ(1.5), d.clone().negate()), out)).toBe(true);
        expect(out.distanceTo(d.clone().multiplyScalar(R).setZ(1.5))).toBeLessThan(1e-9 * R);
    });
});
