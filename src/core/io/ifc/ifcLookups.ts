/**
 * The lookup functions over an IFC source document. In IFC an element
 * does not hold its properties: relationship entities point at it (an
 * `IfcRelDefinesByProperties` links it to an `IfcPropertySet`, an
 * `IfcRelAssociatesMaterial` to its material, and so on). Each lookup
 * follows those links for one element, named by its GlobalId, and returns
 * what it finds as plain values, each with the number of the entity it
 * came from so the raw graph is one step away. Nothing is converted:
 * values are in the file's units, and names are as the file spells them.
 *
 * What an element's type carries (its property sets, materials and
 * classifications) is returned with the element's own, marked
 * `source: 'type'`; the element's own come first.
 *
 * Attribute positions are the ones IFC2X3, IFC4 and IFC4X3 share unless a
 * comment says otherwise.
 * @internal
 */
import type { IfcDocument, IfcEntity, IfcValue } from './ifcDocument';
import { ifcClassName } from './ifcClasses';

/**
 * A value as plain JSON: a number, a string, a boolean (`.T.`, `.F.`),
 * null (`$`, `*`, `.U.`), an enumeration's name, a list, or
 * `{ entity }` for a reference. A typed value (`IFCLENGTHMEASURE(3.)`) is
 * its value; its type is given beside it where it matters.
 * @internal
 */
export type IfcPlainValue = number | string | boolean | null | {
    /** The file's instance number for the entity referenced. */
    readonly entity: number;
} | IfcPlainValue[];

/**
 * One property: its name, its value or values, and its kind
 * (`IfcPropertySingleValue` is `single`). `valueType` is the measure a
 * single value is written in (`IfcLengthMeasure`), when it is typed.
 * A complex property holds its own properties in `properties`.
 * @internal
 */
export interface IfcProperty {
    /** The property's name, as the file spells it. */
    readonly name: string;
    /** Which kind of property it is: `single` for `IfcPropertySingleValue`, `enumerated` for `IfcPropertyEnumeratedValue`, and so on. */
    readonly kind: 'single' | 'enumerated' | 'bounded' | 'list' | 'table' | 'reference' | 'complex' | 'other';
    /** The property's value or values, in the file's units. Null for a bounded value or a table, whose values are in their own fields. */
    readonly value: IfcPlainValue;
    /** The measure a single value is written in (`IfcLengthMeasure`), when it is typed. */
    readonly valueType?: string;
    /** The unit entity the property names, when it names one. */
    readonly unit?: number;
    /** A bounded value's lower bound. */
    readonly lower?: IfcPlainValue;
    /** A bounded value's upper bound. */
    readonly upper?: IfcPlainValue;
    /** A bounded value's set point. */
    readonly setPoint?: IfcPlainValue;
    /** A table's defining values. */
    readonly defining?: IfcPlainValue;
    /** A table's defined values. */
    readonly defined?: IfcPlainValue;
    /** A complex property's own properties. */
    readonly properties?: readonly IfcProperty[];
    /** The file's instance number for the entity it was read from (the `n` of `#n=`). */
    readonly entity: number;
}

/**
 * One property set of an element, or of its type (`source`).
 * @internal
 */
export interface IfcPropertySetInfo {
    /** The property set's name (`Pset_WallCommon`). */
    readonly name: string;
    /** The property set's GlobalId. */
    readonly globalId: string;
    /** Whether it was found on the element itself (`occurrence`) or on the element's type (`type`). */
    readonly source: 'occurrence' | 'type';
    /** The set's properties. */
    readonly properties: readonly IfcProperty[];
    /** The file's instance number for the entity it was read from (the `n` of `#n=`). */
    readonly entity: number;
}

/**
 * One quantity: its name, its value, and its kind (`length`, `area`,
 * `volume`, `count`, `weight`, `time`, or `complex` with its own
 * `quantities`).
 * @internal
 */
export interface IfcQuantity {
    /** The quantity's name, as the file spells it. */
    readonly name: string;
    /** Which kind of quantity it is. */
    readonly kind: 'length' | 'area' | 'volume' | 'count' | 'weight' | 'time' | 'number' | 'complex' | 'other';
    /** The quantity's value in the file's units, or null when it has none. */
    readonly value: number | null;
    /** The file's instance number for the unit entity the quantity names, when it names one. */
    readonly unit?: number;
    /** A complex quantity's own quantities. */
    readonly quantities?: readonly IfcQuantity[];
    /** The file's instance number for the entity it was read from (the `n` of `#n=`). */
    readonly entity: number;
}

