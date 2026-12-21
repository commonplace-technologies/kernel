/**
 * The `ifc` suite's lossless checks (scripts/corpus/worker.ts), on the
 * source document `readIfc` returns beside the bodies:
 *
 * - `document`: nothing missing (the document holds every entity the
 *   file's text numbers, counted from the text alone), the round trip
 *   (written back out and read again, the same entities with the same
 *   numbers and values), and every element accounted for (each product
 *   with a shape, of a class the reader does not leave out by design, is
 *   in `elements`, with bodies or with the reasons it has none);
 * - `attributes`: each product's property sets, quantity sets, materials,
 *   type, spatial container and classification codes, read with the
 *   document's lookup functions, against IfcOpenShell's reading of the
 *   same file (test-models/corpus/ifc/attributes/<id>.json, made by
 *   scripts/corpus/ifc-attributes.py, whose forms these follow exactly).
 */
import { createHash } from 'node:crypto';
import { readIfcDocument, type IfcDocument, type IfcPlainValue, type IfcProperty, type IfcQuantity, type IfcReadResult } from '@commonplace-technologies/kernel-ifc';
import type { StepOutcome } from './measure';

type Read = Extract<IfcReadResult, { ok: true }>;

/** Entities read back at a time in the round trip. */
const ROUND_TRIP_CHUNK = 50_000;

/**
 * Entity numbers the file's text defines (`#12=` at the start of a
 * statement), read from the text alone: statement by statement, past
 * strings and comments, with no parser of the kernel's.
 */
function numbersInText(text: string): Set<number> {
    const out = new Set<number>();
    const data = /\bDATA\s*;/.exec(text);
    let i = data ? data.index + data[0].length : 0;
    const n = text.length;
    const skipSpace = () => {
        for (;;) {
            while (i < n && /\s/.test(text[i])) i++;
            if (text.startsWith('/*', i)) { const end = text.indexOf('*/', i + 2); i = end < 0 ? n : end + 2; continue; }
            return;
        }
    };
    while (i < n) {
        skipSpace();
        const head = /^#(\d+)\s*=/.exec(text.slice(i, i + 32));
        if (head) out.add(Number(head[1]));
        // To the statement's end: a `;` outside strings and comments.
        while (i < n && text[i] !== ';') {
            if (text[i] === "'") { i++; while (i < n && !(text[i] === "'" && text[i + 1] !== "'")) i += text[i] === "'" ? 2 : 1; i++; }
            else if (text.startsWith('/*', i)) { const end = text.indexOf('*/', i + 2); i = end < 0 ? n : end + 2; }
            else i++;
        }
        i++;
    }
    return out;
}

