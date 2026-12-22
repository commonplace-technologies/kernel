// Regression for docs/limitations/retired/command-manager-full-state-snapshots.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { MeshHistory } from '../../commands/MeshHistory';
import { SnapshotCommand } from '../../commands/MeshCommands';
import { medianMs } from '../PerfBaseline.testutil';

// ---------------------------------------------------------------------------
// Limitation 1: MeshHistory full-state snapshots — memory scaling
// ---------------------------------------------------------------------------
//
// The limitations list: "Command manager uses full-state snapshots (memory concern
// for large models)".
//
// The mitigation strategy is "wait until it actually hurts" — these
// tests quantify exactly when that is. They measure serialized JSON
// bytes per vertex for a HalfEdgeMesh, so a future PR adding a
// delta-style command can show the empirical delta against the
// current baseline.
//
// Why this lives in the regression sweep: the limitation as written is
// open-ended ("memory concern") with no quantified threshold. The
// quarterly recheck either confirms the linearity-with-vertex-count
// assumption or surfaces a super-linear blowup that promotes this from
// "carried limitation" to "active bug worth fixing".
// ---------------------------------------------------------------------------
describe('regression: MeshHistory full-state snapshot memory scales linearly', () => {
    /**
     * Constructs a synthetic mesh with `n` vertices arranged as a
     * disjoint grid of disconnected free vertices (no edges, no
     * faces — pure vertex stock). This isolates per-vertex snapshot
     * cost without dragging half-edge / face overhead into the
     * measurement.
     */
    function buildFreeVertexMesh(n: number): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        for (let i = 0; i < n; i++) {
            // Stride positions on a 1D line — enough spatial variation
            // that the spatial index doesn't collapse to a single cell,
            // matching real-world snapshot pressure.
            mesh.addVertex(new Vector3(i * 0.5, 0, 0));
        }
        return mesh;
    }

    function snapshotBytes(mesh: HalfEdgeMesh): number {
        // `toJSON` is what SnapshotCommand uses; we measure the
        // serialized footprint that would land on the undo stack as
        // a JSON string (the most pessimistic in-memory representation).
        return JSON.stringify(mesh.toJSON()).length;
    }

    it('per-vertex snapshot cost stays under 200 bytes (free-vertex mesh)', () => {
        // Free vertex JSON is the minimal payload: id (UUID) + position
        // (3 numbers) + halfEdge=undefined. ~120 bytes empirically. The
        // 200-byte cap leaves headroom for ID format changes without
        // failing the gate spuriously.
        const mesh = buildFreeVertexMesh(1000);
        const bytes = snapshotBytes(mesh);
        const bytesPerVertex = bytes / 1000;
        expect(bytesPerVertex).toBeLessThan(200);
    });

    it('snapshot cost is O(n) in vertex count (10x mesh ≈ 10x bytes ± 5%)', () => {
        // The limitations list's worry is "memory concern for large
        // models" — quantify the scaling. Linear scaling means the
        // worry is real but bounded; super-linear scaling would
        // promote this to a fix-now issue.
        const small = snapshotBytes(buildFreeVertexMesh(1000));
        const large = snapshotBytes(buildFreeVertexMesh(10_000));
        const ratio = large / small;
        // Strict bounds: linear scaling predicts ratio = 10. Allow ±5%
        // for fixed-overhead JSON wrapper bytes.
        expect(ratio).toBeGreaterThan(9.5);
        expect(ratio).toBeLessThan(10.5);
    });

    it('per-vertex cost stays bounded on a 10k-vertex mesh (extrapolation gate)', () => {
        // The limitations list implicitly worries about "millions of
        // vertices". The threshold past which the snapshot stack
        // becomes a real concern: at 200 B/vertex × 50-deep undo
        // stack × 10^6 vertices = 10 GB — far past typical usage,
        // and the bound is conservative. If this assertion ever
        // fails, the carrying assumption changed and the limitation
        // needs re-evaluation.
        const bytes = snapshotBytes(buildFreeVertexMesh(10_000));
        expect(bytes / 10_000).toBeLessThan(200);
    });

    it('SnapshotCommand round-trips state for a typical 1k-vertex mesh under 50 ms', () => {
        // The other half of the "is this actually a problem" question:
        // is the runtime cost prohibitive? If the round-trip stays
        // sub-50 ms at 1k vertices, the limitation is a memory note,
        // not a latency note.
        //
        // The reading is the median of five round trips after one
        // untimed warm-up (medianMs). A single cold round trip also
        // timed the JIT's first compile of toJSON/fromJSON and any
        // pause from a busy CI machine, and read 50.6 ms and 54.7 ms
        // on runs whose changes never touched this code.
        const mesh = buildFreeVertexMesh(1000);
        const cm = new MeshHistory();
        const elapsed = medianMs(() => {
            cm.execute(new SnapshotCommand(mesh, () => {
                mesh.addVertex(new Vector3(99999, 0, 0));
            }, 'AddVertex'));
            cm.undo();
        });
        expect(mesh.vertices.size).toBe(1000);
        expect(elapsed).toBeLessThan(50);
    });

    it('a settled history entry holds what the gesture changed, not the model (retired 2026-10-16)', () => {
        // Once another command lands on it, a
        // SnapshotCommand keeps only its delta. One vertex added to a
        // 1k-vertex mesh is one record of history, not 1001.
        const mesh = buildFreeVertexMesh(1000);
        const cm = new MeshHistory();
        const cmd = new SnapshotCommand(mesh, () => { mesh.addVertex(new Vector3(99999, 0, 0)); }, 'AddVertex');
        cm.execute(cmd);
        cm.execute(new SnapshotCommand(mesh, () => { mesh.addVertex(new Vector3(-1, 0, 0)); }, 'AddVertex'));
        expect(cmd.peekBeforeState()).toBeNull();
        expect(cmd.peekAfterState()).toBeNull();
        expect(JSON.stringify(cmd.resolvedDelta).length).toBeLessThan(snapshotBytes(mesh) / 100);
    });
});
