/**
 * ADR-026 §G slice 4b — Offset of a circle drawn on a `trimmed-rail` face:
 * raise it, recess it, move the cap, raise it again, drill it through.
 * "Draw a circle, then raise or drill it" works on a re-fitted wall as it
 * does on a plain curved wall — and the drill leaves the wall on its
 * surface, where a plain wall comes back faceted.
 *
 * Independent measures: the wall is the fixture's closed-form surface, an
 * offset surface stands `d / cos α` off it in a section, a raised circle's
 * area on a cylinder is `π r² (1 + d / R)`, and a drill's mouth passes
 * through the very ring samples the cutter was built from.
 *
 * The window pane's bump is in a host test.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { loadDevelopedArcEvaluator, developedArcImplOrNull } from './DevelopedArcCore';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { computeFaceSurfaceArea } from './FaceArea';
import { raycastFace } from './RuledSurface';
import { isSurfaceTrim } from './EdgeCurve';
import { tessellateHalfEdge } from './EdgeTessellation';
import { planOffset } from './OffsetPlan';
import { extrudeFaceSubRegionBump } from './SubRegionExtrude';
import type { TrimmedRailFaceSurface } from './FaceSurface';
import { projectToRailPair, railPairNormal } from '../math/RailPairSurface';
import { meshDifference } from '../bsp/MeshBoolean';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { drillDiscOnTrimmedRail } from '../bsp/TrimmedRailDrill';
import { drillTunnel } from './DevelopedDiscThroughCut.testutil';
import {
    monogonHost, localBox, refit, openSoupEdges, fillPoints, type RefitHost,
} from '../bsp/TrimmedRailRefit.testutil';
import { OWN_SIZE_DEVIATION } from './RenderDeviation';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

const T = 600_000;
beforeAll(async () => { await loadDevelopedArcEvaluator(); });

// ─── Fixtures ───────────────────────────────────────────────────

interface Fixture {
    host: RefitHost;
    mesh: HalfEdgeMesh;
    wall: Face;
    disc: Face;
    ring: HalfEdge;
    /** The decal's center on the wall, its `(u, v)` and the outward normal there. */
    c: Vector3;
    n: Vector3;
    r: number;
}

function wallAt(host: RefitHost, theta: number, z: number): Vector3 {
    const t = z / host.height;
    const rad = host.radius * (1 + (host.taper - 1) * t);
    return new Vector3(rad * Math.cos(theta) + host.shear.x * t, rad * Math.sin(theta) + host.shear.y * t, z)
        .applyMatrix4(host.frame);
}

/** A notched host (one `trimmed-rail` wall) with a circle drawn on the
 * side away from the notch. */
