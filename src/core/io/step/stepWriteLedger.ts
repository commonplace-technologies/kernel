/**
 * The ledger of a STEP write: which faces and edges went into the file on
 * their exact surfaces and curves, which were fitted or sampled (in this
 * write, or before it: `FaceSource.ts`), and which were left out.
 */
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import type { StepExportResult, StepExportSummary } from './StepExporter';
import { writeEntry as entry } from '@commonplace-technologies/kernel/step-support';
import { say, sentences } from '@commonplace-technologies/kernel/step-support';

const NONE_SOURCED: StepExportResult['sourced'] = { fitted: 0, fittedGap: 0, faceted: 0, edges: 0 };

/**
 * The ledger of a STEP write, from its summary and the faces among those
 * written exactly whose surfaces came from a mesh.
 * @internal
 */
export function stepWriteLedger(s: StepExportSummary, sourced: StepExportResult['sourced'] = NONE_SOURCED): LedgerEntry[] {
    const L: LedgerEntry[] = [];
    // A face fitted to a mesh, or a mesh's facet, is written exactly as the model holds it,
    // but its surface is not the geometry the mesh was made from, so it is not counted as exact.
    const exact = s.faces.exact - sourced.fitted - sourced.faceted;
    if (exact > 0) {
        L.push(entry({ effect: 'kept', subject: 'faces', count: exact, reversible: 'exact', detail: sentences(say('ledger.write.exact-surfaces')) }));
    }
    if (sourced.fitted > 0) {
        L.push(entry({
            effect: 'changed', subject: 'faces', count: sourced.fitted, reversible: 'none',
            detail: sentences(sourced.fittedGap > 0
                ? say('ledger.write.fitted-before', { gap: sourced.fittedGap })
                : say('ledger.write.fitted-before#no-gap')),
        }));
    }
    if (sourced.faceted > 0) {
        L.push(entry({ effect: 'changed', subject: 'faces', count: sourced.faceted, reversible: 'none', detail: sentences(say('ledger.write.mesh-facets')) }));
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
    const exactEdges = s.edges.exact - sourced.edges;
    if (exactEdges > 0) {
        L.push(entry({ effect: 'kept', subject: 'edges', count: exactEdges, reversible: 'exact', detail: sentences(say('ledger.write.exact-curves')) }));
    }
    if (sourced.edges > 0) {
        L.push(entry({ effect: 'changed', subject: 'edges', count: sourced.edges, reversible: 'none', detail: sentences(say('ledger.write.mesh-edges')) }));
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

