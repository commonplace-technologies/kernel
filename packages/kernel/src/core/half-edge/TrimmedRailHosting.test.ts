/**
 * ADR-026 §G slice 3 — a `trimmed-rail` face HOSTS what a rail pair hosts:
 * a developed-circle decal (and a decal on that decal), with the validator,
 * the render soup, the pick, area, save / load and Booleans all reading the
 * face's surface through its rail view (`RailHostView.railHostOf`).
 *
 * Every measure is independent of the face's descriptor: the wall is the
 * fixture's closed-form surface (`RefitHost.offWall`), a decal's area is
 * `π r²` (the wall is developable), and the Boolean results are compared
 * with the same Boolean on a wall that never carried a decal.
 *
 * The Line tool's windows are in a host test.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { loadDevelopedArcEvaluator, DevelopedTrimRejection } from './DevelopedArcCore';
import { imprintDevelopedCircle, checkDevelopedCircle } from './DevelopedCircleImprint';
import { computeFaceSurfaceArea } from './FaceArea';
import { raycastFace } from './RuledSurface';
import { pointInFaceTrimmedTriState } from './PointLocation';
import { railHostOf, isRailView } from './RailHostView';
import { hasRails, type TrimmedRailFaceSurface } from './FaceSurface';
import { isSurfaceTrim } from './EdgeCurve';
import { sampleHalfEdgeAtParameters, selfLoopArcForward, tessellateHalfEdge } from './EdgeTessellation';
import { planOffset } from './OffsetPlan';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { projectToRailPair, railPairNormal, railPairPoint } from '../math/RailPairSurface';
import { meshDifference } from '../bsp/MeshBoolean';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import type { TrimmedRailRefitReport } from '../bsp/TrimmedRailRefit';
import {
    monogonHost, localBox, refit, openSoupEdges, type RefitHost,
} from '../bsp/TrimmedRailRefit.testutil';
import { OWN_SIZE_DEVIATION } from './RenderDeviation';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

const T = 120_000;
beforeAll(async () => { await loadDevelopedArcEvaluator(); });

// ─── Fixtures ───────────────────────────────────────────────────

interface Fixture {
    host: RefitHost;
    mesh: HalfEdgeMesh;
    wall: Face;
    rails: TrimmedRailFaceSurface['rails'];
}

/** A point of the fixture's ANALYTIC wall (world), at angle `theta` about
 * the axis (from the seam) and height `z`. */
function wallAt(host: RefitHost, theta: number, z: number): Vector3 {
    const t = z / host.height;
    const r = host.radius * (1 + (host.taper - 1) * t);
    return new Vector3(
        r * Math.cos(theta) + host.shear.x * t,
        r * Math.sin(theta) + host.shear.y * t,
        z,
    ).applyMatrix4(host.frame);
}

/** The host with a notch cut down through its top rim on the seam side:
 * the wall comes back as ONE `trimmed-rail` face. */
