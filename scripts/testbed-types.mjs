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
import { dirname, join, normalize, posix, relative } from 'node:path';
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
if (!force && existsSync(OUT) && statSync(OUT).mtimeMs > Math.max(newest(join(ROOT, 'packages')), newest(join(ROOT, 'tests')))) process.exit(0);

rmSync(TMP, { recursive: true, force: true });
const tsc = join(ROOT, 'node_modules/typescript/bin/tsc');
for (const config of ['config/tsconfig.kernel.build.json', 'config/tsconfig.kernel-step.build.json', 'config/tsconfig.kernel-ifc.build.json', 'config/tsconfig.kernel-fold.build.json', 'config/tsconfig.kernel-stl.build.json', 'config/tsconfig.kernel-dxf.build.json', 'config/tsconfig.kernel-3dm.build.json', 'config/tsconfig.kernel-3mf.build.json', 'config/tsconfig.kernel-gltf.build.json', 'config/tsconfig.kernel-obj.build.json', 'config/tsconfig.kernel-civil.build.json', 'config/tsconfig.kernel-cityjson.build.json']) {
    // One root for every package, so the declarations' relative imports agree; the keys below drop the package folders.
    execFileSync(process.execPath, [tsc, '-p', config, '--outDir', TMP, '--rootDir', ROOT], { cwd: ROOT, stdio: 'inherit' });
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
/** A declaration's key in the testbed: the kernel's from its `src/`, each other package's under `kernel-<name>/`. */
const keyOf = (path) => relative(TMP, path).split('\\').join('/')
    .replace(/^packages\/kernel\/src\//, '')
    .replace(/^packages\/(kernel-[a-z]+)\/src\//, '$1/');
/** `to`'s key as a relative specifier from `fromKey`'s folder, without `.d.ts`. */
const specFrom = (fromKey, toKey) => {
    const r = posix.relative(posix.dirname(fromKey), toKey.replace(/\.d\.ts$/, ''));
    return r.startsWith('.') ? r : `./${r}`;
};
const files = {};
const todo = ['kernel', 'kernel-step', 'kernel-ifc', 'kernel-fold', 'kernel-stl', 'kernel-dxf', 'kernel-3dm', 'kernel-3mf', 'kernel-gltf', 'kernel-obj', 'kernel-civil', 'kernel-cityjson']
    .map((p) => join(TMP, p === 'kernel' ? 'packages/kernel/src/kernel/index.d.ts' : `packages/${p}/src/index.d.ts`));
while (todo.length > 0) {
    const path = todo.pop();
    const key = keyOf(path);
    if (key in files) continue;
    // The packages beside the kernel import its `./step-support` entry by name (plan 132 W6):
    // point those imports at the entry's declarations, as the package build does.
    const raw = readFileSync(path, 'utf8');
    if (raw.includes('@commonplace-technologies/kernel/step-support')) todo.push(join(TMP, 'packages/kernel/src/kernel/step-support.d.ts'));
    const text = raw
        .replace(/(['"])@commonplace-technologies\/kernel\/step-support\1/g, `$1${specFrom(key, 'kernel/step-support.d.ts')}$1`)
        .replace(IMPORT, (whole, spec) => {
            if (!spec.startsWith('.') || spec.startsWith(specFrom(key, 'kernel/step-support.d.ts'))) return whole;
            const next = resolve(path, spec);
            if (!next) return whole;
            todo.push(next);
            const target = keyOf(next);
            // keep a specifier that names the same file from the key's folder (`./linear` for `linear/index`)
            const same = [`${spec}.d.ts`, `${spec}/index.d.ts`].some((c) => posix.normalize(posix.join(posix.dirname(key), c)) === target);
            return same ? whole : whole.replace(spec, specFrom(key, target));
        });
    files[key] = text;
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ files }));
const bytes = Object.values(files).reduce((n, t) => n + t.length, 0);
console.log(`testbed-types: ${Object.keys(files).length} declaration files, ${(bytes / 1e6).toFixed(1)} MB -> ${relative(ROOT, OUT)}`);
