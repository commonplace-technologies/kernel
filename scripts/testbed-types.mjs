// The kernel's declarations for the testbed's editor (examples/kernel/testbed):
// the two packages' .d.ts files as one JSON map, so Monaco can check a script
// against the API and show its JSDoc as you type. Only the files the two
// entries reach are kept (about 2 MB).
//
//   node scripts/testbed-types.mjs           # when a source is newer than the output
//   node scripts/testbed-types.mjs --force
//
// The testbed's Vite config runs it on start and on build.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'examples/kernel/testbed/generated/kernel-types.json');
const TMP = join(ROOT, 'node_modules/.tmp/testbed-types');

function newest(dir) {
    let latest = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) latest = Math.max(latest, newest(path));
        else if (entry.name.endsWith('.ts')) latest = Math.max(latest, statSync(path).mtimeMs);
    }
    return latest;
}

const force = process.argv.includes('--force');
if (!force && existsSync(OUT) && statSync(OUT).mtimeMs > newest(join(ROOT, 'src'))) process.exit(0);

rmSync(TMP, { recursive: true, force: true });
const tsc = join(ROOT, 'node_modules/typescript/bin/tsc');
for (const config of ['config/tsconfig.kernel.build.json', 'config/tsconfig.kernel-step.build.json', 'config/tsconfig.kernel-ifc.build.json', 'config/tsconfig.kernel-fold.build.json', 'config/tsconfig.kernel-stl.build.json', 'config/tsconfig.kernel-dxf.build.json', 'config/tsconfig.kernel-civil.build.json']) {
    execFileSync(process.execPath, [tsc, '-p', config, '--outDir', TMP], { cwd: ROOT, stdio: 'inherit' });
}

// Follow relative imports from the two entries; keep what they reach.
const IMPORT = /(?:from\s+|import\s*\(\s*|import\s+)['"](\.[^'"]+)['"]/g;
const resolve = (from, spec) => {
    for (const candidate of [`${spec.replace(/\.js$/, '')}.d.ts`, join(spec, 'index.d.ts')]) {
        const path = normalize(join(dirname(from), candidate));
        if (existsSync(path)) return path;
    }
    return null;
};
const files = {};
const todo = [join(TMP, 'kernel/index.d.ts'), join(TMP, 'kernel-step/index.d.ts'), join(TMP, 'kernel-ifc/index.d.ts'), join(TMP, 'kernel-fold/index.d.ts'), join(TMP, 'kernel-stl/index.d.ts'), join(TMP, 'kernel-dxf/index.d.ts'), join(TMP, 'kernel-civil/index.d.ts')];
while (todo.length > 0) {
    const path = todo.pop();
    const key = relative(TMP, path).split('\\').join('/');
    if (key in files) continue;
    // The packages beside the kernel import its `./step-support` entry by name (plan 132 W6):
    // point those imports at the entry's declarations, as the package build does.
    let entry = relative(dirname(path), join(TMP, 'kernel/step-support')).split('\\').join('/');
    if (!entry.startsWith('.')) entry = `./${entry}`;
    const text = readFileSync(path, 'utf8').replace(/(['"])@commonplace-technologies\/kernel\/step-support\1/g, `$1${entry}$1`);
    files[key] = text;
    for (const match of text.matchAll(IMPORT)) {
        const next = resolve(path, match[1]);
        if (next) todo.push(next);
    }
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ files }));
const bytes = Object.values(files).reduce((n, t) => n + t.length, 0);
console.log(`testbed-types: ${Object.keys(files).length} declaration files, ${(bytes / 1e6).toFixed(1)} MB -> ${relative(ROOT, OUT)}`);