function decalFixture(host: RefitHost, rRel = 0.2, zRel = 0.4): Fixture {
    const R = host.radius, H = host.height;
    const { mesh } = refit(host, localBox(host,
        new Vector3(0.3 * R, -0.3 * R, 0.5 * H), new Vector3(1.6 * R, 0.3 * R, 1.3 * H)));
    const walls = [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail');
    expect(walls.length).toBe(1);
    const wall = walls[0];
    const rails = (wall.surface as TrimmedRailFaceSurface).rails;
    const c = wallAt(host, -Math.PI / 2, zRel * H);
    const uv = projectToRailPair(rails, c);
    const r = rRel * R;
    const res = imprintDevelopedCircle(mesh, wall, [uv.u, uv.v], r);
    return { host, mesh, wall, disc: res.disc, ring: res.holeEdge, c, n: railPairNormal(rails, uv.u, uv.v), r };
}

const cosAlpha = (h: RefitHost): number => h.height / Math.hypot(h.height, h.radius * (1 - h.taper));
const AXIS = new Vector3(0.3, -0.5, 1).normalize();
const HOSTS: Array<[string, () => RefitHost]> = [
    ['cylinder', () => monogonHost('cylinder', { radius: 5, height: 8 })],
    ['tilted, off-origin cylinder', () => monogonHost('tilted', {
        radius: 5, height: 8, center: new Vector3(40, -25, 12), axis: AXIS,
    })],
    ['frustum', () => monogonHost('frustum', { radius: 5, height: 8, taper: 0.6 })],
];

const clean = (mesh: HalfEdgeMesh): void => {
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
};

/** Raise or recess the fixture's disc through the plan the tool runs. */
function bump(f: Fixture, d: number): { cap: Face; wallFace: Face } {
    const plan = planOffset(f.mesh, f.disc, d);
    expect(plan.kind).toBe('sub-region-bump');
    if (plan.kind !== 'sub-region-bump') throw new Error('not a bump');
    const { translatedFace } = extrudeFaceSubRegionBump(
        f.mesh, f.mesh.faces.get(plan.hostFaceId)!, f.mesh.halfEdges.get(plan.innerLoopHalfEdgeId)!, plan.distance,
    );
    const wallFace = [...f.mesh.faces.values()].find((x) =>
        x.surface.kind === 'ruled' && isSurfaceTrim(x.surface.railA.curve))!;
    return { cap: translatedFace, wallFace };
}

/** Directed edges of a BSP soup with no reverse partner. */
function openBspEdges(mesh: HalfEdgeMesh): number {
    const key = (q: Vector3) => `${q.x.toFixed(6)},${q.y.toFixed(6)},${q.z.toFixed(6)}`;
    const seen = new Map<string, number>();
    for (const q of tessellateMeshForBsp(mesh, 'A')) {
        const v = q.vertices;
        for (let i = 0; i < v.length; i++) {
            const k = `${key(v[i])}|${key(v[(i + 1) % v.length])}`;
            seen.set(k, (seen.get(k) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const [k, n] of seen) {
        const [a, b] = k.split('|');
        if (n !== 1 || seen.get(`${b}|${a}`) !== 1) open++;
    }
    return open;
}

// ─── Raise and recess ───────────────────────────────────────────

describe('ADR-026 §G slice 4b — a circle on a trimmed-rail face is raised and recessed', () => {
    for (const [name, make] of HOSTS) {
        for (const d of [0.4, -0.4]) {
            it(`${name}, d = ${d}: wall and cap by descriptor, on the offset surface; watertight; picked; saved`, () => {
                const f = decalFixture(make());
                const scale = f.host.scale;
                const e0 = computeEulerPoincareCounts(f.mesh);
                const { cap, wallFace } = bump(f, d);

                const e1 = computeEulerPoincareCounts(f.mesh);
                expect([e1.V - e0.V, e1.E - e0.E, e1.F - e0.F, e1.G - e0.G]).toEqual([1, 2, 1, 0]);
                expect(cap.surface).toEqual({ kind: 'host-patch', hostFaceId: f.wall.id, offset: d });
                expect(f.wall.surface.kind).toBe('trimmed-rail');
                expect(wallFace).toBeTruthy();
                clean(f.mesh); // rules 7d, 15, 18 and 21 among them

                // The cap's rim is the same ring, lifted: exactly d along the normals.
                const want = d / cosAlpha(f.host);
                const rim = tessellateHalfEdge(cap.outerLoop!, OWN_SIZE_DEVIATION, f.mesh);
                expect(rim.length).toBeGreaterThan(12);
                for (const p of rim) expect(Math.abs(f.host.offWall(p) - want)).toBeLessThan(1e-9 * scale);
                // … and everything the cap is drawn with is on that surface.
                const capFill = fillPoints(f.mesh, cap);
                expect(capFill.length).toBeGreaterThan(12);
                for (const p of capFill) {
                    expect(Math.abs(f.host.offWall(p) - want)).toBeLessThan(1.5 * CHORD_5MM);
                }
                // The side wall runs between the two surfaces.
                for (const p of fillPoints(f.mesh, wallFace)) {
                    const o = f.host.offWall(p);
                    expect(o).toBeGreaterThan(Math.min(0, want) - 1e-9 * scale);
                    expect(o).toBeLessThan(Math.max(0, want) + 1e-9 * scale);
                }
                if (f.host.taper === 1) {
                    const area = computeFaceSurfaceArea(f.mesh, cap);
                    const exact = Math.PI * f.r * f.r * (1 + d / f.host.radius);
                    expect(Math.abs(area - exact) / exact).toBeLessThan(2e-3);
                }
                expect(openSoupEdges(f.mesh)).toBe(0);

                // Pick: straight down the normal at the center, the cap first.
                const top = f.c.clone().addScaledVector(f.n, d);
                const ray = new Ray(top.clone().addScaledVector(f.n, 0.5 * f.host.radius), f.n.clone().negate());
                const hit = new Vector3();
                expect(raycastFace(cap, f.mesh.getFaceVertices(cap), ray, hit)).toBe(true);
                expect(hit.distanceTo(top)).toBeLessThan(4 * CHORD_5MM);

                // Save / load.
                const back = new HalfEdgeMesh();
                back.fromJSON(JSON.parse(JSON.stringify(f.mesh.toJSON())));
                clean(back);
                expect(openSoupEdges(back)).toBe(0);
                expect(back.faces.get(cap.id)?.surface).toEqual(cap.surface);

                // The BSP soup of it is watertight too, and it cuts.
                expect(openBspEdges(f.mesh)).toBe(0);
            }, T);
        }
    }

    it('the cap moves back toward its base in place, is raised again as a second step, and its limits are the wall\'s', () => {
        const f = decalFixture(monogonHost('cylinder', { radius: 5, height: 8 }));
        const { cap } = bump(f, 0.6);
        const limits = developedArcImplOrNull()!.bump.dragLimits(f.mesh, cap)!;
        // Back to its base, and past it as far as the circle flat on its wall
        // could be recessed (CapPastBase.test.ts).
        expect(limits.toBack).toBeGreaterThan(0.6);
        // Back toward the base: a re-offset, no new topology.
        const faces = f.mesh.faces.size;
        expect(planOffset(f.mesh, cap, -0.25).kind).toBe('disc-reoffset');
        developedArcImplOrNull()!.bump.reoffsetCap(f.mesh, cap, -0.25);
        expect(f.mesh.faces.size).toBe(faces);
        expect(cap.surface).toEqual({ kind: 'host-patch', hostFaceId: f.wall.id, offset: 0.35 });
        for (const p of tessellateHalfEdge(cap.outerLoop!, OWN_SIZE_DEVIATION, f.mesh)) {
            expect(Math.abs(f.host.offWall(p) - 0.35)).toBeLessThan(1e-9);
        }
        clean(f.mesh);
        // Past the base the bump comes off and the circle is recessed by the rest.
        expect(planOffset(f.mesh, cap, -0.5).kind).toBe('disc-reoffset');
        // Up again: a second wall on the first.
        expect(planOffset(f.mesh, cap, 0.3).kind).toBe('grow');
        const out: { topFace?: Face } = {};
        f.mesh.extrudeFace(cap, 0.3, out);
        const top = out.topFace!.surface;
        expect(top.kind === 'host-patch' && top.hostFaceId).toBe(f.wall.id);
        expect(top.kind === 'host-patch' ? top.offset : NaN).toBeCloseTo(0.65, 12);
        clean(f.mesh);
        expect(openSoupEdges(f.mesh)).toBe(0);
        expect(openBspEdges(f.mesh)).toBe(0);
    }, T);

    it('a Boolean on a wall carrying a raised circle succeeds, faceted or re-fitted', () => {
        const f = decalFixture(monogonHost('cylinder', { radius: 5, height: 8 }));
        bump(f, 0.4);
        const R = f.host.radius, H = f.host.height;
        const cutter = () => localBox(f.host, new Vector3(-1.6 * R, -0.3 * R, 0.6 * H), new Vector3(-0.3 * R, 0.3 * R, 1.3 * H));
        const before = JSON.stringify(f.mesh.toJSON());
        for (const opts of [{}, { refitCurvedFaces: true }]) {
            const cut = meshDifference(f.mesh, cutter(), opts);
            if (!cut.ok) throw new Error(`Boolean failed: ${cut.detail}`);
            clean(cut.mesh);
        }
        expect(JSON.stringify(f.mesh.toJSON())).toBe(before);
    }, T);

    it('the wall under a raised circle is not offset (the op cannot carry the bump): refused, untouched', () => {
        const f = decalFixture(monogonHost('cylinder', { radius: 5, height: 8 }));
        bump(f, 0.4);
        const before = JSON.stringify(f.mesh.toJSON());
        const plan = planOffset(f.mesh, f.wall, 0.3);
        expect(plan.kind === 'reject' && plan.code).toBe('boundary-unsupported');
        expect(JSON.stringify(f.mesh.toJSON())).toBe(before);
    }, T);
});

// ─── Drill ──────────────────────────────────────────────────────

describe('ADR-026 §G slice 4b — a circle on a trimmed-rail face is drilled through', () => {
    for (const [name, make] of HOSTS) {
        it(`${name}: one more tunnel; the wall is still ONE face on its surface, the mouths holes in it`, () => {
            // (On the frustum the drill slopes down as it goes in: start it
            // high enough to come out through the far wall, not the base.)
            const f = decalFixture(make(), 0.2, 0.6);
            const scale = f.host.scale;
            const plan = planOffset(f.mesh, f.disc, -3 * f.host.radius);
            expect(plan.kind).toBe('disc-through-cut');
            const frame = developedArcImplOrNull()!.throughCut.drillFrame(f.mesh, f.disc)!;
            const e0 = computeEulerPoincareCounts(f.mesh);
            const { carved } = drillDiscOnTrimmedRail(f.mesh, f.disc);
            expect(carved).toBe(true);
            clean(f.mesh);
            const e1 = computeEulerPoincareCounts(f.mesh);
            expect([e1.C, e1.G]).toEqual([e0.C, e0.G + 1]);
            expect(openSoupEdges(f.mesh)).toBe(0);

            // The wall: one curved face, two holes, every vertex on the wall.
            const walls = [...f.mesh.faces.values()].filter((x) => x.surface.kind === 'trimmed-rail' && x.innerLoops.length > 0);
            expect(walls.length).toBe(1);
            expect(walls[0].innerLoops.length).toBe(2);
            expect([...f.mesh.faces.values()].some((x) => x.surface.kind === 'host-patch')).toBe(false);
            const mouths: Vector3[] = [];
            for (const head of [walls[0].outerLoop!, ...walls[0].innerLoops]) {
                let h = head;
                do {
                    expect(Math.abs(f.host.offWall(h.vertex.position))).toBeLessThan(1e-9 * scale);
                    if (head !== walls[0].outerLoop) mouths.push(h.vertex.position);
                    h = h.next!;
                } while (h !== head);
            }
            // The mouths and the tunnel lie on the straight tunnel over the
            // ring (since 2026-11-28 the cutter is the ring's smooth outline,
            // within 1e-6 of the radius); the tunnel is curved, one face per
            // outline segment, and nothing else is cut.
            const axis = f.n.clone().negate();
            const tunnelOf = drillTunnel(
                (ts) => developedArcImplOrNull()!.developedArcPoints(frame.baseTrim, frame.disc.host, ts), frame.center, axis, f.r,
            );
            const tol = 2e-6 * f.r + tunnelOf.sag + 1e-9 * scale;
            for (const q of mouths) expect(tunnelOf.distance(q)).toBeLessThan(tol);
            const tunnel = [...f.mesh.faces.values()].filter((x) => x !== walls[0]
                && f.mesh.getFaceVertices(x, 'outer').every((v) => tunnelOf.distance(v.position) < tol));
            expect(tunnel.length).toBeGreaterThan(0);
            for (const x of tunnel) expect(x.surface.kind).toBe('trimmed-rail');
        }, T);
    }

    it('a raised circle pushed through is drilled as the circle on its wall; one too wide to drill straight is refused, typed and untouched', () => {
        const f = decalFixture(monogonHost('cylinder', { radius: 5, height: 8 }));
        const { cap } = bump(f, 0.4);
        const g = decalFixture(monogonHost('cylinder', { radius: 5, height: 8 }));
        drillDiscOnTrimmedRail(f.mesh, cap);
        drillDiscOnTrimmedRail(g.mesh, g.disc);
        clean(f.mesh);
        expect(computeEulerPoincareCounts(f.mesh)).toEqual(computeEulerPoincareCounts(g.mesh));

        // Developed half-width 1.43 R: the wall turns 82° across the circle.
        const wide = decalFixture(monogonHost('cylinder', { radius: 5, height: 30 }), 1.43, 0.3);
        const json = JSON.stringify(wide.mesh.toJSON());
        const plan = planOffset(wide.mesh, wide.disc, -15);
        expect(plan.kind === 'reject' && plan.code).toBe('decal-too-wide-for-straight-cut');
        expect(() => drillDiscOnTrimmedRail(wide.mesh, wide.disc)).toThrow(/wraps too far/);
        expect(JSON.stringify(wide.mesh.toJSON())).toBe(json);
    }, T);
});
