// The source files some file of the repo imports bare (`import './x'`), for
// what they register (plan 132 W5). The kernel package's build keeps these
// modules' evaluation for its own sake and no other (config/vite.kernel.config.ts
// `treeshake.moduleSideEffects`), and its manifest lists them as its
// `sideEffects`: every other module is kept only for a binding a kept module
// uses, by our build and by a consumer's bundler alike.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const SOURCE = /\.tsx?$/;
const NOT_SOURCE = /\.d\.ts$|\.test\.tsx?$|\.testutil\.ts$/;
const BARE = /^import\s*(['"])(\.{1,2}\/[^'"]+)\1/gm;

/**
 * Absolute paths of the source files under `root/packages` and `root/tests` imported bare.
 * @param {string} root the repo root
 * @returns {Set<string>}
 */
export function effectModules(root) {
    const files = [];
    const walk = (dir) => {
        for (const n of readdirSync(dir)) {
            const abs = join(dir, n);
            if (statSync(abs).isDirectory()) walk(abs);
            else if (SOURCE.test(n) && !NOT_SOURCE.test(n)) files.push(abs);
        }
    };
    for (const d of ['packages', 'tests']) walk(join(root, d));
    const out = new Set();
    for (const file of files) {
        for (const m of readFileSync(file, 'utf8').matchAll(BARE)) {
            const base = resolve(dirname(file), m[2]);
            const hit = [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), base].find((c) => existsSync(c) && statSync(c).isFile());
            if (hit) out.add(hit);
        }
    }
    return out;
}
