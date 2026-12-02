/**
 * seam placement for a holed CLOSED band (a monogon /
 * full-circle cylinder wall) on the BSP tessellation gateway.
 *
 * A closed band's `u` domain **wraps**: `u = 0` and `u = 1` are the same
 * ruling, and the "boundary" at either end is a seam the surface does
 * not actually have. `RuledStripTrim.triangulateTrimmedUnitSquare` works
 * on an honest unit square — an `earcut` outer ring of four corners with
 * hole rings strictly inside it — so a hole ring that straddles the seam
 * has a **disconnected** `(u, v)` pre-image and cannot be handed to it.
 * That is why a holed closed band was policy-rejected
 * (`reason: 'closed-band-wall'`) when the trimming shipped.
 *
 * **The close: move the seam, don't move the hole.** Nothing pins the
 * `u` origin to the rail half-edge's own start vertex — the band is a
 * circle, and any ruling can play the role of "u = 0". So this module
 * picks a seam ruling that misses every hole ring, and the strip is
 * tessellated in the rotated domain `u' = (u − u₀) mod 1`, in which
 * every ring is contiguous and strictly interior. Only when the rings
 * genuinely leave no usable gap does the typed rejection survive.
 *
 * **Why the shift is quantized to whole grid columns.** The strip's rail
 * samples are the shared per-edge densification (`BspEdgeSampler`) that
 * the neighboring cap emits along the same edge; the emitted band must
 * land on exactly those points or the soup opens along the rail. Shifting
 * the origin by an integer number of columns makes the rotated abscissae
 * `{(k₀ + i)/(N−1) mod 1}` the **same set** as the unrotated ones — the
 * rotation is a cyclic permutation of the rail's own sample array, so
 * the emitted points are bitwise identical, not merely close. A
 * free-floating (non-grid) seam would re-evaluate the rails at fresh
 * abscissae and crack against the cap.
 *
 * **How a ring's `u`-coverage is read.** Consecutive samples of a
 * densified rim edge are read as taking the SHORTER way around the
 * circle. That is the same reading tier 3 of `BspEdgeSampler` already
 * commits to when it pulls a `LineCurve` rim onto the wall: an opening
 * in a curved wall is bounded by a curve lying ON the wall, and between
 * two points of a circle the curve lying on it is the minor arc. A ring
 * whose shortest-way deltas sum to a full turn WINDS around the band —
 * a slot all the way round rather than a window — and no seam can miss
 * it, so that case still rejects.
 *
 * Deliberately pure `u`-domain arithmetic (no mesh, no `Vector3`, no
 * rail sampling) so the placement contract can be unit-tested without a
 * kernel fixture; the gateway supplies the inverted rings and applies
 * the resulting cyclic rotation.
 *
 * @see ../bsp/TessellationGateway.ts
 * @see ./RuledStripTrim.ts
 */

import { UNIT_ZERO } from './tolerances/basis';

/**
 * Clearance, in whole grid columns, demanded between the chosen seam and
 * the nearest point of any hole ring.
 *
 * One column is the meaningful unit: it guarantees the first and last
 * `u`-columns of the rotated domain contain no ring vertex at all, so
 * the trimmed triangulation's seam boundary is a single full-height
 * ruling on both sides (no sliver pieces to drop, nothing for the hole
 * ring to T-junction against). Below that the seam would still be
 * *outside* every ring, but the pieces beside it get arbitrarily thin.
 */
const SEAM_CLEARANCE_COLUMNS = 1;

/** Two `u` values closer than this are the same parameter — used only to
 * drop a ring's repeated closing sample. */
const U_SAME = UNIT_ZERO;

/**
 * Choose the `u` origin for a closed band carrying `rings`, as a whole
 * number of grid columns.
 *
 * @param rings One entry per inner loop: the `u` parameters of that
 *        loop's densified rim samples, in ring order. Values may sit
 *        anywhere on the real line; they are wrapped into `[0, 1)` here.
 * @param cells The number of `u` columns in the strip grid (`N − 1` for
 *        a strip of `N` rail samples).
 * @returns The grid index `k₀` such that tessellating in
 *          `u' = (u − k₀/cells) mod 1` puts every ring strictly inside
 *          the domain with at least {@link SEAM_CLEARANCE_COLUMNS}
 *          columns of clearance — or `null` when no such index exists
 *          (the rings wrap the band, or one of them winds around it).
 * @internal
 */
export function resolveSeamShift(
    rings: readonly (readonly number[])[],
    cells: number,
): number | null {
    if (!Number.isInteger(cells) || cells < 4) return null;
    const blocked = new Uint8Array(cells);
    let sawRing = false;
    for (const raw of rings) {
        const ring = closeRing(raw);
        if (ring.length < 3) return null;
        sawRing = true;
        let winding = 0;
        for (let i = 0; i < ring.length; i++) {
            const u0 = ring[i];
            const d = shortestDelta(u0, ring[(i + 1) % ring.length]);
            winding += d;
            blockArc(blocked, cells, u0, d);
        }
        // A ring whose shortest-way deltas sum to a full turn winds
        // around the band: it is a slot all the way round, not a window,
        // and every ruling meets it. (The sum is exactly 0 or ±1 up to
        // rounding for any ring that closes.)
        if (Math.abs(winding) > 0.5) return null;
    }
    if (!sawRing) return null;
    return widestFreeIndex(blocked, cells);
}

