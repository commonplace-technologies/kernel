/**
 * MeshValidator rule 14 — Euler–Poincaré postcondition.
 *
 * Cross-checks ADR-053's claim that the kernel produces 2-manifolds in
 * steady state. The invariant
 *
 *     V − E + F − H = 2 (C − G)
 *
 * is computed always (informational) and escalates to a hard error
 * only when the caller passes `opts.expectClosed === true`.
 *
 * Reference: Mantyla, *An Introduction to Solid Modeling*, 1988, §4.4.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import {
    computeEulerPoincareCounts,
    validateMesh,
} from './MeshValidator';

const unitBox = {
    min: new Vector3(0, 0, 0),
    max: new Vector3(1, 1, 1),
};

describe('MeshValidator rule 14 — Euler–Poincaré postcondition', () => {
    it('cube: V=8, E=12, F=6, H=0, C=1, G=0, invariant holds', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, unitBox);

        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.V).toBe(8);
        expect(counts.E).toBe(12);
        expect(counts.F).toBe(6);
        expect(counts.H).toBe(0);
        expect(counts.C).toBe(1);
        expect(counts.G).toBe(0);
        // 8 − 12 + 6 − 0 = 2 = 2 · (1 − 0). ✓
        expect(counts.V - counts.E + counts.F - counts.H).toBe(
            2 * (counts.C - counts.G),
        );

        // Diagnostic-only without expectClosed.
        expect(validateMesh(mesh)).toEqual([]);
        // Strict pass with expectClosed.
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('two disjoint cubes: V=16, E=24, F=12, H=0, C=2, G=0', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, unitBox);
        addCuboidShell(mesh, {
            min: new Vector3(10, 10, 10),
            max: new Vector3(11, 11, 11),
        });

        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.V).toBe(16);
        expect(counts.E).toBe(24);
        expect(counts.F).toBe(12);
        expect(counts.H).toBe(0);
        expect(counts.C).toBe(2);
        expect(counts.G).toBe(0);
        // 16 − 24 + 12 − 0 = 4 = 2 · (2 − 0). ✓
        expect(counts.V - counts.E + counts.F - counts.H).toBe(
            2 * (counts.C - counts.G),
        );

        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('open quad face (4-vertex planar): V=4, E=4, F=1, H=0, C=1; G=1/2 — diagnostic-only when expectClosed is false, error when true', () => {
        const mesh = new HalfEdgeMesh();
        // Author a single planar quad as a sketch face: three wire
        // edges via makeEdgeVertex + a closing makeFaceEdge call. The
        // closing call's detectFace produces exactly one planar face.
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v4, v1);

        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.V).toBe(4);
        expect(counts.E).toBe(4);
        expect(counts.F).toBe(1);
        expect(counts.H).toBe(0);
        expect(counts.C).toBe(1);
        // V − E + F − H = 4 − 4 + 1 − 0 = 1; for a closed 2-manifold
        // this would force G = (C − 1/2) = 0.5 — non-integer, confirming
        // the open-mesh diagnostic. The half-genus is the expected
        // signal that the formula's preconditions don't hold.
        expect(counts.G).toBeCloseTo(0.5, 12);

        // Diagnostic-only without expectClosed: no error.
        expect(validateMesh(mesh)).toEqual([]);

        // expectClosed: true escalates to a validation error.
        const errs = validateMesh(mesh, undefined, { expectClosed: true });
        expect(errs.length).toBeGreaterThan(0);
        expect(errs.some(e => /Euler.*Poincar.*genus G=0\.5.*not a non-negative integer/.test(e))).toBe(
            true,
        );
    });
});

describe('MeshValidator rule 14 — expectClosed refuses an open boundary', () => {
    /** A cube with its top and bottom taken off: an open tube, χ = 0. */
    function openTube(): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, unitBox);
        for (const face of [...mesh.faces.values()]) {
            const zs = mesh.getFaceVertices(face).map((v) => v.position.z);
            if (Math.max(...zs) - Math.min(...zs) > 0.5) continue; // a side wall
            for (const h of mesh.halfEdges.values()) if (h.face === face) h.face = null;
            mesh.faces.delete(face.id);
        }
        return mesh;
    }

    it('an open tube reads genus 1, as a torus does, and is refused as not closed', () => {
        const mesh = openTube();
        expect(mesh.faces.size).toBe(4);
        const counts = computeEulerPoincareCounts(mesh);
        // 8 − 12 + 4 − 0 = 0 = 2·(1 − G) ⇒ G = 1: the genus test alone passes it.
        expect(counts.G).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
        const errs = validateMesh(mesh, undefined, { expectClosed: true });
        expect(errs.some((e) => /open boundary edge/.test(e))).toBe(true);
    });

    it('a closed solid carrying a wire is still closed', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, unitBox);
        const v = mesh.addVertex(new Vector3(5, 5, 5));
        mesh.makeEdgeVertex(v, new Vector3(6, 5, 5));
        expect(validateMesh(mesh, undefined, { expectClosed: true }).filter((e) => /open boundary/.test(e))).toEqual([]);
    });
});

/**
 * Regression for the review note: `countConnectedComponents`
 * must remain correct on meshes with corrupted vertex rotation
 * pointers. The fix builds a vertex → outgoing-half-edges adjacency
 * map upfront from `mesh.halfEdges`, so component counting no longer
 * depends on `v.halfEdge` being set or the `twin.next` cycle being
 * intact.
 */
describe('countConnectedComponents — robustness to corrupted rotation', () => {
    it('counts components correctly when vertex.halfEdge pointers are unset', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        // Pre-condition: cube is one component.
        expect(computeEulerPoincareCounts(mesh).C).toBe(1);

        // Sabotage every vertex's rotation anchor.
        for (const v of mesh.vertices.values()) {
            v.halfEdge = null;
        }
        // Adjacency map still finds the edges via mesh.halfEdges
        // directly, so the count stays correct.
        expect(computeEulerPoincareCounts(mesh).C).toBe(1);
    });

    it('counts two disjoint cubes as 2 components even with rotation sabotage', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        addCuboidShell(mesh, {
            min: new Vector3(10, 0, 0),
            max: new Vector3(11, 1, 1),
        });
        for (const v of mesh.vertices.values()) {
            v.halfEdge = null;
        }
        expect(computeEulerPoincareCounts(mesh).C).toBe(2);
    });
});