/**
 * One quantity set (`IfcElementQuantity`) of an element or of its type.
 * @internal
 */
export interface IfcQuantitySetInfo {
    /** The quantity set's name (`Qto_WallBaseQuantities`). */
    readonly name: string;
    /** The quantity set's GlobalId. */
    readonly globalId: string;
    /** Whether it was found on the element itself (`occurrence`) or on the element's type (`type`). */
    readonly source: 'occurrence' | 'type';
    /** How the quantities were measured, as the file states it, or null. */
    readonly methodOfMeasurement: string | null;
    /** The set's quantities. */
    readonly quantities: readonly IfcQuantity[];
    /** The file's instance number for the entity it was read from (the `n` of `#n=`). */
    readonly entity: number;
}

/**
 * One material in a material association: the material's name and
 * entity, and what the association says of it (a layer's thickness, a
 * constituent's fraction, a profile's entity).
 * @internal
 */
export interface IfcMaterialItem {
    /** The material's name, or null when it has none. */
    readonly material: string | null;
    /** The file's instance number for the material's entity, or null when there is none. */
    readonly materialEntity: number | null;
    /** The name of the layer, profile or constituent, when it has one. */
    readonly name?: string;
    /** A layer's thickness, in the file's length unit. */
    readonly thickness?: number;
    /** A constituent's share of the whole, from 0 to 1. */
    readonly fraction?: number;
    /** The file's instance number for a profile's entity. */
    readonly profile?: number;
    /** The category the file gives the layer, profile or constituent. */
    readonly category?: string;
    /** The file's instance number for the entity it was read from (the `n` of `#n=`). */
    readonly entity: number;
}

/**
 * One material association of an element or of its type: a single
 * material, a list, a layer set, a profile set or a constituent set (a
 * usage is read through to its set, and `usage` names it).
 * @internal
 */
export interface IfcMaterialInfo {
    /** Which kind of association it is: a single material, a list, a layer set, a profile set or a constituent set. */
    readonly kind: 'material' | 'list' | 'layers' | 'profiles' | 'constituents' | 'other';
    /** The set's name, or null when it has none. */
    readonly name: string | null;
    /** Whether it was found on the element itself (`occurrence`) or on the element's type (`type`). */
    readonly source: 'occurrence' | 'type';
    /** The materials, in the file's order. */
    readonly items: readonly IfcMaterialItem[];
    /** The file's instance number for the usage entity the association was read through, when there was one. */
    readonly usage?: number;
    /** The file's instance number for the entity it was read from (the `n` of `#n=`). */
    readonly entity: number;
}

/**
 * An entity that is an IfcRoot: its GlobalId, class, name and number.
 * @internal
 */
export interface IfcRootInfo {
    /** The entity's GlobalId. */
    readonly globalId: string;
    /** The entity's IFC class, as the schema spells it (`IfcWall`). */
    readonly ifcClass: string;
    /** The entity's name, or null when it has none. */
    readonly name: string | null;
    /** The file's instance number for the entity it was read from (the `n` of `#n=`). */
    readonly entity: number;
}

/**
 * One step up from an element toward the project: what it is contained
 * in (a building story, a space) or part of (an assembly, a building).
 * @internal
 */
export interface IfcPlace extends IfcRootInfo {
    /** How the step below is linked to this one: contained in it, aggregated into it, or nested in it. */
    readonly via: 'contained' | 'aggregated' | 'nested';
}

/**
 * One classification reference of an element or of its type: its code
 * (`identification`, IFC2X3's ItemReference), its name, where it is
 * published, and the system it belongs to.
 * @internal
 */
export interface IfcClassificationInfo {
    /** The classification code, or null when the file gives none. */
    readonly identification: string | null;
    /** The reference's name, or null. */
    readonly name: string | null;
    /** Where the classification is published, or null. */
    readonly location: string | null;
    /** The name of the classification system the reference belongs to, or null. */
    readonly system: string | null;
    /** Whether it was found on the element itself (`occurrence`) or on the element's type (`type`). */
    readonly source: 'occurrence' | 'type';
    /** The file's instance number for the entity it was read from (the `n` of `#n=`). */
    readonly entity: number;
}

/**
 * A value as plain JSON (see {@link IfcPlainValue}).
 * @internal
 */
