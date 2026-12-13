// The FOLD package's library build: `npm run build:kernel`
// (scripts/build-kernel-package.mjs) runs it after the IFC package's.
//
// A kernel package member is never bundled: an import of one becomes an
// import of the kernel package's `./step-support` entry, so a consumer runs
// one kernel (a sheet the FOLD package reads is the kernel package's
// `HalfEdgeMesh`). The STEP package members it uses (the import builder and its
// checks) are bundled into it. The npm packages the FOLD package
// lists (eslint-rules/kernel-package.json `foldPackage.packages`) stay external.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { isFoldMember, isMember, isStepMember } from '../eslint-rules/kernel-package.mjs';

/** The repo root: this file sits in config/. */
const ROOT = path.resolve(__dirname, '..');

const manifest = JSON.parse(readFileSync(path.resolve(ROOT, 'eslint-rules/kernel-package.json'), 'utf8')) as { foldPackage: { packages: string[] } };
const KERNEL = '@commonplace-technologies/kernel';
const external = (id: string) => id.startsWith(`${KERNEL}/`) || manifest.foldPackage.packages.some((p) => id === p || id.startsWith(`${p}/`));

/** Sends an import of a kernel member to the kernel package's `./step-support` entry. */
const kernelIsExternal: Plugin = {
  name: 'kernel-is-external',
  enforce: 'pre',
  async resolveId(source, importer, options) {
    if (!importer || !source.startsWith('.')) return null;
    const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
    if (!resolved) return null;
    const file = path.relative(ROOT, resolved.id.replace(/\?.*$/, '')).split(path.sep).join('/');
    if (isMember(file) && !isStepMember(file) && !isFoldMember(file)) {
      return { id: `${KERNEL}/step-support`, external: true };
    }
    return null;
  },
};

export default defineConfig({
  root: ROOT,
  publicDir: false,
  plugins: [kernelIsExternal],
  build: {
    outDir: 'dist-kernel-fold',
    emptyOutDir: true,
    target: 'es2022',
    minify: false,
    // No source maps: they would ship the sources a second time.
    sourcemap: false,
    lib: {
      entry: { index: path.resolve(ROOT, 'src/kernel-fold/index.ts') },
      formats: ['es'],
    },
    rollupOptions: {
      external,
      output: { chunkFileNames: 'chunks/[name]-[hash].js' },
    },
  },
});
