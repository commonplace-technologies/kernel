/**
 * An IFC file's source document: every entity in the file and its header,
 * as parsed, read-only. The kernel's bodies hold geometry alone; this is
 * the rest of the file (property sets, quantities, materials, types,
 * spatial structure, classifications, and every other entity), kept so
 * that an import loses nothing. An application joins the two by each
 * element's GlobalId.
 *
 * The document does not keep the file's text: it holds the parsed values
 * only, and writes them back out entity for entity (`toPart21`). What a
 * write-back does not keep is whitespace, comments, the order of entities
 * in the file, and each number's exact spelling (`1.E-05` comes back as
 * `0.00001`), so a written-back file is equivalent to the source, not the
 * same bytes.
 *
 * The lookup functions (`ifcLookups.ts`) follow the relationship entities
 * that point at an element, and return what they find as plain values.
 * @internal
 */
import { readStepFile, type StepFile, type StepValue } from '@commonplace-technologies/kernel/step-support';
import { georeferenceOf, type IfcGeoreference } from './ifcGeoreference';
import {
    IfcLookups, type IfcClassificationInfo, type IfcMaterialInfo, type IfcPlace, type IfcPropertySetInfo, type IfcQuantitySetInfo, type IfcRootInfo,
} from './ifcLookups';
import type { Refusal } from '@commonplace-technologies/kernel/step-support';
import { refusalFields } from '@commonplace-technologies/kernel/step-support';

/**
 * A value in an entity, as the file states it, tagged by `kind`: `null`
 * (`$`), `derived` (`*`), a reference to another entity by its number, a
 * string (decoded), a number (`int` when written without a point or
 * exponent), an enumeration (`.T.`, `.ELEMENT.`, upper case), a binary
 * (hex digits), a typed value (`IFCLABEL('x')`) or a list.
 * @internal
 */
export type IfcValue =
    | {
        /** Left unset (`$`). */
        readonly kind: 'null';
        /**
         * The earlier name of `kind`, kept until 0.2.0.
         * @deprecated Use `kind`.
         */
        readonly k: 'null';
    }
    | {
        /** Derived from other values (`*`). */
        readonly kind: 'derived';
        /**
         * The earlier name of `kind`, kept until 0.2.0.
         * @deprecated Use `kind`.
         */
        readonly k: 'derived';
    }
    | {
        /** A reference to another entity, by its number. */
        readonly kind: 'ref';
        /** The referenced entity's number. */
        readonly id: number;
        /**
         * The earlier name of `kind`, kept until 0.2.0.
         * @deprecated Use `kind`.
         */
        readonly k: 'ref';
    }
    | {
        /** A string. */
        readonly kind: 'str';
        /** The string, with its escapes decoded. */
        readonly v: string;
        /**
         * The earlier name of `kind`, kept until 0.2.0.
         * @deprecated Use `kind`.
         */
        readonly k: 'str';
    }
    | {
        /** A number. */
        readonly kind: 'num';
        /** The number. */
        readonly v: number;
        /** Whether the file wrote it as an integer. */
        readonly int: boolean;
        /**
         * The earlier name of `kind`, kept until 0.2.0.
         * @deprecated Use `kind`.
         */
        readonly k: 'num';
    }
    | {
        /** An enumeration value (`.T.`, `.UNSPECIFIED.`). */
        readonly kind: 'enum';
        /** The value's name, without its dots. */
        readonly v: string;
        /**
         * The earlier name of `kind`, kept until 0.2.0.
         * @deprecated Use `kind`.
         */
        readonly k: 'enum';
    }
    | {
        /** A binary value. */
        readonly kind: 'bin';
        /** The value's hexadecimal digits, as written. */
        readonly v: string;
        /**
         * The earlier name of `kind`, kept until 0.2.0.
         * @deprecated Use `kind`.
         */
        readonly k: 'bin';
    }
    | {
        /** A value wrapped in its type (`IFCLENGTHMEASURE(2.5)`). */
        readonly kind: 'typed';
        /** The type name, upper case. */
        readonly type: string;
        /** The wrapped values. */
        readonly arguments: readonly IfcValue[];
        /**
         * The earlier name of `arguments`, kept until 0.2.0.
         * @deprecated Use `arguments`.
         */
        readonly args: readonly IfcValue[];
        /**
         * The earlier name of `kind`, kept until 0.2.0.
         * @deprecated Use `kind`.
         */
        readonly k: 'typed';
    }
    | {
        /** A list. */
        readonly kind: 'list';
        /** The list's values, in order. */
        readonly items: readonly IfcValue[];
        /**
         * The earlier name of `kind`, kept until 0.2.0.
         * @deprecated Use `kind`.
         */
        readonly k: 'list';
    };

