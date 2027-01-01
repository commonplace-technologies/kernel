/**
 * The stable names page (docs/kernel/STABILITY.md) names every stable
 * name, and only those: the names the public entry exports, as
 * scripts/kernel/api-surface.json records them (ADR-306).
 *
 * Fails when a name is promoted to `@public` without a line on the page,
 * or the page names as stable a name that is not.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLIC_ENTRY = 'packages/kernel/src/api/kernel.ts';

const surface = JSON.parse(readFileSync(join(ROOT, 'scripts/kernel/api-surface.json'), 'utf8')).surface as Record<string, string>;
const page = readFileSync(join(ROOT, 'docs/kernel/STABILITY.md'), 'utf8');

/** The names in backticks in the page's section `## heading`, `draw.line` as written. */
function writtenIn(heading: string): string[] {
    const start = page.indexOf(`## ${heading}`);
    const end = page.indexOf('\n## ', start + 1);
    const section = page.slice(start, end < 0 ? undefined : end);
    return [...section.matchAll(/`([A-Za-z_][A-Za-z0-9_.]*)`/g)].map((m) => m[1]);
}

/** The names in backticks in the page's section `## heading`, `draw.line` read as `draw`. */
function namesIn(heading: string): Set<string> {
    return new Set(writtenIn(heading).map((n) => n.split('.')[0]));
}

/** The members of the `draw` object that are not deprecated. */
function drawMembers(): string[] {
    const api = readFileSync(join(ROOT, 'packages/kernel/src/core/kernelApi.ts'), 'utf8');
    const start = api.indexOf('export const draw = {');
    const body = api.slice(start, api.indexOf('\n};', start));
    const members = [...body.matchAll(/^ {4}(\w+): /gm)].map((m) => m[1]);
    const deprecated = new Set([...body.matchAll(/@deprecated[^\n]*\*\/\n {4}(\w+): /g)].map((m) => m[1]));
    return members.filter((m) => !deprecated.has(m));
}

describe('the stable names page', () => {
    const stable = Object.keys(surface)
        .filter((k) => k.startsWith(`${PUBLIC_ENTRY} `))
        .map((k) => k.slice(PUBLIC_ENTRY.length + 1));

    it('names every name the public entry exports', () => {
        const named = namesIn('The stable names');
        expect(stable.filter((n) => !named.has(n))).toEqual([]);
    });

    it('names each drawing verb that is not deprecated, and no other', () => {
        const written = writtenIn('The stable names').filter((n) => n.startsWith('draw.')).map((n) => n.slice('draw.'.length));
        expect(drawMembers()).toContain('line');
        expect(written.sort()).toEqual(drawMembers().sort());
    });

    it('names as stable only names the public entry exports', () => {
        const all = new Set(stable);
        expect([...namesIn('The stable names')].filter((n) => !all.has(n))).toEqual([]);
    });
});
