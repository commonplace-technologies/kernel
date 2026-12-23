/**
 * ADR-135 D4, reading 2 — a part drawn as surfaces (a box's faces, an
 * imported bracket), unfolded for a plate of thickness `t`. The faces are
 * the plate's mold lines on its `side`; each fold's flat length is the two
 * mold lengths less the fold's bend deduction. On the page that is each
 * fold edge moved into its piece by half the deduction, and the net drawn
 * together again so every fold still meets its mate.
 *
 * Reads an {@link unfoldFaces} pattern, writes a new one; the model is not
 * read. A fold off a straight edge, or next to a curved one, is refused
 * (`curved-fold`): its mold line is not a line. A closed hem off the inside
 * skin is refused (`hem-mold-line`).
 *
 * @module
 */

import { say } from '../messages/say';
import { sentencesAtLoad } from '../messages/sayAtLoad';
import { shiftPageCurve } from './PageCurves';
import { bendDeduction, dinKFactor, HEM_DEGREES, insideDepth, tableKFactor, type BendTableRow, type SheetSide } from '../folding/BendAllowance';
import type { Pattern, PatternEdge, PatternIsland, PatternPiece, Point2 } from './Unfolding';
import { hypot2 } from '../math/hypot';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import type { MinFoldRadius } from '../folding/SheetPlate';
import { minRadiusAt, type TightFold } from '../folding/TightFolds';
import { shoelaceAreaUv as signedArea } from '../math/PlanarPolygon';

/**
 * The plate a pattern is thickened for.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PatternMaterial {
    /** The plate's thickness. */
    readonly thickness: number;
    /** Where the faces sit in the plate; `front` puts the plate behind them (a solid's outside). */
    readonly side: SheetSide;
    /** Inside bend radius. */
    readonly radius: number;
    /** Neutral layer depth over `thickness`; DIN 6935 when absent. */
    readonly kFactor?: number;
    /**
     * The smallest inside radius the material folds to without cracking
     * (a sheet stock's `minFoldRadius`). A pattern knows no grain, so the stricter of the
     * two is read; each fold tighter than that is reported
     * (`tightFolds`), not refused.
     */
    readonly minFoldRadius?: MinFoldRadius;
    /**
     * The shop's bend table: a fold whose radius is in it takes its
     * measured allowance (by angle), any other `kFactor`, then DIN 6935.
     */
    readonly bendTable?: readonly BendTableRow[];
}

/**
 * One fold's deduction, keyed by the half-edge of the piece nearer the
 * island's first piece.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FoldDeduction {
    /** The fold's half-edge. */
    readonly halfEdgeId: string;
    /** The length taken off the pattern at the fold. */
    readonly deduction: number;
}

/**
 * {@link thickenPattern}'s answer.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ThickPatternResult =
    | {
        /** The pattern was thickened. */
        readonly ok: true;
        /** The thickened pattern. */
        readonly pattern: Pattern;
        /** The deduction taken at each fold. */
        readonly folds: readonly FoldDeduction[];
        /** With `minFoldRadius`: each fold tighter than the material allows, by its half-edge (empty when none). */
        readonly tightFolds?: readonly TightFold[];
    }
    | {
        /** The pattern could not be thickened. */
        readonly ok: false;
        /** Why, as a code: a hem's mold line, or a curved fold. */
        readonly code: 'hem-mold-line' | 'curved-fold';
        /** The fold that could not be thickened. */
        readonly halfEdgeId: string;
        /** Why, in a sentence. */
        readonly message: string;
    };

const MESSAGES = {
    'hem-mold-line': sentencesAtLoad(say('layOutNet/hem-mold-line')),
    'curved-fold': sentencesAtLoad(say('layOutNet/curved-fold')),
} as const;

type Refusal = Extract<ThickPatternResult, { ok: false }>;

function refuse(code: Refusal['code'], halfEdgeId: string): Refusal {
    return { ok: false, code, halfEdgeId, message: MESSAGES[code] };
}

