/**
 * A reader for ISO 10303-21 (STEP physical file) text,
 * the encoding IFC files use: enough to find entities by type and read
 * their attributes. No schema: an entity is its type name and its
 * parameter list, read on demand.
 *
 * The file is scanned once to index every `#id=TYPE(…);` instance by id
 * and type (strings and comments skipped, so a `;` inside a string does
 * not end an instance); an instance's parameters are parsed the first
 * time they are asked for. A complex instance (`#id=(A(…)B(…));`) is
 * indexed under its first partial type.
 *
 * Loaded with the IFC import, off first paint.
 *
 * @module
 */
import { say, sentences } from '../messages/say';

/**
 * Why a STEP file's text could not be parsed: what was wrong, and the
 * character offset in the file where it was found (`at`).
 * @internal
 */
export class StepParseError extends Error {
    readonly at: number;
    constructor(message: string, at: number) {
        super(`STEP: ${message} at ${at}`);
        this.name = 'StepParseError';
        this.at = at;
    }
}

/**
 * One STEP parameter value.
 * @internal
 */
export type StepValue =
    | {
        /** Left unset (`$`). */
        readonly k: 'null';
    }
    | {
        /** Derived from other values (`*`). */
        readonly k: 'derived';
    }
    | {
        /** A reference to another entity instance, by its instance number. */
        readonly k: 'ref';
        /** The referenced instance's number. */
        readonly id: number;
    }
    | {
        /** A string. */
        readonly k: 'str';
        /** The string, with its escapes decoded. */
        readonly v: string;
    }
    | {
        /** A number. */
        readonly k: 'num';
        /** The number. */
        readonly v: number;
        /** Whether the file wrote it as an integer. */
        readonly int: boolean;
    }
    | {
        /** An enumeration value (`.T.`, `.UNSPECIFIED.`). */
        readonly k: 'enum';
        /** The value's name, without its dots. */
        readonly v: string;
    }
    | {
        /** A binary value. */
        readonly k: 'bin';
        /** The value's hexadecimal digits, as written. */
        readonly v: string;
    }
    | {
        /** A value wrapped in its type (`IFCLENGTHMEASURE(2.5)`). */
        readonly k: 'typed';
        /** The type name, upper case. */
        readonly type: string;
        /** The wrapped values. */
        readonly args: readonly StepValue[];
    }
    | {
        /** A list. */
        readonly k: 'list';
        /** The list's values, in order. */
        readonly items: readonly StepValue[];
    };

/**
 * One entity instance.
 * @internal
 */
export interface StepEntity {
    id: number;
    /** The type name, upper case (`IFCSPACE`); a complex instance's first partial type. */
    type: string;
    /** Its parameters, parsed on first use; a complex instance's first partial type's. */
    readonly args: readonly StepValue[];
    /**
     * A complex instance's partial types and each one's parameters, in
     * file order (`#7 = (BOUNDED_CURVE() B_SPLINE_CURVE(…) …)`), parsed on
     * first use; `undefined` for a simple instance.
     */
    readonly parts?: { type: string; args: readonly StepValue[] }[];
}

/**
 * A parsed STEP file: its schema names and its instances.
 * @internal
 */
export interface StepFile {
    /** `FILE_SCHEMA` names, upper case (`IFC4`, `IFC2X3`). */
    schemas: string[];
    get(id: number): StepEntity | undefined;
    /** Every instance of `type` (upper case), in file order; a complex instance under each of its partial types. */
    ofType(type: string): StepEntity[];
    /** Every type name the file has an instance of (upper case), a complex instance's partial types each. */
    types(): string[];
    /** Every instance's id, in file order (an id written twice counts once, as its last instance). */
    ids(): number[];
    /** The header's entries (`FILE_DESCRIPTION`, `FILE_NAME`, `FILE_SCHEMA`, …) and their parameters, in file order. */
    header(): { type: string; args: readonly StepValue[] }[];
}

/**
 * The parameters of one partial type of an entity: the entity's own when
 * it is simple and of that type; `undefined` when it has no such part.
 * @internal
 */
