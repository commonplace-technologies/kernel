// Regression for docs/limitations/retired/a-face-loop-walk-that-does-not-close-returns-the-part-it-walked.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import type { Face } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { FaceLoopCorruption } from '../DegeneracyErrors';
import { kernelTessellation } from '../KernelTessellation';

/** A box whose top face's loop has lost one successor. */
function brokenTop(): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh();
    mesh.onWarning = () => {};
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
    const top = [...mesh.faces.values()].find((f) =>
        mesh.getFaceVertices(f).every((v) => v.position.z === 1));
    if (!top) throw new Error('fixture: no top face');
    top.outerLoop!.next = null;
    return { mesh, top };
}

describe('regression: walkFaceLoop returns a partial loop', () => {
    it('validateMesh reports the loop that does not close', () => {
        const { mesh } = brokenTop();
        expect(validateMesh(mesh).length).toBeGreaterThan(0);
    });

    it('throws from the walk itself, typed, for each accessor (closed 2026-11-28)', () => {
        const { mesh, top } = brokenTop();
        for (const read of [() => mesh.getFaceVertices(top), () => mesh.getFaceHalfEdges(top), () => mesh.getFaceEdges(top)]) {
            expect(read).toThrow(FaceLoopCorruption);
        }
        try { mesh.getFaceVertices(top); } catch (e) {
            expect((e as FaceLoopCorruption).reason).toBe('no-successor');
            expect((e as FaceLoopCorruption).faceId).toBe(top.id);
        }
    });

    it('a document holding one still loads and paints (never brick); the face is not drawn', () => {
        const { mesh, top } = brokenTop();
        const loaded = new HalfEdgeMesh();
        loaded.onWarning = () => {};
        expect(() => loaded.fromJSON(mesh.toJSON())).not.toThrow();
        expect(validateMesh(loaded).length).toBeGreaterThan(0);
        const frame = kernelTessellation(loaded)!.frame({ linear: 0.01, curvature: false, faceDebug: false } as never);
        expect(frame.faces.map((f) => f.face.id)).not.toContain(top.id);
        expect(frame.faces).toHaveLength(5);
    });
});
