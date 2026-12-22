/**
 * ADR-112 P2 (D5) — glue flaps on seams, straight and (P6) curved.
 *
 * One flap per seam, on one side. By default the side alternates round
 * each piece's boundary, pieces with the most seams first: a seam after
 * one whose flap is on this piece puts its flap on the other side, so a
 * closed loop of seams (round a box's lid, say) does not put every flap
 * on one piece. The caller can force a side or no flap per seam
 * (the build sheet's per-edge record, ADR-112 D1).
 *
 * A flap is a trapezoid on the outside of its piece: the seam is its base
 * (a fold, folded behind the piece), its depth is set by the caller, and
 * its ends are chamfered by an angle. A flap that would cross a piece of
 * its own part, or a flap already placed there, is shrunk (half, then a
 * quarter of its depth); if it still crosses, it moves to the other side
 * of the seam (when the side was not forced) and otherwise is dropped and
 * reported. Different parts never collide: layout packs each part with
 * its flaps as one outline.
 *
 * A curved seam (a developed trim, a curved strip edge) carries its flap
 * as a row of tabs (ADR-112 P6, D10.2): the developed curve is cut into
 * runs short enough that each is near its chord, each run takes a
 * trapezoid on its chord, and the chamfers between neighboring tabs are
 * the relief notches that let the row follow the curve when it is folded
 * behind the piece. A straight seam is a row of one tab.
 *
 * Coordinates are the pattern's: model units on the page, `y` up.
 * @internal
 */
import { Vector2 } from '../math/linear';
import type { FlatPiece } from './FlatPattern';
import { boundaryDistance, pieceContains, piecesOverlap } from './FlatPageGeometry';
import type { EdgeRef, PaperSeam } from './PaperSeams';
import { runPath } from './GluedRuns';
import type { Pattern, Point2 } from './Unfolding';
import { PAPER_PROBE_REL, PAPER_STRAIGHT_REL } from '../math/tolerances/folding';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * The shape of a flap.
 * @internal
 */
export interface FlapShape {
    /** Depth, perpendicular to the seam, in pattern units. */
    depth: number;
    /** Angle of the chamfered ends to the seam, degrees, in (0, 90]. */
    angleDeg: number;
}

/**
 * Which side of a seam carries its flap: `0` or `1` (`PaperSeam.sides`),
 * `none`, or `auto` (alternating, the default).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FlapSide = 0 | 1 | 'none' | 'auto';

/**
 * One flap on the pattern.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PaperFlap {
    /** The key of the seam the flap is on. */
    readonly seamKey: string;
    /** The side of the seam it is on. */
    readonly side: EdgeRef;
    /**
     * The flap's outline: the seam's start and end on the piece, then the
     * two far corners (end side first). The first segment is the fold.
     */
    readonly outline: readonly [Point2, Point2, Point2, Point2];
    /**
     * Every tab, each shaped like `outline` (whose first tab it is): one on
     * a straight seam, a row along a curved one.
     */
    readonly tabs: readonly [Point2, Point2, Point2, Point2][];
    /** `true` when it was made shallower than asked to clear the part. */
    readonly shrunk: boolean;
    /**
     * On a run of glued edges (ADR-308), the stretches of the seam where a
     * tab found no room: cut along the seam itself, as on a seam with no
     * flap.
     */
    readonly cuts?: readonly Point2[][];
}

/**
 * The flaps of a pattern, and the seams that could not carry one.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PaperFlaps {
    /** Every flap on the pattern. */
    readonly flaps: readonly PaperFlap[];
    /** Seams (by key) asked for a flap that found no room on either side. */
    readonly dropped: readonly string[];
}

/** Depth factors tried in turn when a flap crosses its part. */
const SHRINK = [1, 0.5, 0.25];

/**
 * The deepest a flap may be on a seam of `length`: its chamfered ends must
 * not meet, so the far side keeps a tenth of the seam.
 */
function maxDepth(length: number, angleDeg: number): number {
    return (0.45 * length) * libm.tan((angleDeg * Math.PI) / 180);
}

/**
 * Place flaps on the seams of `pattern`, straight and curved.
 * @internal
 */
