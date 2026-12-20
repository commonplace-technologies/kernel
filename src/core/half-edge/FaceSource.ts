/**
 * Where a face's surface came from when it is not geometry the model was
 * given or authored: a surface fitted to a triangle mesh, or a flat facet
 * of a mesh file standing for a surface the kernel never had. Kept on
 * the face (`Face.source`) so that a later writer says so in its ledger,
 * and a fitted surface is never written out as the original geometry
 * (a part read from STEP, written to STL, fitted back
 * and written to STEP again otherwise came out "exact").
 *
 * The record follows the face: a piece cut from it keeps it, a copy keeps
 * it, save and load, undo and the read workers keep it, and a transform
 * scales its gap as it scales the model's tolerances. Faces an operation
 * builds new (a push's walls, a Boolean's cutter faces) are authored and
 * carry none. No kernel operation reads it to decide geometry.
 * @internal
 */
import type { Matrix4 } from '../math/linear';
import { largestStretch } from '../math/LargestStretch';
import { LINEAR_MAP_REL } from '../math/tolerances/scene';
import type { HalfEdgeMesh } from './HalfEdgeMesh';

/**
 * Where a face's surface came from, when it is a reading of a triangle
 * mesh rather than geometry the model was given or drawn. A face read
 * as `face.source` is fitted, within a gap of 0.1, or faceted.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FaceSource {
    /**
     * `'fitted'`: a surface fitted to a triangle mesh, every point of the
     * mesh it stands for within `gap` of it. `'faceted'`: one flat facet
     * of a triangle mesh, as the mesh gave it.
     */
    readonly kind: 'fitted' | 'faceted';
    /** The largest distance from the fitted surface to the mesh, in model units; absent when it is not known. */
    readonly gap?: number;
}

/**
 * The source of a face two faces were joined into, with sources `a` and
 * `b`: a join never makes a reading of a mesh exact. A mesh's facets if
 * either was one; else fitted if either was, within the larger gap (not
 * known when either fitted face's is not); else none.
 * @internal
 */
export function joinedFaceSource(a: FaceSource | undefined, b: FaceSource | undefined): FaceSource | undefined {
    if (!a || !b) return a ?? b;
    if (a.kind === 'faceted' || b.kind === 'faceted') return { kind: 'faceted' };
    return a.gap === undefined || b.gap === undefined ? { kind: 'fitted' } : { kind: 'fitted', gap: Math.max(a.gap, b.gap) };
}

/**
 * A face source read from a saved record, or `undefined` for anything
 * malformed (one bad record never poisons a load).
 * @internal
 */
export function parseFaceSource(raw: unknown): FaceSource | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const r = raw as Record<string, unknown>;
    if (r.kind !== 'fitted' && r.kind !== 'faceted') return undefined;
    const gap = typeof r.gap === 'number' && Number.isFinite(r.gap) && r.gap >= 0 ? r.gap : undefined;
    return gap === undefined ? { kind: r.kind } : { kind: r.kind, gap };
}

/**
 * The saved form of a face source: the record itself (plain, immutable).
 * @internal
 */
export function faceSourceToJSON(s: FaceSource): { kind: FaceSource['kind']; gap?: number } {
    return s.gap === undefined ? { kind: s.kind } : { kind: s.kind, gap: s.gap };
}

/**
 * Mark every face of `mesh` with `source`.
 * @internal
 */
export function markFaceSources(mesh: HalfEdgeMesh, source: FaceSource): void {
    for (const f of mesh.faces.values()) f.source = source;
}

/**
 * The gaps a transform `m` gives the faces it moves: each multiplied by
 * the transform's largest stretch, as the edges' tolerances are, so a
 * scaled model still says how far its fitted faces may stand off. A
 * rigid motion leaves them. A face takes it when every corner of its
 * outer loop is in `moved`; `moved` omitted means every face.
 * @internal
 */
export function scaleFaceSourceGaps(mesh: HalfEdgeMesh, m: Matrix4, moved?: ReadonlySet<string>): void {
    let any = false;
    for (const f of mesh.faces.values()) if (f.source?.gap) { any = true; break; }
    if (!any) return;
    const k = largestStretch(m);
    if (Math.abs(k - 1) <= LINEAR_MAP_REL) return;
    for (const f of mesh.faces.values()) {
        const s = f.source;
        if (!s?.gap || !f.outerLoop) continue;
        if (moved) {
            let all = true, h = f.outerLoop;
            do { if (!moved.has(h.vertex.id)) { all = false; break; } h = h.next!; } while (h !== f.outerLoop);
            if (!all) continue;
        }
        f.source = { kind: s.kind, gap: s.gap * k };
    }
}