export function plainValue(v: IfcValue | undefined): IfcPlainValue {
    if (!v) return null;
    switch (v.kind) {
        case 'null': case 'derived': return null;
        case 'num': return v.v;
        case 'str': case 'bin': return v.v;
        case 'enum': return v.v === 'T' ? true : v.v === 'F' ? false : v.v === 'U' ? null : v.v;
        case 'ref': return { entity: v.id };
        case 'typed': return v.arguments.length === 1 ? plainValue(v.arguments[0]) : v.arguments.map(plainValue);
        case 'list': return v.items.map(plainValue);
    }
}

const text = (v: IfcValue | undefined): string | null => {
    const p = plainValue(v);
    return typeof p === 'string' ? p : null;
};
const number = (v: IfcValue | undefined): number | null => {
    const p = plainValue(v);
    return typeof p === 'number' ? p : null;
};
const refOf = (v: IfcValue | undefined): number | null => (v?.kind === 'ref' ? v.id : null);
const refsOf = (v: IfcValue | undefined): number[] => (v?.kind === 'ref' ? [v.id] : v?.kind === 'list' ? v.items.flatMap(refsOf) : []);
const typeName = (v: IfcValue | undefined): string | undefined => (v?.kind === 'typed' ? ifcClassName(v.type) : undefined);

/** Relationship positions: where each names its related objects and the thing it relates them to. */
const RELATED = {
    IFCRELDEFINESBYPROPERTIES: [4, 5],
    IFCRELDEFINESBYTYPE: [4, 5],
    IFCRELASSOCIATESMATERIAL: [4, 5],
    IFCRELASSOCIATESCLASSIFICATION: [4, 5],
    IFCRELCONTAINEDINSPATIALSTRUCTURE: [4, 5],
    // (…, RelatingObject, RelatedObjects): the other way round.
    IFCRELAGGREGATES: [5, 4],
    IFCRELNESTS: [5, 4],
    IFCRELDECOMPOSES: [5, 4],
} as const;
type RelType = keyof typeof RELATED;

/**
 * The lookup functions over one document (see the module comment).
 * @internal
 */
export class IfcLookups {
    private readonly doc: IfcDocument;
    constructor(doc: IfcDocument) {
        this.doc = doc;
    }

    /** The entities `rel`-typed relationships relate the entity `id` to, in ascending relationship number. */
    private related(id: number, rels: readonly RelType[]): { rel: IfcEntity; to: number[] }[] {
        const out: { rel: IfcEntity; to: number[] }[] = [];
        for (const r of this.doc.referencedBy(id)) {
            const rel = this.doc.entity(r);
            if (!rel || !(rels as readonly string[]).includes(rel.type)) continue;
            const [objects, relating] = RELATED[rel.type as RelType];
            if (!refsOf(rel.attributes[objects]).includes(id)) continue;
            out.push({ rel, to: refsOf(rel.attributes[relating]) });
        }
        return out;
    }

    private element(globalId: string): IfcEntity | undefined {
        return this.doc.byGlobalId(globalId);
    }

    /** The element's type object, or undefined. */
    private typeEntity(id: number): IfcEntity | undefined {
        for (const { to } of this.related(id, ['IFCRELDEFINESBYTYPE'])) {
            const t = to.length ? this.doc.entity(to[0]) : undefined;
            if (t) return t;
        }
        return undefined;
    }

    private root(e: IfcEntity): IfcRootInfo {
        return { globalId: text(e.attributes[0]) ?? '', ifcClass: ifcClassName(e.type), name: text(e.attributes[2]), entity: e.id };
    }

    /** The element's type (`IfcRelDefinesByType`), or null. */
    typeOf(globalId: string): IfcRootInfo | null {
        const el = this.element(globalId);
        const t = el && this.typeEntity(el.id);
        return t ? this.root(t) : null;
    }

    /**
     * The property and quantity set definitions of an element and its
     * type: an occurrence's through `IfcRelDefinesByProperties` (in IFC4 a
     * relationship can name a set of them), a type's from its
     * HasPropertySets (position 5).
     */
    private definitions(id: number): { set: IfcEntity; source: 'occurrence' | 'type' }[] {
        const out: { set: IfcEntity; source: 'occurrence' | 'type' }[] = [];
        const seen = new Set<number>();
        const add = (n: number, source: 'occurrence' | 'type') => {
            const set = this.doc.entity(n);
            if (set && !seen.has(n)) { seen.add(n); out.push({ set, source }); }
        };
        for (const { to } of this.related(id, ['IFCRELDEFINESBYPROPERTIES'])) for (const n of to) add(n, 'occurrence');
        const t = this.typeEntity(id);
        if (t) for (const n of refsOf(t.attributes[5])) add(n, 'type');
        return out;
    }

