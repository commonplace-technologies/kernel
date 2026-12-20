/**
 * ADR-080 Phase 0 — perf envelope (open question 3: 10k segments / < 16 ms
 * incremental update) and the rebuild-cost datum for open question 4
 * (undo: rebuild-from-mesh vs snapshot).
 *
 * Reformed to a baseline-relative gate. The original 16 ms fixed budget was empirically caught RED at
 * pristine HEAD three separate times: under load the insert+cells op itself
 * runs ~20 ms, so the constant encoded a machine+load assumption that did
 * not hold. The gate now measures a REFERENCE WORKLOAD in the same process,
 * interleaved with the op, and asserts the RATIO (`measureRatio` in
 * `../half-edge/PerfBaseline.testutil`) — machine speed and ambient load cancel,
 * so it survives the contention that made the fixed gate flap while still
 * tripping on an algorithmic (per-insert cells()) regression. The original
 * 16 ms envelope target survives as a LOCAL-ONLY printed datum below.
 */
import { describe, it, expect } from 'vitest';
import { Arrangement2D } from './Arrangement2D';
import { measureRatio, medianMs, IS_CI, isCoverageRun } from '../half-edge/PerfBaseline.testutil';

/** Numbers go to raw stdout — vitest's console interception hides `console.log` in run mode. */
function log(line: string): void {
    process.stdout.write(`${line}\n`);
}

/**
 * Build a street-grid-like arrangement of ~`n` segments: axis-aligned
 * lattice segments (heavy vertex sharing, every insert welds and
 * T-junctions like real sketching) plus diagonal braces (crossings).
 */
function buildGrid(arr: Arrangement2D, n: number): void {
    const k = Math.max(2, Math.floor(Math.sqrt(n / 2)));
    let inserted = 0;
    for (let i = 0; i <= k && inserted < n; i++) {
        for (let j = 0; j < k && inserted < n; j++) {
            arr.insertSegment({ x: i, y: j }, { x: i, y: j + 1 });
            inserted++;
            if (inserted >= n) break;
            arr.insertSegment({ x: j, y: i }, { x: j + 1, y: i });
            inserted++;
        }
    }
}

describe('ADR-080 perf envelope (baseline-relative)', () => {
    // Ratio gate skips under coverage instrumentation: istanbul's counters
    // inflate the subject side of the ratio but not the reference workload
    // (see isCoverageRun's doc). The uninstrumented PR-gating ci.yml run
    // is where this gate gates.
    it.skipIf(isCoverageRun())('incremental insert + cell re-extraction on a 10k-segment arrangement stays proportional', () => {
        const arr = new Arrangement2D();
        buildGrid(arr, 10_000);
        arr.cells(); // warm the cold extraction before measuring the incremental cost

        // Median per-mutation cost: insert one diagonal brace (crossing
        // several lattice edges) then re-extract cells — the full cost a
        // Phase 1 sync would pay per user gesture — measured against the
        // shared reference workload.
        let braceJ = 0;
        const { ratio, subjectMs } = measureRatio(() => {
            const i = 10 + (braceJ++ % 40);
            arr.insertSegment({ x: i + 0.3, y: 3.3 }, { x: i + 2.3, y: 5.3 });
            arr.cells();
        }, undefined, 9);

        log(
            `[ADR-080 perf] fragments=${arr.fragmentCount} vertices=${arr.vertexCount}` +
                `\n[ADR-080 perf] median incremental insert + cells(): ${subjectMs.toFixed(2)} ms  (baseline ratio ${ratio.toFixed(2)})`,
        );

        // Observed ≈0.9–1.0 under load; bound 3 (≈3× headroom). A per-insert
        // cells() that regresses to re-extracting the whole arrangement pushes
        // this well past 3 while the reference workload is unchanged.
        expect(ratio).toBeLessThan(3);
    }, 300_000);

    // Absolute 16 ms envelope target — LOCAL-ONLY printed datum.
    // The ratio gate above is the CI gate.
    it.skipIf(IS_CI || isCoverageRun())('incremental insert + cells absolute datum (local, target < 16 ms)', () => {
        const arr = new Arrangement2D();
        buildGrid(arr, 10_000);
        arr.cells();
        let braceJ = 0;
        const insertPlusCells = medianMs(() => {
            const i = 10 + (braceJ++ % 40);
            arr.insertSegment({ x: i + 0.3, y: 3.3 }, { x: i + 2.3, y: 5.3 });
            arr.cells();
        }, 9);
        log(`[ADR-080 perf] median incremental insert + cells(): ${insertPlusCells.toFixed(2)} ms  (envelope target < 16 ms)`);
        expect(insertPlusCells).toBeLessThan(200); // loose crash-guard, not the envelope
    }, 300_000);

    it.skipIf(IS_CI || isCoverageRun())('rebuild-from-scratch cost at sketch-plane scales (open question 4 datum)', () => {
        for (const n of [100, 1_000, 5_000]) {
            const ms = medianMs(() => {
                const arr = new Arrangement2D();
                buildGrid(arr, n);
                arr.cells();
            }, 3);
            log(`[ADR-080 perf] rebuild ${n} segments + cells(): ${ms.toFixed(1)} ms`);
        }
        expect(true).toBe(true);
    }, 300_000);
});
