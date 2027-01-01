/**
 * No test skips silently. A test that
 * runs only under a condition (`describe.skipIf`, `it.runIf`, …) is listed
 * in `skips.json` with where it does run, and a workflow named there must
 * exist and set the condition's variable; an unconditional `.skip`, `.only`
 * or `.todo` is refused outright. The bSI alignment suites show why: they
 * skipped on every run for want of their files, and when switched on all 72
 * horizontal cases failed, on a fixture format the kernel had moved past.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../..');

function testFiles(dir: string, out: string[] = []): string[] {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) testFiles(p, out);
        else if (e.name.endsWith('.test.ts')) out.push(p);
    }
    return out;
}

/** The condition's text, to its closing parenthesis. */
function condition(text: string, open: number): string {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        if (text[i] === '(') depth++;
        else if (text[i] === ')' && --depth === 0) return text.slice(open + 1, i);
    }
    return text.slice(open + 1);
}

const files = [...testFiles(join(ROOT, 'packages')), ...testFiles(join(ROOT, 'tests'))];
const listed = JSON.parse(readFileSync(join(__dirname, 'skips.json'), 'utf8')) as Record<string, string>;

/** Every conditional skip in the suite, as `file | describe.skipIf(condition)`. */
const found = new Set<string>();
const unconditional: string[] = [];
for (const file of files) {
    // Comments may name a skip without making one.
    const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const rel = relative(ROOT, file).split('\\').join('/');
    for (const m of text.matchAll(/\b(describe|it|test)\.(skipIf|runIf)\(/g)) {
        found.add(`${rel} | ${m[1]}.${m[2]}(${condition(text, m.index! + m[0].length - 1)})`);
    }
    for (const m of text.matchAll(/^\s*(describe|it|test)\.(skip|only|todo)\(/gm)) unconditional.push(`${rel}: ${m[1]}.${m[2]}`);
}

/** The workflow sets `name`, itself, through an npm script, or through a script it runs. */
function setsVariable(text: string, name: string): boolean {
    // A YAML comment may name a variable without setting it.
    let workflow = text.replace(/^\s*#.*$/gm, '');
    if (workflow.includes(name)) return true;
    // Each `${{ matrix.key }}` stands for every value its matrix lists: `key: [a, b]`.
    for (const m of workflow.matchAll(/^\s+([\w-]+):\s*\[([^\]]*)\]\s*$/gm)) {
        const values = m[2].split(',').map((v) => v.trim().replace(/^['"]|['"]$/g, ''));
        const slot = new RegExp(`\\$\\{\\{\\s*matrix\\.${m[1]}\\s*\\}\\}`, 'g');
        workflow += '\n' + values.map((v) => workflow.replace(slot, v)).join('\n');
    }
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    for (const m of workflow.matchAll(/npm run (?:-s )?([\w:-]+)/g)) {
        const script = pkg.scripts[m[1]] ?? '';
        if (script.includes(name)) return true;
        for (const f of script.matchAll(/(scripts\/[\w./-]+\.m?[jt]s)/g)) if (existsSync(join(ROOT, f[1])) && readFileSync(join(ROOT, f[1]), 'utf8').includes(name)) return true;
    }
    return false;
}

describe('the skip census', () => {
    it('has no test skipped, focused or left to do without a condition', () => {
        expect(unconditional).toEqual([]);
    });

    it('lists every conditional test with where it runs', () => {
        expect([...found].filter((k) => !listed[k]), 'list each in tests/core/skips.json').toEqual([]);
    });

    it('lists only conditions the tests still have', () => {
        expect(Object.keys(listed).filter((k) => k !== '//' && !found.has(k))).toEqual([]);
    });

    it('names a workflow that exists and sets the variable, or says why not', () => {
        const wrong: string[] = [];
        for (const [key, where] of Object.entries(listed)) {
            if (key === '//') continue;
            const runs = /^runs in (\S+\.yml): ([A-Z_0-9]+)?/.exec(where);
            if (runs) {
                const wf = join(ROOT, runs[1]);
                if (!existsSync(wf)) wrong.push(`${key}: ${runs[1]} does not exist`);
                else if (runs[2] && !setsVariable(readFileSync(wf, 'utf8'), runs[2])) {
                    wrong.push(`${key}: ${runs[1]} does not set ${runs[2]}`);
                }
            } else if (!/^(either|local): ./.test(where)) {
                wrong.push(`${key}: start with 'runs in <workflow>.yml: ', 'either: ' or 'local: '`);
            }
        }
        expect(wrong).toEqual([]);
    });
});