const add = (p: Point2, v: Point2): Point2 => [p[0] + v[0], p[1] + v[1]];
const same = (p: Point2, q: Point2) => p[0] === q[0] && p[1] === q[1];

/** Where the line through `a`, `b` meets the line through `c` along `dir`. */
function meet(a: Point2, b: Point2, c: Point2, dir: Point2): Point2 {
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const den = ux * dir[1] - uy * dir[0];
    const s = ((c[0] - a[0]) * dir[1] - (c[1] - a[1]) * dir[0]) / den;
    return [a[0] + s * ux, a[1] + s * uy];
}

/** A piece being reworked: its outer ring, and each edge's ends as ring indices. */
interface Work {
    piece: PatternPiece;
    ring: Point2[];
    ends: [number, number][];
    /** +1 when the ring runs counter-clockwise on the page. */
    turn: number;
}

function workOf(piece: PatternPiece): Work | null {
    const ring = piece.loops[0].map((p) => [p[0], p[1]] as Point2);
    const ends: [number, number][] = [];
    for (const e of piece.edges) {
        const i = ring.findIndex((p) => same(p, e.path[0]));
        const j = ring.findIndex((p) => same(p, e.path[e.path.length - 1]));
        if (i < 0 || j < 0) return null;
        ends.push([i, j]);
    }
    return { piece, ring, ends, turn: Math.sign(signedArea(ring)) || 1 };
}

/** The edge of `w` ending at ring index `i` (its predecessor round the ring) and the one starting there. */
function edgesAt(w: Work, i: number): { into: number; out: number } {
    return { into: w.ends.findIndex(([, j]) => j === i), out: w.ends.findIndex(([j]) => j === i) };
}

const straight = (e: PatternEdge) => e.path.length === 2;

/**
 * Move fold edge `k` of `w` into the piece by `by`; its two corners slide
 * along the edges either side. Returns the outward unit normal, or `null`
 * when a neighbor is curved.
 */
function shrink(w: Work, k: number, by: number): Point2 | null {
    const [i, j] = w.ends[k];
    const a = w.ring[i];
    const b = w.ring[j];
    const len = hypot2(b[0] - a[0], b[1] - a[1]);
    const dir: Point2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    // Outward: to the right of a counter-clockwise ring's edge.
    const out: Point2 = [w.turn * dir[1], -w.turn * dir[0]];
    if (by === 0) return out;
    const before = edgesAt(w, i).into;
    const after = edgesAt(w, j).out;
    if (before < 0 || after < 0) return null;
    const eb = w.piece.edges[before];
    const ea = w.piece.edges[after];
    if (!straight(eb) || !straight(ea)) return null;
    const c: Point2 = [a[0] - by * out[0], a[1] - by * out[1]];
    const pb = w.ring[w.ends[before][0]];
    const pa = w.ring[w.ends[after][1]];
    w.ring[i] = meet(pb, a, c, dir);
    w.ring[j] = meet(b, pa, c, dir);
    return out;
}

function rebuild(w: Work, shift: Point2): PatternPiece {
    const p = w.piece;
    const edges = p.edges.map((e, k) => {
        const [i, j] = w.ends[k];
        const path: Point2[] = straight(e)
            ? [add(w.ring[i], shift), add(w.ring[j], shift)]
            : e.path.map((q) => add(q, shift));
        if (!e.curve) return { ...e, path };
        // A straight edge is redrawn between its new corners; a curved one only shifts.
        const curve = straight(e)
            ? { shape: { kind: 'line' as const, from: path[0], to: path[1] }, exact: true, error: 0 }
            : { ...e.curve, shape: shiftPageCurve(e.curve.shape, shift) };
        return { ...e, path, curve };
    });
    const move = (q: Point2) => add(q, shift);
    return {
        ...p,
        loops: [w.ring.map(move), ...p.loops.slice(1).map((l) => l.map(move))],
        scores: p.scores.map(([a, b]) => [move(a), move(b)] as [Point2, Point2]),
        rulings: p.rulings.map(([a, b]) => [move(a), move(b)] as [Point2, Point2]),
        edges,
    };
}

