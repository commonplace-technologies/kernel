/**
 * ADR-026 §G slice 2 — Offset on a `trimmed-rail` face.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { HalfEdgeMesh as Mesh } from './HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts, computeSignedVolume } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { computeFaceSurfaceArea } from './FaceArea';
import { planOffset } from './OffsetPlan';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { TrimmedRailOffsetRejection } from './TrimmedRailOffset';
import { offsetRailPair, projectToRailPair, restrictRailPairV } from '../math/RailPairSurface';
import { addCuboidShell } from './CuboidBuilder';
import { monogonHost, localBox, refit, openSoupEdges, type RefitHost } from '../bsp/TrimmedRailRefit.testutil';

const T = 120_000;
beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const TILT = new Vector3(0.31, -0.52, 0.79).normalize();
/** A wall notched through its top rim: one `trimmed-rail` face. */
function notched(host: RefitHost, acrossSeam = false): { mesh: HalfEdgeMesh; wall: Face } {
    const R = host.radius, H = host.height;
    const box = acrossSeam
        ? localBox(host, new Vector3(0.6 * R, -0.3 * R, 0.6 * H), new Vector3(1.4 * R, 0.3 * R, 1.3 * H))
        : localBox(host, new Vector3(-0.3 * R, 0.6 * R, 0.6 * H), new Vector3(0.3 * R, 1.4 * R, 1.3 * H));
    const { mesh, report } = refit(host, box);
    const wall = mesh.faces.get(report.refitted[0].faceId)!;
    expect(wall.surface.kind).toBe('trimmed-rail');
    return { mesh, wall };
}
/** A wall with its top 30 % cut away by a slab: one `trimmed-rail` band. */
function slabbed(host: RefitHost): { mesh: HalfEdgeMesh; wall: Face } {
    const R = host.radius, H = host.height;
    const { mesh, report } = refit(host, localBox(host, new Vector3(-2 * R, -2 * R, 0.7 * H), new Vector3(2 * R, 2 * R, 1.3 * H)));
    const wall = mesh.faces.get(report.refitted[0].faceId)!;
    expect(wall.surface.kind).toBe('trimmed-rail');
    return { mesh, wall };
}
const offsetOp = () => trimmedRailImplOrNull()!.offset;

const HOSTS: Array<() => RefitHost> = [
    () => monogonHost('cylinder', { radius: 5, height: 8 }),
    () => monogonHost('cylinder, tilted + off-origin', { radius: 5, height: 8, axis: TILT, center: new Vector3(31, -17, 9) }),
    () => monogonHost('cylinder, building scale (R 50)', { radius: 50, height: 80, axis: TILT, center: new Vector3(250, -130, 12) }),
];

