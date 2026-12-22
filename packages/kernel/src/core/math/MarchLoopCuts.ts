/**
 * ADR-108 K3.1 — where a face's own loops cross a plane, as cuts of the
 * plane's marched section of the face's patch.
 *
 * The march traces the section over the whole patch and clips it to the
 * trimmed face by the inside test, sampled along it at two resolutions.
 * A stretch inside the face far shorter than a sample step (the plane
 * crossing the face only near a corner) falls between the samples and is
 * lost: ABC 00067133's cutter wall 6e-5 from a patch's corner, along a
 * section 9.1e-3 long. Every such stretch ends where a loop crosses the
 * plane, and the loops' crossings are roots along each loop piece: those
 * that lie on a chain are cuts of it too.
 * @internal
 */
import type { Vector3 } from './linear';
import { pieceBox, piecePoint, type Piece2, type Region } from './FaceTrimRegion';
import type { RootGrid } from './SampledRoots';
import { hypot3 } from './hypot';

/** Grid steps per loop piece {@link keptLoopPlaneCrossings} keeps: every resolution the roots sample (16 … 256) reads it. */
const LOOP_GRID = 256;

/** A loop piece read on the surface: its point at `s`, and its points at `i / LOOP_GRID` with the longest chord between them. */
interface KeptPiece { at: (s: number) => Vector3; xyz: Float64Array; chord: number }

const keptPieces = new WeakMap<object, Map<Piece2, KeptPiece>>();
const keptBySurface = new WeakMap<object, Map<string, KeptPiece>>();
/** Pieces kept for one surface, at most: past it they are read afresh. */
const SHARED_PIECES_MAX = 20_000;

/** A piece's kind and numbers, which fix its points; `null` for a piece given by a function. */
function pieceNumbers(p: Piece2): string | null {
    const ends = `${p.a[0]},${p.a[1]},${p.b[0]},${p.b[1]}`;
    switch (p.kind) {
        case 'seg': return `s${ends}`;
        case 'arc': return `a${ends};${p.c[0]},${p.c[1]},${p.r},${p.a0},${p.sweep}`;
        case 'bez': return `b${ends};${p.h.map((q) => `${q[0]},${q[1]},${q[2]}`).join(';')}`;
        default: return null;
    }
}

/**
 * The points where the region's loop pieces cross the plane `n·P = d`
 * (`n` a unit vector), each piece read on the surface by `at`; `roots`
 * finds the zeros of a function on `[0, 1]`. A disc loop has no pieces:
 * the inside test reads it. Each loop piece's points on its grid are kept
 * under `key` (an object that fixes the region and its map to the
 * surface, the face's model): a face cut by many planes (each flat face
 * of a cutter, ABC 00061923's push carve on a thread body's winding
 * patches) reads its loops once, not per plane. `roots` gets the function's values on that grid, and how far it
 * can fall between them (twice the longest chord: a curve between two
 * close points stays within about half the chord of the nearer).
 *
 * A piece whose every grid point lies within `inPlane` of the plane lies
 * in it (a plane through one of the face's own edges): it gives its two
 * ends, where a section along it can leave the face, and is not searched
 * for roots. Its `|n·P − d|` is rounding all along, so the search found
 * a sign change or a touch at nearly every grid point at each of five
 * resolutions (a golden-section search of some 75 reads each), all on
 * the stretch the clip then absorbs as one piece along the boundary
 * (`BoundaryAlong.ts`).
 * @internal
 */
