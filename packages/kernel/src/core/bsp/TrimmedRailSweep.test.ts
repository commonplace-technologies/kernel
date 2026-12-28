/**
 * ADR-026 §G slice 4 — Offset of a `trimmed-rail` face past where its
 * outline keeps its shape, by a Boolean with the swept shell.
 *
 * Independent measures (none reads a face descriptor):
 *  - the wall is the fixture's closed-form surface moved by the push
 *    (`RefitHost.offWall`, a cone standing `d / cos α` off in a section);
 *  - every flat face of the result lies in a plane the solid already had;
 *  - the volume is the closed-form solid's, integrated section by section.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts, computeSignedVolume } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { planOffset } from '../half-edge/OffsetPlan';
import { trimmedRailImplOrNull } from '../half-edge/TrimmedRailCore';
import { planTrimmedRailSweep } from '../half-edge/TrimmedRailSweepPlan';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { projectToRailPair } from '../math/RailPairSurface';
import type { TrimmedRailFaceSurface } from '../half-edge/FaceSurface';
import { loadExactBooleanEngine, meshUnion } from './MeshBoolean';
import { buildRegionSolid, buildSweepShell, sweepTrimmedRailFace } from './TrimmedRailSweep';
import { monogonHost, localBox, refit, openSoupEdges, type RefitHost } from './TrimmedRailRefit.testutil';

const T = 600_000;
beforeAll(async () => { await loadDevelopedArcEvaluator(); await loadExactBooleanEngine(); }, 120_000);

// ─── Fixtures ───────────────────────────────────────────────────

interface Notch { x: number; y0: number; z0: number }
/** A notch down through the top rim on the local +y side: |x| < `x`,
 * y > `y0`, z > `z0`. */
const notchBox = (host: RefitHost, n: Notch): HalfEdgeMesh => localBox(
    host, new Vector3(-n.x, n.y0, n.z0), new Vector3(n.x, 2 * host.radius, 1.3 * host.height),
);

