// Regression for docs/limitations/retired/adr-106-phase-5-the-curve-two-surfaces-share-is-split-snapped-to-carri.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from '../MeshValidator';
import { faceOfWire } from '../FaceRegion.testutil';
import { tessellateHalfEdge } from '../EdgeTessellation';
import type { ArcCurve } from '../EdgeCurve';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { trimmedRailImplOrNull } from '../TrimmedRailCore';
import { cutterIsland } from '../CutterIsland.testutil';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

// ---------------------------------------------------------------------------
// ADR-106 Phase 5 — the consumers of the curve two surfaces share
// ---------------------------------------------------------------------------
// The limitations list: "ADR-106 Phase 5 — the curve two surfaces share is split,
// snapped to, carried and offset along; a flat face bounded by one cannot
// be offset".
describe('regression: ADR-106 Phase 5 — the shared curve is split and offset along; past the outline\'s limit a wall with a curved neighbor is swept', () => {
    beforeAll(async () => {
        await loadDevelopedArcEvaluator();
        const { loadKernel } = await import('../../kernelLoad');
        const { loadRailSweep } = await import('../../scene/railSweepLoader');
        await loadKernel();
        await loadRailSweep();
    }, 60_000);
    // Rotated and off-origin.
    const tilt = (p: Vector3): Vector3 => p.applyAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7).add(new Vector3(40, -25, 12));
    const at = (x: number, y: number, z: number): Vector3 => tilt(new Vector3(x, y, z));
    const island = () => {
        const mesh = new HalfEdgeMesh();
        const vs = [at(-5, -5, 0), at(5, -5, 0), at(5, 5, 0), at(-5, 5, 0)].map((p) => mesh.addVertex(p));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
        const floor = [...mesh.faces.values()].at(-1)!;
        const up = at(0, 0, 1).sub(at(0, 0, 0)).normalize();
        const ref = at(1, 0, 0).sub(at(0, 0, 0)).normalize();
        const circle = (z: number): ArcCurve => ({ type: 'arc', center: at(0.3, 0.2, z), radius: 1, normal: up, refAxis: ref, startAngle: 0, sweepAngle: 2 * Math.PI });
        return { mesh, ...cutterIsland(mesh, floor, { railA: circle(-2), railB: circle(2) }) };
    };

    it('control: the island\'s edge splits into two curves on the floor and the pipe', () => {
        const { mesh, edges } = island();
        const h = edges[0];
        const pts = tessellateHalfEdge(h, 1e-4, mesh);
        const v = mesh.splitEdge(h, pts[Math.floor(pts.length / 2)]);
        expect(Math.abs(v.position.distanceTo(at(0.3, 0.2, 0)) - 1)).toBeLessThan(1e-9 * 60);
        expect([...mesh.halfEdges.values()].filter((x) => x.curve.type === 'surface-intersection')).toHaveLength(6);
        expect(validateMesh(mesh)).toEqual([]);
    });

    // A line drawn from a point of the curve onto one of the walls was
    // given to the OTHER wall: the fan sort at a vertex between two curved
    // faces placed the new straight segment by its chord. CLOSED
    // 2026-10-04 (`CurvedFanSort`: each face is asked in its own tangent
    // plane); previously `it.fails`.
    it('a line from a point of the curve onto the wall it lies on lands in that wall', async () => {
        const { monogonHost } = await import('../../bsp/TrimmedRailRefit.testutil');
        const { meshDifference } = await import('../../bsp/MeshBoolean');
        const { emptyRefitReport } = await import('../../bsp/RefitReportStart');
        const big = monogonHost('big', { radius: 5, height: 8 });
        const small = monogonHost('small', { radius: 1.5, height: 16, center: new Vector3(-8, 0.4, 4.2), axis: new Vector3(1, 0, 0) });
        const r = meshDifference(big.mesh, small.mesh, { refitCurvedFaces: true, refitReport: emptyRefitReport() });
        if (!r.ok) throw new Error('Boolean failed');
        const mesh = r.mesh;
        const h = [...mesh.halfEdges.values()].find((x) => x.curve.type === 'surface-intersection')!;
        const wall = [h.face!, h.twin!.face!].find((f) => f.innerLoops.length === 2)!;
        const pts = tessellateHalfEdge(h, 1e-3, mesh);
        const p = pts[Math.floor(pts.length * 0.25)];
        const m = mesh.splitEdge(h, p);
        // The split itself is clean.
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Along the wall's vertical ruling, away from the hole.
        const end = mesh.addVertex(new Vector3(p.x, p.y, p.z < 4.2 ? 0.8 : 7.2));
        sketchDrawSegment(mesh, m, end);
        const wire = [...mesh.halfEdges.values()].find((x) => x.vertex === end)!;
        // ADR-109 phase 4: a detached wire; the ring says which face it lies in.
        expect(faceOfWire(mesh, wire)).toBe(wall);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    }, 120_000);

    // A flat island bounded by a shared curve was refused by Offset. CLOSED
    // 2026-10-05 (decision: it slides along its cutter; the wall is a
    // region of the cutter's surface); previously asserted refused.
    it('a flat island bounded by a shared curve slides along its cutter', () => {
        const { mesh, island: face } = island();
        const impl = trimmedRailImplOrNull()!.offset;
        expect(impl.plan(mesh, face, 0.5).kind).toBe('offset');
        impl.offset(mesh, face, 0.5);
        expect(validateMesh(mesh)).toEqual([]);
        expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail')).toHaveLength(4);
        for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
            for (const p of tessellateHalfEdge(h, 1e-4, mesh)) {
                expect(Math.abs(p.distanceTo(at(0.3, 0.2, 0.5)) - 1)).toBeLessThan(1e-9 * 60);
            }
        }
    });

    // Past where the outline keeps its shape, a wall with a curved neighbor
    // was refused (`boundary-would-change`): the Offset sweep built its
    // protected regions from flat faces only. CLOSED 2026-12-06: a bore
    // beside the wall is a region of its own (the inside of its surface of
    // revolution); pushed in, the shell simply cuts it, pushed out the
    // shell fills it and it is cut again. And a wall whose shared curve
    // ends where a notch splits it, which the direct op cannot carry at
    // any distance, is swept. Each result is the solid built directly at
    // the new radius, to the volume.
    const R = 5;
    const exact = async () => {
        const { meshDifference } = await import('../../bsp/MeshBoolean');
        const { emptyRefitReport } = await import('../../bsp/RefitReportStart');
        return (a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh => {
            const r = meshDifference(a, b, { refitCurvedFaces: true, refitReport: emptyRefitReport(), exactFirst: true });
            if (!r.ok) throw new Error('Boolean failed');
            return r.mesh;
        };
    };
    /** The big cylinder (radius `radius`) less a bore along x, less a notch (host-local box) if given. */
    const bored = async (radius: number, notch?: [Vector3, Vector3]): Promise<HalfEdgeMesh> => {
        const { monogonHost, localBox } = await import('../../bsp/TrimmedRailRefit.testutil');
        const diff = await exact();
        const big = monogonHost('big', { radius, height: 8 });
        const bore = monogonHost('bore', { radius: 1.5, height: 16, center: new Vector3(-8, 0.4, 4.2), axis: new Vector3(1, 0, 0) });
        const m = diff(big.mesh, bore.mesh);
        return notch ? diff(m, localBox(big, notch[0], notch[1])) : m;
    };
    const wallOf = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-rail'
        && Math.abs(f.surface.rails.railA.type === 'arc' ? f.surface.rails.railA.radius - R : 1) < 1e-9)!;
    const pushed = async (notch: [Vector3, Vector3] | undefined, d: number) => {
        const { meshVerbContext } = await import('../../commands/MeshHistory');
        const { activeMesh } = await import('../../verbs/VerbCore');
        const { pushFaceVerb } = await import('../../verbs/offsetVerb');
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        mesh.fromJSON((await bored(R, notch)).toJSON());
        const wall = wallOf(mesh);
        const before = JSON.stringify(mesh.toJSON());
        const out = await pushFaceVerb(ctx, { faceId: wall.id, distance: d });
        return { mesh: activeMesh(ctx), out, before };
    };
    const sameSolid = async (mesh: HalfEdgeMesh, notch: [Vector3, Vector3] | undefined, d: number) => {
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh).C).toBe(1);
        const want = computeSignedVolume(await bored(R + d, notch));
        expect(Math.abs(computeSignedVolume(mesh) - want)).toBeLessThan(1e-6 * want);
    };
    const topNotch: [Vector3, Vector3] = [new Vector3(3.5, -1, 5), new Vector3(7, 1, 9)];
    const crossNotch: [Vector3, Vector3] = [new Vector3(3, -6, 3.6), new Vector3(7, 6, 4.8)];

    it('past where the outline keeps its shape, a wall with a bore beside it is swept', async () => {
        const mesh = await bored(R);
        const wall = wallOf(mesh);
        // Pushed in to radius 1.7 the wall no longer meets the bore all the
        // way round: the outline changes, which the sweep makes.
        expect(trimmedRailImplOrNull()!.offset.plan(mesh, wall, -3.3).kind).toBe('sweep');
        const r = await pushed(undefined, -3.3);
        expect(r.out.error).toBeUndefined();
        await sameSolid(r.mesh, undefined, -3.3);
    }, 240_000);

    it('a wall whose shared curve ends where a notch splits it is swept, in and out', async () => {
        for (const d of [1, -1]) {
            const r = await pushed(topNotch, d);
            expect(r.out.error).toBeUndefined();
            await sameSolid(r.mesh, topNotch, d);
        }
    }, 240_000);

    // Refused until 2027-01-01.
    it('pushed in far enough to cut the solid in two: both pieces of the solid built at the new radius', async () => {
        // At radius 1 the bore severs the cylinder: two bodies.
        const r = await pushed(crossNotch, -4);
        expect(r.out.error).toBeUndefined();
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const want = await bored(R - 4, crossNotch);
        expect(computeEulerPoincareCounts(want).C).toBe(2);
        expect(computeEulerPoincareCounts(r.mesh).C).toBe(2);
        const v = computeSignedVolume(want);
        expect(Math.abs(computeSignedVolume(r.mesh) - v)).toBeLessThan(1e-6 * v);
    }, 240_000);
});
