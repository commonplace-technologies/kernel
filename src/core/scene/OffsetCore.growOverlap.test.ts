/**
 * The push's grow fallback does not lay a wall on the wall beside it
 * (`GrownFaceOverlap.ts`, rule 36c).
 *
 * Box B stands on box A's side, its bottom above A's bottom. Pushed down
 * past A's bottom, B's bottom cannot slide (its edge would fold A's wall,
 * rule 8g), and the push falls back to extruding a prism on it; the
 * prism's x = 2 wall lies on A's wall, facing it, and every rule but 36c passes the result. The
 * fallback asks rule 36c about the faces it made and, where one lies on a
 * wall beside it, fuses the prism into the solid instead: the shared area
 * becomes interior. A short push still slides.
 *
 * A freeform face pushed out of a groove: the rigid shift (decision,
 * `pushPatch`) builds a wall from each edge along the shift, and where the
 * face beside an edge lies along the shift too (the groove's sides), the
 * wall lies on it, wound the other way: a fold (rule 20) and an overlap
 * (rule 36c), and the push was undone `offset.invalid-result` (ABC
 * 0007-00076768 and six more, rule 20 on). The push now joins the volume
 * the face sweeps to the solid instead, exactly: the groove's floor rises.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { composeAssemblySyncIfReady, loadBooleanComposer } from '../bsp/BooleanComposer.testutil';
import { loadRailSweep } from './railSweepLoader';
import { loadCoincidentFaces } from '../half-edge/CoincidentFacesCore';
import { applyFaceOffset, type OffsetNotice } from './OffsetCore';
import { grownFaceLaidOnFace } from '../half-edge/GrownFaceOverlap';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { planOffset } from '../half-edge/OffsetPlan';

beforeAll(async () => {
    await loadBooleanComposer();
    await loadRailSweep(); // the kernel's Boolean composes a committed push
    await loadCoincidentFaces();
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]);
}, 30_000);

type V3 = [number, number, number];
const FRAMES = [
    { name: 'at the origin', o: new Vector3(), s: 1 },
    { name: 'off-origin, building scale', o: new Vector3(1375, -622.5, 417.5), s: 30 },
];

for (const { name, o, s } of FRAMES) {
    const at = (p: V3): Vector3 => new Vector3(...p).multiplyScalar(s).add(o);
    const box = (min: V3, max: V3): HalfEdgeMesh => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: at(min), max: at(max) });
        return m;
    };
    /** A's wall x = 2 spans z 0.5 to 1.5; B stands beside it from z = 1 to 2. */
    const stepped = (): HalfEdgeMesh => composeAssemblySyncIfReady(
        [box([0, 0, 0.5], [2, 2, 1.5]), box([2, 0.5, 1], [3, 1, 2])], [], { analyticRetag: false },
    )!.mesh;
    const bottomOfB = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f)
        .every((v) => Math.abs(v.position.z - at([0, 0, 1]).z) < 1e-9 * s && v.position.x > at([2, 0, 0]).x - 1e-9 * s))!;
    const push = (d: number) => {
        const mesh = stepped();
        const details: string[] = [];
        const r = applyFaceOffset(mesh, {
            faceId: bottomOfB(mesh).id, distance: d * s, shear: new Vector3(), startState: mesh.toJSON(), operandSign: () => '+1',
        }, { notify: (n: OffsetNotice) => { details.push(`${n.code} ${n.message} ${n.detail ?? ''}`); }, formatDistance: (x) => String(x) });
        return { mesh, applied: r.applied, details };
    };

    describe(`Offset push grow fallback — ${name}`, () => {
        it('the grow fallback\'s prism, its wall on A\'s wall, is named; an overlap the push did not make is not', () => {
            const mesh = stepped();
            const before = new Set(mesh.faces.keys());
            mesh.extrudeFace(bottomOfB(mesh), 0.4 * s);
            expect(grownFaceLaidOnFace(mesh, before)).toMatch(/\[rule36\] overlap in one plane in one shell, facing each other/);
            expect(grownFaceLaidOnFace(mesh, new Set(mesh.faces.keys()))).toBeNull();
        });

        it('pushed down past A\'s bottom, the tab is fused into A: nothing lies on A\'s wall', () => {
            const { mesh, applied, details } = push(1.5);
            expect(details).toEqual([]);
            expect(applied).toBe(true);
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkFlatOverlap: true })).toEqual([]);
            expect(computeSignedVolume(mesh) / s ** 3).toBeCloseTo(4.5 + 0.5 * 1.5, 9);
        });

        it('B with a square hole through it: the tab is fused into A, and the hole goes on down through it', () => {
            const mesh = composeAssemblySyncIfReady(
                [box([0, 0, 0.5], [2, 2, 1.5]), box([2, 0.5, 1], [3, 1, 2])], [{ mesh: box([2.4, 0.65, 0.9], [2.6, 0.85, 2.1]) }], { analyticRetag: false },
            )!.mesh;
            const bottom = bottomOfB(mesh);
            expect(bottom.innerLoops.length).toBe(1);
            const details: string[] = [];
            const r = applyFaceOffset(mesh, {
                faceId: bottom.id, distance: 1.5 * s, shear: new Vector3(), startState: mesh.toJSON(), operandSign: () => '+1',
            }, { notify: (n: OffsetNotice) => { details.push(`${n.code} ${n.message} ${n.detail ?? ''}`); }, formatDistance: (x) => String(x) });
            expect(details).toEqual([]);
            expect(r.applied).toBe(true);
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkFlatOverlap: true })).toEqual([]);
            expect(computeSignedVolume(mesh) / s ** 3).toBeCloseTo(4.5 + 0.5 * 1.5 - 0.04 * 2.5, 9);
        });

        it('a short push still slides, and lays nothing on A\'s wall', () => {
            const { mesh, applied } = push(0.4);
            expect(applied).toBe(true);
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkFlatOverlap: true })).toEqual([]);
            expect(computeSignedVolume(mesh) / s ** 3).toBeCloseTo(4.5 + 0.5 * 0.4, 9);
        });
    });
}