/** Each value answers to `k` and `args`, its earlier names (until 0.2.0), from here: they are not keys. */
const VALUE = Object.freeze(Object.create(Object.prototype, {
    k: { get(this: { kind: string }) { return this.kind; } },
    args: { get(this: { arguments?: readonly IfcValue[] }) { return this.arguments; } },
})) as object;

/** Distributes `Omit` over each variant of a union. */
type WithoutEarlier<V> = V extends unknown ? Omit<V, 'k' | 'args'> : never;

/** A value of the document, from its fields. */
const valueOf = (fields: WithoutEarlier<IfcValue>): IfcValue => Object.assign(Object.create(VALUE) as object, fields) as IfcValue;

/** A value again as the document holds it, after a worker handed it over as plain data (its prototype gone). */
function revived(v: IfcValue): IfcValue {
    if (Object.getPrototypeOf(v) === VALUE) return v;
    if (v.kind === 'typed') return valueOf({ kind: 'typed', type: v.type, arguments: v.arguments.map(revived) });
    if (v.kind === 'list') return valueOf({ kind: 'list', items: v.items.map(revived) });
    return valueOf(v);
}

/**
 * One entity: its number in the file (the `n` of `#n=`), its type as the file writes
 * it (upper case: `IFCWALL`), and its attributes by position. A complex
 * instance (`#7=(A() B())`) also has `parts`, each partial type and its
 * attributes; its `type` and `attributes` are the first part's.
 * @internal
 */
export interface IfcEntity {
    /** The entity's number in the file (the `n` of `#n=`). */
    readonly id: number;
    /** The entity's type as the file writes it, upper case (`IFCWALL`). */
    readonly type: string;
    /** Its attributes, by position. */
    readonly attributes: readonly IfcValue[];
    /** A complex instance's partial types, each with its attributes. Absent on a simple instance. */
    readonly parts?: readonly {
        /** The partial type, upper case. */
        readonly type: string;
        /** The part's attributes, by position. */
        readonly attributes: readonly IfcValue[];
        /** The earlier name of `attributes`, kept until 0.2.0. @deprecated Use `attributes`. */
        readonly args: readonly IfcValue[];
    }[];
    /** The earlier name of `attributes`, kept until 0.2.0. @deprecated Use `attributes`. */
    readonly args: readonly IfcValue[];
}

type IfcPart = NonNullable<IfcEntity['parts']>[number];

/** A partial type or header entry, still answering to `args` (until 0.2.0) from its class, not as a key. */
class PartRecord implements IfcPart {
    readonly type: string;
    readonly attributes: readonly IfcValue[];
    constructor(type: string, attributes: readonly IfcValue[]) {
        this.type = type;
        this.attributes = attributes;
    }
    get args(): readonly IfcValue[] { return this.attributes; }
}

/** An entity, still answering to `args` (until 0.2.0) from its class, not as a key. */
class EntityRecord implements IfcEntity {
    readonly id: number;
    readonly type: string;
    readonly attributes: readonly IfcValue[];
    declare readonly parts?: readonly IfcPart[];
    constructor(id: number, type: string, attributes: readonly IfcValue[], parts?: readonly IfcPart[]) {
        this.id = id;
        this.type = type;
        this.attributes = attributes;
        if (parts) this.parts = parts;
    }
    get args(): readonly IfcValue[] { return this.attributes; }
}

type PlainPart = { readonly type: string; readonly attributes: readonly IfcValue[] };
const partRecord = (p: PlainPart): IfcPart => new PartRecord(p.type, p.attributes);

