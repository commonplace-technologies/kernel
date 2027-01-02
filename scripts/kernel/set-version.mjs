#!/usr/bin/env node
// Sets the version of the repository and of every package it publishes, and
// the exact version each package names the others by (plan 132 W8), then
// updates package-lock.json. All the packages share one version and are
// released together (docs/RELEASING.md).
//
//   npm run version:set -- 0.2.0-pre.1
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACKAGES, ROOT } from './packages.mjs';

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
    console.error('usage: npm run version:set -- <version>');
    process.exit(2);
}
const names = new Set(PACKAGES.map((p) => p.npmName));
const rewrite = (file, edit) => {
    const abs = join(ROOT, file);
    const manifest = JSON.parse(readFileSync(abs, 'utf8'));
    edit(manifest);
    writeFileSync(abs, `${JSON.stringify(manifest, null, 2)}\n`);
};
rewrite('package.json', (m) => { m.version = version; });
for (const pkg of PACKAGES) {
    rewrite(`${pkg.dir}/package.json`, (m) => {
        m.version = version;
        for (const field of ['dependencies', 'peerDependencies']) {
            for (const name of Object.keys(m[field] ?? {})) if (names.has(name)) m[field][name] = version;
        }
    });
}
// The version the kernel exports as `KERNEL_VERSION` (packages/kernel/src/core/kernelVersion.ts).
const VERSION_SOURCE = join(ROOT, 'packages/kernel/src/core/kernelVersion.ts');
const VERSION_LINE = /(export const KERNEL_VERSION: string = ')[^']*(';)/;
const source = readFileSync(VERSION_SOURCE, 'utf8');
if (!VERSION_LINE.test(source)) throw new Error(`set-version: no KERNEL_VERSION line in ${VERSION_SOURCE}`);
writeFileSync(VERSION_SOURCE, source.replace(VERSION_LINE, `$1${version}$2`));
execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: ROOT, stdio: 'inherit' });
console.log(`set-version: ${PACKAGES.length} packages and the repository at ${version}`);
