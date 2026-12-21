/**
 * After `await loadKernel()`, a bare host has
 * every lazily loaded part of the kernel. "Bare" means a separate Node
 * process running `scripts/kernel-bare-host.ts`: the vitest setup files
 * preload parts of the kernel (`tests/test-setup/`), so a test in this
 * process cannot see what a host without them gets.
 *
 * On main before the fix, `loadKernel()` awaited ten loaders by hand and
 * a bare host still read `null` from the imprint, the offset circle,
 * the unfolding, the curved-wall arc, the rail sweep, the surface
 * analysis, the sweep reconcile and the manifold composer.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { memberFiles, stripComments } from '../../../../eslint-rules/kernel-package.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

interface BareHost {
    before: string[];
    names: string[];
    after: string[];
    readers: Record<string, boolean>;
    composer: boolean;
    kernelComposer: boolean;
}

function runBareHost(): BareHost {
    const out = execFileSync(
        process.execPath,
        [join(repoRoot, 'node_modules/tsx/dist/cli.mjs'), '--tsconfig', 'config/tsconfig.app.json', 'scripts/kernel-bare-host.ts'],
        { cwd: repoRoot, encoding: 'utf-8', env: { ...process.env, VITEST: undefined, NODE_ENV: 'production' } },
    );
    return JSON.parse(out.trim().split('\n').pop() ?? '{}') as BareHost;
}

/** Every part a member declares, by the name it declares it under. */
function declaredParts(): string[] {
    return memberFiles(repoRoot)
        .flatMap((f) => [...stripComments(readFileSync(join(repoRoot, f), 'utf-8')).matchAll(/kernelPart\(\s*'([^']+)'/g)].map((m) => m[1]))
        .sort();
}

describe('loadKernel in a bare host', () => {
    it('leaves no lazily loaded part of the kernel unloaded', () => {
        const host = runBareHost();
        // Something was lazy to begin with, so the test measures something.
        expect(host.before.length).toBeGreaterThan(10);
        expect(host.after).toEqual([]);
        // Every part a member declares was declared in the host by then.
        expect(host.names).toEqual(declaredParts());
        for (const [reader, ok] of Object.entries(host.readers)) expect(ok, reader).toBe(true);
        // No WASM in the package: nothing registered a live composer.
        expect(host.composer).toBe(false);
        // … and a committed push composes with the kernel's own Boolean, loaded with the rest.
        expect(host.kernelComposer).toBe(true);
    }, 120_000);
});