function notched(host: RefitHost): Fixture {
    const R = host.radius, H = host.height;
    const box = localBox(host, new Vector3(0.3 * R, -0.3 * R, 0.5 * H), new Vector3(1.6 * R, 0.3 * R, 1.3 * H));
    const { mesh, report } = refit(host, box);
    expect(report.bailed).toEqual([]);
    const walls = [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail');
    expect(walls.length).toBe(1);
    const wall = walls[0];
    return { host, mesh, wall, rails: (wall.surface as TrimmedRailFaceSurface).rails };
}

const AXIS = new Vector3(0.3, -0.5, 1).normalize();
const HOSTS: Array<[string, () => RefitHost]> = [
    ['cylinder', () => monogonHost('cylinder', { radius: 5, height: 8 })],
    ['tilted, off-origin cylinder', () => monogonHost('tilted', {
        radius: 5, height: 8, center: new Vector3(40, -25, 12), axis: AXIS,
    })],
    ['frustum', () => monogonHost('frustum', { radius: 5, height: 8, taper: 0.6 })],
    ['building-scale tilted cylinder', () => monogonHost('building', {
        radius: 40, height: 60, center: new Vector3(300, 180, -90), axis: AXIS,
    })],
];

/** Decal center: the side of the wall away from the notch, below it. */
const DECAL = { theta: -Math.PI / 2, zRel: 0.4, rRel: 0.2 };

function decalOn(f: Fixture, face: Face = f.wall, rRel = DECAL.rRel) {
    const c = wallAt(f.host, DECAL.theta, DECAL.zRel * f.host.height);
    const uv = projectToRailPair(f.rails, c);
    const r = rRel * f.host.radius;
    const res = imprintDevelopedCircle(f.mesh, face, [uv.u, uv.v], r);
    return { ...res, c, uv, r };
}

function clean(mesh: HalfEdgeMesh): void {
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
}

function roundTrip(mesh: HalfEdgeMesh): HalfEdgeMesh {
    const out = new HalfEdgeMesh();
    out.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
    return out;
}

// ─── The rail view ──────────────────────────────────────────────

describe('ADR-026 §G slice 3 — the rail view of a trimmed-rail face', () => {
    for (const [name, make] of HOSTS) {
        it(`${name}: the kernel's rail readers reproduce the carried surface on the view`, () => {
            const f = notched(make());
            const view = railHostOf(f.wall)!;
            expect(view).not.toBeNull();
            expect(view).not.toBe(f.wall);
            expect(isRailView(view)).toBe(true);
            expect(isRailView(f.wall)).toBe(false);
            expect(view.id).toBe(f.wall.id);
            expect(view.innerLoops).toEqual([]);
            if (!hasRails(view.surface)) throw new Error('view has no rails');
            // Curve sense: a whole-circle rail stores the way the wall walks it
            // (rail A along u, rail B against it), as the rules read it.
            const { railA, railB } = view.surface;
            if (railA.twin!.vertex === railA.vertex) {
                expect([railA.curveForward, railA.twin!.curveForward]).toEqual([true, false]);
                expect([railB.curveForward, railB.twin!.curveForward]).toEqual([false, true]);
                for (const he of [railA, railA.twin!, railB, railB.twin!]) expect(selfLoopArcForward(he)).toBe(he.curveForward);
            }
            // Not in the mesh: nothing of it is registered.
            expect(f.mesh.halfEdges.has(view.surface.railA.id)).toBe(false);
            expect(f.mesh.faces.get(view.id)).toBe(f.wall);
            // S(u, v) = (1 − v)·A(u) + v·B(1 − u) on the view = the by-value surface,
            // and both lie on the fixture's analytic wall.
            for (const u of [0.07, 0.31, 0.5, 0.77, 0.96]) {
                const [a] = sampleHalfEdgeAtParameters(view.surface.railA, [u]);
                const [b] = sampleHalfEdgeAtParameters(view.surface.railB, [1 - u]);
                for (const v of [0, 0.4, 1]) {
                    const p = a.clone().multiplyScalar(1 - v).addScaledVector(b, v);
                    expect(p.distanceTo(railPairPoint(f.rails, u, v))).toBeLessThan(1e-9 * f.host.scale);
                    expect(Math.abs(f.host.offWall(p))).toBeLessThan(1e-9 * f.host.scale);
                }
            }
        }, T);
    }

    it('a rail pair is its own host; a flat face has none; the view is rebuilt when the rails move', () => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const ruled = [...host.mesh.faces.values()].find((x) => hasRails(x.surface))!;
        expect(railHostOf(ruled)).toBe(ruled);
        const flat = [...host.mesh.faces.values()].find((x) => x.surface.kind === 'planar')!;
        expect(railHostOf(flat)).toBeNull();
        expect(railHostOf(null)).toBeNull();

        const f = notched(host);
        const before = railHostOf(f.wall)!;
        expect(railHostOf(f.wall)).toBe(before); // memoized
        bakeRigidTransform(f.mesh, new Matrix4().makeTranslation(3, -2, 7));
        const after = railHostOf(f.wall)!;
        expect(after).not.toBe(before);
        if (!hasRails(after.surface)) throw new Error('no rails');
        const [a] = sampleHalfEdgeAtParameters(after.surface.railA, [0.4]);
        const rails = (f.wall.surface as TrimmedRailFaceSurface).rails;
        expect(a.distanceTo(railPairPoint(rails, 0.4, 0))).toBeLessThan(1e-9);
    }, T);
});

