// The kernel testbed (plan 132 step 7d): one static page that runs a
// script against the two packages and draws the result. In this
// repository the package names resolve to their sources, as they do for
// `examples/kernel/paper-sheet.ts` and `step-cut-push.ts`. No app plugin is loaded.
//
//   npm run testbed:kernel        # dev server
//   npm run build:kernel-testbed  # static files in dist-kernel-testbed/
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Connect, type Plugin } from 'vite';

/** The repo root: this file sits in config/. */
const ROOT = path.resolve(__dirname, '..');

/**
 * The run worker's Content Security Policy, sent with the worker's script
 * (a worker takes its policy from its own response, not the page's). It
 * can load the kernel's chunks and start the kernel's own worker, and
 * reach nothing on the network. `'unsafe-eval'`: the worker compiles the
 * script with the `AsyncFunction` constructor. A static host serving the
 * built files must send the same header for `assets/run.worker-*.js`.
 */
export const RUN_WORKER_CSP = "default-src 'none'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'none'";

function runWorkerPolicy(): Plugin {
  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    if (req.url && /run\.worker/.test(req.url)) res.setHeader('Content-Security-Policy', RUN_WORKER_CSP);
    next();
  };
  return {
    name: 'testbed-run-worker-csp',
    configureServer: (server) => { server.middlewares.use(middleware); },
    configurePreviewServer: (server) => { server.middlewares.use(middleware); },
  };
}

/** The editor's import of the kernel's declarations: a module this plugin serves, so tsc needs no generated file. */
const KERNEL_TYPES_ID = 'virtual:testbed-kernel-types';
const KERNEL_TYPES_FILE = path.resolve(ROOT, 'examples/kernel/testbed/generated/kernel-types.json');

/** The kernel's declarations for the editor, rebuilt when a source is newer (scripts/testbed-types.mjs). */
function kernelTypes(): Plugin {
  return {
    name: 'testbed-kernel-types',
    buildStart: () => {
      execFileSync(process.execPath, [path.resolve(ROOT, 'scripts/testbed-types.mjs')], { stdio: 'inherit' });
    },
    resolveId: (id) => (id === KERNEL_TYPES_ID ? `\0${KERNEL_TYPES_ID}` : null),
    load(id) {
      if (id !== `\0${KERNEL_TYPES_ID}`) return null;
      this.addWatchFile(KERNEL_TYPES_FILE);
      return `export default ${readFileSync(KERNEL_TYPES_FILE, 'utf8')};`;
    },
  };
}

export default defineConfig({
  root: path.resolve(ROOT, 'examples/kernel/testbed'),
  base: './',
  publicDir: false,
  plugins: [kernelTypes(), runWorkerPolicy()],
  worker: { format: 'es' },
  resolve: {
    alias: [
      { find: /^@commonplace-technologies\/kernel$/, replacement: path.resolve(ROOT, 'packages/kernel/src/kernel/index.ts') },
      { find: /^@commonplace-technologies\/kernel\/math$/, replacement: path.resolve(ROOT, 'packages/kernel/src/kernel/math.ts') },
      { find: /^@commonplace-technologies\/kernel\/fabrication$/, replacement: path.resolve(ROOT, 'packages/kernel/src/kernel/fabrication.ts') },
      { find: /^@commonplace-technologies\/kernel\/(?:internal|step-support)$/, replacement: path.resolve(ROOT, 'packages/kernel/src/kernel/internal.ts') },
      { find: /^@commonplace-technologies\/kernel-step$/, replacement: path.resolve(ROOT, 'packages/kernel-step/src/index.ts') },
      { find: /^@commonplace-technologies\/kernel-ifc$/, replacement: path.resolve(ROOT, 'packages/kernel-ifc/src/index.ts') },
    ],
  },
  build: {
    outDir: path.resolve(ROOT, 'dist-kernel-testbed'),
    emptyOutDir: true,
    target: 'es2022',
  },
  server: { port: 3310 },
  preview: { port: 3311 },
});
