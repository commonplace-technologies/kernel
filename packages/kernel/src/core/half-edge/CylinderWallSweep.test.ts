/**
 * A rod's wall of three quarters of a turn, held as a NURBS patch on its
 * cylinder (`Face.recognized`), pushed in: carved along its normals, the
 * rod's radius less the push (`cylinderWallSweep`). Its shift's sweep
 * folds back over itself along the push, and the carve was refused (ABC
 * 00066670: a rod's wall whose rim runs over the patch beside it).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { carryGeometryWithVertices } from './CarryTransform';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { addCurvedPolygonPrismShell } from './CuboidBuilder';
import type { EdgeCurveJSON } from './EdgeCurve';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { loadKernel } from '../kernelLoad';
import { meshVerbContext } from '../commands/MeshHistory';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';
import { carveCutterExactly, fuseSolidExactly, loadExactCarve } from '../bsp/TrimmedRailDrill';
import { carveCurvedFaceExactly, refusedFoldedCarve } from './ExactCarve';
import { freeformSweepFolds } from './FreeformShift';
import { cylinderWallSweep, patchOnCylinder } from './CylinderWallSweep';
import { newellNormal } from './ShortCurvedLoop';
import { setEdgeCurve } from './RadialRingCore';
import { arcFromThreePoints } from '../math/ArcMath';
import { densifiedLoop } from './FaceRegionLoop';

const R = 1;
const H = 2;
const TURN = (3 * Math.PI) / 2;

/**
 * The three-quarter rod (its wall from angle 0 to 3π/2 about the z axis,
 * z from 0 to `H`), its wall a bicubic NURBS patch on its cylinder: three
 * quarter circles, each a conic raised to degree 3, across a straight run up.
 */
function quarterRod(): { mesh: HalfEdgeMesh; wall: Face } {
    const corners = [new Vector3(0, 0, 0), new Vector3(R, 0, 0), new Vector3(0, -R, 0)];
    const curves: EdgeCurveJSON[] = [
        { type: 'line' },
        { type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: R, startAngle: 0, sweepAngle: TURN, refAxis: [1, 0, 0] },
        { type: 'line' },
    ];
    const mesh = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(mesh, corners, curves, H);
    // The builder reads the outline's way round off its corners alone, which wind against the
    // reflex arc: the prism comes out inside out, below z = 0. Its mirror across z = 0 faces outward.
    const mirror = new Matrix4().makeScale(1, 1, -1);
    carryGeometryWithVertices(mesh, new Set(mesh.vertices.keys()), mirror);
    for (const v of mesh.vertices.values()) v.position.applyMatrix4(mirror);
    const wallId = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f, 'outer').some((h) => h.curve.type === 'arc') && f.surface.kind !== 'planar')!.id;
    // A quarter circle as a conic (w = √½ at its corner), raised to degree 3.
    const w = Math.SQRT1_2;
    const ring: Array<[number, number, number]> = [];
    for (let q = 0; q < 3; q++) {
        const a = (q * Math.PI) / 2;
        const p0 = [Math.cos(a), Math.sin(a)], p2 = [Math.cos(a + Math.PI / 2), Math.sin(a + Math.PI / 2)];
        const p1 = [p0[0] + p2[0], p0[1] + p2[1]];
        const q1 = [(p0[0] + 2 * w * p1[0]) / (1 + 2 * w), (p0[1] + 2 * w * p1[1]) / (1 + 2 * w)];
        const q2 = [(2 * w * p1[0] + p2[0]) / (1 + 2 * w), (2 * w * p1[1] + p2[1]) / (1 + 2 * w)];
        if (q === 0) ring.push([p0[0], p0[1], 1]);
        ring.push([q1[0], q1[1], (1 + 2 * w) / 3], [q2[0], q2[1], (1 + 2 * w) / 3], [p2[0], p2[1], 1]);
    }
    const controls: Array<[number, number, number]> = [];
    const weights: number[] = [];
    for (const [x, y, weight] of ring) {
        for (let j = 0; j < 4; j++) {
            controls.push([R * x, R * y, (H * j) / 3]);
            weights.push(weight);
        }
    }
    // The wall's (u, v): u counts quarter turns from +x, v runs up.
    const uv = (p: Vector3): [number, number] => {
        const a = Math.atan2(p.y, p.x);
        const u = Math.abs(a) < 1e-9 && p.x > 0 ? 0 : ((a < 0 ? a + 2 * Math.PI : a) * 2) / Math.PI;
        return [Math.round(u * 1e9) / 1e9, Math.round((p.z / H) * 1e9) / 1e9];
    };
    const json = mesh.toJSON();
    for (const h of mesh.getFaceHalfEdges(mesh.faces.get(wallId)!, 'outer')) {
        // Each edge a straight run in (u, v): a rim along v, a side along u.
        const [u0, v0] = uv(h.twin!.vertex.position);
        const [u1, v1] = uv(h.vertex.position);
        const c: number[] = [];
        for (let k = 0; k < 4; k++) c.push(u0 + ((u1 - u0) * k) / 3, v0 + ((v1 - v0) * k) / 3);
        const raw = json.halfEdges.find((x) => x.id === h.id)! as unknown as Record<string, unknown>;
        raw.paramTrim = { type: 'parametric-rational-bezier-cubic', pieces: [{ c, w: [1, 1, 1, 1] }], tolerance: 1e-9 };
    }
    const rawFace = json.faces.find((f) => f.id === wallId)! as unknown as Record<string, unknown>;
    rawFace.surface = {
        kind: 'trimmed-patch', reversed: false,
        patch: { kind: 'nurbs-surface-bicubic', countU: ring.length, countV: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 3], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] },
    };
    rawFace.recognized = { type: 'cylinder', origin: [0, 0, 0], axis: [0, 0, 1], x: [1, 0, 0], radius: R, semiAngle: 0 };
    mesh.fromJSON(json);
    const wall = mesh.faces.get(wallId)!;
    return { mesh, wall };
}

