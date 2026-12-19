/**
 * The ledger of a STEP write: which faces and edges went into the file on
 * their exact surfaces and curves, which were fitted or sampled, and which
 * were left out.
 */
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import type { StepExportSummary } from './StepExporter';
import { writeEntry as entry } from '@commonplace-technologies/kernel/step-support';
import { say, sentences } from '@commonplace-technologies/kernel/step-support';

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

