import { kernelPart } from '../kernelPart';
import { Matrix4, Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';

/**
 * ADR-091 band 4 — a Sweep along a path keeps its derivation, and a direct
 * edit re-fits it first, by the rule a Revolve follows
 * (`RevolutionRecord.ts`).
 *
 * A swept solid is `N` placements of one profile ring, one per station of
 * the path. The record keeps each station's placement (the map that takes
 * the authored profile to that station) and the rings by vertex id, so
 * ring `k` is ring `j` mapped by `placements[k] · placements[j]⁻¹`. After
 * each command, {@link reconcileSweeps} answers in the Revolve's order
 * (`SweepReconcile.ts`):
 *
 * 1. **Still a sweep.** Every ring is still its placed copy of ring 0. Kept.
 * 2. **Carried whole.** Every ring vertex took one similarity (a Move,
 *    Rotate or uniform Scale of the whole solid): the placements are
 *    carried by it. Kept.
 * 3. **One profile edited (the re-fit).** Only one ring's vertices moved,
 *    and not all of them by one rigid motion (that moves a station, not
 *    the profile: it demotes, `station-moved`):
 *    that ring is the profile now, and every other ring is re-derived as
 *    its placed copy. On the faceted sweep, only walls the re-fit carries
 *    by moving vertices: straight edges round the rings, flat or ruled
 *    faces; on the exact sweep its curves and walls are re-derived too.
 *    Either way a face flat before the re-fit is flat after it.
 * 4. **Demote**, last: anything else, with its {@link SweepDemotion}. The
 *    record is dropped and the solid is ordinary geometry.
 *
 * Only a record that was consistent before the command is reconciled; one
 * that was not is dropped. This module keeps the record, its save and its
 * baseline, which are on first paint; the reconcile loads with the Sweep,
 * and a document carrying a record starts its load. Both sweeps record
 * themselves. The exact sweep (`SweepExact.ts`) also keeps how each strip
 * moves the profile ({@link SweepRecord.runs}): its re-fit re-derives the
 * curves round the rings and the walls between them, a strip along an arc
 * as the revolve piece it is (`SweepExactRefit.ts`).
 * @internal
 */
export interface SweepRecord {
    /** `placements[k]` takes the authored profile to station `k`. */
    readonly placements: readonly Matrix4[];
    /** `rings[k][i]`: profile vertex `i` at station `k`. */
    readonly rings: readonly (readonly string[])[];
    /**
     * The exact sweep's strips: `runs[s]` moves ring `s` to ring `s + 1`
     * (to ring 0 at a closed sweep's seam, so a closed sweep has one per
     * ring), straight or turned about an axis the two placements give,
     * or along a curved piece of the path: `track` keeping the profile's
     * orientation (each corner's edge the piece moved), `offset` turning
     * it in a flat piece's plane (each corner's edge the piece's offset).
     * Those two read the piece back off the strip's own edges.
     * Absent on the faceted sweep, whose walls are all flat or ruled
     * between straight edges.
     */
    readonly runs?: readonly SweepRun[];
}

/** @internal */
export type SweepRun = 'line' | 'arc' | 'track' | 'offset';

/** @internal */
export type SweepOutcome = 'kept' | 'carried' | 'refit' | 'demoted';

/**
 * Why a record was demoted.
 *
 * - `stale`: it did not hold before the command, or a ring vertex is gone.
 * - `unexplained`: no outcome explains the edit (two rings edited).
 * - `station-moved`: one ring moved whole, its shape kept (an end face
 *   offset or moved on its own): the profile is unchanged, so there is
 *   nothing to re-fit, and carrying that ring's motion to the other
 *   stations would move faces the edit left alone. The edit stands.
 * - `curved-wall`: an edge round a ring is curved, or a face there is
 *   neither flat nor ruled, so moving its vertices would not re-derive it.
 * - `wall-not-planar`: the re-fit would bend a flat face; it is undone.
 * - `curve-not-refit`: on an exact sweep, the edited ring's curved edge
 *   is no longer one the other stations can carry (its kind changed, it
 *   misses its ends, or an arc strip would need it cut in more pieces).
 * - `wall-not-matched`: on an exact sweep, a wall or edge between the
 *   rings is not where the record says, or did not re-derive; what the
 *   re-fit changed is put back.
 * - `reconcile-not-loaded`: the reconcile (`SweepReconcile.ts`) had not
 *   loaded when a ring vertex moved; the load is started.
 * @internal
 */
export type SweepDemotion =
    | 'stale'
    | 'unexplained'
    | 'station-moved'
    | 'curved-wall'
    | 'wall-not-planar'
    | 'curve-not-refit'
    | 'wall-not-matched'
    | 'reconcile-not-loaded';

/**
 * The curve rule (`CurveReconciler.reconcileCurvesOf`), passed in by the
 * command seam: an exact sweep's re-fit runs it on the edited ring's
 * edges first, as the Revolve's patch re-fit does.
 * @internal
 */
export type RefitCurves = (mesh: HalfEdgeMesh, halfEdgeIds: ReadonlySet<string>) => unknown;

/** @internal */
export interface SweepReconciliation {
    readonly id: string;
    readonly outcome: SweepOutcome;
    readonly reason?: SweepDemotion;
}

/**
 * Ring positions of every record before a command, keyed by record id
 * (`null` for one naming a vertex the mesh does not have).
 * @internal
 */
export type SweepBaseline = ReadonlyMap<string, ReadonlyMap<string, Vector3> | null>;

/**
 * One record against its baseline: its reconciliation, or `null` when the
 * command left it alone. Drops a demoted record from `mesh.records.sweeps`.
 * @internal
 */
export type SweepReconcile = (
    mesh: HalfEdgeMesh,
    id: string,
    rec: SweepRecord,
    before: ReadonlyMap<string, Vector3>,
    refitCurves?: RefitCurves,
) => SweepReconciliation | null;

let reconcileImpl: SweepReconcile | null = null;

/** Load (once) the reconcile; it registers itself as it evaluates. */
const reconcilePart = kernelPart('sweep-reconcile', () => import('./SweepReconcile'), () => reconcileImpl !== null);

/** @internal */
export function registerSweepReconcile(reconcile: SweepReconcile): void {
    reconcileImpl = reconcile;
}

/**
 * The registered reconcile, or `null` (and its load started).
 * @internal
 */
export function sweepReconcileOrNull(): SweepReconcile | null {
    if (!reconcileImpl) void reconcilePart().catch(() => undefined);
    return reconcileImpl;
}

/** @internal */
export function captureSweeps(mesh: HalfEdgeMesh): SweepBaseline {
    const out = new Map<string, Map<string, Vector3> | null>();
    for (const [id, rec] of mesh.records.sweeps) {
        const snap = new Map<string, Vector3>();
        for (const vid of rec.rings.flat()) {
            const v = mesh.vertices.get(vid);
            if (!v) break;
            snap.set(vid, v.position.clone());
        }
        out.set(id, snap.size === new Set(rec.rings.flat()).size ? snap : null);
    }
    return out;
}

/**
 * Reconcile every sweep against what the last command did to it (the
 * module doc's four outcomes). Moves vertices only for a re-fit.
 * @internal
 */
export function reconcileSweeps(
    mesh: HalfEdgeMesh,
    baseline: SweepBaseline | undefined,
    refitCurves?: RefitCurves,
): SweepReconciliation[] {
    const out: SweepReconciliation[] = [];
    for (const [id, rec] of [...mesh.records.sweeps]) {
        // A record this command made is its own; it starts consistent.
        if (!baseline || !baseline.has(id)) continue;
        const before = baseline.get(id);
        const impl = sweepReconcileOrNull();
        let r: SweepReconciliation | null;
        if (before && impl) r = impl(mesh, id, rec, before, refitCurves);
        else if (before && rec.rings.flat().every((vid) => mesh.vertices.get(vid)?.position.equals(before.get(vid)!))) r = null;
        else r = { id, outcome: 'demoted', reason: before ? 'reconcile-not-loaded' : 'stale' };
        if (r?.outcome === 'demoted') mesh.records.sweeps.delete(id);
        if (r) out.push(r);
    }
    return out;
}

/**
 * Saved form: each placement as its sixteen elements (column-major),
 * omitted from a save that has none. `runs` only on an exact sweep.
 * @internal
 */
export interface SweepRecordJSON {
    id: string;
    placements: number[][];
    rings: string[][];
    runs?: SweepRun[];
}

/**
 * Saved form of every record. One naming a vertex the mesh no longer has
 * (its solid deleted since, as a push onto the part's back deletes it) is
 * left out, as {@link sweepsFromJSON} would skip it: a save loads back
 * byte for byte.
 * @internal
 */
export function sweepsToJSON(mesh: HalfEdgeMesh): SweepRecordJSON[] {
    return [...mesh.records.sweeps].filter(([, r]) => r.rings.every((ring) => ring.every((v) => mesh.vertices.has(v)))).map(([id, r]) => ({
        id,
        placements: r.placements.map((m) => [...m.elements]),
        rings: r.rings.map((ring) => [...ring]),
        ...(r.runs ? { runs: [...r.runs] } : {}),
    }));
}

/**
 * Restore saved records. A malformed entry, or one naming a vertex the
 * mesh does not have, is skipped: the solid loads as ordinary geometry.
 * @internal
 */
export function sweepsFromJSON(mesh: HalfEdgeMesh, data: unknown): void {
    mesh.records.sweeps.clear();
    if (!Array.isArray(data)) return;
    for (const d of data as Partial<SweepRecordJSON>[]) {
        if (typeof d?.id !== 'string' || !Array.isArray(d.placements) || !Array.isArray(d.rings)) continue;
        const { placements, rings, runs } = d;
        if (rings.length !== placements.length || rings.length < 2) continue;
        if (runs !== undefined && (!Array.isArray(runs)
            || (runs.length !== rings.length && runs.length !== rings.length - 1)
            || runs.some((r) => r !== 'line' && r !== 'arc' && r !== 'track' && r !== 'offset'))) continue;
        if (placements.some((m) => !Array.isArray(m) || m.length !== 16 || m.some((x) => !Number.isFinite(x)))) continue;
        if (rings.some((r) => !Array.isArray(r) || r.length !== rings[0].length || r.some((v) => !mesh.vertices.has(v)))) continue;
        mesh.records.sweeps.set(d.id, {
            placements: placements.map((m) => new Matrix4().fromArray(m)),
            rings: rings.map((r) => [...r]),
            ...(runs ? { runs: [...runs] } : {}),
        });
    }
    if (mesh.records.sweeps.size > 0) sweepReconcileOrNull();
}