/**
 * The file's header: `FILE_DESCRIPTION`, `FILE_NAME` and `FILE_SCHEMA` as
 * plain strings where the standard gives them, and every header entry as
 * parsed (`entries`), these three included.
 * @internal
 */
export interface IfcHeader {
    /** `FILE_DESCRIPTION`'s description strings. */
    readonly description: readonly string[];
    /** `FILE_DESCRIPTION`'s implementation level. */
    readonly implementationLevel: string;
    /** `FILE_NAME`'s name. */
    readonly name: string;
    /** When the file was written, as `FILE_NAME` states it. */
    readonly timeStamp: string;
    /** `FILE_NAME`'s authors. */
    readonly author: readonly string[];
    /** `FILE_NAME`'s organizations. */
    readonly organization: readonly string[];
    /** `FILE_NAME`'s preprocessor version. */
    readonly preprocessorVersion: string;
    /** The program that wrote the file, as `FILE_NAME` states it. */
    readonly originatingSystem: string;
    /** `FILE_NAME`'s authorization. */
    readonly authorization: string;
    /** The schemas `FILE_SCHEMA` names. */
    readonly schemas: readonly string[];
    /** Every header entry as parsed, these three included. */
    readonly entries: readonly {
        /** The entry's type, upper case (`FILE_NAME`). */
        readonly type: string;
        /** The entry's attributes, by position. */
        readonly attributes: readonly IfcValue[];
        /** The earlier name of `attributes`, kept until 0.2.0. @deprecated Use `attributes`. */
        readonly args: readonly IfcValue[];
    }[];
}

const strOf = (v: IfcValue | undefined): string => (v?.kind === 'str' ? v.v : '');
const strsOf = (v: IfcValue | undefined): string[] => (v?.kind === 'list' ? v.items.map(strOf) : v?.kind === 'str' ? [v.v] : []);

/**
 * A copy of a name the document holds on its own: a name parsed from the
 * file can be a slice of the file's text, and one slice kept would keep
 * all of the text. (A string value is decoded into a new string already.)
 */
function own(s: string): string {
    return s.split('').join('');
}

/**
 * The document's values, each held once: names (types, enumerations) on
 * their own (see {@link own}), and every null, derived value, number,
 * enumeration and reference shared by all the places that hold the same
 * one. Values are read-only, so sharing them is safe, and a building's
 * files repeat the same few numbers and references many times over.
 */
class Values {
    private readonly names = new Map<string, string>();
    private readonly reals = new Map<number, IfcValue>();
    private readonly ints = new Map<number, IfcValue>();
    private readonly enums = new Map<string, IfcValue>();
    private readonly refs = new Map<number, IfcValue>();
    private readonly nil = valueOf({ kind: 'null' });
    private readonly star = valueOf({ kind: 'derived' });

    name(s: string): string {
        let n = this.names.get(s);
        if (n === undefined) { n = own(s); this.names.set(n, n); }
        return n;
    }

    value(v: StepValue): IfcValue {
        switch (v.k) {
            case 'null': return this.nil;
            case 'derived': return this.star;
            case 'num': {
                // Map keys do not tell -0 from 0: a negative zero is held as it is.
                if (Object.is(v.v, -0)) return valueOf({ kind: 'num', v: v.v, int: v.int });
                const map = v.int ? this.ints : this.reals;
                let n = map.get(v.v);
                if (!n) { n = valueOf({ kind: 'num', v: v.v, int: v.int }); map.set(v.v, n); }
                return n;
            }
            case 'ref': {
                let r = this.refs.get(v.id);
                if (!r) { r = valueOf({ kind: 'ref', id: v.id }); this.refs.set(v.id, r); }
                return r;
            }
            case 'enum': {
                let e = this.enums.get(v.v);
                if (!e) { const name = this.name(v.v); e = valueOf({ kind: 'enum', v: name }); this.enums.set(name, e); }
                return e;
            }
            case 'bin': return valueOf({ kind: 'bin', v: own(v.v) });
            case 'str': return valueOf({ kind: 'str', v: v.v });
            case 'typed': return valueOf({ kind: 'typed', type: this.name(v.type), arguments: v.args.map((a) => this.value(a)) });
            case 'list': return valueOf({ kind: 'list', items: v.items.map((a) => this.value(a)) });
        }
    }
}

