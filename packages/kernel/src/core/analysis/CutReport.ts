/**
 * The cut report (K6 of the pattern-cutting design): one typed result for
 * a face cut from a material, with a record for each piece, and the same
 * as plain JSON.
 *
 * It joins what the earlier steps make: the strips or gores the planner
 * cuts the face into (`StripSplit.ts`, at the material's strain), the
 * strain each piece takes in the material's own axes as a fraction of
 * its limits (`MaterialStrain.ts`), the face's bend against the
 * material's radii (`SheetStock.ts`), each piece's seams, match marks and
 * cut path (`PieceSeams.ts`), and whether each piece fits the stock.
 *
 * The report makes no choices a user would: where the grain runs, whether
 * a split face is cut apart at its folds, the seam type and the mark
 * spacing are the caller's options (the host's). Pure: nothing here edits
 * the model, and every symbol is internal.
 */
import { Vector2 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { strainLimitAtRadians, type MaterialSpec, type SeamType } from './Material';
import {
    goreMaterialStrain, stripSplitMaterialStrain,
    type AxisStrain, type GrainPlacement, type MaterialStrainUse, type PieceMaterialStrain,
} from './MaterialStrain';
import { goreSeams, seamOptionsFor, stripSplitSeams, type PieceSeams, type SeamRunKind } from './PieceSeams';
import { checkMaterialBend, DEFAULT_TWIST_FLOOR, type FaceBendCheck } from './SheetStock';
import { goreSplit, splitToTolerance, type FlatStrain, type FlatTolerance, type StripPlan } from './StripSplit';
import { shoelaceArea as signedArea } from '../math/PlanarPolygon';
import { isRefusal, refuse, type FabricationRefusal } from './FabricationRefusal';
import { say, sentences } from '../messages/say';
import * as libm from '../math/fdlibm';

/**
 * Options of {@link faceCutReport}: the caller's choices.
 * @internal
 */
export interface CutReportOptions {
    /** The spacing of match marks along each seam, model length. */
    markSpacing: number;
    /** Where the material's main direction runs in each piece (default: along its length). */
    grain?: GrainPlacement;
    /**
     * Cut a strip-split face apart at its folds, one piece per strip
     * (default `true`: a sheet cannot crease); `false` keeps it one piece
     * with fold lines.
     */
    cutFolds?: boolean;
    /** The seam to join pieces with (default: the material's first). */
    seamType?: SeamType;
    /** The strip plan (default: the planner's own, fewest equal strips). */
    plan?: StripPlan;
    /** The ruling family the strips follow (default: whichever needs fewer). */
    ruling?: 'u' | 'v';
}

/**
 * One seam run of a piece, summarized: its key (shared with the piece
 * across it), kind, length, allowance, number of match marks, and the
 * piece across it in this report (`null`: on another face, or a free edge).
 * @internal
 */
export interface CutSeam {
    key: string;
    kind: SeamRunKind;
    length: number;
    allowance: number;
    marks: number;
    neighbor: string | null;
}

/**
 * One piece to cut.
 * @internal
 */
export interface CutPiece {
    /** `<face id>:<index>`, stable for a given face and options. */
    key: string;
    /** A strip, a gore, or a strip-split face kept whole (with its folds). */
    kind: 'strip' | 'gore' | 'folded';
    index: number;
    /** The seam-line outline, counter-clockwise, in the piece's own frame. */
    outline: Vector2[];
    /** The fold lines inside a piece kept whole; empty otherwise. */
    folds: [Vector2, Vector2][];
    /** The outline offset by the seam allowance and half the kerf: what the cutter follows. */
    cutPath: Vector2[];
    cutPathSimple: boolean;
    /** The outline's area (the material the piece covers). */
    area: number;
    /** The cut path's length. */
    cutLength: number;
    /** The material's main direction in the piece's frame, radians from +x. */
    grainAngle: number;
    /** The cut path's extent along the main direction and across it. */
    size: { along: number; across: number };
    /** Whether the cut path fits the stock with the main direction along it. */
    fitsStock: boolean;
    /** The planner's measure (worst change in length between samples) and the strain in the material's axes. */
    strain: { planner: FlatStrain; use: MaterialStrainUse; extreme: AxisStrain };
    seams: CutSeam[];
}

/**
 * A face cut from a material.
 * @internal
 */
export interface CutReport {
    faceId: string;
    materialId: string;
    /** Strips between rulings, or gores on a patch. */
    route: 'strips' | 'gores';
    ruling: 'u' | 'v';
    /** The strain the planner cut to: the material's stricter limit. */
    tolerance: FlatTolerance;
    /** `false` when the planner's strip cap was reached first. */
    plannerWithinTolerance: boolean;
    /** The face's tightest bend against the material's radii; `null` when it cannot be read. */
    bend: FaceBendCheck | null;
    pieces: CutPiece[];
    /** Each part's worst use over the pieces. */
    worst: MaterialStrainUse;
    /**
     * Every limit met: no strain part over its limit, the bend within the
     * material's radius, every piece on the stock, every cut path simple.
     */
    withinLimits: boolean;
    totals: { pieces: number; area: number; cutLength: number; seamLength: number; marks: number };
}

function perimeter(loop: readonly Vector2[]): number {
    let s = 0;
    for (let i = 0; i < loop.length; i++) s += loop[i].distanceTo(loop[(i + 1) % loop.length]);
    return s;
}

/** The extent of `loop` along the direction at `angle` and across it. */
function extent(loop: readonly Vector2[], angle: number): { along: number; across: number } {
    const c = libm.cos(angle), s = libm.sin(angle);
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const p of loop) {
        const a = p.x * c + p.y * s, b = -p.x * s + p.y * c;
        a0 = Math.min(a0, a); a1 = Math.max(a1, a);
        b0 = Math.min(b0, b); b1 = Math.max(b1, b);
    }
    return { along: a1 - a0, across: b1 - b0 };
}

