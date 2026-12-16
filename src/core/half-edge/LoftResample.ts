import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { collectVertexRing } from './VertexRing';

/**
 * ADR-091 band 4 — a Loft's resampled corners follow their profile
 * (decision 2026-10-16: re-fit first).
 *
 * When the two profiles of a Loft have different corner counts, the tool
 * adds points on the sparser profile's edges so the rulings pair up
 * (ADR-027 L2). Those points are derived: each lies a fixed fraction `t`
 * of the way from one profile corner `a` to the next `b`. The record
 * keeps that, so a later edit that moves a corner moves the points on its
 * edges with it, and the cap stays the profile that was drawn instead of
 * kinking at a point left behind. The profile's own corners, and every
 * other vertex of the solid, are ordinary geometry already.
 *
 * After each command, for every recorded point, in order:
 *
 * 1. **Its own edit wins.** The point moved: kept if it is still at `t`
 *    between its corners (they moved with it), else dropped — the point
 *    is ordinary geometry now.
 * 2. **Re-fit.** A corner moved and the point did not: it is put back at
 *    `t` between the corners where they are now.
 * 3. **Demote** when a corner or the point is gone.
 *
 * As with the curve and revolution passes, only an entry consistent
 * before the command is reconciled.
 * @internal
 */
export interface LoftResample {
    /** The id of the corner the point starts from. */
    readonly a: string;
    /** The id of the corner the point runs toward. */
    readonly b: string;
    /** Where the point is between the two corners, from 0 at `a` to 1 at `b`. */
    readonly t: number;
}

function at(mesh: HalfEdgeMesh, r: LoftResample): Vector3 | null {
    const a = mesh.vertices.get(r.a);
    const b = mesh.vertices.get(r.b);
    return a && b ? a.position.clone().lerp(b.position, r.t) : null;
}

function tolerance(points: readonly Vector3[]): number {
    let extent = 0;
    for (const p of points) extent = Math.max(extent, p.distanceTo(points[0]));
    return TOLERANCES.derivedFollowRel * Math.max(1, extent);
}

/**
 * Positions before a command, of every entry consistent then.
 * @internal
 */
export type LoftResampleBaseline = ReadonlyMap<string, { v: Vector3; a: Vector3; b: Vector3 } | null>;

/** @internal */
export function captureLoftResamples(mesh: HalfEdgeMesh): LoftResampleBaseline {
    const out = new Map<string, { v: Vector3; a: Vector3; b: Vector3 } | null>();
    for (const [id, r] of mesh.records.loftResamples) {
        const v = mesh.vertices.get(id);
        const p = at(mesh, r);
        if (!v || !p) { out.set(id, null); continue; }
        const a = mesh.vertices.get(r.a)!.position;
        const b = mesh.vertices.get(r.b)!.position;
        out.set(id, p.distanceTo(v.position) <= tolerance([a, b]) * 10
            ? { v: v.position.clone(), a: a.clone(), b: b.clone() }
            : null);
    }
    return out;
}

/** @internal */
export type LoftResampleOutcome = 'refit' | 'demoted';

/**
 * Reconcile every recorded point (the module doc's order). Returns what
 * changed; a point left where it was is not listed.
 * @internal
 */
