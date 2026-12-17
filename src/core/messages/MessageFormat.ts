/**
 * The subset of Unicode MessageFormat 2 (the Unicode Consortium's message
 * syntax, stable since CLDR 47) that the kernel's message catalog is
 * written in, and the formatter for it. Built on the host's `Intl` alone,
 * so the kernel package takes no new dependency.
 *
 * What a message may hold:
 *
 * - text, with `\{`, `\}` and `\\` for the literal characters;
 * - a placeholder `{$name}` or `{$name :function option=value …}`, where the
 *   function is `:string`, `:number`, `:integer`, `:distance` (a length,
 *   written by the host's `formatDistance`) or `:term` (the value names
 *   another entry of the same catalog, a phrase such as `term.number`,
 *   written in with the same values; a list of such keys is written as a
 *   list of phrases; the kernel's own function, as the
 *   specification lets an implementation add), and an option value is a
 *   bare word or a `|quoted|` literal;
 * - a matcher: `.input {$n :number}` declarations, then `.match $n`, then
 *   variants `key … {{pattern}}`. A key is a number (`2` matches the value
 *   2 exactly), a plural category (`zero`, `one`, `two`, `few`, `many`,
 *   `other`, by the Unicode CLDR plural rules for the locale) or `*`.
 *
 * Bidirectional isolation (the specification's default strategy) is not
 * applied: the catalog is left to right until a right-to-left language
 * comes, and English text must read as it is written.
 * @internal
 */

/**
 * A value a message reads: a number, a string, or a list of strings.
 * @internal
 */
export type MessageValue = number | string | readonly string[];

/**
 * What formatting needs besides the message: the locale its numbers and
 * plurals follow, and the host's writer of lengths.
 * @internal
 */
export interface FormatOptions {
    readonly locale?: string;
    readonly formatDistance?: (distance: number) => string;
    /** Writes the phrase a `:term` value names, with the message's values; `null` when no catalog has it. */
    readonly term?: (key: string, params: Readonly<Record<string, MessageValue>>) => string | null;
}

/**
 * A placeholder: the variable, its function and the function's options.
 * @internal
 */
export type Expression = { readonly name: string; readonly fn: string | null; readonly options: Readonly<Record<string, string>> };
/**
 * A piece of a pattern: text, or a placeholder.
 * @internal
 */
export type Part = string | Expression;
/**
 * One variant of a matcher: its keys and its pattern.
 * @internal
 */
export type Variant = { readonly keys: readonly string[]; readonly pattern: readonly Part[] };
/**
 * A parsed message.
 * @internal
 */
export type Parsed =
    | { readonly kind: 'simple'; readonly pattern: readonly Part[] }
    | { readonly kind: 'match'; readonly inputs: Readonly<Record<string, Expression>>; readonly selectors: readonly string[]; readonly variants: readonly Variant[] };

const FUNCTIONS = new Set(['string', 'number', 'integer', 'distance', 'term']);
const NAME = /^[A-Za-z_][A-Za-z0-9_-]*/;

/**
 * A message the catalog cannot read: its source and what is wrong, for
 * the catalog's own tests and authors.
 * @internal
 */
export class MessageSyntaxError extends Error {
    constructor(source: string, what: string) {
        super(`Message syntax: ${what} in "${source}".`);
        this.name = 'MessageSyntaxError';
    }
}