export function partArgs(e: StepEntity, type: string): readonly StepValue[] | undefined {
    if (!e.parts) return e.type === type ? e.args : undefined;
    return e.parts.find((p) => p.type === type)?.args;
}

/**
 * A value's instance number when it is a reference, else null.
 * @internal
 */
export const refId = (v: StepValue | undefined): number | null => (v?.k === 'ref' ? v.id : null);

/**
 * A list value's items; no items when the value is not a list.
 * @internal
 */
export const listOf = (v: StepValue | undefined): readonly StepValue[] => (v?.k === 'list' ? v.items : []);

/**
 * A string value; empty when the value is not a string.
 * @internal
 */
export const str = (v: StepValue | undefined): string => (v?.k === 'str' ? v.v : '');

/**
 * A STEP logical or boolean read as true unless it is `.F.` (so `.U.`
 * and an unset value count as true).
 * @internal
 */
export const bool = (v: StepValue | undefined): boolean => !(v?.k === 'enum' && v.v === 'F');

/**
 * A number, bare or typed (`LENGTH_MEASURE(3.)`, `IFCPARAMETERVALUE(1.5)`), or null.
 * @internal
 */
export const num = (v: StepValue | undefined): number | null =>
    v?.k === 'num' ? v.v : v?.k === 'typed' && v.args[0]?.k === 'num' ? v.args[0].v : null;

/**
 * The factor of each SI prefix ISO 10303-41 names (`MILLI` = 1e-3), as
 * STEP's `SI_UNIT` and IFC's `IfcSIUnit` both state it.
 * @internal
 */
export const SI_PREFIX: Readonly<Record<string, number>> = Object.fromEntries(Object.entries({
    EXA: 18, PETA: 15, TERA: 12, GIGA: 9, MEGA: 6, KILO: 3, HECTO: 2, DECA: 1, DECI: -1, CENTI: -2, MILLI: -3, MICRO: -6, NANO: -9, PICO: -12,
}).map(([name, power]) => [name, 10 ** power]));

/**
 * The partial type names of a complex instance's text, from just inside
 * its outer parenthesis to its end: the names at depth 0, skipping strings
 * and comments.
 */
function complexTypeNames(text: string, from: number, to: number): string[] {
    const names: string[] = [];
    let depth = 0;
    for (let j = from; j < to; j++) {
        const d = text[j];
        if (d === "'") {
            j++;
            while (j < to && !(text[j] === "'" && text[j + 1] !== "'")) j += text[j] === "'" ? 2 : 1;
            continue;
        }
        if (d === '/' && text[j + 1] === '*') { const end = text.indexOf('*/', j + 2); j = end < 0 ? to : end + 1; continue; }
        if (d === '(') { depth++; continue; }
        if (d === ')') { depth--; continue; }
        if (depth === 0 && /[A-Za-z_]/.test(d)) {
            const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(j, j + 128))!;
            names.push(m[0].toUpperCase());
            j += m[0].length - 1;
        }
    }
    return names;
}

/**
 * A STEP string's text: `''` is `'`, `\\` is `\`, `\X2\…\X0\` UTF-16
 * code units, `\X4\…\X0\` code points, `\X\hh` an ISO 8859-1 byte,
 * `\S\c` the character 128 above `c`; a code page switch (`\P…\`) is
 * dropped.
 * @internal
 */
