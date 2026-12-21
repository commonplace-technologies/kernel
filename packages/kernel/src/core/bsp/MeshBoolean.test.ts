/**
 * ADR-036 Phase 7 — unit tests for the public Boolean entry points
 * (`meshUnion` / `meshIntersection` / `meshDifference`).
 *
 * These exercise the composed kernel contract directly (independent of
 * React): the happy paths (general-position overlap, abutting solids,
 * disjoint, fully-coincident) and the structured-failure paths (empty
 * result and degenerate input) that the UI relies on to show a clean,
 * non-destructive message instead of a corrupt mesh.
 *
 * **Topology-divergence guard.** `MeshBoolean` assembles every result
 * twice — once faithfully (no coplanar merge) and once with the Phase-6
 * `retagSurfaces` merge — and compares their Euler–Poincaré topology,
 * refusing to return a mesh if the merge changed it (a runtime safety net
 * against any future merge regression that `validateMesh` wouldn't catch).
 * Earlier in ADR-036 this guard fired on general-position overlap because
 * the merge corrupted the shell; the kernel chain that closed that gap
 * (T-junction reconciliation, partial-coplanar clip,
 * void-compose) is now on main, so the two assemblies agree
 * and overlap union / difference are watertight — see the general-position
 * cases below, which assert success.
 *
 * The watertight correctness of the underlying pipeline stages is
 * covered by a host test.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import {
    validateMesh,
    computeEulerPoincareCounts,
} from '../half-edge/MeshValidator';
import { meshUnion, meshIntersection, meshDifference } from './MeshBoolean';

function cube(min: Vector3, max: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    return mesh;
}

describe('MeshBoolean — public entry points (ADR-036 Phase 7)', () => {
    describe('general-position overlap (A poking into B)', () => {
        // A = [0,2]^3, B = [1,3]^3.
        const A = () => cube(new Vector3(0, 0, 0), new Vector3(2, 2, 2));
        const B = () => cube(new Vector3(1, 1, 1), new Vector3(3, 3, 3));

        it('intersection → the overlap box, watertight, validateMesh-clean', () => {
            const r = meshIntersection(A(), B());
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(validateMesh(r.mesh, undefined, { expectClosed: true })).toEqual([]);
            const { C, G } = computeEulerPoincareCounts(r.mesh);
            expect(C).toBe(1);
            expect(G).toBe(0);
            // Overlap is [1,2]^3 — a single cube, 8 corners.
            expect(r.mesh.vertices.size).toBe(8);
        });

        // General-position overlap union/difference are now watertight.
        // The ADR-036 kernel chain landed on main — T-junction
        // reconciliation, partial-coplanar clip, and the
        // void-compose fixes — so the Phase-6 coplanar-merge
        // pass no longer corrupts the topology: the faithful un-merged and
        // the merged (retagged) assemblies agree, and the double-assembly
        // gate passes. These two assertions previously PINNED the gated
        // failure with a "FLIP on kernel fix" note; the fix landed, so they
        // now assert the watertight success.
        it('union → single watertight shell, validateMesh-clean', () => {
            const r = meshUnion(A(), B());
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(validateMesh(r.mesh, undefined, { expectClosed: true })).toEqual([]);
            const { C, G } = computeEulerPoincareCounts(r.mesh);
            expect(C).toBe(1);
            expect(G).toBe(0);
        });

        it('difference → single watertight shell, validateMesh-clean', () => {
            const r = meshDifference(A(), B());
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(validateMesh(r.mesh, undefined, { expectClosed: true })).toEqual([]);
            const { C, G } = computeEulerPoincareCounts(r.mesh);
            expect(C).toBe(1);
            expect(G).toBe(0);
        });
    });

    describe('abutting solids (face-adjacent, ADR-036 resolved case)', () => {
        // A = [0,1]^3, B = [1,2]×[0,1]^2 — share the x=1 face.
        const A = () => cube(new Vector3(0, 0, 0), new Vector3(1, 1, 1));
        const B = () => cube(new Vector3(1, 0, 0), new Vector3(2, 1, 1));

        it('union → single watertight [0,2]×[0,1]^2 box, validateMesh-clean', () => {
            const r = meshUnion(A(), B());
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(validateMesh(r.mesh, undefined, { expectClosed: true })).toEqual([]);
            const { C, G } = computeEulerPoincareCounts(r.mesh);
            expect(C).toBe(1);
            expect(G).toBe(0);
        });
    });

    describe('disjoint cuboids', () => {
        const A = () => cube(new Vector3(0, 0, 0), new Vector3(1, 1, 1));
        const B = () => cube(new Vector3(5, 5, 5), new Vector3(6, 6, 6));

        it('union → a valid two-shell mesh', () => {
            const r = meshUnion(A(), B());
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(validateMesh(r.mesh)).toEqual([]);
            const { C } = computeEulerPoincareCounts(r.mesh);
            expect(C).toBe(2);
        });

        it('intersection → empty-result failure (clean, non-destructive)', () => {
            const r = meshIntersection(A(), B());
            expect(r.ok).toBe(false);
            if (r.ok) return;
            expect(r.reason).toBe('empty-result');
            expect(r.detail.length).toBeGreaterThan(0);
        });

        it('difference of a non-overlapping subtrahend → A unchanged, valid', () => {
            const r = meshDifference(A(), B());
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(validateMesh(r.mesh, undefined, { expectClosed: true })).toEqual([]);
            const { C, G } = computeEulerPoincareCounts(r.mesh);
            expect(C).toBe(1);
            expect(G).toBe(0);
            expect(r.mesh.vertices.size).toBe(8); // unchanged cube
        });
    });

    describe('fully-coincident cuboids (A = B)', () => {
        const A = () => cube(new Vector3(0, 0, 0), new Vector3(1, 1, 1));
        const B = () => cube(new Vector3(0, 0, 0), new Vector3(1, 1, 1));

        it('union → a single watertight cube', () => {
            const r = meshUnion(A(), B());
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(validateMesh(r.mesh, undefined, { expectClosed: true })).toEqual([]);
            expect(r.mesh.vertices.size).toBe(8);
        });

        it('difference (A − A) → empty-result failure', () => {
            const r = meshDifference(A(), B());
            expect(r.ok).toBe(false);
            if (r.ok) return;
            expect(r.reason).toBe('empty-result');
        });
    });

    describe('degenerate input', () => {
        it('an empty operand → unsupported-input failure, no throw', () => {
            const empty = new HalfEdgeMesh();
            const solid = cube(new Vector3(0, 0, 0), new Vector3(1, 1, 1));
            const r = meshUnion(empty, solid);
            expect(r.ok).toBe(false);
            if (r.ok) return;
            expect(r.reason).toBe('unsupported-input');
        });
    });

    describe('result preserves authored face kinds (Phase 6 re-tagging)', () => {
        it('an abutting-union result keeps its faces non-collapsed', () => {
            // A cuboid authors its side quads as degenerate-planar RULED
            // faces (ADR-003: all quads are ruled, planar is degenerate);
            // Phase 6 retag recovers that kind from the sourceFace tag.
            // The assertion here is that the result is built from real
            // parametric faces (planar or ruled), never silently dropped
            // — i.e. retag ran and produced a coherent face set.
            const r = meshUnion(
                cube(new Vector3(0, 0, 0), new Vector3(1, 1, 1)),
                cube(new Vector3(1, 0, 0), new Vector3(2, 1, 1)),
            );
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            for (const face of r.mesh.faces.values()) {
                expect(['planar', 'ruled']).toContain(face.surface.kind);
            }
        });
    });
});
