/**
 * The ledger a file writer returns: the same record the readers keep,
 * from the other side. What went into the file as it is, what changed on
 * the way out, and what the format could not hold. The model itself is
 * never changed by a write, so nothing written is lost from it.
 */
import type { LedgerEntry } from './generated-import/ledger';
import type { StepExportSummary } from './step/StepExporter';
import type { LengthUnit } from '../kernelShapes';
import { say, sentences } from '../messages/say';

const entry = (e: Omit<LedgerEntry, 'stage'>): LedgerEntry => ({ stage: 'write', ...e });

/**
 * The ledger of a STEP write, from its summary.
 * @internal
 */
export function stepWriteLedger(s: StepExportSummary): LedgerEntry[] {
    const L: LedgerEntry[] = [];
    if (s.faces.exact > 0) {
        L.push(entry({ effect: 'kept', subject: 'faces', count: s.faces.exact, reversible: 'exact', detail: sentences(say('ledger.write.exact-surfaces')) }));
    }
    if (s.faces.fitted > 0) {
        L.push(entry({
            effect: 'changed', subject: 'faces', count: s.faces.fitted, reversible: 'from-source',
            detail: sentences(say('ledger.write.fitted-surfaces', { tolerance: s.tolerance, worst: s.worstFit })),
        }));
    }
    if (s.faces.skipped > 0) {
        L.push(entry({ effect: 'lost', subject: 'faces', count: s.faces.skipped, reversible: 'from-source', detail: sentences(say('ledger.write.faces-left-out')) }));
    }
    if (s.edges.exact > 0) {
        L.push(entry({ effect: 'kept', subject: 'edges', count: s.edges.exact, reversible: 'exact', detail: sentences(say('ledger.write.exact-curves')) }));
    }
    if (s.edges.fitted > 0) {
        L.push(entry({
            effect: 'changed', subject: 'edges', count: s.edges.fitted, reversible: 'from-source',
            detail: sentences(say('ledger.write.fitted-curves', { tolerance: s.tolerance })),
        }));
    }
    if (s.edges.sampled > 0) {
        L.push(entry({ effect: 'changed', subject: 'edges', count: s.edges.sampled, reversible: 'from-source', detail: sentences(say('ledger.write.sampled-curves')) }));
    }
    L.push(entry({ effect: 'kept', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.write.units', { unit: `term.unit-${s.units}` })) }));
    return L;
}

/**
 * The ledger of an STL write.
 * @internal
 */
export function stlWriteLedger(triangles: number, skippedFaces: number, unit: LengthUnit): LedgerEntry[] {
    const L: LedgerEntry[] = [
        entry({ effect: 'changed', subject: 'faces', reversible: 'from-source', detail: sentences(say('ledger.write.triangles', { triangles })) }),
        entry({ effect: 'lost', subject: 'surfaces', reversible: 'from-source', detail: sentences(say('ledger.write.stl-holds-triangles')) }),
    ];
    if (skippedFaces > 0) {
        L.push(entry({ effect: 'lost', subject: 'faces', count: skippedFaces, reversible: 'from-source', detail: sentences(say('ledger.write.faces-no-triangles')) }));
    }
    L.push(entry({ effect: 'kept', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.write.units', { unit: `term.unit-${unit}` })) }));
    return L;
}

/**
 * The ledger of a FOLD write: what its note says could not go in as it
 * is, if anything.
 * @internal
 */
export function foldWriteLedger(note: string | undefined, unit: LengthUnit): LedgerEntry[] {
    const L: LedgerEntry[] = [];
    if (note) L.push(entry({ effect: 'changed', subject: 'creases', reversible: 'from-source', detail: note }));
    L.push(entry({ effect: 'kept', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.write.units', { unit: `term.unit-${unit}` })) }));
    return L;
}