/**
 * ADR-026 4c-S — the TOPOLOGICAL seam choice: where to move a monogon
 * wall's seam pillar so it crosses nothing drawn on the wall.
 *
 * The same rule as {@link resolveSeamShift} — the middle of the widest
 * run of grid rulings no ring comes within a column of, anchored so the
 * answer does not depend on where the rail's own parameterization starts
 * — with two differences the pillar needs:
 *
 *  - `paths` are OPEN polylines (a wire, a trim that is not part of any
 *    loop of the wall): they block the rulings they span but do not
 *    close and cannot wind.
 *  - it also reports whether the CURRENT seam (`u = 0`, index 0) is
 *    blocked — that is, whether the pillar crosses (or comes within a
 *    column of) something drawn on the wall. Relocation runs only then.
 *
 * `best` is `null` when no ruling is clear: a ring winds round the band,
 * or the rings and paths between them cover every ruling (decals
 * staggered in `v` whose `u` ranges overlap all the way round).
 *
 * @param rings Closed loops' `u` samples, in loop order (any real `u`).
 * @param paths Open polylines' `u` samples, in order.
 * @param cells Grid resolution (the number of candidate rulings).
 * @internal
 */
export function resolvePillarSeam(
    rings: readonly (readonly number[])[],
    paths: readonly (readonly number[])[],
    cells: number,
): { blockedAtSeam: boolean; best: number | null } {
    if (!Number.isInteger(cells) || cells < 4) return { blockedAtSeam: false, best: null };
    const blocked = new Uint8Array(cells);
    for (const raw of rings) {
        const ring = closeRing(raw);
        if (ring.length === 0) continue;
        let winding = 0;
        for (let i = 0; i < ring.length; i++) {
            const d = ring.length === 1 ? 0 : shortestDelta(ring[i], ring[(i + 1) % ring.length]);
            winding += d;
            blockArc(blocked, cells, ring[i], d);
        }
        if (Math.abs(winding) > 0.5) return { blockedAtSeam: true, best: null };
    }
    for (const raw of paths) {
        const path = raw.map(wrapU);
        for (let i = 0; i < path.length; i++) {
            const d = i + 1 < path.length ? shortestDelta(path[i], path[i + 1]) : 0;
            blockArc(blocked, cells, path[i], d);
        }
    }
    const blockedAtSeam = blocked[0] === 1;
    let any = false;
    for (let i = 0; i < cells && !any; i++) any = blocked[i] === 1;
    return { blockedAtSeam, best: any ? widestFreeIndex(blocked, cells) : 0 };
}

/** `u` reduced into `[0, 1)`.
 * @internal */
export function wrapU(u: number): number {
    if (!Number.isFinite(u)) return 0;
    const w = u - Math.floor(u);
    // `u = −1e-18` floors to −1 and rounds back to exactly 1; keep the
    // range half-open.
    return w >= 1 ? 0 : w;
}

/**
 * Rotate a closed band's `N`-sample rail polyline so index 0 lands on
 * grid index `shift`.
 *
 * The input's first and last entries are the same ruling (the rail is a
 * self-loop), so the cyclic content is `samples[0 … N−2]`; the output
 * repeats `samples[shift]` at both ends. Every output entry is a
 * REFERENCE to an input entry — no arithmetic, so the rotated strip
 * lands on bitwise-identical points to the ones the neighboring cap
 * emits along the same rail.
 * @internal
 */
export function rotateClosedSamples<T>(
    samples: readonly T[],
    shift: number,
): T[] {
    const n = samples.length;
    const cells = n - 1;
    const out: T[] = [];
    for (let i = 0; i < cells; i++) out.push(samples[(shift + i) % cells]);
    out.push(samples[shift % cells]);
    return out;
}

/** Signed shortest-way difference `b − a` on the unit circle, in
 * `(−0.5, 0.5]`. */
function shortestDelta(a: number, b: number): number {
    let d = b - a;
    if (d > 0.5) d -= 1;
    else if (d <= -0.5) d += 1;
    return d;
}

/** Wrap a ring's samples into `[0, 1)` and drop a repeated closing
 * sample (the rim walk may or may not have produced one). */
function closeRing(raw: readonly number[]): number[] {
    const ring = raw.map(wrapU);
    while (
        ring.length > 1 &&
        Math.abs(shortestDelta(ring[0], ring[ring.length - 1])) < U_SAME
    ) {
        ring.pop();
    }
    return ring;
}

