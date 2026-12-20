/**
 * A push through a flat face whose walls lean off the push by less than a
 * fold: the cutter's sides lie in those walls (`leaningWallFarCorners`).
 *
 * A U-shaped channel, its left prong's two walls drawn with a draft of
 * 0.05° (a mesh's walls are often a hair off square: Thingi10K 472057's
 * tube leans 0.057° along its axis). The prong's top pushed down past the
 * channel's floor is a through-cut. A straight cutter left a wedge of each
 * leaning wall standing along the cut: nothing at the top, 2.6e-3 thick at
 * the floor, its faces 0.05° apart, a fold (rule 20), and the push was
 * refused (`offset.invalid-result`). The cutter now follows the walls: the
 * prong and the floor under it go, and nothing is left on their planes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadBooleanComposer } from '../bsp/BooleanComposer.testutil';
import { applyFaceOffset, type OffsetNotice } from './OffsetCore';
import { planOffset } from '../half-edge/OffsetPlan';
import { leaningWallFarCorners } from './OffsetCarvePocket';

beforeAll(async () => {
    await loadBooleanComposer();
}, 30_000);

/** The draft: the prong's walls move this far in x over its height of 3. */
const LEAN = 3 * Math.tan((0.05 * Math.PI) / 180);

const FRAMES = [
    { name: 'at the origin', o: new Vector3(), s: 1 },
    { name: 'off-origin, building scale', o: new Vector3(1375, -622.5, 417.5), s: 30 },
];

for (const { name, o, s } of FRAMES) {
    const at = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z).multiplyScalar(s).add(o);
    /** The U in the xz-plane, extruded 2 along y; the left prong's top is narrower than its foot by the draft. */
    const channel = (): HalfEdgeMesh => {
        const m = new HalfEdgeMesh();
        const outline: [number, number][] = [[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1 - LEAN, 3], [LEAN, 3]];
        addPolygonPrismShell(m, outline.map(([x, z]) => at(x, 0, z)), -2 * s);
        return m;
    };
    const prongTop = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f)
        .every((v) => Math.abs(v.position.z - at(0, 0, 3).z) < 1e-9 * s && v.position.x < at(1.5, 0, 0).x))!;

    describe(`Push through a face whose walls lean under a fold (${name})`, () => {
        it('is a through-cut whose cutter follows the two leaning walls', () => {
            const mesh = channel();
            const top = prongTop(mesh);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(planOffset(mesh, top, -3.5 * s).kind).toBe('through-cut');
            const n = new Vector3(0, 0, 1);
            const corners = mesh.getFaceEdges(top, 'outer').map((h) => h.vertex.position.clone());
            const far = leaningWallFarCorners(mesh, top, corners, n, -3.5 * s)!;
            expect(far).not.toBeNull();
            // Each far corner runs down its wall: the outer one (x = LEAN·z/3) and the inner one (x = 1 − LEAN·(z − 1)/2).
            for (const [i, c] of corners.entries()) {
                const outer = Math.abs(c.x - at(LEAN, 0, 0).x) < 1e-9 * s;
                expect(far[i].z).toBeCloseTo(c.z - 3.5 * s, 9);
                expect(far[i].y).toBeCloseTo(c.y, 9);
                expect((far[i].x - c.x) / s).toBeCloseTo(outer ? (-3.5 * LEAN) / 3 : (3.5 * LEAN) / 2, 9);
            }
        });

        it('commits, valid, with the prong and the floor under it gone', () => {
            const mesh = channel();
            const top = prongTop(mesh);
            const codes: string[] = [];
            const r = applyFaceOffset(mesh, {
                faceId: top.id, distance: -3.5 * s, shear: new Vector3(), startState: mesh.toJSON(), operandSign: () => '+1',
            }, { notify: (x: OffsetNotice) => { codes.push(`${x.code} ${x.detail ?? ''}`); }, formatDistance: String });
            expect(codes).toEqual([]);
            expect(r.applied).toBe(true);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            // What is left: the floor right of the inner wall's plane, x = 1 + LEAN·(1 − z)/2 (mean 1 + LEAN/4 over
            // z in [0, 1]), out to x = 3, and the right prong; each 2 deep in y.
            const floor = 2 * (2 - LEAN / 4);
            const right = 2 * 1 * 2;
            expect(computeSignedVolume(mesh) / s ** 3).toBeCloseTo(floor + right, 9);
            // No face lies where the left wall stood.
            for (const f of mesh.faces.values()) {
                expect(mesh.getFaceVertices(f).every((v) => v.position.x < at(0.5, 0, 0).x)).toBe(false);
            }
        });
    });
}
