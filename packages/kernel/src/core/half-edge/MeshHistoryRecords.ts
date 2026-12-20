/**
 * Plan 122 H3 — a mesh's feature history: how a revolve, loft, sweep or
 * patch fill was made, kept so an edit can re-derive the feature. One
 * object on the mesh (`HalfEdgeMesh.records`) instead of five maps on the
 * class. Saved in the mesh's JSON under the same keys as before.
 */
import type { RevolutionRecord } from './RevolutionRecord';
import type { LoftRailRecord, LoftResample } from './LoftResample';
import type { SweepRecord } from './SweepRecord';
import type { PatchFillRecord } from './PatchFillRecord';
import { NO_CARRIERS, type CarrierTable } from './CarrierTable';

/**
 * The feature-history records of one mesh. Each map is empty for a mesh
 * with none of that feature.
 * @internal
 */
export class MeshHistoryRecords {
    /**
     * ADR-091 band 4 — the revolutions Revolve made, which follow their
     * profile until an edit no re-fit explains (`RevolutionRecord.ts`).
     */
    revolutions: Map<string, RevolutionRecord> = new Map();
    /**
     * ADR-091 band 4 — the points a Loft added on a profile's edges,
     * which follow the profile's corners (`LoftResample.ts`). Keyed by
     * vertex id.
     */
    loftResamples: Map<string, LoftResample> = new Map();
    /**
     * ADR-027 L4 — the Lofts along guide rails, which follow their rails
     * and profiles (`LoftResample.ts`, `LoftRailRecord`).
     */
    loftRails: Map<string, LoftRailRecord> = new Map();
    /**
     * ADR-091 band 4 — the Sweeps along a path, which follow their
     * profile (`SweepRecord.ts`).
     */
    sweeps: Map<string, SweepRecord> = new Map();
    /**
     * ADR-117 D4 — the faces a Patch fill made, which follow their frame
     * (`PatchFillRecord.ts`), keyed by face id.
     */
    patchFills: Map<string, PatchFillRecord> = new Map();
    /**
     * The carriers of the flat faces and drawn lines, for names that
     * survive splits and merges (`CarrierTable.ts`). Replaced, never
     * written into, by the sync after each edit (`CarrierSync.ts`).
     * @internal
     */
    carriers: CarrierTable = NO_CARRIERS;
}
