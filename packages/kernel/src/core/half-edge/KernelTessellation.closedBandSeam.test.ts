/**
 * A cylinder's wall seam is drawn as a soft edge.
 *
 * A wall built from a circle carries a real seam edge with the wall on
 * both sides. There is no crease there, so inking it hard drew a stray
 * line down every cylinder in any view that draws hard edges. The wall's
 * outline comes from a renderer's profile line on the curved face instead.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { isClosedBandSeam, kernelTessellation, loadTessellationDigest, type TessellationOptions } from './KernelTessellation';
import { setKernelJournal } from './KernelJournal';

const PLAIN: TessellationOptions = { curvature: false, faceDebug: false };

function cylinder(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(), 3, new Vector3(0, 0, 1));
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 8);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    return mesh;
}

describe('closed-band seam ink', () => {
    it("draws a cylinder's seam soft and its rims hard", () => {
        const mesh = cylinder();
        const seams = [...mesh.halfEdges.values()].filter(isClosedBandSeam);
        // One seam edge, met from both halves.
        expect(seams.length).toBe(2);

        const frame = kernelTessellation(mesh).frame(PLAIN);
        const seamIds = new Set(seams.map((h) => h.id));
        const drawnSeams = frame.edges.filter((e) => seamIds.has(e.id));
        expect(drawnSeams.length).toBe(1);
        expect(drawnSeams[0].soft).toBe(true);
        // The two rims stay hard: they are creases between the wall and a cap.
        const hard = frame.edges.filter((e) => !e.soft);
        expect(hard.length).toBe(2);
        expect(hard.every((e) => e.curved)).toBe(true);
    });

    it('leaves a box (no seam) as it was', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 2, 3) });
        expect([...mesh.halfEdges.values()].some(isClosedBandSeam)).toBe(false);
        const frame = kernelTessellation(mesh).frame(PLAIN);
        expect(frame.edges.length).toBe(12);
        expect(frame.edges.every((e) => !e.soft)).toBe(true);
    });

    describe('in the incremental frame', () => {
        beforeAll(async () => {
            setKernelJournal(true);
            await loadTessellationDigest();
        });
        afterAll(() => setKernelJournal(false));

        it('re-reads the seam when only its face changes', () => {
            const mesh = cylinder();
            const seam = [...mesh.halfEdges.values()].find(isClosedBandSeam)!;
            const wall = seam.face!;
            const t = kernelTessellation(mesh);
            const soft = () => t.frame(PLAIN).edges.find((e) => e.id === seam.id || e.id === seam.twin!.id)!.soft;
            expect(soft()).toBe(true);
            // Only the face is written: no half-edge or vertex.
            const surface = wall.surface;
            wall.surface = { kind: 'planar' } as typeof surface;
            expect(soft()).toBe(false);
            wall.surface = surface;
            expect(soft()).toBe(true);
        });
    });
});
