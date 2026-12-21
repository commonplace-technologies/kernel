/**
 * Where a STEP file says a face's surface came from: the `source` and
 * `source gap` user-defined attributes the kernel's own writer puts on a
 * face (`StepFaceSources.ts`, by the CAx-IF Recommended Practices for User
 * Defined Attributes, release 1.7). Each is a `PROPERTY_DEFINITION` of that
 * name on a `SHAPE_ASPECT`, its value in the representation a
 * `PROPERTY_DEFINITION_REPRESENTATION` gives it; a
 * `GEOMETRIC_ITEM_SPECIFIC_USAGE` names the face. A value the reader does
 * not recognize is left out, and a gap without a `source` is ignored.
 *
 * Loaded with the import, off first paint.
 * @internal
 */
import { listOf, num, refId, str, type StepEntity, type StepFile } from '../../StepFile';
import type { FaceSource } from '../../../half-edge/FaceSource';

/**
 * Each face entity's source, by entity number, its gap in the IR's length
 * unit (`irMeters` meters); `metersPer` reads a length unit entity.
 * @internal
 */
export function stepFaceSources(file: StepFile, irMeters: number, metersPer: (unit: StepEntity) => number | null): Map<number, FaceSource> {
    const out = new Map<number, FaceSource>();
    const pds = file.ofType('PROPERTY_DEFINITION').filter((pd) => {
        const name = str(pd.args[0]);
        return name === 'source' || name === 'source gap';
    });
    if (pds.length === 0) return out;
    // The first item of each property definition's representation.
    const valueOf = new Map<number, StepEntity>();
    for (const pdr of file.ofType('PROPERTY_DEFINITION_REPRESENTATION')) {
        const pd = refId(pdr.args[0]), rep = file.get(refId(pdr.args[1]) ?? -1);
        const item = file.get(refId(listOf(rep?.args[1])[0]) ?? -1);
        if (pd !== null && item) valueOf.set(pd, item);
    }
    const kinds = new Map<number, FaceSource['kind']>(), gaps = new Map<number, number>();
    for (const pd of pds) {
        const aspect = refId(pd.args[2]), item = valueOf.get(pd.id);
        if (aspect === null || !item) continue;
        if (str(pd.args[0]) === 'source') {
            const kind = item.type === 'DESCRIPTIVE_REPRESENTATION_ITEM' ? str(item.args[1]) : '';
            if (kind === 'fitted' || kind === 'faceted') kinds.set(aspect, kind);
        } else if (item.type === 'MEASURE_REPRESENTATION_ITEM') {
            const v = num(item.args[1]), unit = file.get(refId(item.args[2]) ?? -1);
            const m = unit ? metersPer(unit) : null;
            if (v !== null && v >= 0 && m !== null) gaps.set(aspect, (v * m) / irMeters);
        }
    }
    for (const gisu of file.ofType('GEOMETRIC_ITEM_SPECIFIC_USAGE')) {
        const aspect = refId(gisu.args[2]), face = refId(gisu.args[4]);
        const kind = aspect === null ? undefined : kinds.get(aspect);
        if (face === null || !kind) continue;
        const gap = kind === 'fitted' ? gaps.get(aspect!) : undefined;
        out.set(face, gap === undefined ? { kind } : { kind, gap });
    }
    return out;
}