/** The way the push carves: the Newell normal of the wall's outline (into the notch). */
const pushDirection = (mesh: HalfEdgeMesh, wall: Face): Vector3 => newellNormal(densifiedLoop(mesh, mesh.getFaceHalfEdges(wall, 'outer'))).normalize();

const carver = { carveCutterExactly, fuseSolidExactly };

beforeAll(async () => {
    await Promise.all([loadKernel(), loadExactCarve()]);
}, 60_000);

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('cylinderWallSweep', () => {
    it('reads the patch as a rod wall, whose shift along the push folds', () => {
        const { mesh, wall } = quarterRod();
        expect(patchOnCylinder(mesh, wall)?.outward).toBe(true);
        const nn = pushDirection(mesh, wall);
        expect(freeformSweepFolds(mesh, wall, nn)).toBe(true);
        expect(refusedFoldedCarve(mesh, wall, nn, -1, () => { throw new Error('refused'); })).toBe(false);
    });

    it('sweeps the annular sector between the wall and the pushed radius', () => {
        const { mesh, wall } = quarterRod();
        const d = 0.25;
        const cutter = cylinderWallSweep(mesh, wall, -d)!;
        expect(cutter).not.toBeNull();
        expect(validateMesh(cutter)).toEqual([]);
        const sector = (TURN / 2) * (R * R - (R - d) * (R - d)) * H;
        expect(computeSignedVolume(cutter)).toBeCloseTo(sector, 3);
        // Pushed in past its axis, there is no rod left to carve along its normals.
        expect(cylinderWallSweep(mesh, wall, -R)).toBeNull();
    });

    it('carves the push exactly: the rod of the smaller radius, the notch walls cut back', () => {
        const { mesh, wall } = quarterRod();
        const before = computeSignedVolume(mesh);
        const d = 0.25;
        const refused: string[] = [];
        const carved = carveCurvedFaceExactly(mesh, wall, pushDirection(mesh, wall), -d, true, () => carver, (code, _m, detail) => { refused.push(`${code} ${detail}`); });
        expect(refused).toEqual([]);
        expect(carved).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        const sector = (TURN / 2) * (R * R - (R - d) * (R - d)) * H;
        expect(computeSignedVolume(mesh)).toBeCloseTo(before - sector, 3);
        // Every point of the curved wall that is left lies at the pushed radius.
        for (const v of mesh.vertices.values()) {
            const rho = Math.hypot(v.position.x, v.position.y);
            expect(rho <= R - d + 1e-9 || rho < 1e-9).toBe(true);
        }
    });

    it('pushed out through the verb: the region out to the larger radius joined on', async () => {
        const { mesh, wall } = quarterRod();
        const before = computeSignedVolume(mesh);
        const d = 0.25;
        const ctx = meshVerbContext(new HalfEdgeMesh());
        activeMesh(ctx).fromJSON(mesh.toJSON());
        const r = await pushFaceVerb(ctx, { faceId: wall.id, distance: d });
        expect(r.ok).toBe(true);
        const after = activeMesh(ctx);
        expect(validateMesh(after)).toEqual([]);
        const sector = (TURN / 2) * ((R + d) * (R + d) - R * R) * H;
        expect(computeSignedVolume(after)).toBeCloseTo(before + sector, 3);
    });

    it('pushed in past its axis: refused too far, the radius its one stop (decision 2026-12-24)', async () => {
        const { mesh, wall } = quarterRod();
        const before = JSON.stringify(mesh.toJSON());
        for (const d of [1.5 * R, 4.5 * R]) {
            const ctx = meshVerbContext(new HalfEdgeMesh());
            activeMesh(ctx).fromJSON(mesh.toJSON());
            const r = await pushFaceVerb(ctx, { faceId: wall.id, distance: -d });
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe('too-far');
            expect(r.error?.message).toContain('past its axis');
            expect(r.error?.stops).toHaveLength(1);
            expect(r.error?.stops?.[0]).toBeCloseTo(-R, 9);
            expect(JSON.stringify(activeMesh(ctx).toJSON())).toBe(before);
        }
    });

    it('pushed in exactly to its axis: the rod, whose whole round side it is, is removed (decision 2026-12-24)', async () => {
        const { mesh, wall } = quarterRod();
        const ctx = meshVerbContext(new HalfEdgeMesh());
        activeMesh(ctx).fromJSON(mesh.toJSON());
        const r = await pushFaceVerb(ctx, { faceId: wall.id, distance: -R });
        expect(r.error).toBeUndefined();
        expect(activeMesh(ctx).faces.size).toBe(0);
    });

    it('an imported wall, whose rims stand off its cylinder by their own tolerance, is pushed about its axis both ways', async () => {
        // ABC 00066670, 00063715 and 0007-00077131: the surface is the cylinder, the rims a micron off it.
        const off = 2e-5 * R;
        const { mesh, wall } = quarterRod();
        for (const h of mesh.getFaceHalfEdges(wall, 'outer')) {
            if (h.curve.type !== 'arc') continue;
            const center = h.curve.center.clone().add(new Vector3(off, -off, 0)), from = h.twin!.vertex.position;
            const far = new Vector3(-Math.SQRT1_2, Math.SQRT1_2, 0).multiplyScalar(from.distanceTo(center)).add(center);
            setEdgeCurve(h, arcFromThreePoints(from, far, h.vertex.position)!);
            h.paramTrim = { ...h.paramTrim!, tolerance: 1e-4 * R };
        }
        expect(validateMesh(mesh)).toEqual([]);
        expect(patchOnCylinder(mesh, wall)?.outward).toBe(true);
        const before = computeSignedVolume(mesh);
        for (const d of [0.25, -0.25]) {
            const ctx = meshVerbContext(new HalfEdgeMesh());
            activeMesh(ctx).fromJSON(mesh.toJSON());
            const r = await pushFaceVerb(ctx, { faceId: wall.id, distance: d });
            expect(r.error).toBeUndefined();
            expect(validateMesh(activeMesh(ctx))).toEqual([]);
            expect(computeSignedVolume(activeMesh(ctx)) - before).toBeCloseTo((TURN / 2) * ((R + d) * (R + d) - R * R) * H, 3);
        }
    });

    it('a bore pushed past its axis: refused too far, the radius its one stop', async () => {
        const mesh = new HalfEdgeMesh();
        addCurvedPolygonPrismShell(mesh, [new Vector3(-2, -2, H / 4), new Vector3(2, -2, H / 4), new Vector3(2, 2, H / 4), new Vector3(-2, 2, H / 4)], Array.from({ length: 4 }, () => ({ type: 'line' as const })), H / 2);
        const { mesh: rod, wall } = quarterRod();
        expect(carveCutterExactly(mesh, rod)).toBeNull();
        const bore = [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-patch')!;
        bore.recognized = wall.recognized;
        expect(patchOnCylinder(mesh, bore)?.outward).toBe(false);
        const ctx = meshVerbContext(new HalfEdgeMesh());
        activeMesh(ctx).fromJSON(mesh.toJSON());
        const r = await pushFaceVerb(ctx, { faceId: bore.id, distance: 1.5 * R });
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.stops).toHaveLength(1);
        expect(r.error?.stops?.[0]).toBeCloseTo(R, 9);
    });
});