/** Mark every grid index within {@link SEAM_CLEARANCE_COLUMNS} of the
 * arc that runs from `u0` by `d` (shortest way) as unusable. */
function blockArc(
    blocked: Uint8Array,
    cells: number,
    u0: number,
    d: number,
): void {
    const lo = Math.min(u0, u0 + d) * cells - SEAM_CLEARANCE_COLUMNS;
    const hi = Math.max(u0, u0 + d) * cells + SEAM_CLEARANCE_COLUMNS;
    for (let i = Math.floor(lo); i <= Math.ceil(hi); i++) {
        blocked[((i % cells) + cells) % cells] = 1;
    }
}

/**
 * The middle of the widest circular run of unblocked grid indices — the
 * seam placement furthest from every ring. `null` when nothing is free.
 *
 * The run scan is anchored at a blocked index so runs never wrap the
 * array end, which keeps the choice independent of where the rail's own
 * parameterization happens to start.
 */
function widestFreeIndex(blocked: Uint8Array, cells: number): number | null {
    let anchor = -1;
    for (let i = 0; i < cells; i++) {
        if (blocked[i]) { anchor = i; break; }
    }
    // Nothing blocked at all — no ring contributed; keep the seam where
    // the rail's own parameterization puts it.
    if (anchor < 0) return 0;

    let bestLen = 0;
    let best = -1;
    let runStart = -1;
    for (let step = 1; step <= cells; step++) {
        const i = (anchor + step) % cells;
        if (blocked[i]) { runStart = -1; continue; }
        if (runStart < 0) runStart = step;
        const len = step - runStart + 1;
        if (len > bestLen) {
            bestLen = len;
            best = (anchor + runStart + ((len - 1) >> 1)) % cells;
        }
    }
    return best < 0 ? null : best;
}

/**
 * `closed-band-wall` — where to put a holed closed band's seam
 * when no ruling misses every ring (openings nearly all the way round): a
 * grid ruling that runs THROUGH some openings and clear of the rest.
 *
 * In the rotated domain each opening it runs through straddles
 * `u' = 0 ≡ 1`; the band's triangulation cuts them there and takes their
 * halves as bites out of the domain's left and right edges
 * (`SeamBite.ts`), so the seam stays a whole grid column (the rail
 * samples, bitwise). The ruling must cross each such ring exactly twice
 * (a window, not a ring that doubles back), at least
 * {@link SEAM_CLEARANCE_COLUMNS} inside the ring's own `u` span, and keep
 * that clearance from every ring it misses. Of the rulings that qualify,
 * the one farthest from every ring's extremes wins.
 *
 * @returns The grid index of the seam and the rings it runs through, or
 *          `null` (a ring winds round the band, or no ruling qualifies).
 * @internal
 */
export function resolveSeamThroughRings(
    rings: readonly (readonly number[])[],
    cells: number,
): { shift: number; rings: number[] } | null {
    if (!Number.isInteger(cells) || cells < 4 || rings.length === 0) return null;
    const closed = rings.map(closeRing);
    if (closed.some((r) => r.length < 3)) return null;
    for (const ring of closed) {
        let winding = 0;
        for (let i = 0; i < ring.length; i++) winding += shortestDelta(ring[i], ring[(i + 1) % ring.length]);
        if (Math.abs(winding) > 0.5) return null;
    }
    let best: { shift: number; rings: number[]; score: number } | null = null;
    for (let k = 0; k < cells; k++) {
        const uk = k / cells;
        let score = Infinity;
        const through: number[] = [];
        let ok = true;
        for (let r = 0; r < closed.length && ok; r++) {
            const ring = closed[r];
            // The ring relative to the ruling, unwrapped along the ring.
            let x = shortestDelta(uk, ring[0]);
            const xs = [x];
            for (let i = 1; i < ring.length; i++) {
                x += shortestDelta(ring[i - 1], ring[i]);
                xs.push(x);
            }
            const lo = Math.min(...xs) * cells, hi = Math.max(...xs) * cells;
            if (lo >= SEAM_CLEARANCE_COLUMNS || hi <= -SEAM_CLEARANCE_COLUMNS) {
                score = Math.min(score, Math.min(Math.abs(lo), Math.abs(hi)));
                continue;
            }
            const margin = Math.min(-lo, hi);
            if (!(margin >= SEAM_CLEARANCE_COLUMNS)) { ok = false; break; }
            let crossings = 0;
            for (let i = 0; i < xs.length; i++) {
                const a = xs[i], b = xs[(i + 1) % xs.length];
                if (a === 0) { ok = false; break; }
                if ((a < 0) !== (b < 0)) crossings++;
            }
            if (crossings !== 2) ok = false;
            score = Math.min(score, margin);
            through.push(r);
        }
        if (!ok || through.length === 0) continue;
        if (!best || score > best.score) best = { shift: k, rings: through, score };
    }
    return best && { shift: best.shift, rings: best.rings };
}