/** The `document` step (see the module comment). */
export async function documentStep(bytes: Uint8Array, read: Read): Promise<StepOutcome> {
    const doc = read.document;
    if (!doc) return { status: 'wrong', detail: 'no document' };
    const problems: string[] = [];
    // Nothing missing.
    const inText = numbersInText(new TextDecoder().decode(bytes));
    const missing = [...inText].filter((n) => !doc.entity(n));
    const extra = doc.entityCount - (inText.size - missing.length);
    if (missing.length) problems.push(`${missing.length} entities missing (first #${missing[0]})`);
    if (extra) problems.push(`${extra} entities the text does not number`);
    if (!doc.header.schemas.length) problems.push('no header schema');
    // The round trip, a chunk of entities at a time: a second whole document of a large file would double the memory the run holds.
    const written = doc.toPart21();
    const head = written.slice(0, written.indexOf('\nDATA;\n') + 7);
    const lines = written.slice(head.length, written.lastIndexOf('\nENDSEC;')).split('\n');
    let differ = 0, first = 0, count = 0, failed = '';
    for (let at = 0; at < lines.length && !failed; at += ROUND_TRIP_CHUNK) {
        const again = await readIfcDocument(new TextEncoder().encode(`${head}${lines.slice(at, at + ROUND_TRIP_CHUNK).join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`));
        if (!again.ok) { failed = again.error.message; break; }
        if (at === 0 && JSON.stringify(again.document.header.entries) !== JSON.stringify(doc.header.entries)) problems.push('written back, the header differs');
        count += again.document.entityCount;
        for (const id of again.document.ids()) {
            if (JSON.stringify(again.document.entity(id)) !== JSON.stringify(doc.entity(id))) { differ++; first ||= id; }
        }
    }
    if (failed) problems.push(`written back, it does not read: ${failed}`);
    else if (count !== doc.entityCount) problems.push(`written back, ${count} entities for ${doc.entityCount}`);
    if (differ) problems.push(`written back, ${differ} entities differ (first #${first})`);
    // Every element accounted for.
    const skipped = new Set(Object.keys(read.stats.skipped).map((c) => c.toUpperCase()));
    const shaped = new Set<number>();
    for (const id of doc.ids()) {
        const e = doc.entity(id)!;
        const shape = e.attributes[6];
        if (e.attributes.length >= 7 && shape?.kind === 'ref' && doc.entity(shape.id)?.type === 'IFCPRODUCTDEFINITIONSHAPE' && !skipped.has(e.type)) shaped.add(id);
    }
    const listed = new Set(read.elements.map((e) => e.entity));
    const unlisted = [...shaped].filter((id) => !listed.has(id));
    // An alignment's axis may be held by the layouts it nests rather than by the alignment itself: listed with that wire as its body.
    const nestedAxis = new Set(read.elements.filter((e) => e.ifcClass === 'IfcAlignment' && e.bodies.length).map((e) => e.entity));
    const unshaped = [...listed].filter((id) => !shaped.has(id) && !nestedAxis.has(id));
    if (unlisted.length) problems.push(`${unlisted.length} elements with a shape not in the result (first #${unlisted[0]})`);
    if (unshaped.length) problems.push(`${unshaped.length} elements in the result with no shape (first #${unshaped[0]})`);
    const bare = read.elements.filter((e) => !e.bodies.length);
    const unexplained = bare.filter((e) => !e.refused.length);
    if (unexplained.length) problems.push(`${unexplained.length} elements with no body and no reason (first #${unexplained[0].entity})`);
    const detail = `${doc.entityCount} entities, written back alike; ${read.elements.length} elements, ${bare.length} with no body`;
    return problems.length ? { status: 'wrong', detail: `${problems.join('; ')} (${detail})` } : { status: 'ok', detail };
}

/** The six forms, in this order (as scripts/corpus/ifc-attributes.py writes them). */
const FACETS = ['psets', 'qtos', 'materials', 'type', 'container', 'classes'] as const;

type Form = null | boolean | number | string | Form[] | { [k: string]: Form };

/** A value in the form both sides write: numbers in millionths, rounded half up; past 1e9, six-digit scientific. */
function canon(v: Form | undefined): Form {
    if (v === undefined || v === null || typeof v === 'boolean' || typeof v === 'string') return v ?? null;
    if (typeof v === 'number') {
        if (Math.abs(v) >= 1e9) return v.toExponential(6).replace(/e([+-])0*(\d)/, 'e$1$2');
        return Math.floor(v * 1e6 + 0.5);
    }
    if (Array.isArray(v)) return v.map(canon);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, canon(x)]));
}

