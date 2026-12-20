import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { FaceLoopCorruption } from './DegeneracyErrors';

/**
 * Application crash when drawing two crossing arcs.
 *
 * Reproduced live in Chrome (2026-05-16): the reported "crash"
 * is a synchronous browser-tab freeze when the React render loop
 * calls `tessellateFaceBoundaryAllLoops` (in the host's renderer), which
 * calls `mesh.getFaceHalfEdges(face)`, which (before this fix) had
 * an UNBOUNDED face-boundary walker. When any prior topology op
 * left a face's `.next` chain non-closing — possible during
 * intermediate states of multi-step mutations like arc-arc
 * crossings forming a digon — the walker ran forever, allocating
 * heap on every step, and the whole tab froze.
 *
 * The fix bounds the walker by `mesh.halfEdges.size + 1` steps
 * (every face's boundary length is at most this). On overrun it used
 * to warn and return the partial loop; since 2026-11-28 it
 * throws `FaceLoopCorruption`, and the renderer leaves that face
 * undrawn (`KernelTessellation.emitFace`) instead of a tab freeze.
 *
 * validateMesh rule 2 has had this safeguard since day one; this
 * test pins the matching defense for the non-validator callers.
 */
describe('getFaceHalfEdges is bounded', () => {
    it('walks a normal face boundary correctly (control: cuboid face = 4 edges)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        const face = [...mesh.faces.values()][0];
        const edges = mesh.getFaceHalfEdges(face, 'outer');
        expect(edges.length).toBe(4);
    });

    it('does NOT hang on a face whose .next chain has been corrupted to not close', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        // Capture warnings so we can assert the safeguard fired.
        const warnings: string[] = [];
        mesh.onWarning = (msg) => warnings.push(msg);

        // Sabotage one face's boundary so the walker can never close
        // to `start`: redirect the second edge's `.next` to a totally
        // unrelated half-edge from a DIFFERENT face's loop. The walker
        // then chases someone else's chain forever — that's the kind
        // of corruption that can happen mid-mutation.
        const targetFace = [...mesh.faces.values()][0];
        const otherFace = [...mesh.faces.values()][1];
        const targetStart = targetFace.outerLoop!;
        const targetSecond = targetStart.next!;
        // Replace targetSecond.next with a half-edge that belongs to
        // a different face and whose `.next` chain will never return
        // to targetStart.
        const foreignEdge = otherFace.outerLoop!;
        const originalNext = targetSecond.next;
        targetSecond.next = foreignEdge;

        try {
            // Before fix: this would hang forever. Now it throws, typed,
            // within the bound.
            const start = Date.now();
            let thrown: unknown = null;
            try { mesh.getFaceHalfEdges(targetFace, 'outer'); } catch (e) { thrown = e; }
            const elapsed = Date.now() - start;
            expect(elapsed).toBeLessThan(1000);
            expect(thrown).toBeInstanceOf(FaceLoopCorruption);
            expect((thrown as FaceLoopCorruption).site).toBe('getFaceHalfEdges');
            expect((thrown as FaceLoopCorruption).reason).toBe('does-not-close');
            expect(warnings).toEqual([]);
        } finally {
            // Restore so vitest's after-test mesh validation doesn't
            // explode on the sabotaged state.
            targetSecond.next = originalNext;
        }
    });

    it('a face whose .next is null mid-walk throws (no partial loop, no hang)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        const warnings: string[] = [];
        mesh.onWarning = (msg) => warnings.push(msg);

        const face = [...mesh.faces.values()][0];
        const second = face.outerLoop!.next!;
        const savedNext = second.next;
        second.next = null;
        try {
            // Two edges walked before the null: reported, not returned.
            expect(() => mesh.getFaceHalfEdges(face, 'outer')).toThrow(/no-successor.*after 2 half-edges/);
        } finally {
            second.next = savedNext;
        }
    });

    it('does NOT warn for a normally-closing loop (no false positives)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        const warnings: string[] = [];
        mesh.onWarning = (msg) => warnings.push(msg);
        for (const face of mesh.faces.values()) {
            mesh.getFaceHalfEdges(face, 'outer');
            mesh.getFaceHalfEdges(face, 'all');
        }
        expect(warnings).toEqual([]);
    });
});

/**
 * Companion to the bound on getFaceHalfEdges: getFaceVertices
 * has the same unbounded-walker pattern and the same reader risk
 * (renderer's tessellation calls it via tessellateFaceBoundary, plus
 * many tools call it directly). Applied the same defensive bound.
 */
describe('getFaceVertices is bounded (same family)', () => {
    it('walks a normal face boundary correctly (control: cuboid face = 4 vertices)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        for (const face of mesh.faces.values()) {
            expect(mesh.getFaceVertices(face, 'outer').length).toBe(4);
        }
    });

    it('does NOT hang on a face whose .next chain has been corrupted to not close', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const face = [...mesh.faces.values()][0];
        const first = face.outerLoop!;
        const second = first.next!;
        // Splice second's .next to point to a half-edge in a DIFFERENT
        // face — the walk now wanders forever unless bounded.
        const foreignFace = [...mesh.faces.values()].find(f => f !== face)!;
        const savedNext = second.next;
        second.next = foreignFace.outerLoop!;
        const warnings: string[] = [];
        mesh.onWarning = (msg) => warnings.push(msg);
        try {
            const start = performance.now();
            expect(() => mesh.getFaceVertices(face, 'outer')).toThrow(/getFaceVertices.*does-not-close/);
            const elapsed = performance.now() - start;
            // Must terminate in well under 1 second on any modern CPU.
            expect(elapsed).toBeLessThan(1000);
            expect(warnings).toEqual([]);
        } finally {
            second.next = savedNext;
        }
    });

    it('does NOT warn for a normally-closing loop (no false positives)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const warnings: string[] = [];
        mesh.onWarning = (msg) => warnings.push(msg);
        for (const face of mesh.faces.values()) {
            mesh.getFaceVertices(face, 'outer');
            mesh.getFaceVertices(face, 'all');
        }
        expect(warnings).toEqual([]);
    });
});
