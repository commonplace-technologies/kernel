/**
 * Every value a kernel package exports (`scripts/kernel/api-surface.json`,
 * held by `npm run check:api`) is called by a test that imports it the
 * way a user does: from the package's entry, not from the file that
 * declares it. A name no such test reaches yet is listed in
 * `backdoor.json`, and that list only shrinks.
 *
 * `API_CENSUS_WRITE=1` takes off the list what the tests reach now
 * (review the diff: it must only lose names). A value no test reaches still fails.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../../..');
const SURFACE = JSON.parse(readFileSync(join(ROOT, 'scripts/kernel/api-surface.json'), 'utf8')).surface as Record<string, string>;
const BACKDOOR = JSON.parse(readFileSync(join(__dirname, 'backdoor.json'), 'utf8')) as Record<string, string[] | string>;

/** How a test imports each entry: the package name, or the entry file itself. */
const SPECIFIERS: Record<string, RegExp> = {
    'packages/kernel/src/api/kernel.ts': /^@commonplace-technologies\/kernel(?:\/core)?$|packages\/kernel\/src\/kernel(?:\/index|\/core)?$/,
    'packages/kernel/src/kernel/experimental.ts': /^@commonplace-technologies\/kernel(?:\/core)?$|packages\/kernel\/src\/kernel(?:\/index|\/core)?$/,
    'packages/kernel/src/kernel/fabrication.ts': /^@commonplace-technologies\/kernel\/fabrication$|packages\/kernel\/src\/kernel\/fabrication$/,
    'packages/kernel/src/kernel/loaders.ts': /^@commonplace-technologies\/kernel\/core$|packages\/kernel\/src\/kernel\/core$/,
    'packages/kernel/src/kernel/math.ts': /^@commonplace-technologies\/kernel\/math$|packages\/kernel\/src\/kernel\/math$/,
    'packages/kernel/src/kernel/three.ts': /^@commonplace-technologies\/kernel\/three$|packages\/kernel\/src\/kernel\/three$/,
};
const packageSpecifier = (entry: string): RegExp => {
    const pkg = /^packages\/(kernel-[a-z0-9]+)\/src\/index\.ts$/.exec(entry)?.[1];
    if (!pkg) throw new Error(`census.test.ts: say how a test imports ${entry}`);
    return new RegExp(`^@commonplace-technologies/${pkg}$|packages/${pkg}/src(?:/index)?$|^\\./index$`);
};
const specifier = (entry: string) => SPECIFIERS[entry] ?? packageSpecifier(entry);

function testFiles(dir: string, out: string[] = []): string[] {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) testFiles(p, out);
        else if (/\.test\.tsx?$/.test(e.name)) out.push(p);
    }
    return out;
}

/** Each test file's imports: the names it takes from each specifier. */
const IMPORTS = [...testFiles(join(ROOT, 'packages')), ...testFiles(join(ROOT, 'tests'))].map((file) => {
    const text = readFileSync(file, 'utf8');
    const from: { spec: string; names: Set<string>; all: boolean }[] = [];
    for (const m of text.matchAll(/import\s+(type\s+)?(\*\s+as\s+\w+|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]/g)) {
        if (m[1]) continue;
        const names = new Set(m[2].startsWith('*') ? [] : m[2].slice(1, -1).split(',').map((s) => s.replace(/^\s*type\s+/, '').split(/\s+as\s+/)[0].trim()).filter(Boolean));
        from.push({ spec: m[3], names, all: m[2].startsWith('*') });
    }
    for (const m of text.matchAll(/await import\(\s*['"]([^'"]+)['"]\s*\)/g)) from.push({ spec: m[1], names: new Set(), all: true });
    return { file: relative(ROOT, file), text, from };
});

/** The values each entry exports at run time (types leave nothing behind). */
async function values(entry: string): Promise<Set<string>> {
    const mod = await import(/* @vite-ignore */ join(ROOT, entry)) as Record<string, unknown>;
    return new Set(Object.keys(mod));
}

/** The file's text without its import statements, where an imported name must be used. */
const body = (text: string) => text.replace(/^import\s[\s\S]*?from\s*['"][^'"]+['"];?/gm, '');

const reached = (entry: string, name: string): boolean => {
    const spec = specifier(entry);
    const used = new RegExp(`\\b${name}\\b`);
    return IMPORTS.some(({ text, from }) => from.some((f) => spec.test(f.spec) && ((f.names.has(name) && used.test(body(text))) || (f.all && new RegExp(`\\.${name}\\b`).test(text)))));
};

describe('every public value is called through its entry by a test', () => {
    it('names each value a test reaches through the entry, or lists it in backdoor.json', async () => {
        const unlisted: string[] = [];
        const stale: string[] = [];
        const byEntry = new Map<string, string[]>();
        for (const key of Object.keys(SURFACE)) {
            const [entry, name] = key.split(' ');
            byEntry.set(entry, [...(byEntry.get(entry) ?? []), name]);
        }
        for (const [entry, names] of byEntry) {
            const runtime = await values(entry);
            const listed = new Set((BACKDOOR[entry] as string[] | undefined) ?? []);
            for (const name of names) {
                if (!runtime.has(name)) continue;
                const ok = reached(entry, name);
                if (!ok && !listed.has(name)) unlisted.push(`${entry} ${name}`);
                if (ok && listed.has(name)) stale.push(`${entry} ${name}: a test reaches it through the entry now, so take it off backdoor.json`);
            }
            for (const name of listed) if (!names.includes(name)) stale.push(`${entry} ${name}: no longer public, so take it off backdoor.json`);
        }
        if (process.env.API_CENSUS_WRITE) {
            const out: Record<string, string[] | string> = { '//': BACKDOOR['//'] };
            for (const key of [...Object.entries(BACKDOOR).filter(([e]) => e !== '//').flatMap(([e, ns]) => (ns as string[]).map((n) => `${e} ${n}`))]
                .filter((k) => !stale.some((s) => s.startsWith(`${k}:`))).sort()) {
                const [entry, name] = key.split(' ');
                out[entry] = [...new Set([...((out[entry] as string[] | undefined) ?? []), name])];
            }
            // Writing only takes off what a test now reaches: a new public value still needs its test.
            writeFileSync(join(__dirname, 'backdoor.json'), `${JSON.stringify(out, null, 2)}\n`);
            expect(unlisted).toEqual([]);
            return;
        }
        expect(unlisted, 'public values no test imports from their entry: add a test in tests/core/api/ (or the package\'s own tests) that does').toEqual([]);
        expect(stale).toEqual([]);
    }, 120_000);

    it('lists only entries that exist', () => {
        const entries = new Set(Object.keys(SURFACE).map((k) => k.split(' ')[0]));
        for (const entry of Object.keys(BACKDOOR)) if (entry !== '//') expect(entries.has(entry), entry).toBe(true);
    });
});