export function decodeStepString(raw: string): string {
    let out = '';
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (ch === "'" && raw[i + 1] === "'") { out += "'"; i++; continue; }
        if (ch !== '\\') { out += ch; continue; }
        const rest = raw.slice(i);
        if (rest.startsWith('\\\\')) { out += '\\'; i += 1; continue; }
        const x2 = /^\\X2\\([0-9A-Fa-f]*)\\X0\\/.exec(rest);
        if (x2) {
            for (let j = 0; j + 4 <= x2[1].length; j += 4) out += String.fromCharCode(parseInt(x2[1].slice(j, j + 4), 16));
            i += x2[0].length - 1;
            continue;
        }
        const x4 = /^\\X4\\([0-9A-Fa-f]*)\\X0\\/.exec(rest);
        if (x4) {
            for (let j = 0; j + 8 <= x4[1].length; j += 8) {
                // A code past Unicode's range, or a lone surrogate half, is not a character: U+FFFD stands in for it.
                const cp = parseInt(x4[1].slice(j, j + 8), 16);
                out += cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '\ufffd';
            }
            i += x4[0].length - 1;
            continue;
        }
        const x = /^\\X\\([0-9A-Fa-f]{2})/.exec(rest);
        if (x) { out += String.fromCharCode(parseInt(x[1], 16)); i += x[0].length - 1; continue; }
        const s = /^\\S\\(.)/.exec(rest);
        if (s) { out += String.fromCharCode(s[1].charCodeAt(0) + 128); i += s[0].length - 1; continue; }
        const p = /^\\P[A-I]\\/.exec(rest);
        if (p) { i += p[0].length - 1; continue; }
        out += ch;
    }
    return out;
}

/** Parameters from `text` starting at `pos` (just inside an opening parenthesis), to its matching close. */
/** Deepest parameter nesting read (AP242 needs a handful). */
const MAX_PARAM_DEPTH = 256;

class ParamParser {
    pos = 0;
    private depth = 0;
    private readonly text: string;
    constructor(text: string) {
        this.text = text;
    }

    /** Past whitespace and comments. */
    skip(): void {
        const t = this.text;
        for (;;) {
            while (this.pos < t.length && /\s/.test(t[this.pos])) this.pos++;
            if (t.startsWith('/*', this.pos)) {
                const end = t.indexOf('*/', this.pos + 2);
                this.pos = end < 0 ? t.length : end + 2;
                continue;
            }
            return;
        }
    }

    /** The values up to the close parenthesis (consumed). */
    list(): StepValue[] {
        const items: StepValue[] = [];
        this.skip();
        if (this.text[this.pos] === ')') { this.pos++; return items; }
        // Nesting no schema needs: a parse error, not the call stack's limit.
        if (++this.depth > MAX_PARAM_DEPTH) throw new StepParseError(sentences(say('step-parse.parameters-nested-too-deep')), this.pos);
        for (;;) {
            items.push(this.value());
            this.skip();
            if (this.pos >= this.text.length) throw new StepParseError(sentences(say('step-parse.parameter-list-cut-off-end')), this.pos);
            const c = this.text[this.pos++];
            if (c === ')') { this.depth--; return items; }
            if (c !== ',') throw new StepParseError(sentences(say('step-parse.expected-comma', { found: JSON.stringify(c) })), this.pos - 1);
        }
    }

