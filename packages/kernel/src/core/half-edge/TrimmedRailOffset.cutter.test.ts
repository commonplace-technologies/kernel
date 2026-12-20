/**
 * ADR-106 — Offset of the flat island Imprint Intersections cuts from a sheet
 * SLIDES IT ALONG ITS CUTTER (decision, 2026-10-05). A pipe through a
 * floor leaves an island bounded by the curve the floor shares with the
 * pipe; across that curve is the rest of the floor, on the island's own
 * surface. Pushed by `d`, the island moves to the floor's plane offset by
 * `d`; its outline is where that plane meets the pipe, and a wall on the
 * pipe's surface joins it to the hole in the floor. Each corner rises on
 * the pipe's ruling through it, so the wall's side edges are rulings.
 *
 * Ground truth is the pipe's equation (distance from its axis) and the
 * offset plane's, in three frames, for a pipe square to the floor and a
 * slanted one.
 *
 * Live Imprint Intersections leaves a FLAT floor's island flat (ADR-106 Q4), so
 * the floor cases above are islands as a model saved under ADR-106 Phase 4
 * holds them (`CutterIsland.testutil.ts`). The last case is the island
 * live Imprint Intersections cuts from a curved wall, slid the same way.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { tessellateHalfEdge } from './EdgeTessellation';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { cutterWallRails } from './TrimmedRailOffsetRails';
import { projectToRailPair, railPairPoint } from '../math/RailPairSurface';
import { cutterIsland } from './CutterIsland.testutil';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { imprintIntersections, railPairOfFace } from './SurfaceIntersectionImprint';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { computeFaceSurfaceArea } from './FaceArea';
import { tiltedPlace, IDENTITY_PLACE, type Place } from './SurfaceIntersectionEdge.testutil';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

// A push measures its limits first (dozens of trial moves): seconds on a busy machine.
vi.setConfig({ testTimeout: 120_000 });

const impl = () => trimmedRailImplOrNull()!.offset;

const FRAMES: Array<{ name: string; P: Place; k: number }> = [
    { name: 'axis-aligned', P: IDENTITY_PLACE, k: 1 },
    { name: 'rotated, off-origin', P: tiltedPlace(1, 0.7, new Vector3(40, -25, 12)), k: 1 },
    { name: 'building scale, rotated, off-origin', P: tiltedPlace(25, 1.9, new Vector3(300, -200, 40)), k: 25 },
];

const PIPES = [
    { name: 'square to the floor', axis: new Vector3(0, 0, 1) },
    { name: 'slanted', axis: new Vector3(0.45, -0.2, 1).normalize() },
];

describe.each(FRAMES)('Offset slides an island along its cutter — $name', ({ P, k }) => {
    const dir = (x: number, y: number, z: number) => P(x, y, z).sub(P(0, 0, 0)).normalize();
    const up = dir(0, 0, 1);
    const scale = 12 * k + P(0, 0, 0).length();
    const exact = 1e-9 * scale;
    const R = 1 * k;

    describe.each(PIPES)('pipe $name', ({ axis }) => {
        const A = dir(axis.x, axis.y, axis.z);
        const C = P(0.3, 0.2, 0);
        /** Distance of a point from the pipe's surface. */
        const offPipe = (p: Vector3): number => {
            const w = p.clone().sub(C);
            return w.sub(A.clone().multiplyScalar(w.dot(A))).length() - R;
        };
        /** Height of a point above the floor. */
        const height = (p: Vector3): number => p.clone().sub(P(0, 0, 0)).dot(up);

        function island(): { mesh: HalfEdgeMesh; floor: Face; island: Face } {
            const mesh = new HalfEdgeMesh();
            const vs = [P(-5, -5, 0), P(5, -5, 0), P(5, 5, 0), P(-5, 5, 0)].map((p) => mesh.addVertex(p));
            for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
            const floor = [...mesh.faces.values()].at(-1)!;
            const ref = new Vector3(1, 0, 0).applyAxisAngle(new Vector3(0, 1, 0), Math.atan2(axis.x, axis.z));
            const refW = dir(ref.x, ref.y, ref.z);
            const circle = (along: number): ArcCurve => ({
                type: 'arc', center: C.clone().addScaledVector(A, along * k), radius: R,
                normal: A.clone(), refAxis: refW.clone().sub(A.clone().multiplyScalar(refW.dot(A))).normalize(),
                startAngle: 0, sweepAngle: 2 * Math.PI,
            });
            return { mesh, floor, island: cutterIsland(mesh, floor, { railA: circle(-2), railB: circle(2) }).island };
        }

        /** Every point of every edge: on the pipe, or on the floor, or on the offset plane. */
        function expectSlid(mesh: HalfEdgeMesh, floor: Face, cap: Face, d: number): void {
            expect(validateMesh(mesh)).toEqual([]);
            const walls = [...mesh.faces.values()].filter((f) => f !== floor && f !== cap);
            expect(walls).toHaveLength(2);
            expect(mesh.faces.size).toBe(4);
            for (const w of walls) {
                expect(w.surface.kind).toBe('trimmed-rail');
                for (const h of mesh.getFaceHalfEdges(w, 'outer')) {
                    for (const p of tessellateHalfEdge(h, 1e-4 * k, mesh)) expect(Math.abs(offPipe(p))).toBeLessThan(exact);
                }
            }
            const capEdges = mesh.getFaceHalfEdges(cap, 'outer');
            expect(capEdges.every((h) => h.curve.type === 'surface-intersection')).toBe(true);
            for (const h of capEdges) {
                for (const p of tessellateHalfEdge(h, 1e-4 * k, mesh)) {
                    expect(Math.abs(height(p) - d)).toBeLessThan(exact);
                    expect(Math.abs(offPipe(p))).toBeLessThan(exact);
                }
            }
            // The floor keeps its hole where it was.
            for (const h of mesh.getFaceHalfEdges(floor, 0)) {
                for (const p of tessellateHalfEdge(h, 1e-4 * k, mesh)) expect(Math.abs(height(p))).toBeLessThan(exact);
            }
            // Each corner rose on the pipe's ruling through it.
            for (const h of capEdges) {
                const top = h.vertex.position;
                const below = top.clone().addScaledVector(A, -d / A.dot(up));
                expect(Math.abs(height(below))).toBeLessThan(exact);
                expect(Math.abs(offPipe(below))).toBeLessThan(exact);
            }
        }

        it.each([0.6, -0.8, 3])('a push of %f × scale', (d0) => {
            const d = d0 * k;
            const { mesh, floor, island: face } = island();
            expect(impl().plan(mesh, face, d).kind).toBe('offset');
            impl().offset(mesh, face, d);
            expectSlid(mesh, floor, face, d);
            if (axis.z === 1) {
                // A pipe square to the floor: the wall is a band of the pipe `|d|` high.
                const walls = [...mesh.faces.values()].filter((f) => f !== floor && f !== face);
                const area = walls.reduce((sum, w) => sum + computeFaceSurfaceArea(mesh, w), 0);
                expect(area / (2 * Math.PI * R * Math.abs(d))).toBeCloseTo(1, 3);
            }
        });

        it('the live drag lands where the direct op does, and goes back', () => {
            const d = 0.7 * k;
            const direct = island();
            impl().offset(direct.mesh, direct.island, d);
            const live = island();
            impl().offset(live.mesh, live.island, 0, undefined, { check: false });
            expect(impl().setOffset(live.island, -0.3 * k)).toBe(true);
            expect(impl().setOffset(live.island, d)).toBe(true);
            expectSlid(live.mesh, live.floor, live.island, d);
            const a = direct.mesh.getFaceVertices(direct.island, 'outer').map((v) => v.position);
            const b = live.mesh.getFaceVertices(live.island, 'outer').map((v) => v.position);
            for (const p of a) expect(Math.min(...b.map((q) => q.distanceTo(p)))).toBeLessThan(exact);
        });

        it('saves and loads', () => {
            const { mesh, floor, island: face } = island();
            impl().offset(mesh, face, 0.5 * k);
            const back = new HalfEdgeMesh();
            back.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
            expect(validateMesh(back)).toEqual([]);
            expectSlid(back, back.faces.get(floor.id)!, back.faces.get(face.id)!, 0.5 * k);
        });
    });
});