export function placeFlaps(
    pattern: Pattern,
    seams: readonly PaperSeam[],
    shape: FlapShape,
    sides: ReadonlyMap<string, FlapSide> = new Map(),
): PaperFlaps {
    const angleDeg = Math.min(90, Math.max(1, shape.angleDeg));
    // Shapes to test crossings against, per island: its pieces, then its flaps.
    const shapes = pattern.islands.map((island) => island.pieces.map((p) => shapeOf(p.loops)));
    const flapsOf = pattern.islands.map((): FlatPiece[] => []);
    const pieceKey = (r: EdgeRef) => `${r.island}/${r.piece}`;

    // Each piece's seams in its boundary order.
    const onPiece = new Map<string, { edge: number; seam: PaperSeam; s: 0 | 1 }[]>();
    for (const seam of seams) {
        seam.sides.forEach((r, s) => {
            const list = onPiece.get(pieceKey(r)) ?? [];
            list.push({ edge: r.edge, seam, s: s as 0 | 1 });
            onPiece.set(pieceKey(r), list);
        });
    }
    for (const list of onPiece.values()) list.sort((a, b) => a.edge - b.edge);
    // Pieces with the most seams first (a cap round which a loop of seams runs).
    const walk = [...onPiece.entries()].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));

    const flaps: PaperFlap[] = [];
    const dropped: string[] = [];
    // Per seam: the side its flap went on, or null for none.
    const decided = new Map<string, 0 | 1 | null>();
    for (const [, list] of walk) {
        // Alternate round this piece: a seam after one whose flap is on
        // this piece puts its flap on the other side.
        let last = false;
        for (const { seam, s } of list) {
            if (!decided.has(seam.key)) {
                const asked = sides.get(seam.key) ?? 'auto';
                let order: (0 | 1)[] = [];
                if (asked === 0 || asked === 1) order = [asked];
                else if (asked === 'auto') order = last ? [(1 - s) as 0 | 1, s] : [s, (1 - s) as 0 | 1];
                let placed: PaperFlap | null = null;
                let side: 0 | 1 | null = null;
                for (const o of order) {
                    placed = tryFlap(pattern, seam, o, shape.depth, angleDeg, shapes, flapsOf);
                    if (placed) { side = o; break; }
                }
                decided.set(seam.key, side);
                if (placed) {
                    flaps.push(placed);
                    for (const tab of placed.tabs) flapsOf[placed.side.island].push(shapeOf([tab]));
                } else if (order.length > 0) dropped.push(seam.key);
            }
            last = decided.get(seam.key) === s;
        }
    }
    return { flaps, dropped };
}

function tryFlap(
    pattern: Pattern,
    seam: PaperSeam,
    s: 0 | 1,
    depth: number,
    angleDeg: number,
    shapes: FlatPiece[][],
    flapsOf: FlatPiece[][],
): PaperFlap | null {
    const side = seam.sides[s];
    const piece = pattern.islands[side.island].pieces[side.piece];
    // A run of glued edges (ADR-308) carries one row of tabs along all of it.
    const path = seam.run ? runPath(pattern, seam.run[s]) : piece.edges[side.edge].path;
    if (!(depth > 0) || path.length < 2) return null;
    const own = shapes[side.island][side.piece];
    const runs: TabRun[] = seam.straight ? [straightRun(path[0], path[path.length - 1])] : tabRuns(path, depth);
    if (runs.length === 0) return null;
    const tan = libm.tan((angleDeg * Math.PI) / 180);
    if (seam.run) return runFlap(seam, side, path, runs, depth, tan, own, shapes[side.island], flapsOf[side.island]);
    for (const f of SHRINK) {
        const tabs: [Point2, Point2, Point2, Point2][] = [];
        const placed: FlatPiece[] = [];
        let fits = true;
        for (const run of runs) {
            const tab = tabOn(run, depth * f, tan, own);
            if (!tab) { fits = false; break; }
            const shape = shapeOf([tab]);
            const eps = runEps(run);
            const crosses = shapes[side.island].some((x) => piecesOverlap(shape, x, x === own ? ownEps(run) : eps))
                || flapsOf[side.island].some((x) => piecesOverlap(shape, x, eps))
                || placed.some((x) => piecesOverlap(shape, x, eps));
            if (crosses) { fits = false; break; }
            tabs.push(tab);
            placed.push(shape);
        }
        if (!fits) continue;
        return { seamKey: seam.key, side, outline: tabs[0], tabs, shrunk: f < 1 };
    }
    return null;
}