    /** The element's property sets, its own then its type's (see the module comment). */
    propertySets(globalId: string): IfcPropertySetInfo[] {
        const el = this.element(globalId);
        if (!el) return [];
        return this.definitions(el.id)
            .filter(({ set }) => set.type === 'IFCPROPERTYSET')
            // IfcPropertySet(GlobalId, OwnerHistory, Name, Description, HasProperties)
            .map(({ set, source }) => ({
                name: text(set.attributes[2]) ?? '', globalId: text(set.attributes[0]) ?? '', source,
                properties: refsOf(set.attributes[4]).map((n) => this.property(n)).filter((p): p is IfcProperty => !!p),
                entity: set.id,
            }));
    }

    private property(id: number, depth = 0): IfcProperty | null {
        const p = this.doc.entity(id);
        if (!p) return null;
        const a = p.attributes;
        const name = text(a[0]) ?? '';
        const base = { name, entity: id };
        const unit = (v: IfcValue | undefined) => { const u = refOf(v); return u === null ? {} : { unit: u }; };
        switch (p.type) {
            case 'IFCPROPERTYSINGLEVALUE': {
                // (Name, Description, NominalValue, Unit)
                const valueType = typeName(a[2]);
                return { ...base, kind: 'single', value: plainValue(a[2]), ...(valueType ? { valueType } : {}), ...unit(a[3]) };
            }
            case 'IFCPROPERTYENUMERATEDVALUE':
                // (Name, Description, EnumerationValues, EnumerationReference)
                return { ...base, kind: 'enumerated', value: plainValue(a[2]) };
            case 'IFCPROPERTYLISTVALUE':
                // (Name, Description, ListValues, Unit)
                return { ...base, kind: 'list', value: plainValue(a[2]), ...unit(a[3]) };
            case 'IFCPROPERTYBOUNDEDVALUE':
                // (Name, Description, UpperBoundValue, LowerBoundValue, Unit, SetPointValue [IFC4])
                return {
                    ...base, kind: 'bounded', value: null, lower: plainValue(a[3]), upper: plainValue(a[2]),
                    ...(a.length > 5 ? { setPoint: plainValue(a[5]) } : {}), ...unit(a[4]),
                };
            case 'IFCPROPERTYTABLEVALUE':
                // (Name, Description, DefiningValues, DefinedValues, …)
                return { ...base, kind: 'table', value: null, defining: plainValue(a[2]), defined: plainValue(a[3]) };
            case 'IFCPROPERTYREFERENCEVALUE':
                // (Name, Description, UsageName, PropertyReference)
                return { ...base, kind: 'reference', value: plainValue(a[3]) };
            case 'IFCCOMPLEXPROPERTY':
                // (Name, Description, UsageName, HasProperties)
                return {
                    ...base, kind: 'complex', value: text(a[2]),
                    properties: depth > 32 ? [] : refsOf(a[3]).map((n) => this.property(n, depth + 1)).filter((q): q is IfcProperty => !!q),
                };
            default:
                return { ...base, kind: 'other', value: null };
        }
    }

    /** The element's quantity sets (`IfcElementQuantity`), its own then its type's. */
    quantities(globalId: string): IfcQuantitySetInfo[] {
        const el = this.element(globalId);
        if (!el) return [];
        return this.definitions(el.id)
            .filter(({ set }) => set.type === 'IFCELEMENTQUANTITY')
            // IfcElementQuantity(GlobalId, OwnerHistory, Name, Description, MethodOfMeasurement, Quantities)
            .map(({ set, source }) => ({
                name: text(set.attributes[2]) ?? '', globalId: text(set.attributes[0]) ?? '', source,
                methodOfMeasurement: text(set.attributes[4]),
                quantities: refsOf(set.attributes[5]).map((n) => this.quantity(n)).filter((q): q is IfcQuantity => !!q),
                entity: set.id,
            }));
    }

