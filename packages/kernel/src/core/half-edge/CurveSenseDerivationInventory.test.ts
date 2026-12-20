/**
 * Curve-sense plan C5: the derivation of a whole circle's walk from the
 * faces beside it, pinned to where it may run.
 *
 * Since C2 a whole circle or ellipse stores its walk (`curveForward`) and
 * readers take it; validator rule 41 refuses one that does not. The
 * derivation (`holeAnchoredSense`, the centroid rule, `wallPropagatedSense`
 * in `EdgeTessellation`) is left for three jobs: the load migration
 * (`storeMissingSenses`, a document saved before the bit), a writer whose
 * rule IS the topology it builds (`storeSenseAsRead`: a hole's rim walks
 * against its host, ADR-026 4c-0), and a read of a circle between its
 * creation and the writer's store. A new caller of `storeSenseAsRead`
 * fails this test: store the walk the edit knows (`storeSelfLoopSense`,
 * `storeSenseLike`, `storeWalkLike`), or, if the walk really is the
 * topology's rule, add it here with the reason.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SRC = join(__dirname, '..', '..');

function sources(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) sources(p, out);
        else if (/\.tsx?$/.test(name) && !/\.(test|testutil)\./.test(name)) out.push(p);
    }
    return out;
}

/** Non-comment lines of `text` that call or import `name`. */
function uses(text: string, name: string): number {
    return text.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l) && new RegExp(`\\b${name}\\b`).test(l)).length;
}

/** File → [lines that call `storeSenseAsRead` (import included), why the walk is the topology's]. */
const STORE_AS_READ = new Map<string, [number, string]>([
    ['core/half-edge/SelfLoopSense.ts', [2, 'its definition, and the load migration (`storeMissingSenses`).']],
    ['core/half-edge/BrepShellBuilder.ts', [2, 'a rim a hole anchors walks against its host (the table is not asked).']],
    ['core/bsp/TrimmedRailRefit.ts', [2, 'a re-fit rim that is a hole of its face walks against it; the run it replaces does not say so.']],
    ['core/half-edge/Imprint.ts', [2, 'a band split along a curve that is not one of its rails: the trimmed ring is read as the hole rule reads it.']],
]);

/** The derivation's parts: only `EdgeTessellation` (and the module that holds it) may name them. */
const DERIVATION = ['holeAnchoredSense', 'wallPropagatedSense', 'derivedArcForward', 'registerSenseDerivation'];
const DERIVATION_HOMES = new Set(['core/half-edge/EdgeTessellation.ts', 'core/half-edge/SelfLoopHoleSense.ts', 'core/half-edge/SelfLoopSense.ts']);

describe('curve sense C5: where the face-based derivation may run', () => {
    const files = sources(join(SRC, 'core')).map((p) => [relative(SRC, p).split(sep).join('/'), readFileSync(p, 'utf8')] as const);

    it('only the listed writers store the walk as the derivation reads it', () => {
        const found = new Map<string, number>();
        for (const [file, text] of files) {
            const n = uses(text, 'storeSenseAsRead');
            if (n > 0) found.set(file, n);
        }
        expect(Object.fromEntries(found)).toEqual(Object.fromEntries([...STORE_AS_READ].map(([f, [n]]) => [f, n])));
    });

    it('the derivation is named only where it lives', () => {
        const outside: string[] = [];
        for (const [file, text] of files) {
            if (DERIVATION_HOMES.has(file)) continue;
            for (const name of DERIVATION) if (uses(text, name) > 0) outside.push(`${file}: ${name}`);
        }
        expect(outside).toEqual([]);
    });
});
