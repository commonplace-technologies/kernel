// The civil package's library build: `npm run build:kernel`
// (scripts/build-kernel-package.mjs) runs it after the DXF package's.
//
// A kernel package member is never bundled: an import of one becomes an
// import of the kernel package's `./step-support` entry, so a consumer runs
// one kernel. The civil code is kernel members (src/core/civil), so the
// bundle holds only the entry. The npm packages the civil package lists
// (eslint-rules/kernel-package.json `civilPackage.packages`, none) stay
// external.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { isCivilMember, isMember } from '../eslint-rules/kernel-package.mjs';

/** The repo root: this file sits in config/. */
const ROOT = path.resolve(__dirname, '..');

const manifest = JSON.parse(readFileSync(path.resolve(ROOT, 'eslint-rules/kernel-package.json'), 'utf8')) as { civilPackage: { packages: string[] } };
const KERNEL = '@commonplace-technologies/kernel';
const external = (id: string) => id.startsWith(`${KERNEL}/`) || manifest.civilPackage.packages.some((p) => id === p || id.startsWith(`${p}/`));

/** Sends an import of a kernel member to the kernel package's `./step-support` entry. */
const kernelIsExternal: Plugin = {
  name: 'kernel-is-external',
  enforce: 'pre',
  async resolveId(source, importer, options) {
    if (!importer || !source.startsWith('.')) return null;
    const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
    if (!resolved) return null;
    const file = path.relative(ROOT, resolved.id.replace(/\?.*$/, '')).split(path.sep).join('/');
    if (isMember(file) && !isCivilMember(file)) {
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
    outDir: 'dist-kernel-civil',
    emptyOutDir: true,
    target: 'es2022',
    minify: false,
    // No source maps: they would ship the sources a second time.
    sourcemap: false,
    lib: {
      entry: { index: path.resolve(ROOT, 'src/kernel-civil/index.ts') },
      formats: ['es'],
    },
    rollupOptions: {
      external,
      output: { chunkFileNames: 'chunks/[name]-[hash].js' },
    },
  },
});