class Reader {
    i = 0;
    readonly src: string;
    constructor(src: string) {
        this.src = src;
    }
    fail(what: string): never { throw new MessageSyntaxError(this.src, what); }
    get done(): boolean { return this.i >= this.src.length; }
    peek(n = 0): string { return this.src[this.i + n] ?? ''; }
    space(): void { while (/\s/.test(this.peek())) this.i++; }
    take(text: string): boolean {
        if (!this.src.startsWith(text, this.i)) return false;
        this.i += text.length;
        return true;
    }
    expect(text: string): void { if (!this.take(text)) this.fail(`expected "${text}" at ${this.i}`); }
    name(): string {
        const m = NAME.exec(this.src.slice(this.i));
        if (!m) this.fail(`expected a name at ${this.i}`);
        this.i += m[0].length;
        return m[0];
    }
    /** A bare word (a key or an option value) or a `|quoted|` literal. */
    literal(): string {
        if (this.take('|')) {
            let out = '';
            while (!this.take('|')) {
                if (this.done) this.fail('an unclosed |literal|');
                if (this.peek() === '\\') this.i++;
                out += this.peek();
                this.i++;
            }
            return out;
        }
        const m = /^[^\s{}|=]+/.exec(this.src.slice(this.i));
        if (!m) this.fail(`expected a literal at ${this.i}`);
        this.i += m[0].length;
        return m[0];
    }
    /** `{$name :fn opt=value}`, the opening brace already read. */
    expression(): Expression {
        this.space();
        this.expect('$');
        const name = this.name();
        this.space();
        let fn: string | null = null;
        const options: Record<string, string> = {};
        if (this.take(':')) {
            fn = this.name();
            if (!FUNCTIONS.has(fn)) this.fail(`the function :${fn} is not one the kernel formats`);
            for (;;) {
                this.space();
                if (this.peek() === '}') break;
                const key = this.name();
                this.space();
                this.expect('=');
                this.space();
                options[key] = this.literal();
            }
        }
        this.space();
        this.expect('}');
        return { name, fn, options };
    }
    /** Text and placeholders up to `end` (or the end of the source). */
    pattern(end: string | null): Part[] {
        const parts: Part[] = [];
        let text = '';
        for (;;) {
            if (end !== null && this.src.startsWith(end, this.i)) break;
            if (this.done) {
                if (end !== null) this.fail(`expected "${end}"`);
                break;
            }
            const c = this.peek();
            if (c === '\\') {
                const next = this.peek(1);
                if (next !== '{' && next !== '}' && next !== '\\' && next !== '|') this.fail(`an unknown escape \\${next}`);
                text += next;
                this.i += 2;
            } else if (c === '{') {
                this.i++;
                if (text) parts.push(text);
                text = '';
                parts.push(this.expression());
            } else if (c === '}') {
                this.fail(`an unescaped } at ${this.i}`);
            } else {
                text += c;
                this.i++;
            }
        }
        if (text) parts.push(text);
        return parts;
    }
}

const cache = new Map<string, Parsed>();

/**
 * Parse a message, or throw {@link MessageSyntaxError}. Parsed messages
 * are kept, so a message is read once.
 * @internal
 */
export function parseMessage(source: string): Parsed {
    const hit = cache.get(source);
    if (hit) return hit;
    const r = new Reader(source);
    let parsed: Parsed;
    const lead = source.trimStart();
    if (!lead.startsWith('.input') && !lead.startsWith('.match')) {
        parsed = { kind: 'simple', pattern: r.pattern(null) };
    } else {
        const inputs: Record<string, Expression> = {};
        r.space();
        while (r.take('.input')) {
            r.space();
            r.expect('{');
            const e = r.expression();
            if (!e.fn) r.fail(`.input {$${e.name}} needs a function`);
            inputs[e.name] = e;
            r.space();
        }
        r.expect('.match');
        const selectors: string[] = [];
        for (;;) {
            r.space();
            if (!r.take('$')) break;
            const s = r.name();
            if (!inputs[s]) r.fail(`.match $${s} has no .input`);
            selectors.push(s);
        }
        if (!selectors.length) r.fail('.match names no variable');
        const variants: Variant[] = [];
        while (!r.done) {
            const keys: string[] = [];
            for (;;) {
                r.space();
                if (r.src.startsWith('{{', r.i)) break;
                keys.push(r.take('*') ? '*' : r.literal());
            }
            if (keys.length !== selectors.length) r.fail(`a variant has ${keys.length} keys for ${selectors.length} selectors`);
            r.expect('{{');
            variants.push({ keys, pattern: r.pattern('}}') });
            r.expect('}}');
            r.space();
        }
        if (!variants.some((v) => v.keys.every((k) => k === '*'))) r.fail('no variant has every key *');
        parsed = { kind: 'match', inputs, selectors, variants };
    }
    cache.set(source, parsed);
    return parsed;
}

/**
 * The variables a message reads, each with the function it is formatted
 * by (`null` when it names none), for the catalog's tests.
 * @internal
 */
export function messageVariables(source: string): ReadonlyMap<string, string | null> {
    const parsed = parseMessage(source);
    const out = new Map<string, string | null>();
    const note = (part: Part) => {
        if (typeof part === 'string') return;
        // A length matched as a number (`.input {$d :number}`) is still written by `:distance`.
        if (!out.has(part.name) || out.get(part.name) === null || part.fn === 'distance') out.set(part.name, part.fn);
    };
    if (parsed.kind === 'simple') parsed.pattern.forEach(note);
    else {
        for (const e of Object.values(parsed.inputs)) note(e);
        for (const v of parsed.variants) v.pattern.forEach(note);
    }
    return out;
}

