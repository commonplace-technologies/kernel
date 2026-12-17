// The library build of a package released beside the kernel (STEP, IFC,
// FOLD, STL, DXF, civil): each `config/vite.kernel-<name>.config.ts` is one
// call of `besideConfig`, and `npm run build:kernel`
// (scripts/build-kernel-package.mjs) runs them in the order of
// `PACKAGES_BESIDE` (eslint-rules/kernel-package.mjs), after the kernel's.
//
// A kernel package member is never bundled: an import of one becomes an
// import of the kernel package's `./step-support` entry (plan 132 W5), so a
// consumer runs one kernel (a mesh a reader package reads is the kernel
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

  /** Sends an import of a kernel member to the kernel package's `./step-support` entry (plan 132 W5). */
  const kernelIsExternal: Plugin = {
    name: 'kernel-is-external',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || !source.startsWith('.')) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const file = path.relative(ROOT, resolved.id.replace(/\?.*$/, '')).split(path.sep).join('/');
      if (isMember(file) && !isPackageMember(key, file)) {
        return { id: `${KERNEL}/step-support`, external: true };
      }
      return null;
    },
  };

  return defineConfig({
    root: ROOT,
    publicDir: false,
    plugins: [kernelIsExternal],
    build: {
      outDir: `dist-kernel-${name}`,
      emptyOutDir: true,
      target: 'es2022',
      minify: false,
      // No source maps: they would ship the sources a second time.
      sourcemap: false,
      lib: {
        entry: { index: path.resolve(ROOT, `src/kernel-${name}/index.ts`) },
        formats: ['es'],
      },
      rollupOptions: {
        external,
        output: { chunkFileNames: 'chunks/[name]-[hash].js' },
      },
    },
  });
}
