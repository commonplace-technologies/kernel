/**
 * Tier 3 of the shared rim sampler ({@link ./RimSampler.ts}): a holed
 * strip's hole-ring edges split where the strip's own columns (and rows,
 * on a strip that twists) cut them, so the face across the rim reads the
 * same points. Moved from `bsp/TessellationGateway.ts` unchanged (plan
 * 2026-11-24, slice T2′).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { UvPoint } from '../math/RuledStripTrim';
import { snapPointToCells, splitAtCellLines } from '../math/RuledStripColumnTrim';
import { rotateClosedSamples, wrapU } from '../math/ClosedBandSeam';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';
import { hasStripRails, isClosedBand, meetsMoreThanItsRim, type TrimFrame } from './RimSamplerFrames';

/** Sample `i` of `n` on rim edge `he` is a corner a third edge meets ({@link meetsMoreThanItsRim}). */
function pinnedAt(he: HalfEdge, i: number, n: number): boolean {
    if (i === 0) return meetsMoreThanItsRim(he.twin?.vertex);
    if (i === n - 1) return meetsMoreThanItsRim(he.vertex);
    return false;
}
import type { RimSampler } from './RimSampler';


/**
 * Tier 3 of {@link RimSampler}: split every hole-ring edge of a
 * TRIMMED curved strip at the strip's `u`-column boundaries, and record
 * the result on the edge so the face across the rim reads the same
 * points.
 *
 * **The defect this closes.** The trimmed strip keeps every output
 * triangle inside a single `[uGrid[k], uGrid[k+1]]` column — that is
 * what keeps a trimmed triangle inside the chord budget — so it cuts
 * whatever crosses a column line, INCLUDING a hole-ring edge (originally
 * by clipping, since an earlier fix by pre-splitting the ring), so the
 * rim acquired vertices on the band side that the neighboring face
 * (the window's mouth wall, or a coincident pane) knew nothing about.
 * The soup then opened along the rim: on a validator-clean digon
 * cylinder carrying a window, 47 half-edges came back with a null twin
 * and `MeshBoolean` refused with `open-result`.
 *
 * **The invariant.** Pre-split the ring so no ring edge spans a column
 * boundary, at the same grid lines the strip splits it at, so the band's
 * rim is exactly the polyline this pass recorded, which is exactly what
 * {@link denseLoopPolygon} hands the neighbor. Note it is not enough to
 * raise the ring edge's sample COUNT (tier 2's mechanism): the crossings
 * sit at specific `u` values, not at uniform parameters along the edge,
 * so the positions themselves have to be shared.
 *
 * **Where the split points come from.** A crossing lands exactly on a
 * grid abscissa `u_k = k/(N−1)`, so its rails are the strip's own
 * `k`-th samples and the point is `(1−v)·A_k + v·B_k` — the same
 * expression `pushTrimmedRuledStripFace`'s `surfaceAt` evaluates, off
 * the same cached samples. No rail is re-evaluated and no new
 * approximation is introduced.
 *
 * **Bail-outs are silent and lossless.** Any face whose rings cannot be
 * inverted is left untouched; the emission path re-does the inversion
 * and raises the properly-typed {@link BooleanTessellationRejection}
 * there, so the rejection matrix is byte-for-byte unchanged.
 * @internal
 */
