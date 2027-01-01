/**
 * Every refusal code a verb declares (`verbCodes.ts`) is produced by a
 * test, or listed in `unreached.json` with the reason it is not (testing
 * audit 2027-01-01, lane F). A code added to a verb needs its test in the
 * same change, and the list only shrinks: a code listed there that has
 * a test must leave the list.
 *
 * A code has a test when a case in this folder, under `describe('<verb>')`,
 * is titled `'<code>: …'` (and `refuses` checks the verb returns it), or,
 * for the tests written before this folder, when the code is named in
 * quotes in any test file. The second is weaker: a code two verbs share
 * is counted for both when either is tested.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as verbCodes from '../../../packages/kernel/src/core/verbs/verbCodes';

const ROOT = path.resolve(__dirname, '../../..');
const HERE = __dirname;

/** The verb names each list of `verbCodes.ts` is declared for, as `describe` names them here. */
const VERBS_OF: Record<string, readonly string[]> = {
    LINE_CODES: ['draw.line'], RECTANGLE_CODES: ['draw.rectangle'], POINT_CODES: ['draw.points'], CIRCLE_CODES: ['draw.circle'],
    ELLIPSE_CODES: ['draw.ellipse'], ARC_CODES: ['draw.arc'], CURVE_CODES: ['draw.curve'], CUBOID_CODES: ['draw.cuboid'],
    LOFT_CODES: ['loft'], REVOLVE_CODES: ['revolve'], SKIN_CODES: ['skin'], SWEEP_CODES: ['sweep'], IMPRINT_CODES: ['imprint'],
    MERGE_CODES: ['merge'], GRAIN_CODES: ['regrain'], COMBINE_CODES: ['unite', 'subtract', 'intersect'], ERASE_CODES: ['erase'],
    ANNOTATE_CODES: ['annotate'], MOVE_CODES: ['move'], MIRROR_CODES: ['mirror'], INSERT_CODES: ['insert'], OFFSET_CODES: ['offset'],
    DEVELOP_CODES: ['develop'], MARK_CREASE_CODES: ['markCrease'], FOLD_CODES: ['fold'], FOLD_LAYERS_CODES: ['foldLayers'],
    FOLD_CURVED_CREASE_CODES: ['foldCurvedCrease'], LAY_OUT_NET_CODES: ['layOutNet'], FOLD_UP_NET_CODES: ['foldUpNet'],
    FILLET_CODES: ['fillet'], PATCH_CODES: ['patch'],
};

function walk(dir: string, out: string[] = []): string[] {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, out);
        else if (e.name.endsWith('.test.ts')) out.push(p);
    }
    return out;
}

/** `verb → codes` produced by the cases of this folder. */
function producedHere(): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    for (const file of fs.readdirSync(HERE).filter((f) => f.endsWith('.test.ts') && f !== 'census.test.ts')) {
        const text = fs.readFileSync(path.join(HERE, file), 'utf8');
        // Each describe block runs to the next one.
        const blocks = text.split(/\bdescribe\(\s*'/).slice(1);
        for (const block of blocks) {
            const verb = block.slice(0, block.indexOf("'"));
            const codes = out.get(verb) ?? new Set<string>();
            for (const m of block.matchAll(/\bit\(\s*'([a-z-]+):/g)) codes.add(m[1]);
            out.set(verb, codes);
        }
    }
    return out;
}

/** Every code named in quotes in a test file outside this folder. */
function namedElsewhere(): string {
    const files = [...walk(path.join(ROOT, 'packages')), ...walk(path.join(ROOT, 'tests'))].filter((f) => path.dirname(f) !== HERE);
    return files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
}

describe('the refusal census', () => {
    const lists = Object.entries(verbCodes).filter(([name, v]) => name.endsWith('_CODES') && Array.isArray(v)) as [string, readonly string[]][];
    const unreached = JSON.parse(fs.readFileSync(path.join(HERE, 'unreached.json'), 'utf8')) as Record<string, Record<string, string>>;
    const here = producedHere();
    const elsewhere = namedElsewhere();
    const quoted = (code: string) => elsewhere.includes(`'${code}'`) || elsewhere.includes(`"${code}"`) || elsewhere.includes(`\`${code}\``);

    it('knows the verbs of every list', () => {
        expect(lists.map(([name]) => name).filter((name) => !VERBS_OF[name])).toEqual([]);
    });

    it('finds a test for every code, or the reason there is none', () => {
        const missing: string[] = [];
        for (const [name, codes] of lists) {
            const verbs = VERBS_OF[name] ?? [];
            for (const code of codes) {
                const tested = verbs.some((v) => here.get(v)?.has(code)) || quoted(code);
                const listed = verbs.some((v) => unreached[v]?.[code]);
                if (!tested && !listed) missing.push(`${verbs[0]}: ${code}`);
            }
        }
        expect(missing, 'codes no test produces: write a case in tests/core/refusals/, or list it in unreached.json with why').toEqual([]);
    });

    it('lists only codes a verb still declares and no test produces', () => {
        const stale: string[] = [];
        const declared = new Map<string, readonly string[]>();
        for (const [name, codes] of lists) for (const v of VERBS_OF[name] ?? []) declared.set(v, codes);
        for (const [verb, codes] of Object.entries(unreached)) {
            if (verb === '//') continue;
            for (const [code, why] of Object.entries(codes)) {
                if (!declared.get(verb)?.includes(code)) stale.push(`${verb}: ${code} is not a code of the verb`);
                else if (here.get(verb)?.has(code) || quoted(code)) stale.push(`${verb}: ${code} has a test now: take it off the list`);
                if (!/^(guard|open): /.test(why)) stale.push(`${verb}: ${code}: a reason starts 'guard: ' or 'open: '`);
            }
        }
        expect(stale).toEqual([]);
    });

    it('checks every case here under a verb that declares its code', () => {
        const wrong: string[] = [];
        const declared = new Map<string, readonly string[]>();
        for (const [name, codes] of lists) for (const v of VERBS_OF[name] ?? []) declared.set(v, codes);
        for (const [verb, codes] of here) {
            for (const code of codes) if (!declared.get(verb)?.includes(code)) wrong.push(`${verb}: ${code}`);
        }
        expect(wrong).toEqual([]);
    });
});
