/**
 * ADR-083 Phase 2, Wave 1 — the two surface-trim bands in
 * `HalfEdgeMesh.surfaceTrimForChord` (the ruling sag floor and the
 * endpoint-on-host residual) are relative to the host's own extent, so a
 * line drawn on a 2 mm or a 100 m cylinder is decided as it is on a
 * unit one.
 *
 * Before: the absolute `1e-6` sag floor kept a short horizontal chord on
 * a 2 mm cylinder a straight line, and the absolute `1e-3` residual let
 * an endpoint a fifth of the model off the wall through (and refused one
 * a few centimeters off a 100 m wall that is, relatively, on it).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

/** A unit-proportioned cylinder (radius `s`, height `2s`) and its wall. */
function cylinder(s: number): { mesh: HalfEdgeMesh; wall: Face } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), s, new Vector3(0, 0, 1));
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 2 * s);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled');
    if (!wall) throw new Error('test setup: no wall');
    return { mesh, wall };
}

/** A point on the wall of radius `r` at angle `theta`, height `z`. */
const at = (r: number, theta: number, z: number): Vector3 =>
    new Vector3(r * Math.cos(theta), r * Math.sin(theta), z);

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('surfaceTrimForChord at %s scale behaves as at unit scale', (_label, s) => {
    it('a short horizontal chord (Δθ = 0.05) curves with the wall', () => {
        // Sag = s·(1 − cos 0.025) ≈ 3.1e-4·s: below the old absolute
        // 1e-6 floor at 2 mm, so it used to stay a straight line.
        const { mesh, wall } = cylinder(s);
        const trim = mesh.surfaceTrimForChord(at(s, 1, s), at(s, 1.05, s), wall);
        expect(trim).not.toBeNull();
    });

    it('a vertical chord is a ruling and stays a line', () => {
        const { mesh, wall } = cylinder(s);
        expect(mesh.surfaceTrimForChord(at(s, 1, 0.5 * s), at(s, 1, 1.5 * s), wall)).toBeNull();
    });

    it('an endpoint a fifth of the radius off the wall is refused', () => {
        const { mesh, wall } = cylinder(s);
        expect(mesh.surfaceTrimForChord(at(s, 1, s), at(1.2 * s, 1.5, s), wall)).toBeNull();
    });

    it('an endpoint 2e-4 of the radius off the wall is still on it', () => {
        const { mesh, wall } = cylinder(s);
        expect(mesh.surfaceTrimForChord(at(s, 1, s), at(1.0002 * s, 1.5, s), wall)).not.toBeNull();
    });

    it('a window authored on the wall validates', () => {
        const { mesh, wall } = cylinder(s);
        const verts = [
            at(s, 1, 0.5 * s), at(s, 1.05, 0.5 * s), at(s, 1.05, 1.5 * s), at(s, 1, 1.5 * s),
        ].map((p) => mesh.addVertex(p));
        let trims = 0;
        for (let i = 0; i < 4; i++) {
            for (const seg of sketchDrawSegment(mesh, verts[i], verts[(i + 1) % 4])) {
                if (retagEdgeAsSurfaceTrim(mesh, seg, mesh.faces.get(wall.id)!)) trims++;
            }
        }
        expect(trims).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