    value(): StepValue {
        this.skip();
        const t = this.text;
        const c = t[this.pos];
        if (this.pos >= t.length) throw new StepParseError(sentences(say('step-parse.value-cut-off-end-file')), this.pos);
        if (c === '$') { this.pos++; return { k: 'null' }; }
        if (c === '*') { this.pos++; return { k: 'derived' }; }
        if (c === '(') { this.pos++; return { k: 'list', items: this.list() }; }
        if (c === '#') {
            const m = /^#(\d+)/.exec(t.slice(this.pos, this.pos + 24));
            if (!m) throw new StepParseError(sentences(say('step-parse.reference-without-id')), this.pos);
            this.pos += m[0].length;
            return { k: 'ref', id: Number(m[1]) };
        }
        if (c === "'") {
            let i = this.pos + 1;
            for (;;) {
                if (i >= t.length) throw new StepParseError(sentences(say('step-parse.unterminated-string')), this.pos);
                if (t[i] === "'") {
                    if (t[i + 1] === "'") { i += 2; continue; }
                    break;
                }
                i++;
            }
            const raw = t.slice(this.pos + 1, i);
            this.pos = i + 1;
            return { k: 'str', v: decodeStepString(raw) };
        }
        if (c === '"') {
            // Hex digits to the closing quote; anything else (a later instance's quote included) is not a binary.
            const m = /^"([0-9A-Fa-f]*)"/.exec(t.slice(this.pos, t.indexOf('"', this.pos + 1) + 1));
            if (!m) throw new StepParseError(sentences(say('step-parse.unterminated-binary')), this.pos);
            this.pos += m[0].length;
            return { k: 'bin', v: m[1] };
        }
        if (c === '.') {
            // A name between dots (`.T.`, `.UNSPECIFIED.`); a dot further on in other text does not close it.
            const m = /^\.([A-Za-z_][A-Za-z0-9_]*)\./.exec(t.slice(this.pos, this.pos + 130));
            if (!m) throw new StepParseError(sentences(say('step-parse.unterminated-enumeration')), this.pos);
            this.pos += m[0].length;
            return { k: 'enum', v: m[1].toUpperCase() };
        }
        const num = /^[+-]?\d+(\.\d*)?([Ee][+-]?\d+)?/.exec(t.slice(this.pos, this.pos + 64));
        if (num) {
            this.pos += num[0].length;
            return { k: 'num', v: Number(num[0]), int: num[1] === undefined && num[2] === undefined };
        }
        const kw = /^[A-Za-z_][A-Za-z0-9_]*/.exec(t.slice(this.pos, this.pos + 128));
        if (kw) {
            this.pos += kw[0].length;
            this.skip();
            if (t[this.pos] !== '(') throw new StepParseError(sentences(say('step-parse.keyword-without-parameters', { keyword: kw[0] })), this.pos);
            this.pos++;
            return { k: 'typed', type: kw[0].toUpperCase(), args: this.list() };
        }
        throw new StepParseError(sentences(say('step-parse.unexpected', { found: JSON.stringify(c) })), this.pos);
    }
}

/** How far into a file its header is looked for (a header is a few hundred bytes). */
const HEADER_SCAN = 1 << 20;

/**
 * Index a STEP file's instances. Throws a {@link StepParseError} when the
 * text is not a STEP file (no `ISO-10303-21` header or no `DATA`
 * section); an instance whose parameters are malformed or cut off throws
 * one when they are read.
 *
 * Each instance read is kept, so reading it again returns the same
 * object, parsed once. `keep: false` keeps none: each read returns a
 * fresh instance, parsed again when its parameters are read. A reader
 * that walks a large file once (an IFC file's millions of points and
 * faces) then holds only what it keeps itself.
 * @internal
 */
