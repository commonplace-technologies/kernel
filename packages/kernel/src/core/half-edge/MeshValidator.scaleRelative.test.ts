/**
 * ADR-083 Phase 2, Wave 2 — the validator's own dimensional constants.
 *
 * Rule 15's surface-trim endpoint band is `1e-6` of the host face's extent
 * (`HalfEdgeMesh.surfaceTrimHostScale`), the absolute `1e-6` it was at unit
 * extent. Before, a trim end 5e-5 off its vertex on a 100 m wall (5e-7 of
 * the wall, trig jitter there) was an error, and one 1e-8 off on a 2 mm
 * wall (5e-6 of it) was not.
 *
 * (The same commit split `RULED_INVARIANT_TOL` — rule 7c's span-ratio
 * drift is dimensionless, rule 8e's broad-phase pad a fraction of the
 * face — and made rule 8's normal guards read the unit band or Family 5's
 * deriver; no fixture reaches those differences.)
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

/** A cylinder of radius `s`, height `2s`, with a trim drawn across its wall; one end then nudged by `off · s` along the wall. */
function nudgedTrim(s: number, off: number): string[] {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), s, new Vector3(0, 0, 1));
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 2 * s);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled') as Face;
    const at = (theta: number, z: number) => new Vector3(s * Math.cos(theta), s * Math.sin(theta), z);
    const a = mesh.addVertex(at(1, s));
    const b = mesh.addVertex(at(1.5, s));
    for (const seg of sketchDrawSegment(mesh, a, b)) retagEdgeAsSurfaceTrim(mesh, seg, mesh.faces.get(wall.id)!);
    expect(validateMesh(mesh).filter((e) => e.includes('surface-trim'))).toEqual([]);
    b.position.z += off * s;
    return validateMesh(mesh).filter((e) => e.includes('surface-trim endpoints'));
}

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('validator rule 15 at %s scale behaves as at unit scale', (_label, s) => {
    it('a trim end 5e-7 of the wall off its vertex is within the band', () => {
        expect(nudgedTrim(s, 5e-7)).toEqual([]);
    });

    it('a trim end 5e-6 of the wall off its vertex is reported', () => {
        expect(nudgedTrim(s, 5e-6).length).toBeGreaterThan(0);
    });
});
