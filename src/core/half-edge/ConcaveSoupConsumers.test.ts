/**
 * The kernel consumers of `halfEdgeToMeshGL` on a concave solid.
 *
 * Each read a self-overlapping soup while the converter fanned concave
 * caps from one corner (see `MeshGLConverter.concavePrisms.test.ts`). A U
 * prism is the fixture throughout: no corner of its cap sees every other,
 * so the fan was wrong from any loop start. The live composer's reading
 * of it is tested beside that composer, in the host app.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { addPolygonPrismShell } from './CuboidBuilder';
import { loadKernel } from '../kernelLoad';
import { splitDisjointShells } from './DisjointShells';
import { measureDrillDepth } from './DevelopedDiscThroughCut';
import { subRegionOffset } from './SubRegionExtrude';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from './MeshValidator';
import { FRAMES, U_FOOTPRINT, buildPrism, type Frame } from './ConcavePrismFixtures.testutil';
import { loadRailSweep } from '../scene/railSweepLoader';

beforeAll(async () => {
    await loadKernel(); await loadRailSweep();
});

/** The U prism's local frame (unit footprint, height 1) in the world. */
function worldOf(frame: Frame): Matrix4 {
    return frame.matrix.clone().multiply(new Matrix4().makeScale(frame.scale, frame.scale, frame.scale));
}

for (const frame of FRAMES) {
    const s = frame.scale;
    const world = worldOf(frame);
    const at = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(world);
    /** The prism's height direction: the footprint's counter-clockwise normal. */
    const a = new Vector3(0, 0, 1).transformDirection(world);

    describe(`concave soup consumers: ${frame.name}`, () => {
        it('splitDisjointShells returns each U prism as itself', () => {
            const mesh = buildPrism(U_FOOTPRINT, frame);
            addPolygonPrismShell(mesh, U_FOOTPRINT.map(([x, y]) => at(x + 10, y, 0)), s);
            const shells = splitDisjointShells(mesh);
            expect(shells).toHaveLength(2);
            for (const shell of shells) {
                expect(validateMesh(shell)).toEqual([]);
                expect(computeEulerPoincareCounts(shell)).toMatchObject({ V: 16, E: 24, F: 10, H: 0, C: 1, G: 0 });
                expect(computeSignedVolume(shell) / (7 * s ** 3)).toBeCloseTo(1, 4);
            }
        });

        it('measureDrillDepth: a line through the slot meets nothing, one through an arm meets it once', () => {
            const mesh = buildPrism(U_FOOTPRINT, frame);
            const below = (x: number, y: number) => at(x, y, 0).addScaledVector(a, -s);

            const arm = measureDrillDepth(mesh, [below(0.5, 2)], [s], a, s, 0.1 * s);
            expect(arm.exitMax / (2 * s)).toBeCloseTo(1, 5);
            expect(arm.reentryMin).toBe(Infinity);

            expect(() => measureDrillDepth(mesh, [below(1.5, 2)], [s], a, s, 0.1 * s))
                .toThrow(/does not come out/);
        });

        it('subRegionOffset: a window pushed down through the concave cap is a clean tunnel', () => {
            const mesh = buildPrism(U_FOOTPRINT, frame);
            const onTop = (x: number, y: number) => at(x, y, 0).addScaledVector(a, s);
            const cap = [...mesh.faces.values()].find((f: Face) => {
                const vs = mesh.getFaceVertices(f, 'outer');
                return vs.length === 8 && vs.every((v) => Math.abs(v.position.clone().sub(at(0, 0, 0)).dot(a) - s) < 1e-6 * s);
            })!;
            expect(cap).toBeDefined();

            // A 0.6 x 0.4 window in the U's base, under the slot.
            const v0 = mesh.addVertex(onTop(1.2, 0.3));
            const v1 = mesh.makeEdgeVertex(v0, onTop(1.8, 0.3)).vertex;
            const v2 = mesh.makeEdgeVertex(v1, onTop(1.8, 0.7)).vertex;
            const v3 = mesh.makeEdgeVertex(v2, onTop(1.2, 0.7)).vertex;
            const closing = mesh.makeFaceEdge(v3, v0);
            const inner: HalfEdge = closing.face === cap ? closing : closing.twin!;
            expect(validateMesh(mesh)).toEqual([]);

            // Past the far cap, not to it: a push of exactly the wall depth
            // ends the cutter on the far face, which is a separate matter.
            const result = subRegionOffset(mesh, cap, inner, -1.2 * s);
            expect(result).toMatchObject({ path: 'through-cut', carved: true });
            expect(validateMesh(mesh)).toEqual([]);
            // Genus and volume only. In a tilted frame this op also leaves
            // the window's pane behind as a zero-volume flake (a second
            // shell), on a plain box too: a separate defect, not locked here.
            expect(computeEulerPoincareCounts(mesh)).toMatchObject({ H: 2, G: 1 });
            expect(computeSignedVolume(mesh) / ((7 - 0.6 * 0.4) * s ** 3)).toBeCloseTo(1, 3);
        });
    });
}