/** Does a piece of `size` (along and across the main direction) fit the material's stock? */
function fits(material: MaterialSpec, size: { along: number; across: number }): boolean {
    const stock = material.stock;
    if (stock.form === 'sheet') return size.along <= stock.length && size.across <= stock.width;
    return size.across <= stock.width && (stock.length === undefined || size.along <= stock.length);
}

/** Several pieces' material strain as one: each part's worst, each extreme by magnitude. */
function mergeStrain(parts: ReadonlyArray<{ use: MaterialStrainUse; extreme: AxisStrain }>): { use: MaterialStrainUse; extreme: AxisStrain } {
    const use: MaterialStrainUse = { along: 0, across: 0, shear: 0, worst: 0, governing: 'along' };
    const extreme: AxisStrain = { along: 0, across: 0, shear: 0 };
    for (const p of parts) {
        use.along = Math.max(use.along, p.use.along);
        use.across = Math.max(use.across, p.use.across);
        use.shear = Math.max(use.shear, p.use.shear);
        for (const k of ['along', 'across', 'shear'] as const) {
            if (Math.abs(p.extreme[k]) > Math.abs(extreme[k])) extreme[k] = p.extreme[k];
        }
    }
    use.worst = Math.max(use.along, use.across, use.shear);
    use.governing = use.worst === use.along ? 'along' : use.worst === use.across ? 'across' : 'shear';
    return { use, extreme };
}

/**
 * The pieces sharing each seam key, so each run can name the piece across
 * it: `keys[i]` names piece `i`, whose seams are `seams[i]`.
 * @internal
 */
export function neighbors(keys: readonly string[], seams: readonly PieceSeams[]): (pieceIndex: number, seamKey: string) => string | null {
    const byKey = new Map<string, number[]>();
    seams.forEach((s, i) => {
        for (const r of s.runs) {
            const list = byKey.get(r.key) ?? [];
            if (!list.includes(i)) list.push(i);
            byKey.set(r.key, list);
        }
    });
    return (i, key) => {
        const other = (byKey.get(key) ?? []).find((j) => j !== i);
        return other === undefined ? null : keys[other];
    };
}

