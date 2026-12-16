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
 * `npm run test:durations` with the CI logs of one run's four test shards
 * (scripts/test-durations/write.mjs).
 */
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

const DURATIONS_FILE = resolve(__dirname, 'test-durations.json');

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

    private seconds(spec: TestSpecification): number {
        if (!this.durations) {
            const read = readDurations();
            this.durations = new Map(Object.entries(read.files));
            this.perFile = read.perFileSeconds ?? 1;
            const all = [...this.durations.values()].sort((a, b) => a - b);
            this.fallback = all.length > 0 ? all[Math.floor(all.length / 2)] : 0;
        }
        const key = relative(this.ctx.config.root, spec.moduleId).split('\\').join('/');
        return (this.durations.get(key) ?? this.fallback) + this.perFile;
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

    override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
        return this.longestFirst(files);
    }
}