export function readStepFile(text: string, options: { keep?: boolean } = {}): StepFile {
    const keep = options.keep !== false;
    if (!/^\s*ISO-10303-21\s*;/.test(text)) throw new StepParseError(sentences(say('step-parse.no-iso-header')), 0);
    // The schema is read from the header alone, and neither pattern can
    // run to the end of the file from each of many starts: a file of
    // repeated `FILE_SCHEMA((` or `DATA (` cost time quadratic in its size.
    const headerEnd = text.indexOf('ENDSEC');
    const header = text.slice(0, headerEnd < 0 ? HEADER_SCAN : Math.min(headerEnd, HEADER_SCAN));
    const schemaAt = header.search(/FILE_SCHEMA/i);
    const schemaMatch = schemaAt < 0 ? null : /^FILE_SCHEMA\s*\(\s*\(([^)]*)\)/i.exec(header.slice(schemaAt));
    const schemas = schemaMatch ? [...schemaMatch[1].matchAll(/'([^']*)'/g)].map((m) => m[1].toUpperCase()) : [];
    const dataAt = text.search(/\bDATA(?:\s*\([^)]{0,1024}\))?\s*;/);
    if (dataAt < 0) throw new StepParseError(sentences(say('step-parse.no-data-section')), 0);

    // `outer` is set for a complex instance: just inside its outer parenthesis.
    const spans = new Map<number, { type: string; start: number; outer?: number }>();
    const byType = new Map<string, number[]>();
    const n = text.length;
    let i = text.indexOf(';', dataAt) + 1;
    while (i < n) {
        const c = text[i];
        if (c === '/' && text[i + 1] === '*') {
            const end = text.indexOf('*/', i + 2);
            i = end < 0 ? n : end + 2;
            continue;
        }
        if (c !== '#') {
            if (text.startsWith('ENDSEC', i)) break;
            i++;
            continue;
        }
        const head = /^#(\d+)\s*=\s*(\(?)\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(text.slice(i, i + 160));
        if (!head) { i++; continue; }
        const id = Number(head[1]);
        const type = head[3].toUpperCase();
        const start = i + head[0].length;
        // To the instance's end: a `;` outside strings and comments.
        let j = start;
        while (j < n) {
            const d = text[j];
            if (d === "'") {
                j++;
                while (j < n && !(text[j] === "'" && text[j + 1] !== "'")) j += text[j] === "'" ? 2 : 1;
                j++;
                continue;
            }
            if (d === '/' && text[j + 1] === '*') {
                const end = text.indexOf('*/', j + 2);
                j = end < 0 ? n : end + 2;
                continue;
            }
            if (d === ';') break;
            j++;
        }
        const complex = head[2] === '(';
        const outer = complex ? i + head[0].indexOf('(') + 1 : undefined;
        spans.set(id, { type, start, outer });
        for (const t of complex ? complexTypeNames(text, outer!, j) : [type]) {
            const list = byType.get(t);
            if (list) list.push(id);
            else byType.set(t, [id]);
        }
        i = j + 1;
    }

    const cache = new Map<number, StepEntity>();
    const get = (id: number): StepEntity | undefined => {
        const hit = cache.get(id);
        if (hit) return hit;
        const span = spans.get(id);
        if (!span) return undefined;
        let parsed: readonly StepValue[] | null = null;
        let parts: { type: string; args: readonly StepValue[] }[] | null = null;
        const readParts = () => {
            // `A(…) B(…) …)`: typed values with no separator, to the outer close.
            const p = new ParamParser(text);
            p.pos = span.outer!;
            const out: { type: string; args: readonly StepValue[] }[] = [];
            for (;;) {
                while (p.pos < text.length && /\s/.test(text[p.pos])) p.pos++;
                if (p.pos >= text.length) throw new StepParseError(sentences(say('step-parse.instance-cut-off', { id: String(id) })), p.pos);
                if (text[p.pos] === ')') break;
                const v = p.value();
                if (v.k !== 'typed') throw new StepParseError(sentences(say('step-parse.complex-part-not-typed', { id: String(id) })), p.pos);
                out.push({ type: v.type, args: v.args });
            }
            return out;
        };
        const entity: StepEntity = span.outer === undefined
            ? {
                id,
                type: span.type,
                get args() {
                    if (!parsed) {
                        const p = new ParamParser(text);
                        p.pos = span.start;
                        parsed = p.list();
                    }
                    return parsed;
                },
            }
            : {
                id,
                type: span.type,
                get parts() { return (parts ??= readParts()); },
                get args() { return (parts ??= readParts())[0]?.args ?? []; },
            };
        if (keep) cache.set(id, entity);
        return entity;
    };
    let headerEntries: { type: string; args: readonly StepValue[] }[] | null = null;
    const readHeader = () => {
        const out: { type: string; args: readonly StepValue[] }[] = [];
        const start = header.search(/\bHEADER\s*;/);
        if (start < 0) return out;
        const p = new ParamParser(header);
        p.pos = header.indexOf(';', start) + 1;
        for (;;) {
            p.skip();
            const kw = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(header.slice(p.pos, p.pos + 256));
            if (!kw || kw[1].toUpperCase() === 'ENDSEC') break;
            p.pos += kw[0].length;
            out.push({ type: kw[1].toUpperCase(), args: p.list() });
            p.skip();
            if (header[p.pos] !== ';') break;
            p.pos++;
        }
        return out;
    };
    return {
        schemas,
        get,
        ids: () => [...spans.keys()],
        header: () => (headerEntries ??= readHeader()),
        ofType: (type) => [...new Set(byType.get(type.toUpperCase()) ?? [])].map((id) => get(id)!),
        types: () => [...byType.keys()],
    };
}