export function reconcileLoftResamples(
    mesh: HalfEdgeMesh,
    baseline: LoftResampleBaseline | undefined,
): { id: string; outcome: LoftResampleOutcome }[] {
    const out: { id: string; outcome: LoftResampleOutcome }[] = [];
    const moved = new Set<Vertex>();
    for (const [id, r] of [...mesh.records.loftResamples]) {
        if (!baseline || !baseline.has(id)) continue; // this command's own
        const before = baseline.get(id);
        const v = mesh.vertices.get(id);
        const p = at(mesh, r);
        if (!before || !v || !p) {
            mesh.records.loftResamples.delete(id);
            out.push({ id, outcome: 'demoted' });
            continue;
        }
        const tol = tolerance([before.a, before.b]);
        if (v.position.distanceTo(before.v) > tol) {
            if (p.distanceTo(v.position) > tol * 10) {
                mesh.records.loftResamples.delete(id);
                out.push({ id, outcome: 'demoted' });
            }
            continue;
        }
        if (p.distanceTo(v.position) > tol) {
            v.position.copy(p);
            moved.add(v);
            out.push({ id, outcome: 'refit' });
        }
    }
    const faces = new Set<Face>();
    for (const v of moved) {
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
        for (const h of collectVertexRing(v, mesh.halfEdges.size + 1, 'LoftResample')) {
            for (const e of [h, h.twin]) {
                if (!e?.twin) continue;
                mesh.spatialIndex.update({ id: e.id, position: e.twin.vertex.position, type: 'edge', start: e.twin.vertex.position, end: e.vertex.position });
                if (e.face) faces.add(e.face);
            }
        }
    }
    for (const f of faces) mesh.reindexFace(f);
    return out;
}

/** @internal */
export function loftResamplesToJSON(mesh: HalfEdgeMesh): [string, string, string, number][] {
    return [...mesh.records.loftResamples].map(([id, r]) => [id, r.a, r.b, r.t]);
}

/**
 * A malformed entry, or one naming a missing vertex, is skipped.
 * @internal
 */
export function loftResamplesFromJSON(mesh: HalfEdgeMesh, data: unknown): void {
    mesh.records.loftResamples.clear();
    if (!Array.isArray(data)) return;
    for (const d of data) {
        if (!Array.isArray(d) || d.length !== 4) continue;
        const [id, a, b, t] = d as unknown[];
        if (typeof id !== 'string' || typeof a !== 'string' || typeof b !== 'string' || typeof t !== 'number') continue;
        if (!mesh.vertices.has(id) || !mesh.vertices.has(a) || !mesh.vertices.has(b) || !(t > 0 && t < 1)) continue;
        mesh.records.loftResamples.set(id, { a, b, t });
    }
}

/**
 * ADR-027 L4 — a Loft along guide rails keeps its derivation (ADR-091
 * band 4). `rings[k][i]` is corner `i` at station `k`, ring 0 the source
 * profile; `profiles` the stations that are profiles (first 0, last the
 * top). The rails' vertices and curves and the profiles are the inputs;
 * every other station vertex, the curve of every other corner's wall edge
 * and the walls are derived from them (`LoftRailMath.ts`): corner `i` at
 * blend `s[k]` between its profiles, moved by the weighted moves of the
 * rails `weights[i] = [a, b, f]` (`1 − f` of rail `a`'s, `f` of `b`'s).
 * After a command that moved an input, the derivation is re-run; it
 * demotes, with a reason, when it cannot hold.
 * @internal
 */
export interface LoftRailRecord {
    /** The vertex ids of each station, corner by corner. Station 0 is the source profile. */
    readonly rings: readonly (readonly string[])[];
    /** The indices of the stations that are profiles: the first is 0, the last the top. */
    readonly profiles: readonly number[];
    /** Each station's blend between the profiles on either side of it, from 0 to 1. */
    readonly s: readonly number[];
    /** The corners that are guide rails. */
    readonly rails: readonly number[];
    /** For each corner, `[a, b, f]`: it moves by `1 − f` of rail `a`'s move and `f` of rail `b`'s. */
    readonly weights: readonly (readonly [number, number, number])[];
    /** The rail corners' wall edges (half-edge ids, station by station, the
     * rails in order): an edit of their curves alone re-fits too. */
    readonly edges: readonly string[];
}

/**
 * Why a rail record was demoted: `stale` (a vertex or wall edge is gone,
 * or it did not hold before the command), `refit-not-loaded` (the lazy
 * re-derivation had not loaded), `curve-not-refit` (a rail curve no
 * longer ends at its vertices, or is not a line, arc, ellipse or cubic
 * Bézier), `derived-edited` (a derived vertex was moved on its own),
 * `not-exact` (an exact wall edge can no longer be carried exactly).
 * @internal
 */