interface Fixture { host: RefitHost; mesh: HalfEdgeMesh; wall: Face; notch: Notch }
function notched(host: RefitHost, notch: Notch): Fixture {
    const { mesh } = refit(host, notchBox(host, notch));
    const walls = [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail');
    expect(walls.length).toBe(1);
    return { host, mesh, wall: walls[0], notch };
}

/** cos of the cone's half-angle (1 on a cylinder). */
const cosAlpha = (h: RefitHost): number => h.height / Math.hypot(h.height, h.radius * (1 - h.taper));

/** Volume of the fixture's solid with its wall pushed by `d`, by sections. */
function closedFormVolume(h: RefitHost, n: Notch, d: number): number {
    const dr = d / cosAlpha(h);
    const NZ = 4000, NX = 2000;
    let vol = 0;
    for (let i = 0; i < NZ; i++) {
        const z = (i + 0.5) / NZ * h.height;
        const r = h.radius * (1 + (h.taper - 1) * z / h.height) + dr;
        if (!(r > 0)) continue;
        let area = Math.PI * r * r;
        if (z > n.z0 && r > n.y0) {
            const half = Math.min(n.x, Math.sqrt(r * r - n.y0 * n.y0));
            let cut = 0;
            for (let k = 0; k < NX; k++) {
                const x = -half + 2 * half * (k + 0.5) / NX;
                cut += Math.max(0, Math.sqrt(r * r - x * x) - n.y0);
            }
            area -= cut * 2 * half / NX;
        }
        vol += area * h.height / NZ;
    }
    return vol;
}

/** The planes the notched solid's flat faces lie in (local frame). */
function fixturePlanes(h: RefitHost, n: Notch): Array<{ normal: Vector3; point: Vector3 }> {
    const local: Array<[Vector3, Vector3]> = [
        [new Vector3(0, 0, 1), new Vector3(0, 0, 0)],
        [new Vector3(0, 0, 1), new Vector3(0, 0, h.height)],
        [new Vector3(0, 0, 1), new Vector3(0, 0, n.z0)],
        [new Vector3(1, 0, 0), new Vector3(n.x, 0, 0)],
        [new Vector3(1, 0, 0), new Vector3(-n.x, 0, 0)],
        [new Vector3(0, 1, 0), new Vector3(0, n.y0, 0)],
    ];
    return local.map(([normal, point]) => ({
        normal: normal.clone().transformDirection(h.frame),
        point: point.clone().applyMatrix4(h.frame),
    }));
}

/** Everything a swept result must be. */
function expectSwept(f: Fixture, d: number, out: { mesh: HalfEdgeMesh; wallFaceIds: string[] }): void {
    const { host } = f;
    const m = out.mesh;
    expect(validateMesh(m, '+1', { expectClosed: true })).toEqual([]);
    const ep = computeEulerPoincareCounts(m);
    expect([ep.C, ep.G]).toEqual([1, 0]);
    expect(openSoupEdges(m)).toBe(0);
    // ONE curved face, on the pushed surface, with the rails of that surface.
    const curved = [...m.faces.values()].filter((x) => x.surface.kind !== 'planar'
        && !(x.surface.kind === 'ruled' && x.surface.railA.curve.type === 'line' && x.surface.railB.curve.type === 'line'));
    expect(curved.map((x) => x.id)).toEqual(out.wallFaceIds);
    expect(curved.length).toBe(1);
    const want = d / cosAlpha(host);
    const tol = 1e-9 * host.scale;
    const wall = curved[0];
    for (const head of [wall.outerLoop!, ...wall.innerLoops]) {
        let h = head;
        do {
            expect(Math.abs(host.offWall(h.vertex.position) - want)).toBeLessThan(tol);
            h = h.next!;
        } while (h !== head);
    }
    // Every flat face keeps one of the solid's planes.
    const planes = fixturePlanes(host, f.notch);
    for (const face of m.faces.values()) {
        if (face === wall) continue;
        const verts = m.getFaceVertices(face, 'outer').map((v) => v.position);
        const on = planes.some((p) => verts.every((q) => Math.abs(p.normal.dot(q.clone().sub(p.point))) < tol));
        expect(on, `a flat face left the solid's planes`).toBe(true);
    }
    // The closed-form volume (the soup's chords sit a sagitta inside the wall).
    const exact = closedFormVolume(host, f.notch, d);
    expect(Math.abs(computeSignedVolume(m) - exact) / exact).toBeLessThan(5e-3);
}

const AXIS = new Vector3(0.3, -0.5, 1).normalize();
const CYL: Notch = { x: 1.5, y0: 3, z0: 4.8 };

// ─── The tools ──────────────────────────────────────────────────

describe('ADR-026 §G slice 4 — the sweep\'s shell and protected regions', () => {
    for (const [name, taper] of [['cylinder', 1], ['frustum', 0.6]] as const) {
        it(`${name}: the shell is an analytic solid — two ruled walls on the skins, two flat annuli`, () => {
            const f = notched(monogonHost(name, { radius: 5, height: 8, taper }), { x: 1.5, y0: 2, z0: 4 });
            for (const d of [1.2, -1.2]) {
                const planned = planTrimmedRailSweep(f.mesh, f.wall, d);
                if (!planned.ok) throw new Error(planned.reason);
                const shell = buildSweepShell(planned.plan)!;
                expect(shell).not.toBeNull();
                expect(validateMesh(shell, '+1', { expectClosed: true })).toEqual([]);
                expect(computeEulerPoincareCounts(shell).G).toBe(1);
                const kinds = [...shell.faces.values()].map((x) => x.surface.kind).sort();
                expect(kinds).toEqual(['planar', 'planar', 'ruled', 'ruled']);
                // Each wall's every vertex is on one of the two skins: the
                // pushed surface, or the one standing 2 % of the radius the other side.
                const near = 0.02 * 5 * Math.min(1, taper);
                const skins = [d, d > 0 ? -near : near].map((t) => t / cosAlpha(f.host));
                for (const face of shell.faces.values()) {
                    if (face.surface.kind !== 'ruled') continue;
                    const offs = shell.getFaceVertices(face, 'outer').map((v) => f.host.offWall(v.position));
                    expect(skins.some((s) => offs.every((o) => Math.abs(o - s) < 1e-9))).toBe(true);
                }
                expect(openSoupEdges(shell)).toBe(0);
            }
        }, T);
    }

    it('a push out protects the voids beside the wall (two caps, the notch); a push in protects nothing here', () => {
        const f = notched(monogonHost('cylinder', { radius: 5, height: 8 }), CYL);
        const out = planTrimmedRailSweep(f.mesh, f.wall, 1);
        if (!out.ok) throw new Error(out.reason);
        expect(out.plan.regions.map((r) => r.planes.length).sort()).toEqual([1, 1, 4]);
        const notch = out.plan.regions.find((r) => r.planes.length === 4)!;
        const solid = buildRegionSolid(notch, 200)!;
        expect(validateMesh(solid, '+1', { expectClosed: true })).toEqual([]);
        // The notch's void, run on outward: |x| < 1.5, y > 3, z > 4.8.
        expect(solid.faces.size).toBe(6);
        const xs = [...solid.vertices.values()].map((v) => v.position);
        expect(Math.min(...xs.map((p) => p.x))).toBeCloseTo(-1.5, 9);
        expect(Math.max(...xs.map((p) => p.x))).toBeCloseTo(1.5, 9);
        expect(Math.min(...xs.map((p) => p.y))).toBeCloseTo(3, 9);
        expect(Math.min(...xs.map((p) => p.z))).toBeCloseTo(4.8, 9);
        const inward = planTrimmedRailSweep(f.mesh, f.wall, -1);
        if (!inward.ok) throw new Error(inward.reason);
        expect(inward.plan.regions).toEqual([]);
    }, T);
});

// ─── The sweep ──────────────────────────────────────────────────

describe('ADR-026 §G slice 4 — a push past where the outline keeps its shape', () => {
    it('cylinder, pushed IN past the notch\'s jambs: the plan is a sweep, and the notch shrinks, then goes', () => {
        const f = notched(monogonHost('cylinder', { radius: 5, height: 8 }), CYL);
        const limits = trimmedRailImplOrNull()!.offset.dragLimits(f.mesh, f.wall);
        // The direct op stops where a jamb runs out: R − √(1.5² + 3²).
        expect(limits.toBack).toBeCloseTo(5 - Math.hypot(1.5, 3), 3);
        expect(limits.backBy).toBe('boundary-would-change');
        expect(limits.openBack).toBeCloseTo(5, 3);
        expect(planOffset(f.mesh, f.wall, -1).kind).toBe('rail-offset');
        for (const d of [-1.8, -2.6]) {
            expect(planOffset(f.mesh, f.wall, d).kind).toBe('rail-sweep');
            const before = JSON.stringify(f.mesh.toJSON());
            const r = sweepTrimmedRailFace(f.mesh, f.wall, d);
            if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
            expect(JSON.stringify(f.mesh.toJSON())).toBe(before); // the source is untouched
            expectSwept(f, d, r);
            // At 3.2 the wall is inside the jambs: the notch's back wall and floor still bite (5 faces);
            // at 2.4 the wall is inside the notch's back plane and the notch is gone.
            expect(r.mesh.faces.size).toBe(d === -1.8 ? 5 : 3);
        }
    }, T);

    it('cylinder, pushed OUT (which the direct op also does): the sweep gives the same solid', () => {
        const f = notched(monogonHost('cylinder', { radius: 5, height: 8 }), CYL);
        const r = sweepTrimmedRailFace(f.mesh, f.wall, 1.25);
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expectSwept(f, 1.25, r);
        // The exact engine's union (no BSP fallback since 2026-12-18) keeps
        // the sweep's foot cap as its own faces beside the solid's: 9 faces,
        // where the BSP engine's re-fit merged them into 7. The top is one
        // face: its two pieces are read off their curved outlines. The
        // volume is the direct op's.
        expect(r.mesh.faces.size).toBe(9);
        const direct = new HalfEdgeMesh();
        direct.fromJSON(f.mesh.toJSON());
        trimmedRailImplOrNull()!.offset.offset(direct, direct.faces.get(f.wall.id)!, 1.25);
        expect(Math.abs(computeSignedVolume(direct) - computeSignedVolume(r.mesh)) / computeSignedVolume(direct))
            .toBeLessThan(1e-6);
    }, T);

    it('frustum whose notch\'s back plane touches the rim, pushed OUT: refused by slice 2 at once, swept here', () => {
        // The back plane (y = 3) is tangent to the top rim (radius 3): any
        // growth makes it cut the wall, so the outline changes at once.
        const f = notched(monogonHost('frustum', { radius: 5, height: 8, taper: 0.6 }), CYL);
        const limits = trimmedRailImplOrNull()!.offset.dragLimits(f.mesh, f.wall);
        expect(limits.toFront).toBeLessThan(0.05);
        expect(limits.frontBy).toBe('boundary-would-change');
        expect(planOffset(f.mesh, f.wall, 0.75).kind).toBe('rail-sweep');
        const r = sweepTrimmedRailFace(f.mesh, f.wall, 0.75);
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expectSwept(f, 0.75, r);
    }, T);

    for (const d of [0.8, -1]) {
        it(`frustum with a deep notch, d = ${d}: the cut curves are hyperbolas and the sweep re-derives them`, () => {
            const f = notched(monogonHost('frustum', { radius: 5, height: 8, taper: 0.6 }), { x: 1.5, y0: 2, z0: 4 });
            const r = sweepTrimmedRailFace(f.mesh, f.wall, d);
            if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
            expectSwept(f, d, r);
        }, T);
    }

    it('tilted, off-origin cylinder and building scale: pushed in past the jambs', () => {
        for (const host of [
            monogonHost('tilted', { radius: 5, height: 8, center: new Vector3(40, -25, 12), axis: AXIS }),
            monogonHost('building', { radius: 40, height: 60, center: new Vector3(300, 180, -90), axis: AXIS }),
        ]) {
            const s = host.radius / 5;
            const f = notched(host, { x: 1.5 * s, y0: 3 * s, z0: 0.6 * host.height });
            const d = -1.8 * s;
            expect(planOffset(f.mesh, f.wall, d).kind).toBe('rail-sweep');
            const r = sweepTrimmedRailFace(f.mesh, f.wall, d);
            if (!r.ok) throw new Error(`${host.name}: ${r.reason}: ${r.detail}`);
            expectSwept(f, d, r);
        }
    }, T);

    it('a tilted cutter\'s notch (chord chains on the wall), pushed both ways past its limits', () => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const tilt = new Matrix4().makeRotationAxis(new Vector3(1, 0.4, 0.2).normalize(), 0.45);
        const { mesh } = refit(host, localBox(host, new Vector3(-1.5, 3, 4.8), new Vector3(1.5, 7, 10.4), tilt));
        const wall = [...mesh.faces.values()].find((x) => x.surface.kind === 'trimmed-rail')!;
        const limits = trimmedRailImplOrNull()!.offset.dragLimits(mesh, wall);
        const v0 = computeSignedVolume(mesh);
        for (const d of [-(limits.toBack + 0.6), limits.toFront + 0.6]) {
            expect(planOffset(mesh, wall, d).kind).toBe('rail-sweep');
            const r = sweepTrimmedRailFace(mesh, wall, d);
            if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(openSoupEdges(r.mesh)).toBe(0);
            expect(r.wallFaceIds.length).toBe(1);
            const w = r.mesh.faces.get(r.wallFaceIds[0])!;
            let h = w.outerLoop!;
            do {
                expect(Math.abs(host.offWall(h.vertex.position) - d)).toBeLessThan(1e-9 * host.scale);
                h = h.next!;
            } while (h !== w.outerLoop);
            expect(Math.sign(computeSignedVolume(r.mesh) - v0)).toBe(Math.sign(d));
        }
    }, T);
});

