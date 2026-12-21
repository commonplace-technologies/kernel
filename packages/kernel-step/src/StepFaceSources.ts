/**
 * Where a written face's surface came from (`FaceSource.ts`), as the
 * file's own record: a user-defined attribute on the face, by the CAx-IF
 * Recommended Practices for User Defined Attributes (release 1.7,
 * 25 August 2020). Two attributes, named as a host reads them:
 *
 * - `source`, a text attribute (section 7.1): `fitted` or `faceted`;
 * - `source gap`, a length (section 7.3), in the file's length unit, on a
 *   fitted face whose gap is known.
 *
 * Each is a `GENERAL_PROPERTY` (one per name in the file) and a
 * `PROPERTY_DEFINITION` of the same name on a `SHAPE_ASPECT` of the
 * part, which one `GEOMETRIC_ITEM_SPECIFIC_USAGE` ties to the
 * `ADVANCED_FACE` (section 6.3.3); the aspect carries an `ID_ATTRIBUTE`
 * unique within the part (6.3.1). Each part with any states its counts as
 * attribute validation properties (section 8), so a reader can check
 * none were lost. The STEP reader reads both back (`stepFaceSources.ts`).
 *
 * Loaded on first export, off first paint.
 * @internal
 */
import { stepList, stepReal, stepString, type Part21Data } from '@commonplace-technologies/kernel/step-support';
import type { FaceSource } from '@commonplace-technologies/kernel/step-support';

/**
 * The attribute names written into files: the words a host reads (`face.source`).
 * @internal
 */
export const SOURCE_ATTRIBUTE = 'source';
/**
 * The gap's attribute name.
 * @internal
 */
export const SOURCE_GAP_ATTRIBUTE = 'source gap';

/**
 * One written face with a source, and the representation its item is in.
 * @internal
 */
export interface SourcedItem {
    item: string;
    source: FaceSource;
    rep: string;
}

/**
 * Writes the attributes of a file: its `GENERAL_PROPERTY` per name once,
 * then each part's faces and counts.
 * @internal
 */
export class StepFaceSources {
    private readonly general = new Map<string, string>();
    private aspects = 0;

    private readonly data: Part21Data;
    /** The representation context the attribute values are in. */
    private readonly ctx: string;
    /** The file's length unit, for `source gap`. */
    private readonly lengthUnit: string;
    /** AP214 has no `INTEGER_REPRESENTATION_ITEM`: its counts are `COUNT_MEASURE` values (practice section 7.2). */
    private readonly ap214: boolean;

    constructor(data: Part21Data, ctx: string, lengthUnit: string, ap214: boolean) {
        this.data = data;
        this.ctx = ctx;
        this.lengthUnit = lengthUnit;
        this.ap214 = ap214;
    }

    /** The attributes of `items`, faces of the part whose shape is `pds`. */
    part(pds: string, items: readonly SourcedItem[]): void {
        if (items.length === 0) return;
        const d = this.data;
        let texts = 0, lengths = 0;
        for (const { item, source, rep } of items) {
            const n = ++this.aspects;
            const aspect = d.add(`SHAPE_ASPECT(${stepString(`face ${n}`)},$,${pds},.F.)`);
            d.add(`ID_ATTRIBUTE(${stepString(`source ${n}`)},${aspect})`);
            d.add(`GEOMETRIC_ITEM_SPECIFIC_USAGE('','',${aspect},${rep},${item})`);
            this.value(aspect, SOURCE_ATTRIBUTE, `DESCRIPTIVE_REPRESENTATION_ITEM(${stepString(SOURCE_ATTRIBUTE)},${stepString(source.kind)})`);
            texts++;
            if (source.kind === 'fitted' && source.gap !== undefined) {
                this.value(aspect, SOURCE_GAP_ATTRIBUTE, `MEASURE_REPRESENTATION_ITEM(${stepString(SOURCE_GAP_ATTRIBUTE)},LENGTH_MEASURE(${stepReal(source.gap)}),${this.lengthUnit})`);
                lengths++;
            }
        }
        const count = (name: string, n: number) => d.add(this.ap214
            ? `VALUE_REPRESENTATION_ITEM(${stepString(name)},COUNT_MEASURE(${stepReal(n)}))`
            : `INTEGER_REPRESENTATION_ITEM(${stepString(name)},${stepReal(n)})`);
        const counts = [count(/* internal */ 'face user attributes', texts + lengths), count(/* internal */ 'text user attributes', texts)];
        if (lengths) counts.push(count(/* internal */ 'real user attributes', lengths), count(/* internal */ 'measure value user attributes', lengths));
        const pd = d.add(`PROPERTY_DEFINITION('attribute validation property','',${pds})`);
        d.add(`PROPERTY_DEFINITION_REPRESENTATION(${pd},${d.add(`REPRESENTATION('',${stepList(counts)},${this.ctx})`)})`);
    }

    /** One attribute's value on `aspect` (practice Figure 1). */
    private value(aspect: string, name: string, item: string): void {
        const d = this.data;
        let general = this.general.get(name);
        if (!general) this.general.set(name, general = d.add(`GENERAL_PROPERTY('',${stepString(name)},$)`));
        const pd = d.add(`PROPERTY_DEFINITION(${stepString(name)},$,${aspect})`);
        d.add(`PROPERTY_DEFINITION_REPRESENTATION(${pd},${d.add(`REPRESENTATION('',(${d.add(item)}),${this.ctx})`)})`);
        d.add(`GENERAL_PROPERTY_ASSOCIATION('',$,${general},${pd})`);
    }
}
