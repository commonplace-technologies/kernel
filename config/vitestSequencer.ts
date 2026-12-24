/**
 * The test run's sequencer (`vitest.config.ts`): splits the test files into
 * CI shards by their recorded run times instead of by a hash of their paths,
 * and starts the longest files first inside each shard.
 *
 * Vitest's own split gives each shard the same NUMBER of files, so one
 * shard can draw several of the slowest files and set the wait for the
 * whole check. Here each file, longest first, goes to the shard with the
 * least recorded time so far (the longest-processing-time-first rule of
 * list scheduling), so the shards finish close together. Every test file
 * still runs in exactly one shard; only which shard changes.
 *
 * The times are `config/test-durations.json`, seconds per file from a full
 * run, plus the time every file takes to load. A file missing from it (a
 * new test) counts as the median file. When
 * the shards drift apart, refresh the file:
 * `npm run test:durations` with the CI logs of a few runs' test shards
 * (scripts/test-durations/write.mjs). The first shard warns when many
 * files have no time ({@link STALE_FILES}), since the split is then a
 * guess for a large part of the run: in December 2026, 334 files without
 * a time took a fifth of the run's worker time and set the slowest shard
 * minutes apart from the fastest.
 */
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

const DURATIONS_FILE = resolve(__dirname, 'test-durations.json');

/**
 * How many test files may lack a recorded time before the first shard
 * warns: about one file in twenty of the full suite. A pull request's
 * run of the files its change can affect stays under it.
 */
const STALE_FILES = 90;

interface Durations {
    /** Seconds each file's tests took. */
    readonly files: Record<string, number>;
    /** Seconds every file adds to load itself and its setup. */
    readonly perFileSeconds?: number;
}

function readDurations(): Durations {
    try {
        return JSON.parse(readFileSync(DURATIONS_FILE, 'utf8')) as Durations;
    } catch {
        return { files: {} };
    }
}

export class DurationSequencer extends BaseSequencer {
    private durations: Map<string, number> | null = null;
    private fallback = 0;
    private perFile = 1;

    private recorded(): Map<string, number> {
        if (!this.durations) {
            const read = readDurations();
            this.durations = new Map(Object.entries(read.files));
            this.perFile = read.perFileSeconds ?? 1;
            const all = [...this.durations.values()].sort((a, b) => a - b);
            this.fallback = all.length > 0 ? all[Math.floor(all.length / 2)] : 0;
        }
        return this.durations;
    }

    /** The file's path from the root, with forward slashes: its key in the durations file. */
    private key(spec: TestSpecification): string {
        return relative(this.ctx.config.root, spec.moduleId).split('\\').join('/');
    }

    private seconds(spec: TestSpecification): number {
        return (this.recorded().get(this.key(spec)) ?? this.fallback) + this.perFile;
    }

    /** Longest first, ties by path, so every shard computes the same split. */
    private longestFirst(files: TestSpecification[]): TestSpecification[] {
        return files
            .map((spec) => ({ spec, seconds: this.seconds(spec), key: relative(this.ctx.config.root, spec.moduleId) }))
            .sort((a, b) => b.seconds - a.seconds || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
            .map(({ spec }) => spec);
    }

    override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
        const { index, count } = this.ctx.config.shard!;
        if (index === 1) this.warnIfStale(files);
        const load = new Array<number>(count).fill(0);
        const mine: TestSpecification[] = [];
        for (const spec of this.longestFirst(files)) {
            let least = 0;
            for (let i = 1; i < count; i++) if (load[i] < load[least]) least = i;
            load[least] += this.seconds(spec);
            if (least === index - 1) mine.push(spec);
        }
        return mine;
    }

    /** Warns, as a GitHub Actions annotation on CI, when many files have no recorded time. */
    private warnIfStale(files: TestSpecification[]): void {
        const recorded = this.recorded();
        const untimed = files.filter((spec) => !recorded.has(this.key(spec))).length;
        if (untimed <= STALE_FILES) return;
        const message = `${untimed} of ${files.length} test files have no time in config/test-durations.json, so the shards are split by a guess for them. Refresh it with npm run test:durations (scripts/test-durations/write.mjs).`;
        console.warn(process.env.GITHUB_ACTIONS ? `::warning file=config/test-durations.json::${message}` : message);
    }

    override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
        return this.longestFirst(files);
    }
}