export function splitHoleRingEdgesAtColumns(
    mesh: HalfEdgeMesh,
    face: Face,
    sampler: RimSampler,
    setRimPolyline: (he: HalfEdge, points: Vector3[]) => void,
): void {
    if (!hasStripRails(face)) return;
    if (sampler.rowsOf(face)) {
        splitHoleRingEdgesAtCells(mesh, face, sampler, setRimPolyline);
        return;
    }
    const { railA, railB } = face.surface;
    const N = sampler.countOf(railA);
    if (N < 2 || sampler.countOf(railB) !== N) return;

    let aSamples = sampler.polylineOf(railA);
    let bSamples = sampler.polylineOf(railB).slice().reverse();
    if (aSamples.length !== N || bSamples.length !== N) return;

    // A CLOSED band is tessellated in the rotated domain
    // `u' = (u − shift/(N−1)) mod 1` so its seam misses every hole ring
    // (see {@link ../math/ClosedBandSeam.ts}). The rim crossings this pass
    // records have to be the ones the band's own clipping will make, so
    // it works in the same rotated domain — same grid, same columns.
    let shift = 0;
    const closed = isClosedBand(face);
    if (closed) {
        const resolved = sampler.seamShiftOf(face);
        // Unplaceable seam — the emission path raises the typed
        // `closed-band-wall` rejection; nothing to pre-split.
        if (resolved === null) return;
        shift = resolved;
        aSamples = rotateClosedSamples(aSamples, shift);
        bSamples = rotateClosedSamples(bSamples, shift);
    }
    // A closed band always wraps into the rotated domain: a descriptor
    // ring's `u` is unwrapped (ADR-026 4c-4), and an inverted one's is
    // already in `[0, 1)`, where `wrapU` is the identity.
    const toDomain = (u: number): number =>
        closed ? wrapU(u - shift / (N - 1)) : u;

    /** `S(u_k, v)` off the strip's own rail samples. */
    const atColumn = (k: number, v: number): Vector3 => {
        const a = aSamples[k];
        const b = bSamples[k];
        return new Vector3(
            a.x + (b.x - a.x) * v,
            a.y + (b.y - a.y) * v,
            a.z + (b.z - a.z) * v,
        );
    };

    /** `(u, v)` between two columns, on their chords. */
    const atChord = (u: number, v: number): Vector3 => {
        const x = Math.min(Math.max(u, 0), 1) * (N - 1);
        const k = Math.min(Math.floor(x), N - 2), t = x - k;
        return atColumn(k, v).lerp(atColumn(k + 1, v), t);
    };

    // A seam run through one opening: that ring is read
    // about the seam (`u'` in `[−½, ½)`), and split at the seam too.
    const seamRings = closed ? sampler.seamRingsOf(face) : [];
    for (let li = 0; li < face.innerLoops.length; li++) {
        const centered = seamRings.includes(li);
        for (const he of mesh.getFaceEdges(face, li)) {
            const base = sampler.polylineOfRaw(he);
            if (base.length < 2) continue;

            // This rim edge's samples on the rail pair — the descriptor's
            // own `(u, v)` for a developed ring, the inverse otherwise
            // (shared with the emission path, see `rimUVOf`). A failure
            // here is not ours to report — leave the edge alone.
            const rim = sampler.rimUVOf(he, face);
            if (rim.failed || rim.uv.length !== base.length) continue;
            const uv = rim.uv.map(([u, v]) => {
                const w = toDomain(u);
                return { u: centered && w >= 0.5 ? w - 1 : w, v };
            });

            // On chords (the rule's `frameOnChords`) the strip puts its rim
            // samples on its columns' chords, and the face across reads them there.
            const onChords = sampler.rule.frameOnChords;
            const rimAt = (i: number): Vector3 => (onChords && !pinnedAt(he, i, base.length) ? atChord(uv[i].u, uv[i].v) : base[i]);
            const out: Vector3[] = [rimAt(0)];
            for (let i = 0; i + 1 < base.length; i++) {
                const u0 = uv[i].u;
                const u1 = uv[i + 1].u;
                const v0 = uv[i].v;
                const v1 = uv[i + 1].v;
                const du = u1 - u0;
                if (Math.abs(du) > COLUMN_CROSSING_MIN_SPAN) {
                    // Grid indices strictly between u0 and u1, walked in
                    // the direction the edge runs.
                    const kFrom = Math.floor(Math.min(u0, u1) * (N - 1)) + 1;
                    const kTo = Math.ceil(Math.max(u0, u1) * (N - 1)) - 1;
                    const ks: number[] = [];
                    for (let k = kFrom; k <= kTo; k++) {
                        if (!centered && (k <= 0 || k >= N - 1)) continue;
                        ks.push(k);
                    }
                    if (du < 0) ks.reverse();
                    for (const k of ks) {
                        const uk = k / (N - 1);
                        const t = (uk - u0) / du;
                        if (!(t > COLUMN_CROSSING_MIN_SPAN &&
                              t < 1 - COLUMN_CROSSING_MIN_SPAN)) continue;
                        out.push(atColumn(((k % (N - 1)) + (N - 1)) % (N - 1), v0 + (v1 - v0) * t));
                    }
                }
                out.push(rimAt(i + 1));
            }
            if (out.length > base.length || onChords) setRimPolyline(he, out);
        }
    }
}

/**
 * Tier 3 on a host that twists: its holed strip is cut in cells
 * ({@link RimSampler.rowsOf}), so each hole-ring edge is split at the
 * rows as well as the columns, at the points the cell triangulation
 * splits it at (`splitAtCellLines`, on the ring as the triangulation
 * sees it: in the frame's domain, put on the lines it lies near), each
 * evaluated through the host's frame. The face across the rim (a pane,
 * a patch's twin of the ring) then meets the cells' rim point for point.
 * A host that cannot be framed is left alone, as above: the emission
 * path raises its typed rejection.
 */
function splitHoleRingEdgesAtCells(
    mesh: HalfEdgeMesh,
    face: Face,
    sampler: RimSampler,
    setRimPolyline: (he: HalfEdge, points: Vector3[]) => void,
): void {
    let frame: TrimFrame;
    try {
        frame = sampler.trimFrameOf(face);
    } catch {
        return;
    }
    const vGrid = frame.vGrid;
    if (!vGrid) return;
    for (let li = 0; li < face.innerLoops.length; li++) {
        for (const he of mesh.getFaceEdges(face, li)) {
            const base = sampler.polylineOfRaw(he);
            if (base.length < 2) continue;
            const rim = sampler.rimUVOf(he, face);
            if (rim.failed || rim.uv.length !== base.length) continue;
            const uv = rim.uv.map(([u, v]) => cellRingPoint(frame, u, v));
            const onChords = sampler.rule.frameOnChords;
            const rimAt = (i: number): Vector3 => (onChords && !pinnedAt(he, i, base.length) ? frame.surfaceAt(uv[i]) : base[i]);
            const out: Vector3[] = [rimAt(0)];
            for (let i = 0; i + 1 < base.length; i++) {
                for (const c of splitAtCellLines(uv[i], uv[i + 1], frame.uGrid, vGrid)) {
                    out.push(frame.surfaceAt(c));
                }
                out.push(rimAt(i + 1));
            }
            if (out.length > base.length || onChords) setRimPolyline(he, out);
        }
    }
}

/**
 * A rim sample `(u, v)` as the cell triangulation reads it on `frame`
 * (whose `vGrid` is set): in the frame's domain, inside the unit square
 * (`normalizeRing`'s clamp) and put on the cell lines it lies near.
 * @internal
 */
export function cellRingPoint(frame: TrimFrame, u: number, v: number): UvPoint {
    const clamp = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
    return snapPointToCells([clamp(frame.toDomain(u)), clamp(v)], frame.uGrid, frame.vGrid ?? []);
}

/**
 * Parameter slack for the tier-3 column split. A crossing closer to a
 * rim sample than this is already represented by that sample, so
 * inserting it would only manufacture a zero-length rim segment; and a
 * rim edge whose `u`-span is under it is effectively a ruling (constant
 * `u`) with no crossing to find.
 */
const COLUMN_CROSSING_MIN_SPAN = PARAM_RESOLUTION;
