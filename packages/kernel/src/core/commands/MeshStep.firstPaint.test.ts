/**
 * The step every command runs through (`MeshStep.ts`) is on a host's
 * first paint (the command manager calls it); the carriers' sync is not.
 * It reads the flat-face test, which reaches the ruled-surface and
 * rail-pair math, so it is called through the edit lane, which every
 * command awaits.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resolveImport } from '../../../../../eslint-rules/kernel-package.mjs';

const repoRoot = fileURLToPath(new URL('../../../../..', import.meta.url));

function staticImports(file: string): string[] {
    const source = readFileSync(join(repoRoot, file), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const specs = [...source.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    return specs.map((s) => resolveImport(repoRoot, file, s).file).filter((f): f is string => typeof f === 'string' && f.startsWith('packages/'));
}

function staticClosure(entry: string): Set<string> {
    const seen = new Set<string>();
    const stack = [entry];
    while (stack.length > 0) {
        const file = stack.pop()!;
        if (seen.has(file)) continue;
        seen.add(file);
        stack.push(...staticImports(file));
    }
    return seen;
}

describe('MeshStep stays light', () => {
    it('does not import the carriers\' sync or the ruled-surface math, however indirectly', () => {
        const reached = staticClosure('packages/kernel/src/core/commands/MeshStep.ts');
        expect(reached.has('packages/kernel/src/core/half-edge/HalfEdgeMesh.ts')).toBe(true);
        expect([...reached].filter((f) => /\/(CarrierSync|RuledSurface|RailPairSurface)\.ts$/.test(f))).toEqual([]);
    });
});
