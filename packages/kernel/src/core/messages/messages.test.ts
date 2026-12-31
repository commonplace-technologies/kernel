import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resolveImport } from '../../../../../scripts/kernel/packages.mjs';
import { GENERAL_REFUSALS } from '../verbs/VerbCore';
import { formatMessage, MessageSyntaxError, messageVariables } from './MessageFormat';
import { MESSAGES_EN } from './messagesEn';
import { englishCatalogLoaded, renderSaid, say, type MessageCatalog } from './say';

describe('MessageFormat 2 subset', () => {
    it('writes text and values in', () => {
        expect(formatMessage('Hello, {$name}.', { name: 'Ada' })).toBe('Hello, Ada.');
        expect(formatMessage('Braces \\{ and \\} and \\\\.')).toBe('Braces { and } and \\.');
    });

    it('formats numbers for the locale', () => {
        expect(formatMessage('{$n :number maximumFractionDigits=1}', { n: 1234.56 }, { locale: 'en-US' })).toBe('1,234.6');
        expect(formatMessage('{$n :number maximumFractionDigits=1}', { n: 1234.56 }, { locale: 'de-DE' })).toBe('1.234,6');
        expect(formatMessage('{$n :integer}°', { n: 79.6 }, { locale: 'en-US' })).toBe('80°');
    });

    it('writes a length with the host\'s writer', () => {
        expect(formatMessage('Under {$d :distance}.', { d: 0.012 }, { formatDistance: (d) => `${d * 1000} mm` })).toBe('Under 12 mm.');
    });

    it('chooses a variant by exact value, then plural category, then *', () => {
        const m = '.input {$n :number} .match $n 0 {{No faces.}} one {{One face.}} * {{{$n} faces.}}';
        expect(formatMessage(m, { n: 0 }, { locale: 'en' })).toBe('No faces.');
        expect(formatMessage(m, { n: 1 }, { locale: 'en' })).toBe('One face.');
        expect(formatMessage(m, { n: 3 }, { locale: 'en' })).toBe('3 faces.');
    });

    it('follows the locale\'s plural rules', () => {
        // Polish: 2–4 are "few", 5 and up "many".
        const m = '.input {$n :number} .match $n one {{one}} few {{few}} many {{many}} * {{other}}';
        expect([1, 2, 5, 22].map((n) => formatMessage(m, { n }, { locale: 'pl' }))).toEqual(['one', 'few', 'many', 'few']);
    });

    it('matches a word exactly', () => {
        const m = '.input {$why :string} .match $why cap {{Too big.}} * {{Too slow.}}';
        expect(formatMessage(m, { why: 'cap' })).toBe('Too big.');
        expect(formatMessage(m, { why: 'budget' })).toBe('Too slow.');
    });

    it('joins a list as the language does', () => {
        expect(formatMessage('Faces {$ids}.', { ids: ['a', 'b', 'c'] }, { locale: 'en' })).toBe('Faces a, b, and c.');
    });

    it('shows a missing value as its name', () => {
        expect(formatMessage('Under {$d :distance}.', {})).toBe('Under {$d}.');
    });

    it('refuses what it cannot read', () => {
        for (const bad of ['{$x :plural}', 'a } b', '{$x', '.match $n * {{x}}', '.input {$n :number} .match $n one {{x}}', 'a \\n b']) {
            expect(() => formatMessage(bad, {}), bad).toThrow(MessageSyntaxError);
        }
    });
});

describe('the English catalog', () => {
    const entries = Object.entries(MESSAGES_EN as MessageCatalog);

    it('parses, and reads exactly the values each entry declares', () => {
        for (const [key, entry] of entries) {
            const read = new Map<string, string | null>();
            for (const text of [entry.message, entry.detail].filter((t): t is string => !!t)) {
                for (const [name, fn] of messageVariables(text)) read.set(name, fn);
            }
            // A `:term` phrase reads the message's values too: a value only
            // a phrase reads is declared by the message all the same.
            if ([...read.values()].includes('term')) {
                const phrases = entries.filter(([k]) => k.startsWith('term.'));
                for (const [, phrase] of phrases) {
                    for (const name of Object.keys(phrase.params ?? {})) {
                        if (entry.params && name in entry.params) read.set(name, read.get(name) ?? null);
                    }
                }
            }
            expect([...read.keys()].sort(), key).toEqual(Object.keys(entry.params ?? {}).sort());
            for (const [name, kind] of Object.entries(entry.params ?? {})) {
                // A length must be written by the host's writer.
                if (kind === 'distance') expect(read.get(name), `${key}: ${name}`).toBe('distance');
            }
        }
    });

    it('has a sentence for every general refusal the catalog speaks for', () => {
        // load-failed still carries a sentence written in place, and
        // invalid-operands speaks only through its variants (`#missing`, …).
        const inCatalog = GENERAL_REFUSALS.filter((c) => c in MESSAGES_EN);
        expect(inCatalog).toEqual(['postcondition-refused', 'read-only-context', 'not-committed', 'loading', 'cannot-build', 'zero-distance', 'unsupported-geometry', 'threw', 'canceled', 'timed-out', 'model-changed']);
    });

    // American spelling in the catalog is held by `npm run check:docs`.
});

