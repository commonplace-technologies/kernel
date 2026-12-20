// The library build of a package released beside the kernel (STEP, IFC,
// FOLD, STL, DXF, civil): each `config/vite.kernel-<name>.config.ts` is one
// call of `besideConfig`, and `npm run build:kernel`
// (scripts/build-kernel-package.mjs) runs them in the order of
// `PACKAGES_BESIDE` (eslint-rules/kernel-package.mjs), after the kernel's.
//
// A kernel package member is never bundled: the package imports the kernel
// by name, from its `./step-support` entry (plan 132 W5, W6), which stays
// external, so a consumer runs one kernel (a mesh a reader package reads is the kernel
// package's `HalfEdgeMesh`), and the import code the readers share (the
// Part 21 parser, the STEP B-rep reader, the import builder and its checks)
// ships once, as kernel members. The npm packages a package lists
// (eslint-rules/kernel-package.json `<name>Package.packages`) stay external.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin, type UserConfig } from 'vite';
import { besidePackage, isMember, isPackageMember } from '../eslint-rules/kernel-package.mjs';

/** The repo root: this file sits in config/. */
const ROOT = path.resolve(__dirname, '..');
const KERNEL = '@commonplace-technologies/kernel';

/**
 * The library build of the package `@commonplace-technologies/kernel-<name>`.
 * @param name its name in `PACKAGES_BESIDE`: `step`, `ifc`, `fold`, `stl`, `dxf` or `civil`
 */
export function besideConfig(name: string): UserConfig {
  const { key } = besidePackage(name);
  const manifest = JSON.parse(readFileSync(path.resolve(ROOT, 'eslint-rules/kernel-package.json'), 'utf8')) as Record<string, { packages: string[] }>;
  const external = (id: string) => id.startsWith(`${KERNEL}/`) || manifest[key].packages.some((p) => id === p || id.startsWith(`${p}/`));

  /**
   * Fails the build on an import of a kernel file by its path: the packages
   * beside the kernel import it by name (plan 132 W6), and the guard
   * (tests/core/kernelPackage.guard.test.ts) holds them to it.
   */
  const kernelByName: Plugin = {
    name: 'kernel-by-name',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || !source.startsWith('.')) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const file = path.relative(ROOT, resolved.id.replace(/\?.*$/, '')).split(path.sep).join('/');
      if (isMember(file) && !isPackageMember(key, file)) {
        this.error(`${path.relative(ROOT, importer)} imports the kernel file ${file} by its path; import it from ${KERNEL}/step-support`);
      }
      return null;
    },
  };

  return defineConfig({
    root: ROOT,
    publicDir: false,
    plugins: [kernelByName],
    build: {
      outDir: `dist-kernel-${name}`,
      emptyOutDir: true,
      target: 'es2022',
      minify: false,
      // No source maps: they would ship the sources a second time.
      sourcemap: false,
      lib: {
        entry: { index: path.resolve(ROOT, `packages/kernel-${name}/src/index.ts`) },
        formats: ['es'],
      },
      rollupOptions: {
        external,
        output: { chunkFileNames: 'chunks/[name]-[hash].js' },
      },
    },
  });
}
