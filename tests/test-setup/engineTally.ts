/**
 * Plan 080 P0: counts the engine tallies (`core/arrangement/EngineTally.ts`)
 * of one test file and writes them to `$ENGINE_TALLY_OUT`, one JSON file
 * per test file. Loaded only when that variable is set
 * (`scripts/arrangement/engine-tally.mjs` sets it).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect } from 'vitest';
import { setEngineTally } from '../../packages/kernel/src/core/arrangement/EngineTally';

const counts: Record<string, number> = {};
let file = '';

beforeAll(() => {
    file = expect.getState().testPath ?? 'unknown';
    setEngineTally((event) => { counts[event] = (counts[event] ?? 0) + 1; });
});

afterAll(() => {
    setEngineTally(null);
    const dir = process.env.ENGINE_TALLY_OUT;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const name = file.replace(/[^A-Za-z0-9.]+/g, '_').slice(-120);
    writeFileSync(join(dir, `${name}.json`), JSON.stringify({ file, counts }));
});