/** A U channel 2 deep, its groove x 1..2 with a floor at y = 1 that is a (flat) bicubic NURBS face. */
function channel(): { mesh: HalfEdgeMesh; floor: Face } {
    const mesh = new HalfEdgeMesh();
    const u = [[0, 0], [3, 0], [3, 2], [2, 2], [2, 1], [1, 1], [1, 2], [0, 2]].map(([x, y]) => new Vector3(x, y, 0));
    addPolygonPrismShell(mesh, u, 2);
    const floor = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.y - 1) < 1e-12))!;
    const controls: Vector3[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(new Vector3(1 + j / 3, 1, (2 * i) / 3));
    const knots = [0, 0, 0, 0, 1, 1, 1, 1];
    floor.surface = { kind: 'nurbs-surface-bicubic', surface: { degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights: controls.map(() => 1), knotsU: knots, knotsV: knots } };
    return { mesh, floor };
}

describe('Offset patch push — a freeform floor pushed up its groove', () => {
    it('joins the swept volume: the floor rises, nothing lies on the groove\'s sides', () => {
        const { mesh, floor } = channel();
        expect(planOffset(mesh, floor, 0.5).kind).toBe('patch-push');
        const details: string[] = [];
        const r = applyFaceOffset(mesh, { faceId: floor.id, distance: 0.5, shear: new Vector3(), startState: mesh.toJSON(), operandSign: () => '+1' },
            { notify: (n: OffsetNotice) => { details.push(`${n.code} ${n.message} ${n.detail ?? ''}`); }, formatDistance: (x) => String(x) });
        expect(details).toEqual([]);
        expect(r.applied).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkFlatOverlap: true, checkCoplanarFold: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(10 + 0.5 * 1 * 2, 9);
    });
});
