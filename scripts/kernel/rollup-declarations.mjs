// One declaration file per entry of the kernel package (0.2.0): tsc emits a
// declaration for every source file it reaches (about 950), and a consumer's
// editor and `tsc` read the ones an entry imports. This rolls them up into
// one file per entry with rollup-plugin-dts, and the declarations two or
// more entries share go into shared chunks, so a class reached from two
// entries (`HalfEdgeMesh` from `.` and `./core`, say) is one declaration and
// a mesh from one entry is assignable where another entry asks for one.
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { rollup } from 'rollup';
import { dts } from 'rollup-plugin-dts';

/**
 * Rollup writes a namespace object's members as getters when the namespace
 * sits in an import cycle (`get X () { return X; }`), and rollup-plugin-dts
 * reads only plain properties when it turns the object back into a
 * declaration (a `typeof import('./part')` becomes such a namespace). A
 * declaration has no evaluation order, so the getter and the plain property
 * mean the same here.
 */
const plainNamespaces = {
    name: 'plain-namespaces',
    renderChunk: (code) => code.replace(/get ([\w$]+) \(\) \{ return ([\w$.]+); \}/g, '$1: $2'),
};

/**
 * Replace the declarations under `typesDir` with one file per entry, at
 * `typesDir/kernel/<entry>.d.ts`, and the shared chunks under
 * `typesDir/kernel/shared/`. `entries` are the entry file names (without
 * `.d.ts`) under `typesDir/kernel/`.
 * @returns {Promise<{ entries: number, chunks: number }>}
 */
export async function rollupDeclarations(typesDir, entries) {
    const out = `${typesDir}.rolled`;
    rmSync(out, { recursive: true, force: true });
    const warnings = [];
    const bundle = await rollup({
        input: Object.fromEntries(entries.map((name) => [name, join(typesDir, 'kernel', `${name}.d.ts`)])),
        plugins: [plainNamespaces, dts({ respectExternal: false })],
        external: (id) => !id.startsWith('.') && !id.startsWith('/'),
        onwarn: (w) => {
            // The kernel's own import cycles are known and harmless in declarations; and
            // an entry that names a type another entry exports, without exporting it
            // itself, reads it from the shared chunk.
            if (w.code === 'CIRCULAR_DEPENDENCY' || (w.code === 'PLUGIN_WARNING' && /private shared type exports/.test(w.message))) return;
            warnings.push(`${w.code}: ${w.message}`);
        },
    });
    await bundle.write({ dir: out, format: 'es', freeze: false, entryFileNames: '[name].d.ts', chunkFileNames: 'shared/[name]-[hash].d.ts' });
    await bundle.close();
    if (warnings.length > 0) throw new Error(`rollup-declarations:\n  ${warnings.join('\n  ')}`);
    // `types/kernel/<entry>.d.ts` keeps the paths the manifest names.
    rmSync(typesDir, { recursive: true, force: true });
    mkdirSync(typesDir, { recursive: true });
    renameSync(out, join(typesDir, 'kernel'));
    return { entries: entries.length, chunks: readdirSync(join(typesDir, 'kernel', 'shared')).length };
}
