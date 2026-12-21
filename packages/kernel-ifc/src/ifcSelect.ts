/**
 * Choosing which elements of an IFC file to build, before any is built:
 * by class, by the spatial element (story, space, building, site) or
 * element it stands in, by GlobalId, by a box, or by a test of the
 * caller's own. An element not chosen costs the reader only its
 * placement, and the box test only the reading of its body items, never
 * a kernel build.
 */

import type { StepFile } from '@commonplace-technologies/kernel/step-support';
import { ifcClassName } from './ifcClasses';
import { listOf, refId, str } from './ifcModel';

/**
 * A spatial element or element an element stands in: where it is
 * contained (`IfcRelContainedInSpatialStructure`) and every whole it is a
 * part of (`IfcRelAggregates`), nearest first.
 * @internal
 */
export interface IfcSelectPlace {
    /** The place's GlobalId. */
    readonly globalId: string;
    /** The place's IFC class, as the schema spells it (`IfcBuildingStorey`). */
    readonly ifcClass: string;
    /** The place's name. */
    readonly name: string;
}

/**
 * What a `where` test is shown of an element before its body is read.
 * @internal
 */
export interface IfcSelectCandidate {
    /** The element's GlobalId. */
    readonly globalId: string;
    /** The element's IFC class, as the schema spells it (`IfcWall`). */
    readonly ifcClass: string;
    /** The element's name. */
    readonly name: string;
    /** Where it stands, nearest first: its story, then the building, the site, the project. */
    readonly within: readonly IfcSelectPlace[];
}

/**
 * Which elements to build. Each criterion given must hold; none given
 * builds every element.
 * @internal
 */
export interface IfcSelect {
    /**
     * IFC classes as the schema spells them (`IfcWall`), in any case. A
     * class also takes its standard-case and elemented-case forms
     * (`IfcWall` takes `IfcWallStandardCase`), and no other subtype.
     */
    readonly classes?: readonly string[];
    /** GlobalIds of the elements to build. */
    readonly globalIds?: readonly string[];
    /**
     * The GlobalId or name of a story, space, building, site or whole
     * element: an element is chosen when any place it stands in matches.
     */
    readonly within?: readonly string[];
    /**
     * A box in model coordinates, in meters: an element is chosen when the
     * box of its body (read from the file, before the kernel builds it)
     * meets this one. The body box is never smaller than the body, so no
     * element the box reaches is left out. A body swept along a path,
     * whose box is not read before the build, is always chosen.
     */
    readonly box?: {
        /** The box's lowest corner. */
        readonly min: readonly [number, number, number];
        /** The box's highest corner. */
        readonly max: readonly [number, number, number];
    };
    /** The caller's own test, after the others. */
    readonly where?: (candidate: IfcSelectCandidate) => boolean;
}

/** Forms of an element class that differ only in how the file states the body. */
const CASES = /(StandardCase|ElementedCase)$/;

/**
 * An `IfcSelect` made ready against one file: the tests before the body
 * (`chooses`) and the box test once the body box is known (`meets`).
 * @internal
 */
export class IfcSelection {
    private readonly classes: Set<string> | null;
    private readonly ids: Set<string> | null;
    private readonly places: Set<string> | null;
    private readonly container = new Map<number, number>();
    private readonly whole = new Map<number, number>();

    private readonly file: StepFile;
    private readonly select: IfcSelect;

    constructor(file: StepFile, select: IfcSelect) {
        this.file = file;
        this.select = select;
        this.classes = select.classes ? new Set(select.classes.map((c) => c.toLowerCase())) : null;
        this.ids = select.globalIds ? new Set(select.globalIds) : null;
        this.places = select.within ? new Set(select.within) : null;
        if (!this.places && !select.where) return;
        for (const rel of file.ofType('IFCRELCONTAINEDINSPATIALSTRUCTURE')) {
            // (GlobalId, OwnerHistory, Name, Description, RelatedElements, RelatingStructure)
            const to = refId(rel.args[5]);
            if (to === null) continue;
            for (const r of listOf(rel.args[4])) { const id = refId(r); if (id !== null && !this.container.has(id)) this.container.set(id, to); }
        }
        for (const rel of file.ofType('IFCRELAGGREGATES')) {
            // (GlobalId, OwnerHistory, Name, Description, RelatingObject, RelatedObjects)
            const to = refId(rel.args[4]);
            if (to === null) continue;
            for (const r of listOf(rel.args[5])) { const id = refId(r); if (id !== null && !this.whole.has(id)) this.whole.set(id, to); }
        }
    }

    /** Whether a box test waits on the element's body. */
    get boxed(): boolean {
        return !!this.select.box;
    }

    /** Where an element stands, nearest first. */
    private within(id: number): IfcSelectPlace[] {
        const out: IfcSelectPlace[] = [];
        const seen = new Set<number>([id]);
        for (let at = this.container.get(id) ?? this.whole.get(id); at !== undefined && !seen.has(at); at = this.container.get(at) ?? this.whole.get(at)) {
            seen.add(at);
            const e = this.file.get(at);
            if (!e) break;
            out.push({ globalId: str(e.args[0]), ifcClass: ifcClassName(e.type), name: str(e.args[2]) });
        }
        return out;
    }

    /** Whether the element passes every test that does not need its body. */
    chooses(id: number, globalId: string, ifcClass: string, name: string): boolean {
        if (this.classes && !this.classes.has(ifcClass.toLowerCase()) && !this.classes.has(ifcClass.replace(CASES, '').toLowerCase())) return false;
        if (this.ids && !this.ids.has(globalId)) return false;
        if (!this.places && !this.select.where) return true;
        const within = this.within(id);
        if (this.places && !within.some((p) => this.places!.has(p.globalId) || this.places!.has(p.name))) return false;
        return !this.select.where || this.select.where({ globalId, ifcClass, name, within });
    }

    /** Whether a body box in model meters (null where it is not known) meets the box asked for. */
    meets(lo: readonly number[] | null, hi: readonly number[] | null): boolean {
        const b = this.select.box;
        if (!b || !lo || !hi) return true;
        for (let i = 0; i < 3; i++) if (hi[i] < b.min[i] || lo[i] > b.max[i]) return false;
        return true;
    }
}
