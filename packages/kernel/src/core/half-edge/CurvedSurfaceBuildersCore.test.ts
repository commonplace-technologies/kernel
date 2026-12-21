/**
 * The curved-surface builders are off first paint (`CurvedSurfaceBuildersCore.ts`):
 * `HalfEdgeMesh`'s facade throws unless they have registered, and they
 * register as `CurvedSurfaceBuilders.ts` evaluates. So every shipped module
 * that calls a facade builder must import that module statically.
 *
 * The vitest setup loads the builders before every test
 * (`test-setup/curvedSurfaceBuilders.ts`), which would hide a caller that
 * forgot the import. This test reads the source instead: a call
 * `X.extrudeFace(` (and the other builders) in a non-test file under `src/`
 * with no import of `CurvedSurfaceBuilders` fails it.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

const SRC = join(__dirname, '..', '..');

const FACADE_CALL = new RegExp(
    '\\.(extrudeFace|loftBetweenEdges|weldSeamRingsToTube|revolveOpenProfileRings|makeDevelopableBezierFace'
    + '|makeDevelopableBezierFaceFromRail|makeTangentDevelopableFace|makeRationalBezierBicubicPatchFace'
    + '|makeNurbsSurfaceBicubicFace|offsetFace)\\(',
);

/**
 * Eager callers, each with the route by which its callers load the builders:
 * a caller of that route is checked as a caller of a builder.
 * `addCuboidShell` extrudes. A host app adds its own eager callers in
 * `test-setup/eagerBuilderCallers.host.json` (`{ "<file under src/>": "<route regex>" }`),
 * a file this repository does not have.
 */
const EAGER = new Map<string, RegExp>([
    ['core/half-edge/HalfEdgeMesh.ts', /$^/],
    ['core/half-edge/CuboidBuilder.ts', /\baddCuboidShell\(/],
]);
const HOST_EAGER = join(SRC, 'test-setup', 'eagerBuilderCallers.host.json');
if (existsSync(HOST_EAGER)) {
    for (const [file, route] of Object.entries(JSON.parse(readFileSync(HOST_EAGER, 'utf8')) as Record<string, string>)) {
        EAGER.set(file, new RegExp(route));
    }
}

function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) sourceFiles(path, out);
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
    }
    return out;
}

const IMPORTS_BUILDERS = /import\s+(?:[^;]*?from\s+)?'[^']*\/CurvedSurfaceBuilders'/;
/** A split class's kernel barrel (`<dir>/kernel.ts`) that re-exports from the builders. */
const BARREL_IMPORT = /import\s+(?!type\b)[^;]*?from\s+'(\.{1,2}\/(?:[^']*\/)?kernel)'/g;
const REEXPORTS_BUILDERS = /export\s+\{[^}]*\}\s+from\s+'[^']*\/CurvedSurfaceBuilders'/;

function importsBuilders(path: string, text: string): boolean {
    if (IMPORTS_BUILDERS.test(text)) return true;
    return [...text.matchAll(BARREL_IMPORT)].some(([, spec]) => {
        const barrel = join(dirname(path), `${spec}.ts`);
        return REEXPORTS_BUILDERS.test(readFileSync(barrel, 'utf8'));
    });
}

describe('CurvedSurfaceBuilders — every caller imports them', () => {
    it('no shipped module calls a facade builder without importing CurvedSurfaceBuilders', () => {
        const missing: string[] = [];
        for (const path of sourceFiles(SRC)) {
            const rel = relative(SRC, path).split(sep).join('/');
            if (rel === 'core/half-edge/CurvedSurfaceBuilders.ts' || rel === 'core/half-edge/CurvedSurfaceBuildersCore.ts') continue;
            const text = readFileSync(path, 'utf8');
            const calls = FACADE_CALL.test(text) || [...EAGER.values()].some((re) => re.test(text));
            if (!calls || EAGER.has(rel)) continue;
            if (!importsBuilders(path, text)) missing.push(rel);
        }
        expect(missing).toEqual([]);
    });
});