/**
 * The cut report for `face` cut from `material` with the caller's
 * `options`. The reason, as a string, when the face cannot be cut this
 * way: it is neither ruled nor a patch, the material has no such seam,
 * or a piece cannot be laid out.
 * @internal
 */
export function faceCutReport(mesh: HalfEdgeMesh, face: Face, material: MaterialSpec, options: CutReportOptions): CutReport | FabricationRefusal {
    const seamOptions = seamOptionsFor(material, options.markSpacing, options.seamType);
    if (isRefusal(seamOptions)) return seamOptions;
    const limit = strainLimitAtRadians(material, null);
    const allowed = Math.min(limit.tension, limit.compression);
    const tolerance: FlatTolerance = {
        mode: 'strain', value: allowed > 0 ? allowed : DEFAULT_TWIST_FLOOR,
        ...(options.plan ? { plan: options.plan } : {}),
        ...(options.ruling ? { ruling: options.ruling } : {}),
    };
    const grain = options.grain ?? 'length';
    const bend = checkMaterialBend(mesh, face, material);

    type Raw = { kind: CutPiece['kind']; outline: Vector2[]; folds: [Vector2, Vector2][]; planner: FlatStrain; strain: PieceMaterialStrain[] };
    let raw: Raw[], seams: PieceSeams[] | null, route: CutReport['route'], ruling: 'u' | 'v', plannerOk: boolean;
    const split = splitToTolerance(face, tolerance);
    if (split) {
        const strain = stripSplitMaterialStrain(face, split, material, grain);
        if (!strain) return refuse('cannot-lay-flat', sentences(say('cut-report/cannot-lay-flat#strips', { face: face.id })));
        const cut = options.cutFolds ?? true;
        seams = stripSplitSeams(face, split, seamOptions, cut);
        raw = cut
            ? split.stripOutlines.map((outline, k) => ({ kind: 'strip' as const, outline, folds: [], planner: split.stripStrains[k], strain: [strain[k]] }))
            : [{ kind: 'folded' as const, outline: split.loops[0], folds: split.folds, planner: split.strain, strain }];
        route = 'strips';
        ruling = split.ruling;
        plannerOk = split.withinTolerance;
    } else {
        const gores = goreSplit(face, tolerance);
        if (!gores) return refuse('not-ruled-or-patch', sentences(say('cut-report/not-ruled-or-patch', { face: face.id })));
        const strain = goreMaterialStrain(face, gores, material, grain);
        if (!strain) return refuse('cannot-lay-flat', sentences(say('cut-report/cannot-lay-flat#gores', { face: face.id })));
        seams = goreSeams(face.id, gores.gores, seamOptions);
        raw = gores.gores.map((g, k) => ({ kind: 'gore' as const, outline: g.loop, folds: [], planner: g.strain, strain: [strain[k]] }));
        route = 'gores';
        ruling = gores.ruling;
        plannerOk = gores.withinTolerance;
    }
    if (!seams || seams.length !== raw.length) return refuse('cannot-lay-flat', sentences(say('cut-report/cannot-lay-flat#seams', { face: face.id })));
    const keys = raw.map((_, i) => `${face.id}:${i}`);
    const across = neighbors(keys, seams);
    const pieces: CutPiece[] = raw.map((r, i) => {
        const s = seams![i];
        // The strain was read in the relaxed layout's own frame; the grain
        // is placed again, the same way, on the planner's outline.
        const grainAngle = grainInOutline(r.outline, r.kind, grain);
        const size = extent(s.cutPath, grainAngle);
        return {
            key: keys[i], kind: r.kind, index: i,
            outline: r.outline.map((p) => p.clone()), folds: r.folds.map(([a, b]) => [a.clone(), b.clone()]),
            cutPath: s.cutPath, cutPathSimple: s.cutPathSimple,
            area: Math.abs(signedArea(r.outline)), cutLength: perimeter(s.cutPath),
            grainAngle,
            size, fitsStock: fits(material, size),
            strain: { planner: r.planner, ...mergeStrain(r.strain) },
            seams: s.runs.map((run) => ({
                key: run.key, kind: run.kind, length: run.length, allowance: run.allowance,
                marks: run.marks.length, neighbor: across(i, run.key),
            })),
        };
    });
    const worst = mergeStrain(pieces.map((p) => p.strain)).use;
    const totals = {
        pieces: pieces.length,
        area: pieces.reduce((a, p) => a + p.area, 0),
        cutLength: pieces.reduce((a, p) => a + p.cutLength, 0),
        seamLength: pieces.reduce((a, p) => a + p.seams.reduce((b, r) => b + r.length, 0), 0),
        marks: pieces.reduce((a, p) => a + p.seams.reduce((b, r) => b + r.marks, 0), 0),
    };
    const withinLimits = worst.worst <= 1 && (bend?.ok ?? true)
        && pieces.every((p) => p.fitsStock && p.cutPathSimple);
    return {
        faceId: face.id, materialId: material.id, route, ruling, tolerance,
        plannerWithinTolerance: plannerOk, bend, pieces, worst, withinLimits, totals,
    };
}