describe('the rails of a wall on a closed cutter', () => {
    const circle = (z: number): ArcCurve => ({
        type: 'arc', center: new Vector3(0, 0, z), radius: 1, normal: new Vector3(0, 0, 1),
        refAxis: new Vector3(1, 0, 0), startAngle: 0, sweepAngle: 2 * Math.PI,
    });
    const pipe = { railA: circle(-2), railB: circle(2) };
    // A wall running across the pipe's seam: base at t 0.5 from s 0.9 round
    // to s 0.1, top at t 0.6 back again.
    const base: Array<[number, number]> = [[0.9, 0.5], [0.95, 0.5], [0.0, 0.5], [0.05, 0.5], [0.1, 0.5]];
    const top: Array<[number, number]> = base.map(([s]) => [s, 0.6] as [number, number]).reverse();

    it('start at the ruling opposite the wall, so the wall does not cross u = 0', () => {
        const r = cutterWallRails(pipe, [...base, ...top])!;
        const us = [...base, ...top].map(([s, t]) => projectToRailPair(r, railPairPoint(pipe, s, t)).u);
        expect(Math.max(...us) - Math.min(...us)).toBeLessThan(0.5);
        expect(Math.min(...us)).toBeGreaterThan(0);
        expect(Math.max(...us)).toBeLessThan(1);
    });

    it('read v downward when the wall winds the other way', () => {
        const ccw = cutterWallRails(pipe, [...base, ...top])!;
        const cw = cutterWallRails(pipe, [...top.slice().reverse(), ...base.slice().reverse()])!;
        const p = railPairPoint(pipe, 0, 0.5);
        expect(projectToRailPair(ccw, p).v).toBeLessThan(projectToRailPair(cw, p).v);
    });
});

