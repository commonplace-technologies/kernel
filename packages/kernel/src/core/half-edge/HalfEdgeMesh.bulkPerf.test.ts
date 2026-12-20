/**
 * Regression tests for kernel authoring API perf (and
 * its detectFace.cycleEnclosesInteriorChord follow-up); reformed to
 * baseline-relative gates.
 *
 * Two O(|halfEdges|)-per-call hot loops lived on the bulk-authoring
 * path: `sortEdgesAtVertex` (called by every `makeFaceEdge` /
 * `makeEdgeVertex`) and `cycleEnclosesInteriorChord` (called by
 * `detectFace` whenever `makeFaceEdge` closes a face). Both made
 * N-edge construction `O(N²)`. This file pins both fixes: the
 * `sortEdgesAtVertex` fix with baseline-relative wall-clock ratios (the
 * wire-grid gates), the `cycleEnclosesInteriorChord` fix with a
 * deterministic WORK COUNT (the disjoint-quads gate — see its note).
 *
 * # Why baseline-relative (not fixed ms)
 *
 * These gates previously asserted a FIXED wall-clock ceiling
 * (`< 2 s`, `< 5 s`) widened on the contended CI runner by a
 * `PERF_FACTOR=2` env kludge in ci.yml — a fixed millisecond constant
 * bakes in the machine speed it was calibrated on. The reform measures
 * a REFERENCE WORKLOAD in the same process, interleaved with the build,
 * and asserts the RATIO (`measureRatio` in `./PerfBaseline.testutil`):
 * machine speed and ambient load cancel, so the dimensionless ratio
 * transfers across machines and no longer needs `PERF_FACTOR`. The ratio
 * still trips hard on what matters: a reintroduced O(N²) pushes the build
 * 10–100× (the earlier 100k build was ~21 minutes) while the reference
 * is unchanged.
 *
 * The absolute millisecond timings survive as a LOCAL-ONLY dev signal
 * (`it.skipIf(IS_CI)`) — printed for a
 * human-readable number on a known dev box, never gating the shared run.
 *
 * Bounds are ≳3× the worst ratio observed across repeated local runs
 * under load (load avg ~9). If a bound regresses toward it, one of the
 * rotation-walk fast paths has been bypassed or its fallback fires too
 * eagerly.
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { getChordScanStats, _resetChordScanStats } from './FaceDetection';
import { measureRatio, IS_CI, isCoverageRun } from './PerfBaseline.testutil';

/** Build a `side × side` wire grid via `makeFaceEdge`; returns the mesh. */
function buildWireGrid(side: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const grid = new Array<ReturnType<HalfEdgeMesh['addVertex']>>(side * side);
    for (let r = 0; r < side; r++) {
        for (let c = 0; c < side; c++) {
            grid[r * side + c] = mesh.addVertex(new Vector3(c, r, 0));
        }
    }
    for (let r = 0; r < side; r++) {
        for (let c = 0; c < side - 1; c++) {
            mesh.makeFaceEdge(grid[r * side + c], grid[r * side + c + 1], true);
        }
    }
    for (let r = 0; r < side - 1; r++) {
        for (let c = 0; c < side; c++) {
            mesh.makeFaceEdge(grid[r * side + c], grid[(r + 1) * side + c], true);
        }
    }
    return mesh;
}

describe('HalfEdgeMesh bulk authoring perf (baseline-relative)', () => {
    // Ratio gates skip under coverage instrumentation: istanbul's counters
    // inflate the kernel side of the ratio but not the reference workload
    // (see isCoverageRun's doc). The uninstrumented PR-gating ci.yml run
    // is where these gates gate.
    it.skipIf(isCoverageRun())('10k-vertex wire grid build stays proportional to the reference workload', () => {
        // Correctness first (deterministic, clock-free).
        const mesh = buildWireGrid(100); // exactly 10000 verts
        expect(mesh.vertices.size).toBe(10_000);
        expect(mesh.halfEdges.size).toBe(2 * 100 * 99 * 2); // 39 600

        const { ratio } = measureRatio(() => {
            buildWireGrid(100);
        });
        // Observed ≈4–8 under load; bound 30 (≈4× headroom). An O(N²)
        // reversion in sortEdgesAtVertex pushes this into the hundreds.
        expect(ratio).toBeLessThan(30);
    }, 30_000);

    it.skipIf(isCoverageRun())('100k-vertex wire grid build stays proportional to the reference workload', () => {
        const mesh = buildWireGrid(317); // 100 489 verts
        expect(mesh.vertices.size).toBe(317 * 317);

        const { ratio } = measureRatio(() => {
            buildWireGrid(317);
        }, undefined, 3);
        // Observed ≈73 under load (the build is ~10× the 10k grid, so its
        // ratio to the fixed reference is ~10× larger); bound 250 (≈3.4×
        // headroom). Before the fix this build was ~21 min — an O(N²) reversion
        // pushes the ratio into the thousands.
        expect(ratio).toBeLessThan(250);
    }, 60_000);
});

