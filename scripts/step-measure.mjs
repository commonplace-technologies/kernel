#!/usr/bin/env node
/**
 * Measure the kernel's STEP export with a reader it did not write:
 * brep-bench's `mass` (github.com/bmander/brep-bench, `harness/mass`,
 * MIT OR Apache-2.0), fetched at a pinned commit and built with cargo, then
 * `tests/core/tests/fuzz/step-round-trip/stepIndependentMeasure.test.ts` run
 * with `STEP_MASS_BIN` pointing at it.
 *
 *   npm run step:measure                       (Rust's cargo on the path)
 *   STEP_MEASURE_NUM_RUNS=300 npm run step:measure
 *
 * Nothing of brep-bench is committed: the checkout and the binary live in
 * `~/.cache/kernel-step-measure/<commit>`.
 * @internal
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The brep-bench commit whose `harness/mass` measures our files. Bump deliberately. */
export const BREP_BENCH_COMMIT = '134de7fd2ddb27755893ce7c605e3f62a015ce88';
const REPO = 'https://github.com/bmander/brep-bench.git';

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const root = process.env.STEP_MEASURE_CACHE ?? join(homedir(), '.cache', 'kernel-step-measure');
    const dir = join(root, BREP_BENCH_COMMIT);
    const manifest = join(dir, 'harness', 'mass', 'Cargo.toml');
    const bin = join(dir, 'harness', 'mass', 'target', 'release', 'mass');

    const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });

    if (!existsSync(manifest)) {
        mkdirSync(dir, { recursive: true });
        run('git', ['init', '-q'], { cwd: dir });
        run('git', ['remote', 'add', 'origin', REPO], { cwd: dir });
        run('git', ['fetch', '-q', '--depth', '1', 'origin', BREP_BENCH_COMMIT], { cwd: dir });
        run('git', ['checkout', '-q', 'FETCH_HEAD'], { cwd: dir });
    }
    if (!existsSync(bin)) run('cargo', ['build', '--release', '--quiet', '--manifest-path', manifest]);

    const test = spawnSync('npx', ['vitest', 'run', 'tests/core/tests/fuzz/step-round-trip/stepIndependentMeasure.test.ts'], {
        stdio: 'inherit',
        env: { ...process.env, STEP_MASS_BIN: bin },
    });
    process.exit(test.status ?? 1);
}
