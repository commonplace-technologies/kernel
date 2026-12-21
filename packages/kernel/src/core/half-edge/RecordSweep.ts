/**
 * ADR-091 band 4 — making a Sweep's record (`SweepRecord.ts`): only the
 * Sweep makes one, so this half loads with it, off first paint.
 * @internal
 */
import type { Matrix4 } from '../math/linear';
import type { HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { SweepRun } from './SweepRecord';
import { tolerance } from './RevolutionRecord';
// The reconcile registers itself as it loads, so it loads with the Sweep.
import { sweepConsistent } from './SweepMaps';

let nextId = 1;

/**
 * Record the sweep the Sweep just made, inside its command so the record
 * is in the command's after-state. `rings[k]` is station `k`'s ring in
 * profile order and `placements[k]` the map that put it there; `runs`, on
 * the exact sweep only, how each strip moves it (`SweepRecord.runs`). `null`
 * (and nothing recorded) when a vertex is in two rings or a ring is not
 * where its placement says, so a sweep this module does not understand
 * stays ordinary geometry.
 * @internal
 */
export function recordSweep(
    mesh: HalfEdgeMesh,
    rings: readonly (readonly Vertex[])[],
    placements: readonly Matrix4[],
    runs?: readonly SweepRun[],
): string | null {
    if (rings.length < 2 || rings.length !== placements.length) return null;
    if (runs && runs.length !== rings.length && runs.length !== rings.length - 1) return null;
    const ids = rings.map((ring) => ring.map((v) => v.id));
    if (new Set(ids.flat()).size !== ids.flat().length) return null;
    const rec = { placements: placements.map((m) => m.clone()), rings: ids, ...(runs ? { runs: [...runs] } : {}) };
    const pos = rings.map((ring) => ring.map((v) => v.position));
    if (!sweepConsistent(rec, pos, tolerance(pos.flat()))) return null;
    let id: string;
    do id = `sweep-${nextId++}`; while (mesh.records.sweeps.has(id));
    mesh.records.sweeps.set(id, rec);
    return id;
}
