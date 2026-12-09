/**
 * ADR-026 Phase 4c, slice 4c-5 — picking on curved walls with holes, and
 * on `host-patch` decals (`CurvedFacePick.ts`, reached through
 * `RuledSurface.raycastFace`).
 *
 * Before this slice the curved branch kept the nearest strip hit and never
 * read `face.innerLoops`: a ray at a decal's center picked the WALL (the
 * disc itself was not pickable at all — its rim is not planar and the
 * legacy fans only know arcs), and a ray through an opening in a wall
 * picked the wall instead of what lies behind it.
 *
 * Every case runs on the 4c-4 wall matrix (`CASES`): a monogon cylinder,
 * the same rotated + off-origin, a building-scale one off-origin, a digon
 * band and a frustum.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { hasRails } from './FaceSurface';
import { raycastFace } from './RuledSurface';
import { loadHostPatchImpl } from './HostPatchCore';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { validateMesh } from './MeshValidator';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from './FaceBounds';
import { CASES, cylinderWall, surfaceAt, type Wall } from '../bsp/TessellationGateway.hostPatch.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

/** Unit normal of the host at `(u, v)`, pointing away from its axis. */
function outwardNormal(host: Face, u: number, v: number): Vector3 {
    const h = 1e-5;
    const su = surfaceAt(host, u + h, v).sub(surfaceAt(host, u - h, v));
    const sv = surfaceAt(host, u, v + h).sub(surfaceAt(host, u, v - h));
    const n = su.cross(sv).normalize();
    if (!hasRails(host.surface) || host.surface.railA.curve.type !== 'arc') throw new Error('arc rails expected');
    const arc = host.surface.railA.curve;
    const radial = surfaceAt(host, u, v).sub(arc.center);
    radial.addScaledVector(arc.normal, -radial.dot(arc.normal));
    return n.dot(radial) < 0 ? n.negate() : n;
}

/** A ray from well outside the wall, straight in through `S(u, v)`. */
function inwardRay(w: Wall, u: number, v: number): Ray {
    const n = outwardNormal(w.host, u, v);
    return new Ray(surfaceAt(w.host, u, v).addScaledVector(n, 3 * w.scale), n.negate());
}

/** What a pick of the whole mesh returns: the nearest face hit. */
function pick(mesh: HalfEdgeMesh, ray: Ray): { face: Face; point: Vector3; t: number } | null {
    let best: { face: Face; point: Vector3; t: number } | null = null;
    for (const face of mesh.faces.values()) {
        const out = new Vector3();
        if (!raycastFace(face, mesh.getFaceVertices(face), ray, out)) continue;
        const t = out.distanceTo(ray.origin);
        if (!best || t < best.t) best = { face, point: out, t };
    }
    return best;
}

/** The strip's chord error bounds how far a hit sits from the true surface. */
const hitTol = (w: Wall) => 2e-3 * w.scale;