/** JSON with keys sorted at every level and no spaces, as Python's `json.dumps(sort_keys=True, separators=(",", ":"))`. */
function sortedJson(v: Form): string {
    if (Array.isArray(v)) return `[${v.map(sortedJson).join(',')}]`;
    if (v !== null && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${sortedJson(v[k])}`).join(',')}}`;
    return JSON.stringify(v);
}

function digest(form: Form): string {
    if (form === null || (Array.isArray(form) && !form.length) || (typeof form === 'object' && !Array.isArray(form) && !Object.keys(form).length)) return '';
    return createHash('sha1').update(sortedJson(canon(form)), 'utf8').digest('hex').slice(0, 8);
}

const plain = (v: IfcPlainValue): Form => (v !== null && typeof v === 'object' && !Array.isArray(v) ? `#${v.entity}` : Array.isArray(v) ? v.map(plain) : v);

function propertyForm(p: IfcProperty): Form | undefined {
    switch (p.kind) {
        case 'single': return plain(p.value);
        case 'enumerated': case 'list': return p.value === null ? [] : plain(p.value);
        case 'bounded': case 'table': case 'reference': return p.kind;
        case 'complex': return { properties: Object.fromEntries((p.properties ?? []).flatMap((q) => { const f = propertyForm(q); return f === undefined ? [] : [[q.name, f]]; })) };
        default: return undefined;
    }
}

function quantityForm(q: IfcQuantity): Form | undefined {
    if (q.kind === 'complex') return { quantities: Object.fromEntries((q.quantities ?? []).flatMap((x) => { const f = quantityForm(x); return f === undefined ? [] : [[x.name, f]]; })) };
    return q.kind === 'other' ? undefined : q.value;
}

/** One product's six forms from the document's lookup functions. */
export function attributeForms(doc: IfcDocument, globalId: string): Record<(typeof FACETS)[number], Form> {
    // A type's sets first, then the product's own over them.
    const merged = <S extends { name: string; source: string }, I>(sets: S[], items: (s: S) => I[], name: (i: I) => string, form: (i: I) => Form | undefined) => {
        const out: Record<string, Record<string, Form>> = {};
        for (const s of [...sets.filter((x) => x.source === 'type'), ...sets.filter((x) => x.source !== 'type')]) {
            const into = (out[s.name] ??= {});
            for (const i of items(s)) { const f = form(i); if (f !== undefined) into[name(i)] = f; }
        }
        return out;
    };
    const psets = merged(doc.propertySets(globalId), (s) => s.properties, (p) => p.name, propertyForm);
    const qtos = merged(doc.quantities(globalId), (s) => s.quantities, (q) => q.name, quantityForm);
    const mats = doc.materials(globalId);
    const chosen = mats.find((m) => m.source === 'occurrence') ?? mats.find((m) => m.source === 'type');
    const classes = doc.classifications(globalId).filter((c) => c.source === 'occurrence').map((c) => {
        const type = doc.entity(c.entity)?.type;
        return type === 'IFCCLASSIFICATIONREFERENCE' ? c.identification : type === 'IFCCLASSIFICATION' ? `system:${c.system}` : null;
    });
    classes.sort((a, b) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : a > b ? 1 : 0));
    return {
        psets, qtos,
        materials: chosen ? chosen.items.map((i) => i.material) : [],
        type: doc.typeOf(globalId)?.globalId ?? null,
        container: doc.containedIn(globalId).find((p) => p.via === 'contained')?.globalId ?? null,
        classes,
    };
}

/** IfcOpenShell's digests of one file's products (scripts/corpus/ifc-attributes.py). */
export interface AttributeReference {
    facets: string[];
    empty: string[];
    products: Record<string, string[]>;
}

/** The `attributes` step (see the module comment). */
export function attributesStep(read: Read, reference: AttributeReference, setAside: Record<string, string> = {}): StepOutcome {
    const doc = read.document;
    if (!doc) return { status: 'wrong', detail: 'no document' };
    if (reference.facets.join() !== FACETS.join()) return { status: 'unchecked', detail: `the reference's facets are ${reference.facets.join(', ')}` };
    const rows: [string, string[]][] = [...Object.entries(reference.products), ...reference.empty.map((g): [string, string[]] => [g, FACETS.map(() => '')])];
    let agree = 0, aside = 0;
    const byFacet: Record<string, number> = {};
    let first = '';
    for (const [guid, want] of rows) {
        if (guid in setAside) { aside++; continue; }
        if (!doc.byGlobalId(guid)) { byFacet.missing = (byFacet.missing ?? 0) + 1; first ||= `${guid} not in the document`; continue; }
        const forms = attributeForms(doc, guid);
        const off = FACETS.filter((f, i) => digest(forms[f]) !== want[i]);
        if (!off.length) { agree++; continue; }
        for (const f of off) byFacet[f] = (byFacet[f] ?? 0) + 1;
        first ||= `${guid} ${off.join(', ')}`;
    }
    const wrong = rows.length - aside - agree;
    const parts = [`${agree} of ${rows.length - aside} products agree`];
    if (wrong) parts.push(`${wrong} differ (${Object.entries(byFacet).map(([f, n]) => `${f} ${n}`).join(', ')}; first ${first})`);
    if (aside) parts.push(`${aside} set aside (attributes-set-aside.json)`);
    return { status: wrong ? 'wrong' : rows.length ? 'ok' : 'unchecked', detail: parts.join(', '), agree };
}
