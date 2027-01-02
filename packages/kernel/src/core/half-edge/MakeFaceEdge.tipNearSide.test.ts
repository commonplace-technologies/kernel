/**
 * A line drawn into a flat face from its outline to a new point inside it,
 * then closed from that point back to another corner, splits the face, even
 * when the point is close to one of the face's sides (found 2026-12-05
 * drawing a triangulated sheet triangle by triangle: about one sheet in
 * four was refused).
 *
 * `chordLeavesFlatFace` refuses a chord whose end lies on a side of the
 * face between its corners. It read "on" at the planarity band, 1% of the
 * extent, so a point a hundredth of the sheet inside a side counted as on
 * it and the closing line was refused ("leaves face …, which the two share
 * only through a line threaded into it"). "On" is now coincidence, at the
 * kernel's linear tolerance. A point that is truly on a side, with no
 * vertex there, becomes a corner of the face (`CornerOnSide.ts`).
 *
 * Pinned in an axis-aligned and a rotated, off-origin frame at building
 * scale.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from './HalfEdgeMesh';
import { loadKernel } from '../kernelLoad';
import { validateMesh } from './MeshValidator';
import { computeFaceSurfaceArea } from './FaceArea';

interface Frame { name: string; o: Vector3; u: Vector3; v: Vector3; s: number }
function frame(name: string, o: Vector3, uDir: Vector3, w: Vector3, s: number): Frame {
    const u = uDir.clone().normalize();
    const n = u.clone().cross(w).normalize();
    const v = n.clone().cross(u).normalize();
    return { name, o, u, v, s };
}
const FRAMES: Frame[] = [
    { name: 'axis-aligned', o: new Vector3(), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0), s: 1 },
    frame('rotated, off-origin, building scale', new Vector3(1375, -622.5, 417.5), new Vector3(0.3, -0.8, 0.2), new Vector3(0.5, 0.3, 0.8), 30),
];
const at = (f: Frame, x: number, y: number): Vector3 =>
    f.o.clone().addScaledVector(f.u, x * f.s).addScaledVector(f.v, y * f.s);

/** A unit square sheet in the frame and a wire from its corner (0, 0) to a new point `tip`. */
function sheetWithWire(f: Frame, tip: [number, number]): { mesh: HalfEdgeMesh; corner: Vertex; tip: Vertex } {
    const mesh = new HalfEdgeMesh();
    const c = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => mesh.addVertex(at(f, x, y)));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(c[i], c[(i + 1) % 4]);
    expect(mesh.faces.size).toBe(1);
    const t = mesh.addVertex(at(f, tip[0], tip[1]));
    mesh.makeFaceEdge(c[0], t);
    return { mesh, corner: c[1], tip: t };
}

describe('closing a wire whose tip is near a side of a flat face', () => {
    beforeAll(async () => { await loadKernel(); });

    for (const f of FRAMES) {
        describe(f.name, () => {
            it('splits the face when the tip is a hundredth of the sheet inside a side', () => {
                const { mesh, corner, tip } = sheetWithWire(f, [0.99, 0.5]);
                mesh.makeFaceEdge(tip, corner);
                expect(mesh.faces.size).toBe(2);
                expect(validateMesh(mesh)).toEqual([]);
            });

            it('splits the face at a tip on a side with no vertex there, which becomes a corner', () => {
                const { mesh, corner, tip } = sheetWithWire(f, [1, 0.5]);
                const h = mesh.makeFaceEdge(tip, corner);
                expect([h.twin!.vertex, h.vertex]).toEqual([tip, corner]);
                expect([...mesh.faces.values()].map((x) => computeFaceSurfaceArea(mesh, x) / f.s ** 2).sort()).toEqual([expect.closeTo(0.25, 9), expect.closeTo(0.75, 9)]);
                expect(mesh.vertices.size).toBe(5);
                expect(validateMesh(mesh)).toEqual([]);
            });
        });
    }
});
