#!/usr/bin/env node
// `npm run bench:edits [-- --small --locality]`: bundle scripts/perf/edit-bench.ts with esbuild and run it in plain node.
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const out = join(mkdtempSync(join(tmpdir(), 'edit-bench-')), 'edit-bench.mjs');
await build({
    entryPoints: [join(ROOT, 'scripts/perf/edit-bench.ts')], bundle: true, platform: 'node', format: 'esm', logLevel: 'error', outfile: out,
    banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
});
const run = spawnSync(process.execPath, ['--max-old-space-size=8000', out, ...process.argv.slice(2)], { cwd: ROOT, stdio: 'inherit' });
process.exit(run.status ?? 1);