describe('4c-5 — a developed-circle decal on a curved wall', () => {
    for (const c of CASES) {
        const name = c.make().name;
        const [uc, vc] = c.center;

        it(`[${name}] a ray at the disc center picks the DISC, on the wall`, () => {
            const w = c.make();
            const { disc } = imprintDevelopedCircle(w.mesh, w.host, c.center, c.r);
            const ray = inwardRay(w, uc, vc);
            const hit = pick(w.mesh, ray);
            expect(hit?.face.id).toBe(disc.id);
            expect(hit!.point.distanceTo(surfaceAt(w.host, uc, vc))).toBeLessThan(hitTol(w));
            // The wall itself does not report the disc region: either it
            // misses, or it reports a hit well past the disc (its far side).
            const out = new Vector3();
            if (raycastFace(w.host, w.mesh.getFaceVertices(w.host), ray, out)) {
                expect(out.distanceTo(ray.origin)).toBeGreaterThan(hit!.t + c.r);
            }
        });

        it(`[${name}] the wall beside the disc still picks the wall`, () => {
            const w = c.make();
            imprintDevelopedCircle(w.mesh, w.host, c.center, c.r);
            const hit = pick(w.mesh, inwardRay(w, uc, 0.88));
            expect(hit?.face.id).toBe(w.host.id);
            expect(hit!.point.distanceTo(surfaceAt(w.host, uc, 0.88))).toBeLessThan(hitTol(w));
            expect(w.offSurface(hit!.point)).toBeLessThan(hitTol(w));
        });

        it(`[${name}] a ray just inside the rim picks the disc; just outside, the wall`, () => {
            const w = c.make();
            const { disc } = imprintDevelopedCircle(w.mesh, w.host, c.center, c.r);
            // Along the ruling through the center: v-distance on the surface
            // is |S_v|·Δv, the ruling's (slant) length times Δv.
            const len = surfaceAt(w.host, uc, 1).distanceTo(surfaceAt(w.host, uc, 0));
            const dv = (k: number) => (k * c.r) / len;
            expect(pick(w.mesh, inwardRay(w, uc, vc + dv(0.9)))?.face.id).toBe(disc.id);
            expect(pick(w.mesh, inwardRay(w, uc, vc - dv(0.9)))?.face.id).toBe(disc.id);
            expect(pick(w.mesh, inwardRay(w, uc, vc + dv(1.1)))?.face.id).toBe(w.host.id);
            expect(pick(w.mesh, inwardRay(w, uc, vc - dv(1.1)))?.face.id).toBe(w.host.id);
        });

        it(`[${name}] a nested decal picks the innermost face`, () => {
            const w = c.make();
            const { disc: outer } = imprintDevelopedCircle(w.mesh, w.host, c.center, c.r);
            const { disc: inner } = imprintDevelopedCircle(w.mesh, outer, c.center, c.r / 2);
            expect(validateMesh(w.mesh)).toEqual([]);
            const len = surfaceAt(w.host, uc, 1).distanceTo(surfaceAt(w.host, uc, 0));
            expect(pick(w.mesh, inwardRay(w, uc, vc))?.face.id).toBe(inner.id);
            // On the annulus (developed distance 0.75 r from the center).
            expect(pick(w.mesh, inwardRay(w, uc, vc + (0.75 * c.r) / len))?.face.id).toBe(outer.id);
            expect(pick(w.mesh, inwardRay(w, uc, 0.88))?.face.id).toBe(w.host.id);
        });

        it(`[${name}] through an ERASED disc (a sheet hole) the pick passes the wall`, () => {
            const w = c.make();
            const { disc } = imprintDevelopedCircle(w.mesh, w.host, c.center, c.r);
            w.mesh.deleteEntities(new Set([disc.id]));
            const host = w.mesh.faces.get(w.host.id)!;
            expect(host.innerLoops.length).toBe(1);
            const ray = inwardRay(w, uc, vc);
            const front = surfaceAt(w.host, uc, vc).distanceTo(ray.origin);
            const out = new Vector3();
            const hit = raycastFace(host, w.mesh.getFaceVertices(host), ray, out);
            if (name === 'digon band') {
                // The far side is the OTHER band face: this one misses.
                expect(hit).toBe(false);
                expect(pick(w.mesh, ray)?.face.id).not.toBe(host.id);
            } else {
                // A closed band: the SAME wall's far side, seen through its hole.
                expect(hit).toBe(true);
                expect(out.distanceTo(ray.origin)).toBeGreaterThan(front + w.scale * 0.5);
                expect(w.offSurface(out)).toBeLessThan(hitTol(w));
            }
            // Whatever is picked is never the front wall in the hole.
            const p = pick(w.mesh, ray);
            expect(p === null || p.t > front + c.r).toBe(true);
        });
    }

    // The rays are built BEFORE the imprint, from the fresh wall's own
    // (u, v): since 4c-S the imprint moves the seam pillar off the decal and
    // rewrites the wall's `u`, but a ray is a 3D object and must pick the
    // same face either way. Both encodings are covered: the relocated pillar
    // (the default) and the S-b one it replaces (still what a document keeps
    // when no ruling is clear of its drawings).
    for (const relocateSeam of [true, false]) {
        it(`a decal STRADDLING a monogon wall's seam (center at u = 0) picks on both sides of it (${relocateSeam ? 'pillar relocated, S-a' : 'S-b encoding'})`, () => {
            const w = cylinderWall('monogon cylinder, rotated + off-origin', 5, 8,
                new Vector3(13.7, -4.2, 6.9), new Vector3(0.31, -0.52, 0.79).normalize());
            // The developed circumference is 2πR = 10π; r = 1.5 ⇒ Δu = 1.5 / 10π.
            const du = 1.5 / (10 * Math.PI);
            const inside = [0, 0.5 * du, 1 - 0.5 * du, 0.9 * du, 1 - 0.9 * du].map((u) => [u, inwardRay(w, u, 0.5)] as const);
            const outside = [1.1 * du, 1 - 1.1 * du, 0.5].map((u) => [u, inwardRay(w, u, 0.5)] as const);
            const { disc, seam } = imprintDevelopedCircle(w.mesh, w.host, [0, 0.5], 1.5, { relocateSeam });
            expect(seam?.status ?? 'off').toBe(relocateSeam ? 'relocated' : 'off');
            expect(validateMesh(w.mesh)).toEqual([]);
            for (const [u, ray] of inside) {
                expect(pick(w.mesh, ray)?.face.id, `u = ${u}`).toBe(disc.id);
            }
            for (const [u, ray] of outside) {
                expect(pick(w.mesh, ray)?.face.id, `u = ${u}`).toBe(w.host.id);
            }
        });
    }
});