/**
 * An {@link IfcDocument} as plain data (see {@link IfcDocument.toParts}).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface IfcDocumentParts {
    /** The schema the file names (`IFC4`), upper case. */
    readonly schema: string;
    /** The file's header. */
    readonly header: IfcHeader;
    /** Every entity of the file. */
    readonly entities: readonly IfcEntity[];
}

/** GlobalIds: the first attribute of every rooted entity (an IfcRoot's GlobalId is a 22-character string). */
function guidsOf(entities: Map<number, IfcEntity>): Map<string, number> {
    const guids = new Map<string, number>();
    for (const e of entities.values()) {
        const g = e.attributes[0];
        if (g?.kind === 'str' && g.v.length === 22 && !guids.has(g.v)) guids.set(g.v, e.id);
    }
    return guids;
}

/**
 * The source document of one IFC file (see the module comment).
 * @internal
 */
export class IfcDocument {
    /** The schema the file names (`IFC4`), upper case. */
    readonly schema: string;
    /** The file's header. */
    readonly header: IfcHeader;
    private readonly entities: Map<number, IfcEntity>;
    private readonly classes: Map<string, number[]>;
    private readonly guids: Map<string, number>;
    private inverse: Map<number, number[]> | null = null;
    private lookups: IfcLookups | null = null;

    /**
     * The document of a parsed file: every instance's values are read now,
     * and the file's text is not kept. Or a document again from its
     * {@link IfcDocument.toParts} (a read on a worker hands it over so).
     */
    constructor(file: StepFile | IfcDocumentParts) {
        this.entities = new Map();
        this.classes = new Map();
        const add = (e: { readonly id: number; readonly type: string; readonly attributes: readonly IfcValue[]; readonly parts?: readonly PlainPart[] }) => {
            const entity = new EntityRecord(e.id, e.type, e.attributes, e.parts?.map(partRecord));
            this.entities.set(entity.id, entity);
            for (const t of entity.parts ? entity.parts.map((p) => p.type) : [entity.type]) {
                const list = this.classes.get(t);
                if (list) list.push(entity.id);
                else this.classes.set(t, [entity.id]);
            }
        };
        if (!('ids' in file)) {
            for (const e of file.entities) {
                add({ id: e.id, type: e.type, attributes: e.attributes.map(revived), parts: e.parts?.map((p) => ({ type: p.type, attributes: p.attributes.map(revived) })) });
            }
            this.guids = guidsOf(this.entities);
            this.header = { ...file.header, entries: file.header.entries.map((h) => new PartRecord(h.type, h.attributes.map(revived))) };
            this.schema = file.schema;
            return;
        }
        const values = new Values();
        const name = (s: string) => values.name(s);
        for (const id of file.ids()) {
            const e = file.get(id)!;
            add(e.parts
                ? { id, type: name(e.type), attributes: e.args.map((a) => values.value(a)), parts: e.parts.map((p) => ({ type: name(p.type), attributes: p.args.map((a) => values.value(a)) })) }
                : { id, type: name(e.type), attributes: e.args.map((a) => values.value(a)) });
        }
        this.guids = guidsOf(this.entities);
        const entries = file.header().map((h) => new PartRecord(name(h.type), h.args.map((a) => values.value(a))));
        const of = (type: string) => entries.find((h) => h.type === type)?.attributes ?? [];
        const [description, level] = of('FILE_DESCRIPTION');
        const [fname, stamp, author, org, pre, origin, auth] = of('FILE_NAME');
        this.header = {
            description: strsOf(description), implementationLevel: strOf(level),
            name: strOf(fname), timeStamp: strOf(stamp), author: strsOf(author), organization: strsOf(org),
            preprocessorVersion: strOf(pre), originatingSystem: strOf(origin), authorization: strOf(auth),
            schemas: strsOf(of('FILE_SCHEMA')[0]), entries,
        };
        this.schema = this.header.schemas.find((s) => s.toUpperCase().startsWith('IFC'))?.toUpperCase() ?? '';
    }

