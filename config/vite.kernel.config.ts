// The kernel package's library build (ADR-132; plan 132 step 4):
// `npm run build:kernel` (scripts/build-kernel-package.mjs) runs it and
// writes the package's manifest and declarations beside the output.
//
// Entries are the package's barrel, its lane-free twin `core`, and `step-support`, the kernel names the
// STEP package imports (plan 132 W5). Every npm package the kernel may
// import (eslint-rules/kernel-package.json `packages`) stays external:
// `three` as a peer dependency, the rest as dependencies. No app plugin is
// loaded: the package must build without the host's bundler set-up.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import { effectModules } from '../scripts/kernel/effect-modules.mjs';

/** The repo root: this file sits in config/. */
const ROOT = path.resolve(__dirname, '..');

const manifest = JSON.parse(readFileSync(path.resolve(ROOT, 'eslint-rules/kernel-package.json'), 'utf8')) as { packages: string[] };
const external = (id: string) => manifest.packages.some((p) => id === p || id.startsWith(`${p}/`));

// Only the modules imported bare are evaluated for their own sake (plan 132
// W5, scripts/kernel/effect-modules.mjs); the output is one file per source
// module, so a consumer importing one function keeps that function's
// imports and the entry's registrations, not the kernel.
const effects = effectModules(ROOT);
export default defineConfig({
  root: ROOT,
  publicDir: false,
  build: {
    outDir: 'dist-kernel',
    emptyOutDir: true,
    target: 'es2022',
    minify: false,
    // No source maps: they would ship the sources a second time.
    sourcemap: false,
    lib: {
      entry: {
        index: path.resolve(ROOT, 'packages/kernel/src/kernel/index.ts'),
        // The same names without the lanes' registration.
        core: path.resolve(ROOT, 'packages/kernel/src/kernel/core.ts'),
        // For the STEP package only (plan 132 W5): the kernel names it imports.
        'step-support': path.resolve(ROOT, 'packages/kernel/src/kernel/step-support.ts'),
        // The vector, matrix and box classes (`./math`).
        math: path.resolve(ROOT, 'packages/kernel/src/kernel/math.ts'),
        // Cutting a face from a material (`./fabrication`).
        fabrication: path.resolve(ROOT, 'packages/kernel/src/kernel/fabrication.ts'),
        // The optional three.js adapter (ADR-132 §4): the one entry that imports `three`.
        three: path.resolve(ROOT, 'packages/kernel/src/kernel/three.ts'),
      },
      formats: ['es'],
    },
    rollupOptions: {
      external,
      treeshake: { moduleSideEffects: (id: string, isExternal: boolean) => !isExternal && effects.has(id) },
      output: { preserveModules: true, preserveModulesRoot: 'packages/kernel/src', entryFileNames: '[name].js' },
    },
  },
  worker: { format: 'es', rollupOptions: { external } },
});