describe('say and renderSaid', () => {
    it('writes a :term value as the phrase it names, in the same catalog', () => {
        const said = say('invalid-operands#type', {
            field: 'operands.radius', expected: 'term.number', got: 'term.got-string', value: '"1"', gotCount: 0, expectedCount: 0, type: '',
        });
        expect(renderSaid(said).message).toBe('operands.radius must be a number, not the string "1".');
        const greek = { 'term.number': { message: 'ἀριθμός' } };
        expect(renderSaid(said, { catalog: greek }).message).toBe('operands.radius must be ἀριθμός, not the string "1".');
    });

    it('raises a code with its values and writes it from the catalog', () => {
        const said = say('not-committed', { verb: 'Offset' });
        expect(said).toEqual({ code: 'not-committed', key: 'not-committed', params: { verb: 'Offset' } });
        expect(renderSaid(said)).toEqual({ message: 'Offset did not change the model.' });
    });

    it('reads a host catalog first, and English for what it lacks', () => {
        const greek: MessageCatalog = { 'not-committed': { message: '{$verb}· οὐδὲν ἐποίησε.', params: { verb: 'text' } } };
        expect(renderSaid(say('not-committed', { verb: 'Offset' }), { catalog: greek }).message).toBe('Offset· οὐδὲν ἐποίησε.');
        expect(renderSaid(say('threw'), { catalog: greek }).message).toBe(MESSAGES_EN.threw.message);
    });
});

describe('the English catalog stays off first paint', () => {
    // `HalfEdgeMesh` is on a host's first paint and reaches `say`; the
    // catalog loads with the edit lane instead. A module that writes text
    // when it evaluates (`sayAtLoad.ts`) carries the catalog, so it must
    // not be reached either.
    const repoRoot = fileURLToPath(new URL('../../../../..', import.meta.url));
    const staticImports = (file: string): string[] => {
        const source = readFileSync(join(repoRoot, file), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        const specs = [...source.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)].map((m) => m[1]);
        return specs.map((s) => resolveImport(repoRoot, file, s).file).filter((f): f is string => typeof f === 'string' && f.startsWith('packages/'));
    };

    // FaceKindEditRequest: a host's store imports it for the face-kind
    // dialog's types and labels, so it sits on first paint too.
    it.each(['HalfEdgeMesh', 'FaceKindEditRequest'])('%s does not import the catalog, however indirectly', (name) => {
        const seen = new Set<string>();
        const stack = [`packages/kernel/src/core/half-edge/${name}.ts`];
        while (stack.length > 0) {
            const file = stack.pop()!;
            if (seen.has(file)) continue;
            seen.add(file);
            stack.push(...staticImports(file));
        }
        expect(seen.has('packages/kernel/src/core/messages/say.ts')).toBe(true);
        expect([...seen].filter((f) => f.startsWith('packages/kernel/src/core/messages/en/') || /messagesEn|sayAtLoad/.test(f))).toEqual([]);
    });

    it('is registered once the edit lane has loaded', async () => {
        const { loadEditLane } = await import('../half-edge/EditLane');
        await loadEditLane();
        expect(englishCatalogLoaded()).toBe(true);
        expect(renderSaid(say('threw')).message).toBe(MESSAGES_EN.threw.message);
    });
});

describe('text written when a module evaluates', () => {
    // A module's top level runs before the edit lane has loaded the
    // catalog, so a sentence written there would read as its code: such
    // text goes through `sayAtLoad.ts`, which brings the catalog with it.
    it('reads the catalog through sayAtLoad, never sentences or renderSaid', async () => {
        const ts = await import('typescript');
        const { readdirSync } = await import('node:fs');
        const repoRoot = fileURLToPath(new URL('../../../../..', import.meta.url));
        const files = (readdirSync(join(repoRoot, 'packages'), { recursive: true }) as string[])
            .map((f) => f.split('\\').join('/'))
            .filter((f) => f.endsWith('.ts') && !/\.(test|testutil|bench)\.ts$/.test(f) && !f.includes('/tests/') && !f.includes('node_modules/'));
        const found: string[] = [];
        for (const f of files) {
            const text = readFileSync(join(repoRoot, 'packages', f), 'utf-8');
            if (!/\b(sentences|renderSaid)\(/.test(text)) continue;
            const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true);
            const visit = (node: import('typescript').Node, inFunction: boolean): void => {
                const inside = inFunction || ts.isFunctionLike(node);
                if (!inside && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^(sentences|renderSaid)$/.test(node.expression.text)) {
                    found.push(`packages/${f}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
                }
                ts.forEachChild(node, (child) => visit(child, inside));
            };
            visit(sf, false);
        }
        expect(found).toEqual([]);
    });
});