    /** The document as plain data, for {@link IfcDocument}'s constructor to build again (on the other side of a worker). */
    toParts(): IfcDocumentParts {
        return { schema: this.schema, header: this.header, entities: [...this.entities.values()] };
    }

    /** How many entities the file has. */
    get entityCount(): number {
        return this.entities.size;
    }

    /** The earlier name of `entityCount`, kept until 0.2.0. @deprecated Use `entityCount`. */
    get size(): number {
        return this.entityCount;
    }

    /** The entity numbered `id` (`#id` in the file), or undefined. */
    entity(id: number): IfcEntity | undefined {
        return this.entities.get(id);
    }

    /** Every entity number, in ascending order. */
    ids(): number[] {
        return [...this.entities.keys()].sort((a, b) => a - b);
    }

    /** Every type the file has an entity of (upper case; a complex instance's partial types each). */
    types(): string[] {
        return [...this.classes.keys()];
    }

    /** The entities of one type (`IFCWALL` or `IfcWall`), exactly that type (not its subtypes), in ascending number. */
    ofType(type: string): IfcEntity[] {
        return (this.classes.get(type.toUpperCase()) ?? []).map((id) => this.entities.get(id)!).sort((a, b) => a.id - b.id);
    }

    /** The entity whose GlobalId is `globalId` (the first, where a file repeats one), or undefined. */
    byGlobalId(globalId: string): IfcEntity | undefined {
        const id = this.guids.get(globalId);
        return id === undefined ? undefined : this.entities.get(id);
    }

    /**
     * The entities that refer to entity `id` in any attribute, in ascending
     * number: this is how IFC attaches data to an element (every
     * relationship that names it). Made on first use.
     */
    referencedBy(id: number): number[] {
        if (!this.inverse) {
            const inv = new Map<number, number[]>();
            const visit = (from: number, v: IfcValue) => {
                if (v.kind === 'ref') {
                    const list = inv.get(v.id);
                    if (!list) inv.set(v.id, [from]);
                    else if (list[list.length - 1] !== from) list.push(from);
                } else if (v.kind === 'list') for (const x of v.items) visit(from, x);
                else if (v.kind === 'typed') for (const x of v.arguments) visit(from, x);
            };
            for (const id of this.ids()) {
                const e = this.entities.get(id)!;
                for (const part of e.parts ?? [e]) for (const a of part.attributes) visit(id, a);
            }
            this.inverse = inv;
        }
        return this.inverse.get(id) ?? [];
    }

    private get lookup(): IfcLookups {
        return (this.lookups ??= new IfcLookups(this));
    }

    /** The element's property sets, its own then its type's (`ifcLookups.ts`). */
    propertySets(globalId: string): IfcPropertySetInfo[] {
        return this.lookup.propertySets(globalId);
    }

    /** The element's quantity sets, its own then its type's. */
    quantities(globalId: string): IfcQuantitySetInfo[] {
        return this.lookup.quantities(globalId);
    }

    /** The element's material associations, its own then its type's. */
    materials(globalId: string): IfcMaterialInfo[] {
        return this.lookup.materials(globalId);
    }

    /** The element's type object, or null. */
    typeOf(globalId: string): IfcRootInfo | null {
        return this.lookup.typeOf(globalId);
    }

    /** Where the element stands, nearest first, up to the project. */
    containedIn(globalId: string): IfcPlace[] {
        return this.lookup.containedIn(globalId);
    }

    /** The element's classification references, its own then its type's. */
    classifications(globalId: string): IfcClassificationInfo[] {
        return this.lookup.classifications(globalId);
    }

    /** Where the model stands on the earth, as the file states it (`ifcGeoreference.ts`). Nothing is applied to the bodies. */
    georeference(): IfcGeoreference {
        return georeferenceOf(this);
    }