describe('4c-5 — FaceBounds for a host-patch', () => {
    for (const c of CASES) {
        it(`[${c.make().name}] the disc's sphere is finite, tight, and holds every disc hit`, () => {
            const w = c.make();
            const { disc } = imprintDevelopedCircle(w.mesh, w.host, c.center, c.r);
            const s: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
            computeFaceBoundingSphere(disc, w.mesh.getFaceVertices(disc), s);
            expect(s.maxRsq).toBeLessThan(Infinity);
            expect(Math.sqrt(s.maxRsq)).toBeLessThan(2.01 * c.r);
            const ctr = new Vector3(s.cx, s.cy, s.cz);
            const [uc, vc] = c.center;
            const len = surfaceAt(w.host, uc, 1).distanceTo(surfaceAt(w.host, uc, 0));
            for (const dv of [-0.95, -0.5, 0, 0.5, 0.95]) {
                const out = new Vector3();
                expect(raycastFace(disc, [], inwardRay(w, uc, vc + (dv * c.r) / len), out)).toBe(true);
                expect(out.distanceToSquared(ctr)).toBeLessThanOrEqual(s.maxRsq);
            }
        });
    }
});

describe('4c-5 (stretch) — polygonal windows on a curved wall are trimmed too', () => {
    const R = 5, H = 8;
    /** A rectangular window of LINE edges on a monogon cylinder's wall. */
    function windowed(theta0: number, theta1: number): { mesh: HalfEdgeMesh; wall: Face; w: Wall } {
        const w = cylinderWall('monogon cylinder', R, H);
        const mesh = w.mesh;
        const on = (t: number, z: number) => new Vector3(R * Math.cos(t), R * Math.sin(t), z);
        const corners = [on(theta0, 3), on(theta1, 3), on(theta1, 5), on(theta0, 5)];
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
        return { mesh, wall, w };
    }
    const ray = (t: number, z: number) => {
        const d = new Vector3(Math.cos(t), Math.sin(t), 0);
        return new Ray(d.clone().multiplyScalar(20).setZ(z), d.negate());
    };

    for (const [label, t0, t1] of [['clear of the seam', Math.PI / 4, Math.PI / 2], ['straddling the seam', -Math.PI / 6, Math.PI / 6]] as const) {
        it(`window ${label}: through it the wall's FAR side; beside it the near side`, () => {
            const { mesh, wall } = windowed(t0, t1);
            const out = new Vector3();
            const mid = (t0 + t1) / 2;
            // Through the window: the near hit (x·d = R) is trimmed, so the
            // same wall answers with its far side (x·d = −R).
            expect(raycastFace(wall, mesh.getFaceVertices(wall), ray(mid, 4), out)).toBe(true);
            expect(out.dot(new Vector3(Math.cos(mid), Math.sin(mid), 0))).toBeLessThan(-R + 0.05);
            // Beside it (below the sill): the near side.
            expect(raycastFace(wall, mesh.getFaceVertices(wall), ray(mid, 1.5), out)).toBe(true);
            expect(out.dot(new Vector3(Math.cos(mid), Math.sin(mid), 0))).toBeGreaterThan(R - 0.05);
        });
    }
});