function numberOptions(e: Expression): Intl.NumberFormatOptions {
    const out: Intl.NumberFormatOptions = {};
    const digits = (key: string) => {
        const v = e.options[key];
        if (v === undefined) return undefined;
        const n = Number(v);
        return Number.isInteger(n) && n >= 0 && n <= 20 ? n : undefined;
    };
    const min = digits('minimumFractionDigits');
    const max = digits('maximumFractionDigits');
    const sig = digits('maximumSignificantDigits');
    if (e.fn === 'integer') out.maximumFractionDigits = 0;
    if (min !== undefined) out.minimumFractionDigits = min;
    if (max !== undefined) out.maximumFractionDigits = Math.max(max, min ?? 0);
    if (sig !== undefined && sig >= 1) out.maximumSignificantDigits = sig;
    return out;
}

const shown = (name: string) => `{$${name}}`;

function formatExpression(e: Expression, params: Readonly<Record<string, MessageValue>>, opts: FormatOptions, inputs?: Readonly<Record<string, Expression>>): string {
    const value = params[e.name];
    if (value === undefined) return shown(e.name);
    const fn = e.fn ?? inputs?.[e.name]?.fn ?? null;
    const declared = e.fn ? e : inputs?.[e.name] ?? e;
    const term = (key: string) => (fn === 'term' ? opts.term?.(key, params) ?? key : key);
    if (Array.isArray(value)) return new Intl.ListFormat(opts.locale, { type: 'conjunction' }).format(value.map(term));
    if (typeof value === 'string') return term(value);
    if (typeof value === 'number') {
        if (fn === 'distance') return opts.formatDistance ? opts.formatDistance(value) : new Intl.NumberFormat(opts.locale, { maximumSignificantDigits: 6 }).format(value);
        if (fn === 'string') return String(value);
        return new Intl.NumberFormat(opts.locale, fn === 'number' || fn === 'integer' ? numberOptions(declared) : undefined).format(value);
    }
    return String(value);
}

function formatPattern(pattern: readonly Part[], params: Readonly<Record<string, MessageValue>>, opts: FormatOptions, inputs?: Readonly<Record<string, Expression>>): string {
    return pattern.map((p) => (typeof p === 'string' ? p : formatExpression(p, params, opts, inputs))).join('');
}

/** How well `key` matches `value`: 2 an exact number, 1 a plural category, 0 `*`, -1 no match. */
function keyScore(key: string, value: MessageValue | undefined, input: Expression, locale: string | undefined): number {
    if (key === '*') return 0;
    if (typeof value !== 'number') return typeof value === 'string' && value === key ? 2 : -1;
    if (/^-?\d+(\.\d+)?$/.test(key)) return Number(key) === value ? 2 : -1;
    const type = input.options.select === 'ordinal' ? 'ordinal' : 'cardinal';
    const category = new Intl.PluralRules(locale, { type, ...numberOptions(input) }).select(value);
    return category === key ? 1 : -1;
}

/**
 * The message `source` with `params` written in, as `opts` asks. A
 * parameter the message names and `params` lacks is shown as `{$name}`,
 * as the specification's fallback does.
 * @internal
 */
export function formatMessage(source: string, params: Readonly<Record<string, MessageValue>> = {}, opts: FormatOptions = {}): string {
    const parsed = parseMessage(source);
    if (parsed.kind === 'simple') return formatPattern(parsed.pattern, params, opts);
    let best: Variant | null = null;
    let bestScore: number[] = [];
    for (const v of parsed.variants) {
        const scores = v.keys.map((k, i) => keyScore(k, params[parsed.selectors[i]], parsed.inputs[parsed.selectors[i]], opts.locale));
        if (scores.some((s) => s < 0)) continue;
        // The first selector decides first, as the specification orders
        // variants; on a tie the earlier variant stands.
        const differ = scores.findIndex((s, i) => s !== bestScore[i]);
        if (!best || (differ >= 0 && scores[differ] > bestScore[differ])) {
            best = v;
            bestScore = scores;
        }
    }
    // A catch-all variant always exists (the parser requires it), so `best` is set.
    return formatPattern((best as Variant).pattern, params, opts, parsed.inputs);
}