    /**
     * The document as an ISO 10303-21 file: the header, then every entity
     * in ascending number. Reading it gives the same entities, numbers and
     * values (see the module comment for what it does not keep).
     */
    toPart21(): string {
        const out: string[] = ['ISO-10303-21;', 'HEADER;'];
        for (const h of this.header.entries) out.push(`${h.type}(${h.attributes.map(writeValue).join(',')});`);
        out.push('ENDSEC;', 'DATA;');
        for (const id of this.ids()) {
            const e = this.entities.get(id)!;
            out.push(e.parts
                ? `#${id}=(${e.parts.map((p) => `${p.type}(${p.attributes.map(writeValue).join(',')})`).join('')});`
                : `#${id}=${e.type}(${e.attributes.map(writeValue).join(',')});`);
        }
        out.push('ENDSEC;', 'END-ISO-10303-21;', '');
        return out.join('\n');
    }
}

/**
 * A real number as ISO 10303-21 writes one: always with a point, and the
 * shortest digits that read back as the same double.
 * @internal
 */
export function writeReal(v: number): string {
    if (Object.is(v, -0)) return '-0.';
    const s = String(v);
    const e = s.indexOf('e');
    const mantissa = e < 0 ? s : s.slice(0, e);
    const exp = e < 0 ? '' : `E${s.slice(e + 1).replace('+', '')}`;
    return `${mantissa.includes('.') ? mantissa : `${mantissa}.`}${exp}`;
}

/**
 * A string as ISO 10303-21 writes one: `'` doubled, `\` doubled, and
 * every character past ASCII's printable range in `\X2\` (or `\X4\` for
 * a character past U+FFFF), so the file is plain ASCII.
 * @internal
 */
export function writeString(s: string): string {
    let out = "'";
    let wide = '';
    let wider = '';
    const flush = () => {
        if (wide) { out += `\\X2\\${wide}\\X0\\`; wide = ''; }
        if (wider) { out += `\\X4\\${wider}\\X0\\`; wider = ''; }
    };
    for (const ch of s) {
        const cp = ch.codePointAt(0)!;
        if (cp >= 0x20 && cp <= 0x7e) {
            flush();
            out += ch === "'" ? "''" : ch === '\\' ? '\\\\' : ch;
        } else if (cp > 0xffff) {
            if (wide) flush();
            wider += cp.toString(16).toUpperCase().padStart(8, '0');
        } else {
            if (wider) flush();
            wide += cp.toString(16).toUpperCase().padStart(4, '0');
        }
    }
    flush();
    return `${out}'`;
}

function writeValue(v: IfcValue): string {
    switch (v.kind) {
        case 'null': return '$';
        case 'derived': return '*';
        case 'ref': return `#${v.id}`;
        case 'str': return writeString(v.v);
        case 'num': return v.int && Number.isInteger(v.v) ? BigInt(v.v).toString() : writeReal(v.v);
        case 'enum': return `.${v.v}.`;
        case 'bin': return `"${v.v}"`;
        case 'typed': return `${v.type}(${v.arguments.map(writeValue).join(',')})`;
        case 'list': return `(${v.items.map(writeValue).join(',')})`;
    }
}

/**
 * What {@link readIfcDocument} read: the document, or why the bytes are
 * not an ISO 10303-21 file.
 * @internal
 */
export type IfcDocumentResult = {
    /** The file was read. */
    readonly ok: true;
    /** The source document. */
    readonly document: IfcDocument;
} | {
      ok: false;
      /** Why: its code and the sentence a host may show. */
      readonly error: Refusal<'unreadable'>;
      /** The same code as `error.code`. @deprecated Read `error.code`; this field goes in 0.2.0. */
      readonly code: 'unreadable';
      /** The same sentence as `error.message`. @deprecated Read `error.message`; this field goes in 0.2.0. */
      readonly message: string;
  };

/**
 * An IFC file's source document alone, without building any geometry.
 * @internal
 */
export function readIfcDocument(bytes: Uint8Array): IfcDocumentResult {
    try {
        return { ok: true, document: new IfcDocument(readStepFile(new TextDecoder().decode(bytes), { keep: false })) };
    } catch (e) {
        return { ok: false, ...refusalFields('unreadable', e instanceof Error ? e.message.split('\n')[0] : String(e)) };
    }
}