/**
 * The main direction's angle in a piece's planner outline: a strip's (or
 * a folded face's) length runs along its rulings, from its first side to
 * its second; a gore's along its long sides.
 */
function grainInOutline(outline: readonly Vector2[], kind: CutPiece['kind'], grain: GrainPlacement): number {
    const m = outline.length / 2 - 1;
    const p0 = outline[0], pm = outline[m], qm = outline[m + 1], q0 = outline[outline.length - 1];
    const length = kind === 'gore'
        ? pm.clone().sub(p0).add(qm).sub(q0)
        : q0.clone().sub(p0).add(qm).sub(pm);
    const base = libm.atan2(length.y, length.x);
    if (grain === 'length') return base;
    if (grain === 'width') return base + Math.PI / 2;
    return base + grain.angle;
}

/** A finite number, or `null` for ±Infinity and NaN (JSON has neither). */
const num = (x: number): number | null => (Number.isFinite(x) ? x : null);
const pt = (p: Vector2): [number, number] => [p.x, p.y];

/**
 * `report` as plain JSON: points as `[x, y]`, an infinite value (a limit
 * of 0 exceeded, a flat face's bend radius) as `null`.
 * @internal
 */
export function cutReportJson(report: CutReport): Record<string, unknown> {
    const strainUseJson = (u: MaterialStrainUse) => ({ along: num(u.along), across: num(u.across), shear: num(u.shear), worst: num(u.worst), governing: u.governing });
    return {
        faceId: report.faceId,
        materialId: report.materialId,
        route: report.route,
        ruling: report.ruling,
        tolerance: { ...report.tolerance },
        plannerWithinTolerance: report.plannerWithinTolerance,
        bend: report.bend && {
            radius: num(report.bend.radius), required: num(report.bend.required),
            margin: num(report.bend.margin), ok: report.bend.ok,
        },
        worst: strainUseJson(report.worst),
        withinLimits: report.withinLimits,
        totals: { ...report.totals },
        pieces: report.pieces.map((p) => ({
            key: p.key, kind: p.kind, index: p.index,
            outline: p.outline.map(pt), folds: p.folds.map(([a, b]) => [pt(a), pt(b)]),
            cutPath: p.cutPath.map(pt), cutPathSimple: p.cutPathSimple,
            area: p.area, cutLength: p.cutLength, grainAngle: p.grainAngle,
            size: { ...p.size }, fitsStock: p.fitsStock,
            strain: { planner: { ...p.strain.planner }, use: strainUseJson(p.strain.use), extreme: { ...p.strain.extreme } },
            seams: p.seams.map((s) => ({ ...s })),
        })),
    };
}