// ─── Decals ─────────────────────────────────────────────────────

describe('ADR-026 §G slice 3 — a developed circle imprints on a trimmed-rail face', () => {
    for (const [name, make] of HOSTS) {
        it(`${name}: counts, validator, ring on the wall, π r², watertight soup, pick, save / load`, () => {
            const f = notched(make());
            const scale = f.host.scale;
            const e0 = computeEulerPoincareCounts(f.mesh);
            const wallArea0 = computeFaceSurfaceArea(f.mesh, f.wall);
            const d = decalOn(f);

            // Topology: one vertex, one edge, one face, one ring.
            const e1 = computeEulerPoincareCounts(f.mesh);
            expect([e1.V - e0.V, e1.E - e0.E, e1.F - e0.F, e1.H - e0.H]).toEqual([1, 1, 1, 1]);
            expect(d.disc.surface).toEqual({ kind: 'host-patch', hostFaceId: f.wall.id, offset: 0 });
            expect(f.wall.surface.kind).toBe('trimmed-rail');
            expect(f.wall.innerLoops.length).toBe(1);
            clean(f.mesh); // rules 15, 18 and 21 among them

            // The ring lies on the analytic wall, a developed distance r from the center.
            const ring = tessellateHalfEdge(d.discEdge, OWN_SIZE_DEVIATION, f.mesh);
            expect(ring.length).toBeGreaterThan(12);
            for (const p of ring) expect(Math.abs(f.host.offWall(p))).toBeLessThan(1e-9 * scale);

            // Area: the disc is π r² (the wall is developable), and the wall lost exactly that.
            const discArea = computeFaceSurfaceArea(f.mesh, d.disc);
            const want = Math.PI * d.r * d.r;
            expect(Math.abs(discArea - want) / want).toBeLessThan(2e-3);
            const wallArea1 = computeFaceSurfaceArea(f.mesh, f.wall);
            expect(Math.abs(wallArea0 - wallArea1 - discArea) / want).toBeLessThan(2e-3);

            // The render / compositor soup of it is watertight.
            expect(openSoupEdges(f.mesh)).toBe(0);

            // Pick: the disc over the wall at its center; the wall just outside the ring.
            const n = railPairNormal(f.rails, d.uv.u, d.uv.v);
            const hit = new Vector3();
            const down = (p: Vector3) => new Ray(p.clone().addScaledVector(n, 0.5 * f.host.radius), n.clone().negate());
            expect(raycastFace(d.disc, f.mesh.getFaceVertices(d.disc), down(d.c), hit)).toBe(true);
            expect(hit.distanceTo(d.c)).toBeLessThan(4 * CHORD_5MM);
            const wallHit = new Vector3();
            if (raycastFace(f.wall, f.mesh.getFaceVertices(f.wall), down(d.c), wallHit)) {
                // Through the hole: only the far side of the same wall.
                expect(wallHit.distanceTo(d.c)).toBeGreaterThan(f.host.radius);
            }
            const beside = wallAt(f.host, DECAL.theta + 2.2 * d.r / f.host.radius, DECAL.zRel * f.host.height);
            expect(raycastFace(f.wall, f.mesh.getFaceVertices(f.wall), down(beside), hit)).toBe(true);
            expect(hit.distanceTo(beside)).toBeLessThan(0.2 * d.r);
            expect(raycastFace(d.disc, f.mesh.getFaceVertices(d.disc), down(beside), hit)).toBe(false);

            // Point-in-face agrees.
            expect(f.mesh.pointInFaceTrimmed(d.c, f.wall)).toBe(false);
            expect(f.mesh.pointInFaceTrimmed(beside, f.wall)).toBe(true);

            // Save / load.
            const back = roundTrip(f.mesh);
            clean(back);
            const disc2 = back.faces.get(d.disc.id)!;
            expect(disc2.surface).toEqual(d.disc.surface);
            expect(computeFaceSurfaceArea(back, disc2)).toBeCloseTo(discArea, 9);
            expect(openSoupEdges(back)).toBe(0);
        }, T);
    }

    it('a decal on the decal names the same face, and validates', () => {
        const f = notched(monogonHost('cylinder', { radius: 5, height: 8 }));
        const outer = decalOn(f);
        const inner = decalOn(f, outer.disc, DECAL.rRel / 2);
        expect(inner.disc.surface).toEqual({ kind: 'host-patch', hostFaceId: f.wall.id, offset: 0 });
        expect(outer.disc.innerLoops.length).toBe(1);
        clean(f.mesh);
        expect(openSoupEdges(f.mesh)).toBe(0);
        const a = computeFaceSurfaceArea(f.mesh, inner.disc);
        expect(Math.abs(a - Math.PI * inner.r ** 2) / a).toBeLessThan(2e-3);
        const ann = computeFaceSurfaceArea(f.mesh, outer.disc);
        expect(Math.abs(ann - Math.PI * (outer.r ** 2 - inner.r ** 2)) / ann).toBeLessThan(2e-3);
    }, T);

    it('refuses, typed and untouched: a center in the notch, a ring across the cut, a ring over a decal', () => {
        const f = notched(monogonHost('cylinder', { radius: 5, height: 8 }));
        const H = f.host.height, R = f.host.radius;
        const before = JSON.stringify(f.mesh.toJSON());
        const at = (theta: number, z: number) => {
            const uv = projectToRailPair(f.rails, wallAt(f.host, theta, z));
            return [uv.u, uv.v] as [number, number];
        };
        // In the notch (the analytic wall is there; the face is not).
        const inNotch = checkDevelopedCircle(f.mesh, f.wall, at(0, 0.8 * H), 0.1 * R);
        expect(inNotch?.reason).toBe('exits-host-face');
        expect(() => imprintDevelopedCircle(f.mesh, f.wall, at(0, 0.8 * H), 0.1 * R)).toThrow(DevelopedTrimRejection);
        // Below the notch, reaching up across its floor.
        const across = checkDevelopedCircle(f.mesh, f.wall, at(0, 0.4 * H), 0.2 * R);
        expect(['crosses-edge', 'exits-host-face']).toContain(across?.reason);
        // Off the bottom rail.
        expect(checkDevelopedCircle(f.mesh, f.wall, at(2, 0.1 * H), 0.2 * R)?.reason).toBe('exits-host-face');
        expect(JSON.stringify(f.mesh.toJSON())).toBe(before);

        const d = decalOn(f);
        const mid = JSON.stringify(f.mesh.toJSON());
        const over = checkDevelopedCircle(f.mesh, f.wall, at(DECAL.theta + 1.5 * d.r / R, DECAL.zRel * H), d.r);
        expect(over?.reason).toBe('crosses-edge');
        expect(JSON.stringify(f.mesh.toJSON())).toBe(mid);
    }, T);

    it('deleting the wall takes its decal and its ring with it', () => {
        const f = notched(monogonHost('cylinder', { radius: 5, height: 8 }));
        const d = decalOn(f);
        f.mesh.deleteEntities(new Set([f.wall.id]));
        expect(f.mesh.faces.has(d.disc.id)).toBe(false);
        for (const h of f.mesh.halfEdges.values()) expect(isSurfaceTrim(h.curve)).toBe(false);
        for (const face of f.mesh.faces.values()) expect(face.surface.kind).not.toBe('host-patch');
    }, T);
});