/**
 * A run of glued edges' flap (ADR-308): a scanned seam bends back and
 * forth, so a tab that crosses its part or a neighbor is made shallower,
 * and dropped if it still crosses, rather than failing the whole row. The
 * flap stands while any tab does.
 */
function runFlap(
    seam: PaperSeam,
    side: EdgeRef,
    path: readonly Point2[],
    runs: readonly TabRun[],
    depth: number,
    tan: number,
    own: FlatPiece,
    island: readonly FlatPiece[],
    flaps: readonly FlatPiece[],
): PaperFlap | null {
    const tabs: [Point2, Point2, Point2, Point2][] = [];
    const placed: FlatPiece[] = [];
    const cuts: Point2[][] = [];
    let shrunk = false;
    let total = 0;
    for (let i = 1; i < path.length; i++) total += hypot2(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    runs.forEach((run, k) => {
        const before = tabs.length;
        const eps = runEps(run);
        for (const f of SHRINK) {
            const tab = tabOn(run, depth * f, tan, own);
            if (!tab) break;
            const shape = shapeOf([tab]);
            if ([...island, ...flaps, ...placed].some((x) => piecesOverlap(shape, x, x === own ? ownEps(run) : eps))) continue;
            tabs.push(tab);
            placed.push(shape);
            shrunk ||= f < 1;
            break;
        }
        if (tabs.length === before) cuts.push(subPath(path, (total * k) / runs.length, (total * (k + 1)) / runs.length));
    });
    return tabs.length > 0 ? { seamKey: seam.key, side, outline: tabs[0], tabs, shrunk, ...(cuts.length > 0 ? { cuts } : {}) } : null;
}

/** The part of `path` between arc lengths `s0` and `s1`, its ends interpolated. */
function subPath(path: readonly Point2[], s0: number, s1: number): Point2[] {
    const out: Point2[] = [];
    let at = 0;
    const lerp = (a: Point2, b: Point2, u: number): Point2 => [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1])];
    for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i];
        const len = hypot2(b[0] - a[0], b[1] - a[1]);
        const next = at + len;
        if (next >= s0 && at <= s1 && len > 0) {
            if (out.length === 0) out.push(lerp(a, b, Math.max(0, (s0 - at) / len)));
            out.push(next <= s1 ? b : lerp(a, b, (s1 - at) / len));
        }
        at = next;
        if (at > s1) break;
    }
    return out;
}

/**
 * One run of a seam that carries a tab: its ends `a` and `b` on the
 * developed curve, the curve's point halfway along it (`mid`), and `sag`,
 * how far the curve strays from the chord `a`–`b`.
 */
interface TabRun {
    a: Point2;
    b: Point2;
    mid: Point2;
    sag: number;
}

function straightRun(a: Point2, b: Point2): TabRun {
    return { a, b, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], sag: 0 };
}

/** Touching closer than this is not crossing. */
function runEps(run: TabRun): number {
    return hypot2(run.b[0] - run.a[0], run.b[1] - run.a[1]) * OVERLAP_REL;
}

/**
 * The same against the tab's own piece: a tab on a curve bulging out of
 * its piece has its chord inside the piece by the curve's sag, which is
 * the piece's own paper the tab folds along, not a crossing.
 */
function ownEps(run: TabRun): number {
    const eps = runEps(run);
    return run.sag > 0 ? run.sag * (1 + OWN_SAG_SLACK) + eps : eps;
}

/**
 * One tab on the chord of `run`, on the side away from the piece `own`:
 * its base the chord, its depth at most `depth` (less when the chamfers
 * would meet), its ends chamfered by the angle whose tangent is `tan`.
 */