    private quantity(id: number, depth = 0): IfcQuantity | null {
        const q = this.doc.entity(id);
        if (!q) return null;
        const a = q.attributes;
        const name = text(a[0]) ?? '';
        const kinds: Record<string, IfcQuantity['kind']> = {
            IFCQUANTITYLENGTH: 'length', IFCQUANTITYAREA: 'area', IFCQUANTITYVOLUME: 'volume',
            IFCQUANTITYCOUNT: 'count', IFCQUANTITYWEIGHT: 'weight', IFCQUANTITYTIME: 'time', IFCQUANTITYNUMBER: 'number',
        };
        const kind = kinds[q.type];
        // IfcQuantityLength(Name, Description, Unit, LengthValue, Formula [IFC4]), and the same for each kind.
        if (kind) { const u = refOf(a[2]); return { name, kind, value: number(a[3]), ...(u === null ? {} : { unit: u }), entity: id }; }
        if (q.type === 'IFCPHYSICALCOMPLEXQUANTITY') {
            // (Name, Description, HasQuantities, Discrimination, Quality, Usage)
            return {
                name, kind: 'complex', value: null, entity: id,
                quantities: depth > 32 ? [] : refsOf(a[2]).map((n) => this.quantity(n, depth + 1)).filter((x): x is IfcQuantity => !!x),
            };
        }
        return { name, kind: 'other', value: null, entity: id };
    }

    /** The element's material associations, its own then its type's. */
    materials(globalId: string): IfcMaterialInfo[] {
        const el = this.element(globalId);
        if (!el) return [];
        const out: IfcMaterialInfo[] = [];
        const from = (id: number, source: 'occurrence' | 'type') => {
            for (const { to } of this.related(id, ['IFCRELASSOCIATESMATERIAL'])) {
                for (const n of to) { const m = this.material(n, source); if (m) out.push(m); }
            }
        };
        from(el.id, 'occurrence');
        const t = this.typeEntity(el.id);
        if (t) from(t.id, 'type');
        return out;
    }

    private materialName(id: number | null): { material: string | null; materialEntity: number | null } {
        const m = id === null ? undefined : this.doc.entity(id);
        // IfcMaterial(Name, Description [IFC4], Category [IFC4])
        return { material: m?.type === 'IFCMATERIAL' ? text(m.attributes[0]) : null, materialEntity: m ? m.id : null };
    }

    private material(id: number, source: 'occurrence' | 'type', usage?: number): IfcMaterialInfo | null {
        const m = this.doc.entity(id);
        if (!m) return null;
        const a = m.attributes;
        const opt = <T>(k: string, v: T | null | undefined) => (v === null || v === undefined ? {} : { [k]: v });
        const withUsage = usage === undefined ? {} : { usage };
        switch (m.type) {
            case 'IFCMATERIAL':
                return { kind: 'material', name: text(a[0]), source, items: [{ ...this.materialName(id), entity: id }], ...withUsage, entity: id };
            case 'IFCMATERIALLIST':
                // (Materials)
                return { kind: 'list', name: null, source, items: refsOf(a[0]).map((n) => ({ ...this.materialName(n), entity: n })), ...withUsage, entity: id };
            case 'IFCMATERIALLAYERSETUSAGE':
            case 'IFCMATERIALPROFILESETUSAGE':
            case 'IFCMATERIALPROFILESETUSAGETAPERING': {
                // (ForLayerSet | ForProfileSet, …): read through to the set.
                const set = refOf(a[0]);
                return set === null ? null : this.material(set, source, id);
            }
            case 'IFCMATERIALLAYERSET':
                // (MaterialLayers, LayerSetName, Description [IFC4])
                return {
                    kind: 'layers', name: text(a[1]), source, ...withUsage, entity: id,
                    items: refsOf(a[0]).map((n) => {
                        // IfcMaterialLayer(Material, LayerThickness, IsVentilated, Name [IFC4], Description, Category, Priority)
                        const l = this.doc.entity(n);
                        const la = l?.attributes ?? [];
                        return { ...this.materialName(refOf(la[0])), ...opt('thickness', number(la[1])), ...opt('name', text(la[3])), ...opt('category', text(la[5])), entity: n };
                    }),
                };
            case 'IFCMATERIALPROFILESET':
                // (Name, Description, MaterialProfiles, CompositeProfile)
                return {
                    kind: 'profiles', name: text(a[0]), source, ...withUsage, entity: id,
                    items: refsOf(a[2]).map((n) => {
                        // IfcMaterialProfile(Name, Description, Material, Profile, Priority, Category)
                        const pa = this.doc.entity(n)?.attributes ?? [];
                        return { ...this.materialName(refOf(pa[2])), ...opt('name', text(pa[0])), ...opt('profile', refOf(pa[3])), ...opt('category', text(pa[5])), entity: n };
                    }),
                };
            case 'IFCMATERIALCONSTITUENTSET':
                // (Name, Description, MaterialConstituents)
                return {
                    kind: 'constituents', name: text(a[0]), source, ...withUsage, entity: id,
                    items: refsOf(a[2]).map((n) => {
                        // IfcMaterialConstituent(Name, Description, Material, Fraction, Category)
                        const ca = this.doc.entity(n)?.attributes ?? [];
                        return { ...this.materialName(refOf(ca[2])), ...opt('name', text(ca[0])), ...opt('fraction', number(ca[3])), ...opt('category', text(ca[4])), entity: n };
                    }),
                };
            default:
                return { kind: 'other', name: null, source, items: [], ...withUsage, entity: id };
        }
    }

