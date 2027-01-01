#!/usr/bin/env node
// `npm run bench:budgets [-- --check]`: bundle scripts/perf/budgets.ts with esbuild and run it in plain node
// (not vitest, whose setup turns on checks a shipped build does not run). The bundle is written under
// node_modules/.cache so that rhino3dm, left out of it, loads from node_modules as it does for a host.
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dir = join(ROOT, 'node_modules/.cache/kernel-budgets');
mkdirSync(dir, { recursive: true });
const out = join(dir, 'budgets.mjs');
await build({
    entryPoints: [join(ROOT, 'scripts/perf/budgets.ts')], bundle: true, platform: 'node', format: 'esm', logLevel: 'error', outfile: out,
    external: ['rhino3dm', 'ws'],
    banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
});
const run = spawnSync(process.execPath, [out, ...process.argv.slice(2)], { cwd: ROOT, stdio: 'inherit' });
process.exit(run.status ?? 1);