describe('ADR-026 §G slice 2 — Offset on a trimmed-rail face', () => {
    for (const makeHost of HOSTS) {
        const label = makeHost().name;
        for (const sign of [1, -1] as const) {
            for (const acrossSeam of [false, true]) {
                it(`${label}: pushed ${sign > 0 ? 'out' : 'in'}${acrossSeam ? ', notch across the seam' : ''}`, () => {
                    const host = makeHost();
                    const { mesh, wall } = notched(host, acrossSeam);
                    const d = sign * 0.15 * host.radius;
                    const area = computeFaceSurfaceArea(mesh, wall);
                    const before = computeSignedVolume(mesh);
                    const faces = mesh.faces.size;
                    expect(planOffset(mesh, wall, d)).toEqual({ kind: 'rail-offset', distance: d });
                    const top: { topFace?: Face } = {};
                    offsetOp().offset(mesh, wall, d, top);
                    expect(top.topFace).toBe(wall);
                    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                    const ep = computeEulerPoincareCounts(mesh);
                    expect([ep.C, ep.G]).toEqual([1, 0]);
                    expect(openSoupEdges(mesh)).toBe(0);
                    // The cap lies on the offset surface (the one the face
                    // now carries), and no face was added: every neighbor is
                    // flat here, so the boundary slid in their planes.
                    expect(mesh.faces.size).toBe(faces);
                    expect(wall.surface.kind).toBe('trimmed-rail');
                    if (wall.surface.kind !== 'trimmed-rail') return;
                    const tol = 1e-9 * host.scale;
                    for (const head of [wall.outerLoop!, ...wall.innerLoops]) {
                        let h = head;
                        do {
                            expect(projectToRailPair(wall.surface.rails, h.vertex.position).dist).toBeLessThan(tol);
                            h = h.next!;
                        } while (h !== head);
                    }
                    // On a right cylinder the offset surface is the cylinder
                    // of radius R + d, cut by the same notch: closed forms.
                    if (host.taper === 1) {
                        const R = host.radius, H = host.height, r = R + d;
                        let h = wall.outerLoop!;
                        do {
                            expect(Math.abs(host.offWall(h.vertex.position) - d)).toBeLessThan(tol);
                            h = h.next!;
                        } while (h !== wall.outerLoop);
                        // The notch: |x| < a (local), across 0.4 H of the height.
                        const a = 0.3 * R, hn = 0.4 * H;
                        const inNotch = (rho: number) => rho * rho * Math.asin(a / rho) + a * Math.sqrt(rho * rho - a * a);
                        const swept = H * Math.PI * (r * r - R * R) - hn * (inNotch(r) - inNotch(R));
                        const after = computeSignedVolume(mesh);
                        expect(Math.abs(after - before - swept) / Math.abs(swept)).toBeLessThan(2e-2);
                        const capArea = 2 * Math.PI * r * H - hn * 2 * r * Math.asin(a / r);
                        expect(Math.abs(computeFaceSurfaceArea(mesh, wall) - capArea) / capArea).toBeLessThan(1e-5);
                        expect(Math.abs(area - (2 * Math.PI * R * H - hn * 2 * R * Math.asin(a / R))) / area).toBeLessThan(1e-5);
                    } else {
                        expect(Math.sign(computeSignedVolume(mesh) - before)).toBe(sign);
                    }
                }, T);
            }
        }
    }

    for (const sign of [1, -1] as const) {
        it(`frustum band: pushed ${sign > 0 ? 'out' : 'in'} it is the same cone, moved along its axis`, () => {
            const host = monogonHost('frustum', { radius: 5, height: 8, taper: 0.6 });
            const { mesh, wall } = slabbed(host);
            const d = sign * 0.6;
            const faces = mesh.faces.size;
            const before = computeSignedVolume(mesh);
            expect(planOffset(mesh, wall, d)).toEqual({ kind: 'rail-offset', distance: d });
            offsetOp().offset(mesh, wall, d);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(mesh.faces.size).toBe(faces);
            expect(openSoupEdges(mesh)).toBe(0);
            // The wall's slope: radius falls 2 over a height of 8. A normal
            // offset d moves the cone out by d / cos(slope) at every height.
            const grow = d * Math.hypot(8, 2) / 8;
            let h = wall.outerLoop!;
            do {
                expect(Math.abs(host.offWall(h.vertex.position) - grow)).toBeLessThan(1e-9 * host.scale);
                h = h.next!;
            } while (h !== wall.outerLoop);
            // A frustum from z = 0 to 5.6 with radii grown by `grow`.
            const vol = (r0: number, r1: number) => Math.PI * 5.6 / 3 * (r0 * r0 + r0 * r1 + r1 * r1);
            const swept = vol(5 + grow, 3.6 + grow) - vol(5, 3.6);
            expect(Math.abs(computeSignedVolume(mesh) - before - swept) / Math.abs(swept)).toBeLessThan(2e-2);
        }, T);
    }

    it('pushed in from a rim, the caps shrink with the wall: no face is added and nothing overlaps', () => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const { mesh, wall } = notched(host);
        const faces = mesh.faces.size;
        offsetOp().offset(mesh, wall, -0.75);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(mesh.faces.size).toBe(faces);
        // The bottom cap is now the smaller disc: one arc of radius R − d.
        const bottom = [...mesh.faces.values()].find((f) =>
            f.surface.kind === 'planar' && mesh.getFaceHalfEdges(f, 'outer').every((h) => Math.abs(h.vertex.position.z) < 1e-9))!;
        const arcs = mesh.getFaceHalfEdges(bottom, 'outer').filter((h) => h.curve.type === 'arc');
        expect(arcs.length).toBe(1);
        expect(arcs[0].curve.type === 'arc' && arcs[0].curve.radius).toBeCloseTo(4.25, 12);
        // The notch's jambs stayed in their planes (|x| = 1.5), now deeper.
        for (const v of mesh.vertices.values()) {
            const p = v.position;
            if (p.y > 3.5 && Math.abs(Math.abs(p.x) - 1.5) < 0.1) expect(Math.abs(Math.abs(p.x) - 1.5)).toBeLessThan(1e-9);
        }
    }, T);

    it('the live drag (setOffset) lands where a fresh offset to that distance does', () => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const a = notched(host);
        offsetOp().offset(a.mesh, a.wall, 1e-9, undefined, { check: false });
        expect(offsetOp().setOffset(a.wall, 0.8)).toBe(true);
        const b = notched(monogonHost('cylinder', { radius: 5, height: 8 }));
        offsetOp().offset(b.mesh, b.wall, 0.8);
        const key = (m: HalfEdgeMesh) => [...m.vertices.values()]
            .map((v) => v.position.toArray().map((x) => x.toFixed(9)).join(',')).sort();
        expect(key(a.mesh)).toEqual(key(b.mesh));
        expect(validateMesh(a.mesh, '+1', { expectClosed: true })).toEqual([]);
        // Past the focal distance the cap stays where it was.
        expect(offsetOp().setOffset(a.wall, -5.5)).toBe(false);
        expect(validateMesh(a.mesh, '+1', { expectClosed: true })).toEqual([]);
    }, T);

    it('save / load after an offset', () => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const { mesh, wall } = notched(host);
        offsetOp().offset(mesh, wall, 0.6);
        const loaded = new Mesh();
        loaded.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect(validateMesh(loaded, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(loaded)).toBeCloseTo(computeSignedVolume(mesh), 6);
    }, T);

    describe('refused, typed, mesh untouched', () => {
        it('past the focal distance (a cylinder band pushed in to its axis)', () => {
            const host = monogonHost('cylinder', { radius: 5, height: 8 });
            const { mesh, wall } = slabbed(host);
            const json = JSON.stringify(mesh.toJSON());
            const plan = planOffset(mesh, wall, -5.2);
            expect(plan.kind === 'reject' && plan.code).toBe('past-center');
            expect(() => offsetOp().offset(mesh, wall, -5.2)).toThrow(TrimmedRailOffsetRejection);
            expect(JSON.stringify(mesh.toJSON())).toBe(json);
            const limits = offsetOp().dragLimits(mesh, wall);
            // The band shrinks to nothing at its axis (a few thousandths short:
            // a band that thin no longer validates).
            expect(limits.toBack).toBeGreaterThan(4.98);
            expect(limits.toBack).toBeLessThanOrEqual(5);
            expect(limits.backBy).toBe('past-center');
            expect(limits.toFront).toBeGreaterThan(50);
        }, T);

        it('where the outline would have to change shape (a jamb used up, a notch that outgrows its rim): not this op — the plan is a sweep (slice 4)', () => {
            // A notch 1.5 either side, 3 deep: pushed in, the wall's edge
            // slides down each jamb and reaches the notch's back at
            // R − √(1.5² + 3²).
            const host = monogonHost('cylinder', { radius: 5, height: 8 });
            const { mesh, wall } = notched(host);
            const limits = offsetOp().dragLimits(mesh, wall);
            expect(limits.backBy).toBe('boundary-would-change');
            expect(limits.toBack).toBeCloseTo(5 - Math.hypot(1.5, 3), 3);
            const json = JSON.stringify(mesh.toJSON());
            // The DIRECT op still refuses it, untouched; the plan hands the
            // push to the Boolean sweep (`bsp/TrimmedRailSweep`, slice 4).
            expect(planOffset(mesh, wall, -2).kind).toBe('rail-sweep');
            expect(() => offsetOp().offset(mesh, wall, -2)).toThrow(/change shape/);
            expect(JSON.stringify(mesh.toJSON())).toBe(json);
            // On a frustum the same notch's back plane meets the wall in a
            // hyperbola that runs out through the top rim as the wall grows:
            // not bent by this op.
            const cone = monogonHost('frustum', { radius: 5, height: 8, taper: 0.6 });
            const n = notched(cone);
            expect(offsetOp().dragLimits(n.mesh, n.wall).frontBy).toBe('boundary-would-change');
            expect(planOffset(n.mesh, n.wall, 0.75).kind).toBe('rail-sweep');
            expect(() => offsetOp().offset(n.mesh, n.wall, 0.75)).toThrow(/change shape/);
        }, T);

        it('an oblique wall with a notch: exact rows, the notch\'s plane sections slide as plane cuts (S2)', () => {
            const host = monogonHost('oblique cylinder', { radius: 5, height: 8, shear: new Vector3(2, 0.7, 0) });
            const { mesh, wall } = notched(host);
            if (wall.surface.kind !== 'trimmed-rail') throw new Error('not trimmed-rail');
            const base = wall.surface.rails;
            const faces = mesh.faces.size;
            expect(planOffset(mesh, wall, 0.5).kind).toBe('rail-offset');
            offsetOp().offset(mesh, wall, 0.5);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(mesh.faces.size).toBe(faces);
            // Every corner of the moved wall is on the base surface's offset
            // by 0.5 (extended along its rulings: a rim slides past `v = 1`).
            const lifted = restrictRailPairV(offsetRailPair(base, 0.5, 1e-9)!, -1, 2)!;
            let h = wall.outerLoop!;
            do {
                expect(projectToRailPair(lifted, h.vertex.position).dist).toBeLessThan(1e-6);
                expect(h.curve.type === 'line' || h.curve.type === 'surface-intersection').toBe(true);
                h = h.next!;
            } while (h !== wall.outerLoop);
        }, T);

        it('an outward push into another solid plans the direct op', () => {
            const host = monogonHost('cylinder', { radius: 5, height: 8 });
            const { mesh, wall } = notched(host);
            // A slab standing 1 off the wall, in the same mesh.
            const slab = localBox(host, new Vector3(6, -2, 1), new Vector3(7, 2, 5));
            const merged = new Mesh();
            merged.fromJSON(mesh.toJSON());
            const other = slab.toJSON();
            const all = merged.toJSON();
            for (const k of ['vertices', 'halfEdges', 'faces'] as const) (all[k] as unknown[]).push(...(other[k] as unknown[]));
            merged.fromJSON(all);
            const w = merged.faces.get(wall.id)!;
            // Another solid is joined after the push, not run into (decision 2026-11-25).
            expect(planOffset(merged, w, 2).kind).toBe('rail-offset');
            expect(planOffset(merged, w, 0.5).kind).toBe('rail-offset');
        }, T);
    });
    it('the limits follow the mesh: a face put, then moved, in front of the wall (the memo once keyed on its outline only)', () => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const { mesh, wall } = slabbed(host);
        expect(offsetOp().dragLimits(mesh, wall).toFront).toBeGreaterThan(50);
        // A slab across +x, 3 out from the wall: the push meets it there.
        addCuboidShell(mesh, { min: new Vector3(8, -20, -5), max: new Vector3(9, 20, 15) });
        const put = offsetOp().dragLimits(mesh, wall);
        expect(put.frontBy).toBe('reaches-far-wall');
        // (Cast from samples on the band, none exactly at its +x extreme.)
        expect(put.toFront).toBeGreaterThan(2.9);
        expect(put.toFront).toBeLessThan(3.3);
        // Moved 1 closer: the limit follows.
        for (const v of mesh.vertices.values()) if (v.position.x > 7.5) v.position = v.position.clone().setX(v.position.x - 1);
        const moved = offsetOp().dragLimits(mesh, wall);
        expect(moved.toFront).toBeGreaterThan(1.9);
        expect(moved.toFront).toBeLessThan(put.toFront - 0.9);
    }, T);
});
