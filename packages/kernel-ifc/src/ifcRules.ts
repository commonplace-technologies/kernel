/**
 * The normative rules for IFC files that bear on reading geometry, and how
 * the reader takes a file that breaks one.
 *
 * The rules are buildingSMART's, as its Validation Service checks them: the
 * implementer agreements vendors ratified, and the informal propositions
 * it also requires of a valid file (the `ifc-gherkin-rules` repository,
 * MIT license, https://github.com/buildingSMART/ifc-gherkin-rules). Each
 * entry keeps the rule's code and title as that repository gives them.
 * Only rules about geometry, placement, units and identity are here: rules
 * on property sets, classification, alignment business logic and the like
 * are for the application that reads the attributes.
 *
 * The reader does not validate a file. A file that breaks a rule is read
 * the way `taken` says, and each break it meets is counted under the
 * rule's code (`IfcStats.rules`), so a reading that differs from another
 * reader's can be traced to the file before it is called a bug.
 * @internal
 */

/**
 * How binding a rule is in the Validation Service.
 * @internal
 */
export type IfcRuleKind = 'implementer agreement' | 'informal proposition' | 'industry practice';

/**
 * One rule.
 * @internal
 */
export interface IfcRule {
    /** The rule's code in `ifc-gherkin-rules`, e.g. `GEM111`. */
    code: string;
    /** Its title there. */
    title: string;
    kind: IfcRuleKind;
    /** How the reader takes a file that breaks it. */
    taken: string;
}

/**
 * The rules, by code.
 * @internal
 */
export const IFC_RULES = {
    IFC101: {
        code: 'IFC101', title: 'Only official IFC versions allowed', kind: 'informal proposition',
        taken: 'A release candidate or other unofficial schema name (IFC4X3_RC1, IFC4X1, …) is read with the layout of the official release it precedes.',
    },
    GEM051: {
        code: 'GEM051', title: 'Presence of Geometric Context', kind: 'industry practice',
        taken: 'With no 3D context stating a precision, profile pieces shorter than a micron are dropped.',
    },
    GEM003: {
        code: 'GEM003', title: 'Unique Representation Identifier', kind: 'informal proposition',
        taken: 'Of two body representations with one identifier, the first is read.',
    },
    MPD001: {
        code: 'MPD001', title: 'Correct use of RepresentationType and RepresentationIdentifier in the context of IfcMappedItem', kind: 'implementer agreement',
        taken: 'A mapped representation is read whatever its identifier and type say.',
    },
    GEM111: {
        code: 'GEM111', title: 'No duplicated points within a polyloop or polyline', kind: 'implementer agreement',
        taken: 'A point within the precision of the one before it is dropped; so is a closing point that repeats the first by value instead of by reference.',
    },
    GEM112: {
        code: 'GEM112', title: 'No duplicated points within an indexed poly curve', kind: 'implementer agreement',
        taken: 'A piece between coincident points is dropped.',
    },
    GEM113: {
        code: 'GEM113', title: 'Indexed poly curve arcs must not be defined using colinear points', kind: 'implementer agreement',
        taken: 'An arc through three points on a line is read as the line from its first point to its last.',
    },
    SWE001: {
        code: 'SWE001', title: 'Arbitrary profile boundary no self-intersections', kind: 'informal proposition',
        taken: 'The profile is refused: a boundary that crosses itself does not bound one area.',
    },
    SWE002: {
        code: 'SWE002', title: 'Mirroring within IfcDerivedProfileDef shall not be used', kind: 'informal proposition',
        taken: 'The mirrored profile is read, with its loops wound the right way again.',
    },
    GEM001: {
        code: 'GEM001', title: 'Closed shell edge usage', kind: 'informal proposition',
        taken: 'The shell is read as written and checked when built: one that does not close comes in as open faces.',
    },
    BRP001: {
        code: 'BRP001', title: 'Polyhedral IfcFace boundary no self-intersections', kind: 'informal proposition',
        taken: 'A face whose boundary crosses itself does not bound one area: the item is refused. One whose boundary only touches itself (a corner on another side, two sides along each other) is read as the area it bounds.',
    },
    BRP002: {
        code: 'BRP002', title: 'Single component in connected faceset', kind: 'informal proposition',
        taken: 'The shell is read as one body made of its separate pieces.',
    },
    BRP003: {
        code: 'BRP003', title: 'Planar faces are planar', kind: 'informal proposition',
        taken: 'A face not flat within the precision is read as triangles over its own points: none is moved to fit a plane.',
    },
    TAS001: {
        code: 'TAS001', title: 'Polygonal face boundary no self-intersections', kind: 'informal proposition',
        taken: 'A face whose boundary crosses itself does not bound one area: the face set is refused. One whose boundary only touches itself is read as the area it bounds.',
    },
    OJP001: {
        code: 'OJP001', title: 'Relative placement for elements aggregated to another element', kind: 'implementer agreement',
        taken: 'The part is placed where its own placement chain puts it.',
    },
    LOP000: {
        code: 'LOP000', title: 'Local placement', kind: 'implementer agreement',
        taken: 'An element with a body and no local placement is placed at the project origin.',
    },
    PJS001: {
        code: 'PJS001', title: 'Correct conversion based units', kind: 'implementer agreement',
        taken: 'The file\'s own conversion factor is used, whatever the unit is named.',
    },
    PJS003: {
        code: 'PJS003', title: 'Globally Unique Identifiers', kind: 'implementer agreement',
        taken: 'Every element is read; elements that share or lack a GlobalId are told apart by their entity number.',
    },
} as const satisfies Record<string, IfcRule>;

/**
 * A rule's code.
 * @internal
 */
export type IfcRuleCode = keyof typeof IFC_RULES;

/**
 * The official schema identifiers (IFC101).
 * @internal
 */
export const OFFICIAL_SCHEMAS: ReadonlySet<string> = new Set(['IFC2X3', 'IFC4', 'IFC4X3_ADD2']);

/**
 * Conversion-based units the reader uses, by name in lower case, with their factor in SI
 * (PJS001's table, `valid_ConversionBasedUnits.csv`). Only lengths and
 * plane angles are read.
 * @internal
 */
export const CONVERSION_UNITS: Readonly<Record<string, { kind: 'LENGTHUNIT' | 'PLANEANGLEUNIT'; si: number }>> = {
    'inch': { kind: 'LENGTHUNIT', si: 0.0254 },
    'foot': { kind: 'LENGTHUNIT', si: 0.3048 },
    'us survey foot': { kind: 'LENGTHUNIT', si: 0.30480060960122 },
    'yard': { kind: 'LENGTHUNIT', si: 0.9144 },
    'mile': { kind: 'LENGTHUNIT', si: 1609.344 },
    'degree': { kind: 'PLANEANGLEUNIT', si: 0.017453292519943295 },
};

/** The 64 characters of an IFC GlobalId, in its own base-64 order; the first of 22 is 0–3. */
const GUID = /^[0-3][0-9A-Za-z_$]{21}$/;

/**
 * Whether `g` is a well-formed GlobalId (PJS003).
 * @internal
 */
export const isGlobalId = (g: string): boolean => GUID.test(g);

/**
 * Rule breaks met while reading, counted by code.
 * @internal
 */
export class IfcRuleLog {
    readonly counts: Partial<Record<IfcRuleCode, number>> = {};
    note(code: IfcRuleCode, n = 1): void {
        this.counts[code] = (this.counts[code] ?? 0) + n;
    }
}