function tabOn(run: TabRun, depth: number, tan: number, own: FlatPiece): [Point2, Point2, Point2, Point2] | null {
    const a = new Vector2(run.a[0], run.a[1]);
    const b = new Vector2(run.b[0], run.b[1]);
    const length = a.distanceTo(b);
    if (!(length > 0) || !(depth > 0)) return null;
    const t = new Vector2().subVectors(b, a).divideScalar(length);
    // Outward: the side of the curve the piece is not on, probed from the
    // curve's own midpoint (the chord's lies inside the piece where the
    // curve bulges out).
    const mid = new Vector2(run.mid[0], run.mid[1]);
    let n = new Vector2(-t.y, t.x);
    const probe = mid.clone().addScaledVector(n, Math.max(length * PROBE_REL, run.sag * 2));
    if (pieceContains(own, probe) && boundaryDistance(own, probe) > 0) n = n.negate();
    const d = Math.min(depth, maxDepth(length, libm.atan(tan) * 180 / Math.PI));
    const inset = d / tan;
    const c = b.clone().addScaledVector(n, d).addScaledVector(t, -inset);
    const e = a.clone().addScaledVector(n, d).addScaledVector(t, inset);
    return [[a.x, a.y], [b.x, b.y], [c.x, c.y], [e.x, e.y]];
}

/**
 * A curved seam's tab runs: the developed curve split, by arc length, into
 * the fewest equal runs that are each at most {@link TAB_LENGTH} flap
 * depths long and stray from their chord by at most {@link TAB_SAG} of a
 * depth; each run is given by its ends, which lie on the curve.
 * @internal
 */
export function tabRuns(path: readonly Point2[], depth: number): TabRun[] {
    const cum = [0];
    for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + hypot2(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
    const total = cum[cum.length - 1];
    if (!(total > 0)) return [];
    const at = (s: number): Point2 => {
        let i = 1;
        while (i < cum.length - 1 && cum[i] < s) i++;
        const span = cum[i] - cum[i - 1];
        const u = span > 0 ? (s - cum[i - 1]) / span : 0;
        return [path[i - 1][0] + u * (path[i][0] - path[i - 1][0]), path[i - 1][1] + u * (path[i][1] - path[i - 1][1])];
    };
    const sag = (s0: number, s1: number): number => {
        const a = at(s0), b = at(s1);
        const len = hypot2(b[0] - a[0], b[1] - a[1]);
        let worst = 0;
        for (let i = 0; i < path.length; i++) {
            if (cum[i] <= s0 || cum[i] >= s1) continue;
            const [x, y] = path[i];
            worst = Math.max(worst, len > 0 ? Math.abs((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / len : hypot2(x - a[0], y - a[1]));
        }
        return worst;
    };
    // A flap depth tiny beside the seam asks for millions of tabs, each
    // tested against the others: past MAX_TABS the tabs run longer.
    let n = Math.min(MAX_TABS, Math.max(1, Math.ceil(total / (TAB_LENGTH * depth))));
    for (; n < Math.min(MAX_TABS, path.length * 4); n++) {
        let ok = true;
        for (let k = 0; k < n && ok; k++) ok = sag((total * k) / n, (total * (k + 1)) / n) <= TAB_SAG * depth;
        if (ok) break;
    }
    return Array.from({ length: n }, (_, k): TabRun => {
        const s0 = (total * k) / n, s1 = (total * (k + 1)) / n;
        return { a: at(s0), b: at(s1), mid: at((s0 + s1) / 2), sag: sag(s0, s1) };
    });
}

/** A curved flap's tab is at most this many flap depths long. */
const TAB_LENGTH = 3;
/** How much past the curve's sag a tab's chord may lie inside its own piece. */
const OWN_SAG_SLACK = 0.05;
/** The most tabs one curved seam is cut into. */
const MAX_TABS = 256;
/** A curved flap's tab strays from its curve by at most this fraction of a flap depth. */
const TAB_SAG = 0.1;

/** How far off a seam's midpoint the inside/outside probe sits, relative to the seam. */
const PROBE_REL = PAPER_PROBE_REL;
/** Touching closer than this (relative to the seam) is not crossing. */
const OVERLAP_REL = PAPER_STRAIGHT_REL;

/** A piece-shaped outline for the page predicates. */
function shapeOf(loops: readonly (readonly Point2[])[]): FlatPiece {
    return {
        faceId: '',
        loops: loops.map((ring) => ring.map(([x, y]) => new Vector2(x, y))),
        rulings: [],
        anchors: new Map(),
        kind: 'planar',
        exact: true,
    };
}