describe('Offset slides the island live Imprint Intersections cuts from a curved wall', () => {
    /** A closed cylinder (one wall, two caps) of radius `r` on `axis`; returns its wall. */
    function cylinder(mesh: HalfEdgeMesh, base: Vector3, r: number, axis: Vector3, length: number): Face {
        const { face } = mesh.makeCircleEdge(base, r, axis);
        const bottom = face.outerLoop!.twin!;
        mesh.extrudeFace(face, length);
        closeBottomFromNullFaceLoop(mesh, bottom);
        return [...mesh.faces.values()].filter((f) => f.surface.kind === 'ruled' && railPairOfFace(f)).at(-1)!;
    }
    const C = new Vector3(0.3, 0, 0.2);
    const A = new Vector3(0, 1, 0);
    /** Distance of a point from the pipe's surface (radius 1 about `C + s·A`). */
    const offPipe = (p: Vector3): number => {
        const w = p.clone().sub(C);
        return w.sub(A.clone().multiplyScalar(w.dot(A))).length() - 1;
    };

    it.each([0.5, -0.5])('a push of %f', (d) => {
        const mesh = new HalfEdgeMesh();
        const wall = cylinder(mesh, new Vector3(0, 0, -5), 10, new Vector3(0, 0, 1), 10);
        const pipe = cylinder(mesh, new Vector3(0.3, 5, 0.2), 1, A, 10);
        const r = imprintIntersections(mesh, wall, pipe);
        const island = r.cut.find((c) => c.faceId === wall.id)!.pieces
            .find((f) => mesh.getFaceHalfEdges(f).every((h) => h.curve.type === 'surface-intersection'))!;
        expect(island.surface.kind).toBe('trimmed-rail');
        const before = new Set(mesh.faces.keys());
        expect(impl().plan(mesh, island, d).kind).toBe('offset');
        impl().offset(mesh, island, d);
        expect(validateMesh(mesh)).toEqual([]);
        // The island's outline and its new walls lie on the pipe.
        const added = [...mesh.faces.values()].filter((f) => !before.has(f.id));
        expect(added.length).toBeGreaterThan(0);
        for (const f of [island, ...added]) {
            for (const h of mesh.getFaceHalfEdges(f, 'outer')) {
                if (h.curve.type !== 'surface-intersection') continue;
                for (const p of tessellateHalfEdge(h, 1e-4, mesh)) expect(Math.abs(offPipe(p))).toBeLessThan(1e-7);
            }
        }
        // The island moved off the wall's cylinder by `d`.
        for (const v of mesh.getFaceVertices(island, 'outer')) {
            expect(Math.abs(Math.hypot(v.position.x, v.position.y) - (10 + d))).toBeLessThan(1e-7);
        }
    });
});