describe('ADR-026 §G slice 4 — a block standing on the cap, over the rim', () => {
    // DeepCAD 0031-00316496: a block joined to the cylinder's top, hanging
    // over the rim and down past the cap. The wall meets the cap at a
    // convex edge and the block's sides at reflex ones, so the void beside
    // the cap is the cap's half-space less the block: not convex. The cap
    // alone is the region (the block is solid; a union leaves it as it is).
    const B = { x: 1.5, y0: 2, y1: 6, z0: 6.5, z1: 10 };
    const blocked = (): Fixture & { r: number } => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const u = meshUnion(host.mesh, localBox(host, new Vector3(-B.x, B.y0, B.z0), new Vector3(B.x, B.y1, B.z1)), { refitCurvedFaces: true });
        if (!u.ok) throw new Error('fixture failed');
        const walls = [...u.mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail');
        expect(walls.length).toBe(1);
        return { host, mesh: u.mesh, wall: walls[0], notch: CYL, r: 5 };
    };
    /** The cylinder grown to radius `r`, joined with the block, by sections. */
    const volume = (r: number): number => {
        const NZ = 2000, NX = 2000;
        let vol = 0;
        for (let i = 0; i < NZ; i++) {
            const z = (i + 0.5) / NZ * B.z1;
            let area = z < 8 ? Math.PI * r * r : 0;
            if (z > B.z0) {
                for (let k = 0; k < NX; k++) {
                    const x = -B.x + 2 * B.x * (k + 0.5) / NX;
                    const inDisk = z < 8 && Math.abs(x) < r ? Math.sqrt(r * r - x * x) : -Infinity;
                    area += Math.max(0, B.y1 - Math.max(B.y0, inDisk)) * 2 * B.x / NX;
                }
            }
            vol += area * B.z1 / NZ;
        }
        return vol;
    };

    it('pulled OUT past where the outline keeps its shape: the caps are the regions, the wall grows round the block', () => {
        const f = blocked();
        const limits = trimmedRailImplOrNull()!.offset.dragLimits(f.mesh, f.wall);
        // The direct op stops before the wall passes the block's outer face.
        const d = 2;
        expect(limits.toFront).toBeLessThan(d);
        expect(limits.frontBy).toBe('boundary-would-change');
        const planned = planTrimmedRailSweep(f.mesh, f.wall, d);
        if (!planned.ok) throw new Error(planned.reason);
        expect(planned.plan.regions.map((x) => x.planes.length)).toEqual([1, 1]);
        expect(planOffset(f.mesh, f.wall, d).kind).toBe('rail-sweep');
        const r = sweepTrimmedRailFace(f.mesh, f.wall, d);
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(openSoupEdges(r.mesh)).toBe(0);
        expect(r.wallFaceIds.length).toBe(1);
        const w = r.mesh.faces.get(r.wallFaceIds[0])!;
        let h = w.outerLoop!;
        do {
            expect(Math.abs(f.host.offWall(h.vertex.position) - d)).toBeLessThan(1e-9 * f.host.scale);
            h = h.next!;
        } while (h !== w.outerLoop);
        const exact = volume(5 + d);
        expect(Math.abs(computeSignedVolume(r.mesh) - exact) / exact).toBeLessThan(5e-3);
    }, T);
});