/**
 * Face-bearing bulk build: each disjoint quad closes with `makeFaceEdge`
 * WITHOUT `skipFaceDetection`. Until ADR-080 W23 that ran the old planar
 * detection and its `cycleEnclosesInteriorChord` scan (an earlier fix narrowed it
 * from a global walk); now the arrangement fills the loop.
 */
function buildDisjointQuads(count: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (let i = 0; i < count; i++) {
        // Lay quads on a grid so they don't overlap.
        const row = Math.floor(i / 100);
        const col = i % 100;
        const x0 = col * 2;
        const y0 = row * 2;
        const v0 = mesh.addVertex(new Vector3(x0, y0, 0));
        const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(x0 + 1, y0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(x0 + 1, y0 + 1, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(x0, y0 + 1, 0));
        mesh.makeFaceEdge(v3, v0); // closes the loop → the arrangement fills it
    }
    return mesh;
}

/**
 * Build `count` disjoint quads, returning the mesh together with the
 * `cycleEnclosesInteriorChord` work counters the build accrued.
 */
function buildDisjointQuadsCounted(count: number): {
    mesh: HalfEdgeMesh;
    work: ReturnType<typeof getChordScanStats>;
} {
    _resetChordScanStats();
    const mesh = buildDisjointQuads(count);
    return { mesh, work: getChordScanStats() };
}

describe('HalfEdgeMesh face-bearing bulk authoring perf (detectFace narrowing)', () => {
    // The chord scan this gate counted (`cycleEnclosesInteriorChord`) was
    // the old planar detection's, and a flat loop no longer reaches it:
    // the arrangement fills it (ADR-080 W23). What stays pinned is that
    // the quads still get their faces and none goes the old way; the
    // narrowing's count gate went with the route it measured.
    it('1k disjoint quads: each gets its face from the arrangement, none from the old scan', () => {
        const { mesh, work } = buildDisjointQuadsCounted(1_000);
        expect(mesh.vertices.size).toBe(4_000);
        expect(mesh.faces.size).toBe(1_000);
        expect(work.calls).toBe(0);
    }, 30_000);

    // Absolute wall-clock timings — LOCAL-ONLY dev signal.
    // Skipped on CI; the ratio gates above are the CI gate.
    it.skipIf(IS_CI || isCoverageRun())('bulk-authoring absolute timings (local dev signal)', () => {
        const t = (fn: () => void): number => {
            const a = performance.now();
            fn();
            return performance.now() - a;
        };
        const wire10k = t(() => buildWireGrid(100));
        const wire100k = t(() => buildWireGrid(317));
        const quads1k = t(() => buildDisjointQuads(1_000));
        process.stdout.write(
            `\n[bulk-perf local] wire10k ${wire10k.toFixed(0)} ms · wire100k ${wire100k.toFixed(0)} ms · quads1k ${quads1k.toFixed(0)} ms\n`,
        );
        // Loose dev-box guards. Empirical idle ≈85 ms / ≈830 ms; quads1k was
        // ≈40 ms when first calibrated but measured ≈350 ms on 2026-09-16
        // (load avg ~30) — the O(faces) H2 hole-routing scan noted above.
        expect(wire10k).toBeLessThan(4_000);
        expect(wire100k).toBeLessThan(20_000);
        expect(quads1k).toBeLessThan(4_000);
    }, 60_000);
});