/**
 * Thicken `pattern` for `material` (ADR-135 D4, reading 2). Folds keep
 * their records; every length across a fold loses that fold's bend
 * deduction, half on each side.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function thickenPattern(pattern: Pattern, material: PatternMaterial): ThickPatternResult {
    const t = material.thickness;
    const r = material.radius;
    const K = material.kFactor ?? dinKFactor(r, t);
    const hem = (HEM_DEGREES * Math.PI) / 180;
    const folds: FoldDeduction[] = [];
    const foldTheta = new Map<string, number>();
    const islands: PatternIsland[] = [];

    for (const island of pattern.islands) {
        const pieces = island.pieces;
        if (!pieces.some((p) => p.edges.some((e) => e.role === 'fold'))) { islands.push(island); continue; }
        const works: Work[] = [];
        for (const p of pieces) {
            const w = workOf(p);
            if (!w) return refuse('curved-fold', p.edges[0]?.halfEdgeId ?? p.faceId);
            works.push(w);
        }
        const index = new Map(pieces.map((p, i) => [p.faceId, i]));

        // The deduction of each fold, both records.
        const deduction = new Map<string, number>();
        for (const p of pieces) {
            for (const e of p.edges) {
                if (e.role !== 'fold') continue;
                if (!straight(e)) return refuse('curved-fold', e.halfEdgeId);
                const deg = e.foldDegrees ?? 0;
                const theta = (Math.abs(deg) * Math.PI) / 180;
                const d = insideDepth(material.side, t, Math.sign(deg));
                if (theta >= hem && r + d > 0) return refuse('hem-mold-line', e.halfEdgeId);
                deduction.set(e.halfEdgeId, theta === 0 ? 0 : bendDeduction(theta, r, t, tableKFactor(material.bendTable, theta, r, t) ?? K, d));
                foldTheta.set(e.halfEdgeId, theta);
            }
        }

        // Each piece's fold edges move in by half; remember their outward normals.
        const normals = new Map<string, Point2>();
        for (const w of works) {
            for (let k = 0; k < w.piece.edges.length; k++) {
                const e = w.piece.edges[k];
                if (e.role !== 'fold') continue;
                const n = shrink(w, k, deduction.get(e.halfEdgeId)! / 2);
                if (!n) return refuse('curved-fold', e.halfEdgeId);
                normals.set(e.halfEdgeId, n);
            }
        }

        // Draw the net together: walk the hinge tree from the first piece,
        // each child moving back across its fold by the whole deduction.
        const shift: (Point2 | null)[] = pieces.map(() => null);
        shift[0] = [0, 0];
        const queue = [0];
        while (queue.length > 0) {
            const at = queue.shift()!;
            for (const e of pieces[at].edges) {
                if (e.role !== 'fold') continue;
                const to = index.get(e.mateFaceIds[0]);
                if (to === undefined || shift[to] !== null) continue;
                const n = normals.get(e.halfEdgeId)!;
                const bd = deduction.get(e.halfEdgeId)!;
                shift[to] = add(shift[at]!, [-bd * n[0], -bd * n[1]]);
                folds.push({ halfEdgeId: e.halfEdgeId, deduction: bd });
                queue.push(to);
            }
        }
        islands.push({ pieces: works.map((w, i) => rebuild(w, shift[i] ?? [0, 0])) });
    }
    const limit = material.minFoldRadius;
    const min = limit ? minRadiusAt(limit, null) : 0;
    // Folded past flat; a fold of 0° is not bent.
    const tight = limit
        ? { tightFolds: folds.filter((f) => r < min * (1 - RESOLUTION_REL) && foldTheta.get(f.halfEdgeId)! > 0).map((f) => ({ edgeId: f.halfEdgeId, radius: r, minFoldRadius: min })) }
        : {};
    return { ok: true, pattern: { islands, refused: pattern.refused }, folds, ...tight };
}