export function keptLoopPlaneCrossings(
    key: { region: Region }, at: (u: number, v: number) => Vector3, n: Vector3, d: number,
    roots: (f: (s: number) => number, grid: RootGrid) => number[],
    inPlane?: number,
    window?: { u0: number; u1: number; v0: number; v1: number },
    surface?: object,
): Vector3[] {
    let kept = keptPieces.get(key);
    if (!kept) keptPieces.set(key, (kept = new Map()));
    // Kept by the surface too, by each piece's numbers: the faces an imprint cuts from one face carry most of its
    // loop pieces again, each a new object (a large face cut by a thousand facets in turn, ABC 00062180).
    let shared = surface ? keptBySurface.get(surface) : undefined;
    if (surface && !shared) keptBySurface.set(surface, (shared = new Map()));
    if (shared && shared.size > SHARED_PIECES_MAX) shared.clear();
    const pieces: KeptPiece[] = [];
    for (const loop of [...(key.region.outer ? [key.region.outer] : []), ...key.region.holes]) {
        if (loop.kind === 'disc') continue;
        for (const piece of loop.pieces) {
            // Off the window the section was marched in, a piece's crossings cut no chain: not read.
            const b = window ? pieceBox(piece) : null;
            if (b && (b.x1 < window!.u0 || b.x0 > window!.u1 || b.y1 < window!.v0 || b.y0 > window!.v1)) continue;
            let k = kept.get(piece);
            const name = shared && !k ? pieceNumbers(piece) : null;
            if (!k && name) { k = shared!.get(name); if (k) kept.set(piece, k); }
            if (!k) {
                const p = (s: number) => { const w = piecePoint(piece, s); return at(w[0], w[1]); };
                const xyz = new Float64Array(3 * (LOOP_GRID + 1));
                let chord = 0;
                for (let i = 0; i <= LOOP_GRID; i++) {
                    const q = p(i / LOOP_GRID);
                    xyz[3 * i] = q.x; xyz[3 * i + 1] = q.y; xyz[3 * i + 2] = q.z;
                    if (i > 0) chord = Math.max(chord, hypot3(q.x - xyz[3 * i - 3], q.y - xyz[3 * i - 2], q.z - xyz[3 * i - 1]));
                }
                kept.set(piece, (k = { at: p, xyz, chord }));
                if (name) shared!.set(name, k);
            }
            pieces.push(k);
        }
    }
    const out: Vector3[] = [];
    const h = (P: Vector3) => n.dot(P) - d;
    for (const piece of pieces) {
        const values = new Float64Array(LOOP_GRID + 1);
        const { xyz } = piece;
        // As `h(P)` reads it: `n.dot(P)` is `x·x + y·y + z·z` in that order.
        let most = 0;
        for (let i = 0; i <= LOOP_GRID; i++) {
            values[i] = n.x * xyz[3 * i] + n.y * xyz[3 * i + 1] + n.z * xyz[3 * i + 2] - d;
            most = Math.max(most, Math.abs(values[i]));
        }
        // A piece lying in the plane: its ends, not a root at every grid point.
        if (inPlane !== undefined && most <= inPlane) { out.push(piece.at(0), piece.at(1)); continue; }
        for (const t of roots((s) => h(piece.at(s)), { n: LOOP_GRID, values, fall: 2 * piece.chord })) out.push(piece.at(t));
    }
    return out;
}

/** Golden-section steps that bring a bracket of `[0, 1]` to rounding. */
const GOLDEN_STEPS = 80;

/**
 * The chain's cuts: `sampled` (the changes of the inside test), and the
 * parameter of each of `crossings` lying on the chain (within `tol`) that
 * is not already a sampled cut. `pointOn(s)` is the chain's exact point at
 * `s ∈ [0, 1]` (arc length along `pts`, with cumulative lengths `cum`).
 * @internal
 */
export function chainCuts(
    pointOn: (s: number) => Vector3, pts: readonly Vector3[], cum: readonly number[],
    crossings: readonly Vector3[], sampled: readonly number[], tol: number,
): number[] {
    const total = cum[cum.length - 1] || 1;
    const cuts = [...sampled];
    for (const P of crossings) {
        // The chord nearest P; P off the chain by more than a chord is on another.
        let best = Infinity, bi = 1;
        for (let i = 1; i < pts.length; i++) {
            const a = pts[i - 1], ab = pts[i].clone().sub(a), l2 = ab.lengthSq();
            const t = l2 > 0 ? Math.min(1, Math.max(0, P.clone().sub(a).dot(ab) / l2)) : 0;
            const d = a.clone().addScaledVector(ab, t).distanceTo(P);
            if (d < best) { best = d; bi = i; }
        }
        const seg = cum[bi] - cum[bi - 1];
        if (best > seg + tol) continue;
        let lo = Math.max(0, (cum[bi - 1] - seg) / total), hi = Math.min(1, (cum[bi] + seg) / total);
        const g = (Math.sqrt(5) - 1) / 2, dist = (s: number) => pointOn(s).distanceTo(P);
        let x1 = hi - g * (hi - lo), x2 = lo + g * (hi - lo), f1 = dist(x1), f2 = dist(x2);
        for (let k = 0; k < GOLDEN_STEPS; k++) {
            if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - g * (hi - lo); f1 = dist(x1); }
            else { lo = x1; x1 = x2; f1 = f2; x2 = lo + g * (hi - lo); f2 = dist(x2); }
        }
        const s = (lo + hi) / 2;
        if (!(s > 0 && s < 1) || dist(s) > tol) continue;
        if (cuts.some((c) => pointOn(c).distanceTo(P) <= tol)) continue;
        cuts.push(s);
    }
    return cuts;
}
