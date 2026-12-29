// A small XML reader for LandXML: elements, their attributes and their
// text, nothing else. No document type is read and no entity but the five
// predefined ones and character references is expanded, so a file cannot
// make the read fetch anything or grow without bound. Names keep any
// prefix (`im:Feature`); the default namespace's elements are matched by
// their local names, since LandXML 1.2 and its profiles (InfraModel) put
// the same elements in different namespaces.

/**
 * One element: its name as written, its attributes, its children and its own text.
 * @internal
 */
export interface XmlElement {
    readonly name: string;
    readonly attrs: Readonly<Record<string, string>>;
    readonly children: XmlElement[];
    /** The element's character data, its children's left out, entities expanded. */
    text: string;
}

/**
 * Where a file stops being XML the reader can follow: the line, and what was found there (for a log).
 * @internal
 */
export class XmlError extends Error {
    readonly line: number;
    constructor(line: number, what: string) {
        super(what);
        this.line = line;
    }
}

/**
 * The file's text: the encoding its declaration names (UTF-8 and ISO-8859-1 / Windows-1252 read), UTF-8 if none.
 * @internal
 */
export function decodeXml(bytes: Uint8Array): string {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 256)));
    const declared = /^\uFEFF?<\?xml[^>]*\bencoding\s*=\s*["']([A-Za-z0-9._-]+)["']/.exec(head.replace(/^\u00EF\u00BB\u00BF/, ''))?.[1]?.toLowerCase();
    const latin = declared !== undefined && /^(iso-8859-1|latin1|latin-1|windows-1252|cp1252|us-ascii|ascii)$/.test(declared);
    const text = new TextDecoder(latin ? 'windows-1252' : 'utf-8').decode(bytes);
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

const ENTITIES: Readonly<Record<string, string>> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** `s` with the predefined entities and character references expanded; an unknown entity is an error. */
function unescape(s: string, at: number): string {
    if (s.indexOf('&') < 0) return s;
    return s.replace(/&(#x[0-9A-Fa-f]+|#[0-9]+|[A-Za-z]+);?/g, (whole, e: string) => {
        if (!whole.endsWith(';')) throw new XmlFault(at, /* internal */ `an ampersand not followed by an entity (${whole})`);
        if (e[0] === '#') {
            const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            if (!(code >= 0 && code <= 0x10ffff)) throw new XmlFault(at, /* internal */ `a character reference out of range (${whole})`);
            return String.fromCodePoint(code);
        }
        const v = ENTITIES[e];
        if (v === undefined) throw new XmlFault(at, /* internal */ `an entity XML does not predefine: &${e};`);
        return v;
    });
}

const NAME_END = /[\s/>=]/;

/**
 * The root element of `text`. Throws {@link XmlError} where the text is not well formed.
 * @internal
 */
export function parseXml(text: string): XmlElement {
    try {
        return parseXmlText(text);
    } catch (e) {
        if (e instanceof XmlFault) throw new XmlError(lineAt(text, e.at), e.message);
        throw e;
    }
}

/** A fault at a character offset, turned into a line by {@link parseXml}. */
class XmlFault extends Error {
    readonly at: number;
    constructor(at: number, what: string) {
        super(what);
        this.at = at;
    }
}

function lineAt(text: string, at: number): number {
    let line = 1;
    for (let k = text.indexOf('\n'); k >= 0 && k < at; k = text.indexOf('\n', k + 1)) line++;
    return line;
}

function parseXmlText(text: string): XmlElement {
    const stack: XmlElement[] = [];
    let root: XmlElement | undefined;
    let i = 0;
    const n = text.length;
    const pending: string[] = [];
    const flushText = () => {
        if (!pending.length) return;
        const top = stack[stack.length - 1];
        const s = pending.join('');
        pending.length = 0;
        if (top) top.text += s;
        else if (s.trim()) throw new XmlFault(i, /* internal */ 'text outside the root element');
    };
    while (i < n) {
        const lt = text.indexOf('<', i);
        if (lt < 0) { pending.push(unescape(text.slice(i), i)); i = n; break; }
        if (lt > i) pending.push(unescape(text.slice(i, lt), i));
        const c = text.charCodeAt(lt + 1);
        if (c === 0x3f /* ? */) {
            const end = text.indexOf('?>', lt + 2);
            if (end < 0) throw new XmlFault(i, /* internal */ 'a processing instruction that does not end');
            i = end + 2;
        } else if (text.startsWith('<!--', lt)) {
            const end = text.indexOf('-->', lt + 4);
            if (end < 0) throw new XmlFault(i, /* internal */ 'a comment that does not end');
            i = end + 3;
        } else if (text.startsWith('<![CDATA[', lt)) {
            const end = text.indexOf(']]>', lt + 9);
            if (end < 0) throw new XmlFault(i, /* internal */ 'a CDATA section that does not end');
            pending.push(text.slice(lt + 9, end));
            i = end + 3;
        } else if (text.startsWith('<!DOCTYPE', lt)) {
            // Skipped whole, internal subset included: its entities are never defined, so never expanded.
            let depth = 0, j = lt + 9;
            for (; j < n; j++) {
                const ch = text[j];
                if (ch === '[') depth++;
                else if (ch === ']') depth--;
                else if (ch === '>' && depth <= 0) break;
            }
            if (j >= n) throw new XmlFault(i, /* internal */ 'a document type declaration that does not end');
            i = j + 1;
        } else if (c === 0x2f /* / */) {
            const end = text.indexOf('>', lt + 2);
            if (end < 0) throw new XmlFault(i, /* internal */ 'an end tag that does not close');
            const name = text.slice(lt + 2, end).trim();
            flushText();
            const top = stack.pop();
            if (!top || top.name !== name) throw new XmlFault(i, /* internal */ `an end tag </${name}> that matches no open element`);
            i = end + 1;
        } else {
            flushText();
            let j = lt + 1;
            while (j < n && !NAME_END.test(text[j])) j++;
            const name = text.slice(lt + 1, j);
            if (!name) throw new XmlFault(i, /* internal */ 'a "<" that starts no tag');
            const attrs: Record<string, string> = {};
            for (;;) {
                while (j < n && /\s/.test(text[j])) j++;
                if (j >= n) throw new XmlFault(i, /* internal */ `a tag <${name}> that does not close`);
                if (text[j] === '>') { j++; break; }
                if (text[j] === '/' && text[j + 1] === '>') { j += 2; break; }
                const a0 = j;
                while (j < n && !NAME_END.test(text[j])) j++;
                const an = text.slice(a0, j);
                while (j < n && /\s/.test(text[j])) j++;
                if (text[j] !== '=' || !an) throw new XmlFault(i, /* internal */ `an attribute of <${name}> with no value`);
                j++;
                while (j < n && /\s/.test(text[j])) j++;
                const q = text[j];
                if (q !== '"' && q !== "'") throw new XmlFault(i, /* internal */ `an attribute ${an} of <${name}> not in quotes`);
                const e = text.indexOf(q, j + 1);
                if (e < 0) throw new XmlFault(i, /* internal */ `an attribute ${an} of <${name}> that does not end`);
                attrs[an] = unescape(text.slice(j + 1, e), j);
                j = e + 1;
            }
            const el: XmlElement = { name, attrs, children: [], text: '' };
            const parent = stack[stack.length - 1];
            if (parent) parent.children.push(el);
            else if (root) throw new XmlFault(i, /* internal */ 'a second root element');
            else root = el;
            if (text[j - 2] !== '/') stack.push(el);
            i = j;
        }
    }
    flushText();
    if (stack.length) throw new XmlFault(i, /* internal */ `an element <${stack[stack.length - 1].name}> that is never closed`);
    if (!root) throw new XmlFault(i, /* internal */ 'no root element');
    return root;
}

/**
 * An element's name without its prefix.
 * @internal
 */
export function localName(el: XmlElement): string {
    const k = el.name.indexOf(':');
    return k < 0 ? el.name : el.name.slice(k + 1);
}

/**
 * The children of `el` named `name` (unprefixed: in the file's own namespace).
 * @internal
 */
export function childrenNamed(el: XmlElement, name: string): XmlElement[] {
    return el.children.filter((c) => c.name === name);
}

/**
 * The first child of `el` named `name`, if any.
 * @internal
 */
export function childNamed(el: XmlElement, name: string): XmlElement | undefined {
    return el.children.find((c) => c.name === name);
}
