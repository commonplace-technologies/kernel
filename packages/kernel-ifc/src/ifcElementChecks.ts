/**
 * The import oracle's checks on an IFC read, element by element. Each
 * element is its own body, so one whose faces fail a check is refused with
 * the check it failed, and the rest of the file is kept.
 */
import { checkThreeDm, type OracleCheckedThreeDm } from '@commonplace-technologies/kernel/step-support';
import type { ImportIR } from '@commonplace-technologies/kernel/step-support';
import { IFC_MAX_EXTENT_METERS, IMPORT_MIN_EXTENT_METERS } from '@commonplace-technologies/kernel/step-support';

/**
 * What the checks came to: the oracle's answer on what is kept (none when every body failed), the IR to build, and why each definition left out was.
 * @internal
 */
export interface IfcElementChecks {
    oracle: OracleCheckedThreeDm | undefined;
    ir: ImportIR;
    failedChecks: Map<string, string>;
}

/**
 * The oracle's checks on `ir` at the file's precision: each definition
 * holding a face that fails a per-face check is left out with that check
 * named. Where what fails is not a face (the model's extent), the whole
 * read fails as before.
 * @internal
 */
export function checkElements(ir: ImportIR, absoluteTolerance: number): IfcElementChecks {
    const extent: [number, number] = [IMPORT_MIN_EXTENT_METERS, IFC_MAX_EXTENT_METERS];
    const failedChecks = new Map<string, string>();
    const oracle = checkThreeDm(ir, absoluteTolerance, extent);
    if (oracle.kept) return { oracle, ir, failedChecks };
    // Every face that fails, however many: the read decides by definition, not by share of the file.
    const loose = checkThreeDm(ir, absoluteTolerance, extent, 1);
    if (!loose.kept || !loose.oracle.badFaces?.size) return { oracle, ir, failedChecks };
    const why = oracle.oracle.checks.filter((c) => c.status === 'fail').map((c) => c.id).join(', ');
    for (const key of loose.oracle.badFaces) failedChecks.set(key.slice(0, key.indexOf('#')), `its faces did not pass the import checks (${why})`);
    const rest: ImportIR = { ...ir, definitions: ir.definitions.filter((d) => !failedChecks.has(d.id)), instances: ir.instances.filter((i) => !failedChecks.has(i.definition)) };
    // Every body failed: nothing to build, each element refused with its reason.
    if (!rest.definitions.length) return { oracle: undefined, ir: rest, failedChecks };
    const kept = checkThreeDm(rest, absoluteTolerance, extent);
    return kept.kept ? { oracle: kept, ir: rest, failedChecks } : { oracle, ir, failedChecks: new Map() };
}