export type LoftRailDemotion = 'stale' | 'refit-not-loaded' | 'curve-not-refit' | 'derived-edited' | 'not-exact';

/** @internal */
export interface LoftRailBaselineEntry {
    readonly pos: ReadonlyMap<string, Vector3>;
    readonly curves: readonly unknown[];
}

/** @internal */
export type LoftRailBaseline = ReadonlyMap<string, LoftRailBaselineEntry | null>;

/**
 * The re-derivation (`LoftRailMath.refitLoftRail`), registered by the lazy
 * developed-arc chunk. `null` when it re-fitted, `'kept'` when nothing
 * needed to move, else why it demotes.
 * @internal
 */
export type LoftRailRefit = (
    mesh: HalfEdgeMesh,
    rec: LoftRailRecord,
    before: LoftRailBaselineEntry,
    refitCurves?: (mesh: HalfEdgeMesh, halfEdgeIds: ReadonlySet<string>) => unknown,
) => LoftRailDemotion | 'kept' | null;

/** @internal */
export function captureLoftRails(mesh: HalfEdgeMesh): LoftRailBaseline {
    const out = new Map<string, LoftRailBaselineEntry | null>();
    for (const [id, rec] of mesh.records.loftRails) {
        const pos = new Map<string, Vector3>();
        for (const vid of rec.rings.flat()) {
            const v = mesh.vertices.get(vid);
            if (v) pos.set(vid, v.position.clone());
        }
        const curves = rec.edges.map((e) => mesh.halfEdges.get(e)?.curve);
        out.set(id, curves.every(Boolean) ? { pos, curves } : null);
    }
    return out;
}

/**
 * Reconcile every rail record after a command (see {@link LoftRailRecord}):
 * when an input moved, re-run the lazy derivation, or demote.
 * @internal
 */
export function reconcileLoftRails(
    mesh: HalfEdgeMesh,
    baseline: LoftRailBaseline | undefined,
    refitCurves?: (mesh: HalfEdgeMesh, halfEdgeIds: ReadonlySet<string>) => unknown,
): { id: string; reason: LoftRailDemotion | null }[] {
    const out: { id: string; reason: LoftRailDemotion | null }[] = [];
    for (const [id, rec] of [...mesh.records.loftRails]) {
        const before = baseline?.get(id);
        if (before === undefined) continue; // this command's own
        let reason: LoftRailDemotion | 'kept' | null = 'stale';
        if (before && rec.rings.flat().every((v) => mesh.vertices.has(v))) {
            const tol = tolerance([...before.pos.values()]);
            const impl = developedArcImplOrNull();
            reason = [...before.pos].some(([v, p]) => mesh.vertices.get(v)!.position.distanceTo(p) > tol)
                || rec.edges.some((e, i) => mesh.halfEdges.get(e)?.curve !== before.curves[i])
                ? (impl ? impl.loftRailRefit(mesh, rec, before, refitCurves) : 'refit-not-loaded')
                : 'kept';
        }
        if (reason === 'kept') continue;
        if (reason) mesh.records.loftRails.delete(id);
        out.push({ id, reason });
    }
    return out;
}

/**
 * A malformed entry, or one naming a missing vertex, is skipped (the
 * re-derivation reads the rest, and demotes what does not fit). A
 * document carrying one starts the load of its re-derivation.
 * @internal
 */
export function loftRailsFromJSON(mesh: HalfEdgeMesh, data: unknown): void {
    mesh.records.loftRails.clear();
    for (const d of Array.isArray(data) ? data : []) {
        const { id, ...r } = Object(d);
        if (typeof id === 'string' && r.rings?.every?.((ring: string[]) => ring.every?.((v) => mesh.vertices.has(v)))) {
            mesh.records.loftRails.set(id, r);
        }
    }
    if (mesh.records.loftRails.size > 0) developedArcImplOrNull();
}