describe('ADR-026 §G slice 4 — a wall standing on a plate, pulled out past the plate\'s side', () => {
    // The 0031 boss (a block over its rim, which sends the pull to the
    // sweep) standing on a plate whose +x side is 1 past the wall. The
    // plate's top meets the wall at a reflex edge, so it seeds no region;
    // without the floor rule the shell's axial overshoot was unioned in
    // below the plate (a valid solid hanging to z = −8.3 at d = 2). The
    // plate's top is a floor: its back half-space is protected, and the
    // grown wall overhangs the side, standing on the plate's plane.
    const B = { x: 1.5, y0: 2, y1: 6, z0: 6.5, z1: 10 };
    const PLATE = { min: new Vector3(-12, -12, -2), max: new Vector3(6, 12, 0) };
    const onPlate = (): Fixture => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const block = meshUnion(host.mesh, localBox(host, new Vector3(-B.x, B.y0, B.z0), new Vector3(B.x, B.y1, B.z1)), { refitCurvedFaces: true });
        if (!block.ok) throw new Error('fixture failed');
        const u = meshUnion(block.mesh, localBox(host, PLATE.min, PLATE.max), { refitCurvedFaces: true });
        if (!u.ok) throw new Error('fixture failed');
        expect(validateMesh(u.mesh, '+1', { expectClosed: true })).toEqual([]);
        const walls = [...u.mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail');
        expect(walls.length).toBe(1);
        return { host, mesh: u.mesh, wall: walls[0], notch: CYL };
    };

    it('the plate\'s top is a floor; the grown wall overhangs the side, nothing hangs below the plate', () => {
        const f = onPlate();
        const d = 2;
        expect(planOffset(f.mesh, f.wall, d).kind).toBe('rail-sweep');
        const planned = planTrimmedRailSweep(f.mesh, f.wall, d);
        if (!planned.ok) throw new Error(planned.reason);
        // The plate's top (its back half-space) and the block's cap.
        expect(planned.plan.regions.map((x) => x.planes.length)).toEqual([1, 1]);
        const r = sweepTrimmedRailFace(f.mesh, f.wall, d);
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(r.wallFaceIds.length).toBe(1);
        // The host's axis is world z through the origin: local z is world z.
        for (const v of r.mesh.vertices.values()) {
            expect(v.position.z).toBeGreaterThanOrEqual(PLATE.min.z - 1e-9);
            expect(v.position.z).toBeLessThanOrEqual(B.z1 + 1e-9);
        }
        // Plate + the cylinder grown to r = 7 (8 high) + the block above
        // the cylinder's top (all of the block below it is inside r = 7).
        const size = PLATE.max.clone().sub(PLATE.min);
        const exact = size.x * size.y * size.z + Math.PI * 49 * 8 + 2 * B.x * (B.y1 - B.y0) * (B.z1 - 8);
        expect(Math.abs(computeSignedVolume(r.mesh) - exact) / exact).toBeLessThan(5e-3);
    }, T);

    it('a plain notched wall on the plate: the drag stops at the plate\'s side, and past it the pull is swept', () => {
        // No block over the rim: nothing ahead of the wall bounds the direct
        // op. Its bottom rim is an inner loop of the plate's top, and past
        // the side that loop would leave the plate (rule 8d), so the limit
        // is the side (to the rim's sag) and the pull past it is a sweep.
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const u = meshUnion(notched(host, CYL).mesh, localBox(host, PLATE.min, PLATE.max), { refitCurvedFaces: true });
        if (!u.ok) throw new Error('fixture failed');
        const wall = [...u.mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-rail')!;
        const limits = trimmedRailImplOrNull()!.offset.dragLimits(u.mesh, wall);
        expect(limits.frontBy).toBe('boundary-would-change');
        expect(limits.toFront).toBeGreaterThan(1);
        expect(limits.toFront).toBeLessThan(1.01);
        expect(planOffset(u.mesh, wall, 0.5).kind).toBe('rail-offset');
        const d = 2;
        expect(planOffset(u.mesh, wall, d).kind).toBe('rail-sweep');
        const r = sweepTrimmedRailFace(u.mesh, wall, d);
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(r.wallFaceIds.length).toBe(1);
        for (const v of r.mesh.vertices.values()) expect(v.position.z).toBeGreaterThanOrEqual(PLATE.min.z - 1e-9);
        const size = PLATE.max.clone().sub(PLATE.min);
        const exact = size.x * size.y * size.z + closedFormVolume(host, CYL, d);
        expect(Math.abs(computeSignedVolume(r.mesh) - exact) / exact).toBeLessThan(5e-3);
    }, T);
});

// ─── What is still refused ──────────────────────────────────────

describe('ADR-026 §G slice 4 — what a sweep does not take, and a decal it does', () => {
    it('past the focal distance (the wall would pass through its axis)', () => {
        const f = notched(monogonHost('cylinder', { radius: 5, height: 8 }), CYL);
        const plan = planOffset(f.mesh, f.wall, -5.2);
        expect(plan.kind === 'reject' && plan.code).toBe('past-center');
        expect(sweepTrimmedRailFace(f.mesh, f.wall, -5.2).ok).toBe(false);
    }, T);

    it('a wall beside a NON-CONVEX void (an L-shaped cutter, one plane at two of its inner corners): swept as convex pieces, the same void cut from the offset cylinder', () => {
        const withL = (radius: number) => {
            const host = monogonHost('cylinder', { radius, height: 8 });
            const at = monogonHost('cylinder', { radius: 5, height: 8 });
            // Two boxes joined into an L, cut down through the rim.
            const a = localBox(at, new Vector3(-1.5, 3, 4.8), new Vector3(1.5, 10, 10.4));
            const b = localBox(at, new Vector3(-1.5, 2, 6.4), new Vector3(3.5, 3.5, 10.4));
            const cutter = meshUnion(a, b);
            if (!cutter.ok) throw new Error('fixture failed');
            return refit(host, cutter.mesh).mesh;
        };
        const mesh = withL(5);
        const wall = [...mesh.faces.values()].find((x) => x.surface.kind === 'trimmed-rail')!;
        for (const d of [1, -1]) {
            const out = planTrimmedRailSweep(mesh, wall, d);
            expect(out.ok ? 'planned' : out.reason).toBe('planned');
            const r = sweepTrimmedRailFace(mesh, wall, d);
            if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            const want = computeSignedVolume(withL(5 + d));
            expect(Math.abs(computeSignedVolume(r.mesh) - want)).toBeLessThan(1e-9 * want);
        }
    }, T);

    it('a wall that carries a decal, pushed past the outline: swept, and the decal drawn again on the moved wall', () => {
        const f = notched(monogonHost('cylinder', { radius: 5, height: 8 }), CYL);
        const rails = (f.wall.surface as TrimmedRailFaceSurface).rails;
        const uv = projectToRailPair(rails, new Vector3(5, 0, 3));
        imprintDevelopedCircle(f.mesh, f.wall, [uv.u, uv.v], 0.8);
        const before = JSON.stringify(f.mesh.toJSON());
        expect(planOffset(f.mesh, f.wall, -2.6).kind).toBe('rail-sweep');
        const r = sweepTrimmedRailFace(f.mesh, f.wall, -2.6);
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const discs = [...r.mesh.faces.values()].filter((g) => g.surface.kind === 'host-patch');
        expect(discs).toHaveLength(1);
        const at = discs[0].outerLoop!.vertex.position;
        expect(Math.hypot(at.x, at.y)).toBeCloseTo(5 - 2.6, 9);
        // The sweep works on a copy: the mesh it was given is untouched.
        expect(JSON.stringify(f.mesh.toJSON())).toBe(before);
    }, T);
});