    /**
     * Where the element stands, nearest first: what contains it
     * (`IfcRelContainedInSpatialStructure`), else what it is part of
     * (`IfcRelAggregates`, then `IfcRelNests`), then each one's own
     * container or whole, up to the project.
     */
    containedIn(globalId: string): IfcPlace[] {
        const el = this.element(globalId);
        if (!el) return [];
        const out: IfcPlace[] = [];
        const seen = new Set<number>([el.id]);
        for (let at: number | null = el.id; at !== null;) {
            let next: { id: number; via: IfcPlace['via'] } | null = null;
            const contained: number[] = this.related(at, ['IFCRELCONTAINEDINSPATIALSTRUCTURE']).flatMap((r) => r.to);
            const whole: number[] = this.related(at, ['IFCRELAGGREGATES', 'IFCRELDECOMPOSES']).flatMap((r) => r.to);
            const nest: number[] = this.related(at, ['IFCRELNESTS']).flatMap((r) => r.to);
            if (contained.length) next = { id: contained[0], via: 'contained' };
            else if (whole.length) next = { id: whole[0], via: 'aggregated' };
            else if (nest.length) next = { id: nest[0], via: 'nested' };
            const e: IfcEntity | undefined = next && !seen.has(next.id) ? this.doc.entity(next.id) : undefined;
            if (!next || !e) break;
            seen.add(e.id);
            out.push({ ...this.root(e), via: next.via });
            at = e.id;
        }
        return out;
    }

    /** The element's classification references, its own then its type's. */
    classifications(globalId: string): IfcClassificationInfo[] {
        const el = this.element(globalId);
        if (!el) return [];
        const out: IfcClassificationInfo[] = [];
        const from = (id: number, source: 'occurrence' | 'type') => {
            for (const { to } of this.related(id, ['IFCRELASSOCIATESCLASSIFICATION'])) {
                for (const n of to) { const c = this.classification(n, source); if (c) out.push(c); }
            }
        };
        from(el.id, 'occurrence');
        const t = this.typeEntity(el.id);
        if (t) from(t.id, 'type');
        return out;
    }

    private classification(id: number, source: 'occurrence' | 'type'): IfcClassificationInfo | null {
        const c = this.doc.entity(id);
        if (!c) return null;
        if (c.type === 'IFCCLASSIFICATION') {
            // A system named on its own: (Source, Edition, EditionDate, Name, …)
            return { identification: null, name: null, location: null, system: text(c.attributes[3]), source, entity: id };
        }
        if (c.type !== 'IFCCLASSIFICATIONREFERENCE') return { identification: null, name: null, location: null, system: null, source, entity: id };
        // IfcClassificationReference(Location, Identification | ItemReference, Name, ReferencedSource, …)
        let system: string | null = null;
        const seen = new Set<number>([id]);
        for (let src = refOf(c.attributes[3]); src !== null && !seen.has(src);) {
            seen.add(src);
            const s = this.doc.entity(src);
            if (!s) break;
            if (s.type === 'IFCCLASSIFICATION') { system = text(s.attributes[3]); break; }
            src = s.type === 'IFCCLASSIFICATIONREFERENCE' ? refOf(s.attributes[3]) : null;
        }
        return { identification: text(c.attributes[1]), name: text(c.attributes[2]), location: text(c.attributes[0]), system, source, entity: id };
    }
}