// ─── Booleans ───────────────────────────────────────────────────

describe('ADR-026 §G slice 3 — a Boolean on a trimmed-rail wall that carries a decal', () => {
    /** A second notch, through the top rim on the far side from the first. */
    const second = (host: RefitHost) => localBox(
        host,
        new Vector3(-1.6 * host.radius, -0.3 * host.radius, 0.6 * host.height),
        new Vector3(-0.3 * host.radius, 0.3 * host.radius, 1.3 * host.height),
    );

    for (const [name, make] of HOSTS.slice(0, 3)) {
        it(`${name}: tessellates; re-fitted, the decal is healed into ONE wall equal to the undecorated result`, () => {
            const plain = notched(make());
            const f = notched(make());
            decalOn(f);
            expect(() => tessellateMeshForBsp(f.mesh, 'A')).not.toThrow();

            const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
            const cut = meshDifference(f.mesh, second(f.host), { refitCurvedFaces: true, refitReport: report });
            if (!cut.ok) throw new Error(`Boolean failed: ${JSON.stringify(cut).slice(0, 300)}`);
            expect(report.bailed).toEqual([]);
            clean(cut.mesh);
            const kinds = [...cut.mesh.faces.values()].map((x) => x.surface.kind);
            expect(kinds).not.toContain('host-patch');
            const walls = [...cut.mesh.faces.values()].filter((x) => x.surface.kind === 'trimmed-rail');
            expect(walls.length).toBe(1);
            expect(walls[0].innerLoops.length).toBe(0);
            for (const h of cut.mesh.halfEdges.values()) expect(isSurfaceTrim(h.curve)).toBe(false);
            expect(openSoupEdges(cut.mesh)).toBe(0);

            const ref = meshDifference(plain.mesh, second(plain.host), { refitCurvedFaces: true });
            if (!ref.ok) throw new Error('reference Boolean failed');
            const refWall = [...ref.mesh.faces.values()].find((x) => x.surface.kind === 'trimmed-rail')!;
            const a = computeFaceSurfaceArea(cut.mesh, walls[0]);
            const b = computeFaceSurfaceArea(ref.mesh, refWall);
            expect(Math.abs(a - b) / b).toBeLessThan(1e-6);
            expect(cut.mesh.faces.size).toBe(ref.mesh.faces.size);
        }, T);
    }

    it('a decal on an UNTRIMMED rail wall is healed the same way (the patch counts as its wall under the re-fit only)', () => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const wall = [...host.mesh.faces.values()].find((x) => hasRails(x.surface))!;
        const { disc } = imprintDevelopedCircle(host.mesh, wall, [0.25, 0.4], 1);
        // The faceted Boolean keeps the patch's own lineage, as before §G …
        const tags = new Set(tessellateMeshForBsp(host.mesh, 'A').map((q) => q.sourceFace?.faceId));
        expect(tags.has(disc.id)).toBe(true);
        expect(tags.has(wall.id)).toBe(true);
        // … and the re-fit groups it with the wall.
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
        const cut = meshDifference(host.mesh, second(host), { refitCurvedFaces: true, refitReport: report });
        if (!cut.ok) throw new Error('Boolean failed');
        expect(report.bailed).toEqual([]);
        clean(cut.mesh);
        const kinds = [...cut.mesh.faces.values()].map((x) => x.surface.kind);
        expect(kinds).not.toContain('host-patch');
        expect(kinds.filter((k) => k === 'trimmed-rail').length).toBe(1);
        // Two caps, the wall, and the notch's two jambs, back and floor.
        expect(cut.mesh.faces.size).toBe(7);
    }, T);

    it('a second notch on the planes of the first, across the wall\'s seam side, re-fits to one wall', () => {
        // The first notch (on +x) has its back wall on the plane x = 0.3 R.
        // The second sits on −y with a wall on that same PLANE, far from
        // the back wall and running out through the curved wall. Before the
        // BSP coplanar-residual fix this came back `open-result`:
        // a re-fitted operand stores a face on that plane first.
        const f = notched(monogonHost('cylinder', { radius: 5, height: 8 }));
        const R = f.host.radius, H = f.host.height;
        const box = localBox(f.host, new Vector3(-0.3 * R, -1.4 * R, 0.7 * H), new Vector3(0.3 * R, -0.6 * R, 1.3 * H));
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
        const cut = meshDifference(f.mesh, box, { refitCurvedFaces: true, refitReport: report });
        if (!cut.ok) throw new Error(`Boolean failed: ${JSON.stringify(cut).slice(0, 200)}`);
        expect(report.bailed).toEqual([]);
        clean(cut.mesh);
        const walls = [...cut.mesh.faces.values()].filter((x) => x.surface.kind === 'trimmed-rail');
        expect(walls.length).toBe(1);
        expect(openSoupEdges(cut.mesh)).toBe(0);
    }, T);

    it('without the re-fit the same Boolean still succeeds (faceted), and the source is untouched', () => {
        const f = notched(monogonHost('cylinder', { radius: 5, height: 8 }));
        decalOn(f);
        const before = JSON.stringify(f.mesh.toJSON());
        const cut = meshDifference(f.mesh, second(f.host));
        expect(cut.ok).toBe(true);
        if (cut.ok) {
            expect(validateMesh(cut.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect([...cut.mesh.faces.values()].some((x) => x.surface.kind === 'trimmed-rail')).toBe(false);
        }
        expect(JSON.stringify(f.mesh.toJSON())).toBe(before);
    }, T);
});

// ─── Point-in-face ──────────────────────────────────────────────

describe('ADR-026 §G slice 3 — point-in-face on a trimmed-rail face', () => {
    for (const [name, make] of HOSTS) {
        it(`${name}: on the face, in the notch, off the surface`, () => {
            const f = notched(make());
            const H = f.host.height;
            const tri = (p: Vector3) => pointInFaceTrimmedTriState(f.mesh, p, f.wall);
            // On the face, all the way round below the notch and beside it.
            // (θ = π is the face's own seam ruling: a boundary, so not asked.)
            for (const theta of [0.9, 2, 3, -3, -2, -0.9]) {
                for (const z of [0.1 * H, 0.45 * H, 0.9 * H]) expect(tri(wallAt(f.host, theta, z))).toBe('inside');
            }
            expect(tri(wallAt(f.host, 0, 0.3 * H))).toBe('inside');
            // In the notch: on the analytic wall, not on the face.
            expect(tri(wallAt(f.host, 0, 0.75 * H))).toBe('outside');
            expect(tri(wallAt(f.host, 0.1, 0.95 * H))).toBe('outside');
            // Off the surface.
            const p = wallAt(f.host, 2, 0.45 * H);
            const n = railPairNormal(f.rails, ...uvOf(f, p));
            expect(tri(p.clone().addScaledVector(n, 1e-3 * f.host.scale))).toBe('outside');
            expect(tri(p.clone().addScaledVector(n, -1e-3 * f.host.scale))).toBe('outside');
            expect(f.mesh.isFaceOuterLoopPlanar(f.wall, 1e-6)).toBe(false);
        }, T);
    }
});

function uvOf(f: Fixture, p: Vector3): [number, number] {
    const uv = projectToRailPair(f.rails, p);
    return [uv.u, uv.v];
}

// ─── Offset ─────────────────────────────────────────────────────

describe('ADR-026 §G slice 3 — Offset and hosted features', () => {
    it('a decal on a trimmed-rail face is raised, recessed and pushed through like one on a plain wall (slice 4b)', () => {
        const f = notched(monogonHost('cylinder', { radius: 5, height: 8 }));
        const d = decalOn(f);
        expect(planOffset(f.mesh, d.disc, 0.4).kind).toBe('sub-region-bump');
        expect(planOffset(f.mesh, d.disc, -0.4).kind).toBe('sub-region-bump');
        expect(planOffset(f.mesh, d.disc, -30).kind).toBe('disc-through-cut');
        // (`TrimmedRailHostedOffset.test.ts` runs them.)
    }, T);

    for (const [name, make] of HOSTS.slice(0, 2)) {
        for (const d of [0.6, -0.6]) {
            it(`${name}: the wall is offset ${d > 0 ? 'out' : 'in'} and its decal rides with it, a circle of the same radius`, () => {
                const f = notched(make());
                const scale = f.host.scale;
                const dec = decalOn(f);
                const u0 = dec.uv.u;
                expect(planOffset(f.mesh, f.wall, d).kind).toBe('rail-offset');
                f.mesh.extrudeFace(f.wall, d);
                clean(f.mesh);
                expect(openSoupEdges(f.mesh)).toBe(0);
                // Same faces: the decal is still a patch on the same wall.
                expect(f.wall.surface.kind).toBe('trimmed-rail');
                expect(dec.disc.surface).toEqual({ kind: 'host-patch', hostFaceId: f.wall.id, offset: 0 });
                expect(f.wall.innerLoops.length).toBe(1);
                // On the OFFSET wall (a cylinder of radius R + d): the ring, and the wall's outline.
                const ring = tessellateHalfEdge(dec.discEdge, OWN_SIZE_DEVIATION, f.mesh);
                for (const p of ring) expect(Math.abs(f.host.offWall(p) - d)).toBeLessThan(1e-9 * scale);
                for (const h of f.mesh.getFaceHalfEdges(f.wall, 'outer')) {
                    expect(Math.abs(f.host.offWall(h.vertex.position) - d)).toBeLessThan(1e-9 * scale);
                }
                // Still a circle of radius r about the same ruling and height.
                const area = computeFaceSurfaceArea(f.mesh, dec.disc);
                expect(Math.abs(area - Math.PI * dec.r ** 2) / area).toBeLessThan(2e-3);
                const trim = dec.discEdge.curve;
                if (!isSurfaceTrim(trim) || trim.uvCurve.type !== 'developed-arc') throw new Error('not a decal ring');
                expect(trim.uvCurve.radius).toBe(dec.r);
                expect(trim.uvCurve.center[0]).toBeCloseTo(u0, 12);
                // Its angular width follows the new radius: r / (R + d) either side of the center.
                const c = wallAt(f.host, DECAL.theta, DECAL.zRel * f.host.height);
                const axis = new Vector3(0, 0, 1).transformDirection(f.host.frame);
                const origin = new Vector3().setFromMatrixPosition(f.host.frame);
                const radial = (p: Vector3) => {
                    const q = p.clone().sub(origin);
                    return q.addScaledVector(axis, -q.dot(axis)).normalize();
                };
                let widest = 0;
                for (const p of ring) widest = Math.max(widest, Math.acos(Math.min(1, radial(p).dot(radial(c)))));
                expect(widest).toBeCloseTo(dec.r / (f.host.radius + d), 3);
                // Save / load, and a second push.
                clean(roundTrip(f.mesh));
                expect(planOffset(f.mesh, f.wall, d / 2).kind).toBe('rail-offset');
                f.mesh.extrudeFace(f.wall, d / 2);
                clean(f.mesh);
                for (const p of tessellateHalfEdge(dec.discEdge, OWN_SIZE_DEVIATION, f.mesh)) {
                    expect(Math.abs(f.host.offWall(p) - 1.5 * d)).toBeLessThan(1e-9 * scale);
                }
            }, T);
        }
    }

    for (const d of [0.3, -0.3]) {
        it(`frustum, d = ${d}: the wall's \`v\` range changes under it, and the decal's center goes straight along the normal`, () => {
            const f = notched(monogonHost('frustum', { radius: 5, height: 8, taper: 0.6 }));
            const scale = f.host.scale;
            const dec = decalOn(f);
            const n0 = railPairNormal(f.rails, dec.uv.u, dec.uv.v);
            expect(planOffset(f.mesh, f.wall, d).kind).toBe('rail-offset');
            f.mesh.extrudeFace(f.wall, d);
            clean(f.mesh);
            expect(openSoupEdges(f.mesh)).toBe(0);
            // The offset cone stands d / cos α off the base cone, measured in a section.
            const cosA = f.host.height / Math.hypot(f.host.height, f.host.radius * (1 - f.host.taper));
            for (const p of tessellateHalfEdge(dec.discEdge, OWN_SIZE_DEVIATION, f.mesh)) {
                expect(Math.abs(f.host.offWall(p) - d / cosA)).toBeLessThan(1e-9 * scale);
            }
            // The trim's center, read off the face's NEW rails, is the old center moved d along its normal.
            const trim = dec.discEdge.curve;
            if (!isSurfaceTrim(trim) || trim.uvCurve.type !== 'developed-arc') throw new Error('not a decal ring');
            const rails = (f.wall.surface as TrimmedRailFaceSurface).rails;
            const center = railPairPoint(rails, trim.uvCurve.center[0], trim.uvCurve.center[1]);
            expect(center.distanceTo(dec.c.clone().addScaledVector(n0, d))).toBeLessThan(1e-9 * scale);
            const area = computeFaceSurfaceArea(f.mesh, dec.disc);
            expect(Math.abs(area - Math.PI * dec.r ** 2) / area).toBeLessThan(2e-3);
        }, T);
    }

    it('a decal beside the notch stops an inward push sooner: its ring would reach the jamb', () => {
        const bare = notched(monogonHost('cylinder', { radius: 5, height: 8 }));
        const limits = (x: Fixture) => trimmedRailImplOrNull()!.offset.dragLimits(x.mesh, x.wall);
        const free = limits(bare).toBack;
        const f = notched(monogonHost('cylinder', { radius: 5, height: 8 }));
        // 35° round from the notch's middle, level with the notch: 1 unit of
        // radius is 11.5° here, and the jamb stands at 17.5°.
        const uv = projectToRailPair(f.rails, wallAt(f.host, (35 * Math.PI) / 180, 0.8 * f.host.height));
        imprintDevelopedCircle(f.mesh, f.wall, [uv.u, uv.v], 1);
        const withDecal = limits(f);
        // asin(1.5 / R′) + 1 / R′ = 35° at R′ ≈ 4.16.
        expect(withDecal.toBack).toBeGreaterThan(0.7);
        expect(withDecal.toBack).toBeLessThan(0.95);
        expect(withDecal.toBack).toBeLessThan(free - 1);
        expect(withDecal.backBy).toBe('boundary-would-change');
        const before = JSON.stringify(f.mesh.toJSON());
        const plan = planOffset(f.mesh, f.wall, -1.5);
        expect(plan.kind === 'reject' && plan.code).toBe('boundary-would-change');
        // (`extrudeFace` is the tool's unchecked drag seed; the checked op is this.)
        expect(() => trimmedRailImplOrNull()!.offset.offset(f.mesh, f.wall, -1.5)).toThrow(/change shape/);
        expect(JSON.stringify(f.mesh.toJSON())).toBe(before);
        // Short of it, it goes.
        expect(planOffset(f.mesh, f.wall, -0.5).kind).toBe('rail-offset');
        f.mesh.extrudeFace(f.wall, -0.5);
        clean(f.mesh);
    }, T);

    it('refused, typed and untouched: a wall carrying a decal on a decal, or an opening', () => {
        const f = notched(monogonHost('cylinder', { radius: 5, height: 8 }));
        const outer = decalOn(f);
        decalOn(f, outer.disc, DECAL.rRel / 2);
        let before = JSON.stringify(f.mesh.toJSON());
        let plan = planOffset(f.mesh, f.wall, 0.3);
        expect(plan.kind === 'reject' && plan.code).toBe('boundary-unsupported');
        expect(() => f.mesh.extrudeFace(f.wall, 0.3)).toThrow(/cannot carry/);
        expect(JSON.stringify(f.mesh.toJSON())).toBe(before);

        const g = notched(monogonHost('cylinder', { radius: 5, height: 8 }));
        const d = decalOn(g);
        g.mesh.deleteEntities(new Set([d.disc.id]));
        expect(g.wall.innerLoops.length).toBe(1);
        before = JSON.stringify(g.mesh.toJSON());
        plan = planOffset(g.mesh, g.wall, 0.3);
        expect(plan.kind === 'reject' && plan.code).toBe('boundary-unsupported');
        expect(JSON.stringify(g.mesh.toJSON())).toBe(before);
    }, T);
});
