/**
 * Baseline-relative perf measurement helpers.
 *
 * Why this exists: fixed wall-clock budgets ("must finish in < N ms")
 * encode a machine speed and an ambient load in the constant. They flap —
 * the 10k `ArrangementPerf` 16 ms gate was caught failing at pristine HEAD
 * three separate times, and the perf-budget helper's wall-clock ratio flaked under
 * parallel local load — because the constant is only valid on the machine
 * (and at the load level) it was calibrated on.
 *
 * The fix (from a review): measure a
 * REFERENCE WORKLOAD in the same process, interleaved sample-by-sample
 * with the subject, and assert the RATIO subject/reference. Machine speed
 * cancels exactly (both sides scale together); ambient load mostly cancels
 * (a load spike lands on both sides of the same round). The remaining
 * bound constant is dimensionless and transfers across machines.
 *
 * Absolute wall-clock budgets still have a home — they survive as
 * LOCAL-ONLY dev signals (`it.skipIf(!!process.env.CI)`, an earlier
 * precedent), printing numbers for insight but never gating the
 * shared-load CI run where a millisecond constant is meaningless.
 *
 * Usage:
 *
 * ```ts
 * const m = measureRatio(() => mesh.toJSON());
 * expect(m.ratio).toBeLessThan(BOUND); // BOUND from calibration, documented
 * ```
 */

/**
 * Median wall-clock (ms) of `fn` over `runs` samples, warmed once.
 * @internal
 */
export function medianMs(fn: () => void, runs = 5): number {
    fn(); // warm-up (JIT) — untimed
    const times: number[] = [];
    for (let i = 0; i < runs; i++) {
        const t0 = performance.now();
        fn();
        times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    return times[Math.floor(times.length / 2)];
}

/**
 * Deterministic CPU reference workload — a fixed mix of object
 * allocation, `Map` churn, array sort, and float arithmetic chosen to
 * resemble the kernel hot paths it calibrates (serialization, pointer
 * walks). Runs ~4–8 ms on 2026 Apple Silicon; the absolute number is
 * irrelevant — only the subject/reference ratio is asserted.
 *
 * Returns an accumulator so the optimizer cannot dead-code the loop.
 * @internal
 */
export function referenceWorkload(): number {
    const N = 60_000;
    const map = new Map<number, { x: number; y: number; z: number }>();
    for (let i = 0; i < N; i++) {
        map.set(i, { x: i * 0.5, y: i * 0.25, z: i * 0.125 });
    }
    const arr = new Array<number>(N);
    for (let i = 0; i < N; i++) arr[i] = (i * 2654435761) % 4093;
    arr.sort((a, b) => a - b);
    let acc = 0;
    const parts: string[] = [];
    for (const [k, v] of map) {
        acc += v.x - v.y + v.z + arr[k % N];
        if ((k & 8191) === 0) parts.push(acc.toFixed(2));
    }
    return acc + parts.length;
}

/**
 * One baseline-relative measurement: subject and baseline medians plus
 * their ratio.
 * @internal
 */
export interface RelativeMeasurement {
    /** Median wall-clock of the subject workload (ms). */
    subjectMs: number;
    /** Median wall-clock of the baseline workload (ms). */
    baselineMs: number;
    /** subjectMs / max(baselineMs, 0.25) — the assertable, dimensionless number. */
    ratio: number;
}

/**
 * Measure `subject` against `baseline` (default: {@link referenceWorkload})
 * with INTERLEAVED sampling: each round times one baseline sample and one
 * subject sample back-to-back, alternating which goes first, so an ambient
 * load spike or thermal shift lands on both sides of the ratio instead of
 * biasing one. Returns medians of each side and their ratio.
 *
 * The denominator is floored at 0.25 ms so a sub-timer-resolution baseline
 * cannot manufacture an unbounded ratio.
 * @internal
 */
export function measureRatio(
    subject: () => void,
    baseline: () => void = () => {
        referenceWorkload();
    },
    runs = 5,
): RelativeMeasurement {
    // Warm both sides (JIT) — untimed.
    subject();
    baseline();

    const subjectTimes: number[] = [];
    const baselineTimes: number[] = [];
    const timeOne = (fn: () => void, sink: number[]): void => {
        const t0 = performance.now();
        fn();
        sink.push(performance.now() - t0);
    };
    for (let i = 0; i < runs; i++) {
        // Alternate order each round so systematic drift (GC cadence,
        // turbo-boost decay) cannot consistently favor one side.
        if (i % 2 === 0) {
            timeOne(baseline, baselineTimes);
            timeOne(subject, subjectTimes);
        } else {
            timeOne(subject, subjectTimes);
            timeOne(baseline, baselineTimes);
        }
    }
    const median = (xs: number[]): number => {
        const s = [...xs].sort((a, b) => a - b);
        return s[Math.floor(s.length / 2)];
    };
    const subjectMs = median(subjectTimes);
    const baselineMs = median(baselineTimes);
    return { subjectMs, baselineMs, ratio: subjectMs / Math.max(baselineMs, 0.25) };
}

/**
 * True on CI (`process.env.CI`). Absolute wall-clock assertions gate their
 * `it` on `!IS_CI` so they run as LOCAL-ONLY dev signals and never gate the
 * shared-load CI run (an earlier precedent). Baseline-relative ratio
 * assertions gate always — except under coverage instrumentation, see
 * {@link isCoverageRun}.
 * @internal
 */
export const IS_CI: boolean = !!process.env.CI;

/**
 * True when this process runs coverage-instrumented code (vitest's
 * istanbul provider keeps its counters at `globalThis.__VITEST_COVERAGE__`;
 * plain istanbul/nyc uses `__coverage__`).
 *
 * Ratio gates must skip under it. The ratio design cancels machine speed
 * and ambient load because both land on subject AND reference — but
 * istanbul's per-statement counters do NOT land evenly: kernel code is
 * far denser in statements/branches per unit work than
 * {@link referenceWorkload}'s tight loops, so instrumentation inflates
 * only the subject side (quads1k gate measured 2026-08-03: subject
 * +71%, reference +2%, ratio ≈24 → ≈42 locally; the loaded CI runner
 * coverage run 30839497748 hit 85.47 vs the 80 bound). That skew is a
 * property of the instrumentation, not of the code under test, and the
 * documented bounds were never calibrated for it.
 *
 * Nothing is lost by skipping: `ci.yml`'s PR-gating `build-and-test`
 * job runs the same gates UNINSTRUMENTED on every push; a separate coverage workflow
 * (push-to-main only) exists to measure coverage, not perf.
 *
 * A function, not a module-load const: the coverage store appears when
 * the first instrumented module is evaluated, and module evaluation
 * order across the import graph is not worth depending on. Called at
 * collection time (`it.skipIf(isCoverageRun())`) every static import of
 * the test file has already evaluated, so the store is reliably present.
 * @internal
 */
export function isCoverageRun(): boolean {
    // The v8 provider (the coverage workflow's since 2026-11-09) leaves no global;
    // vitest.config.ts sets VITEST_COVERAGE_RUN for a `--coverage` run.
    if (process.env.VITEST_COVERAGE_RUN === '1') return true;
    const g = globalThis as Record<string, unknown>;
    return typeof g.__VITEST_COVERAGE__ !== 'undefined' || typeof g.__coverage__ !== 'undefined';
}
