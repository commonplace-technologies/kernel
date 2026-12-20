/**
 * The fabrication verbs a host calls through the `./fabrication` entry:
 * a face cut from a material, named by its id, and the result as read-only
 * records with flat points as `{ x, y }`. Each verb reads as one sentence,
 * `planCuts(mesh, { faceId, material }, options)`: the face and what it is
 * cut from, then the host's choices. A face that cannot be cut as asked
 * gives a {@link Refusal} with a {@link FabricationRefusalCode}.
 *
 * The analyses themselves are in `analysis/` (`CutReport.ts`,
 * `FabricNet.ts`, `MembranePattern.ts`, `ReliefSlit.ts`,
 * `LinearStock.ts`); this module names the face, copies the result into
 * the public shapes and makes none of the host's choices.
 * @internal
 */
import type { Face, HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import type { Model } from './Model';
import { meshOf } from './half-edge/ModelTable';
import type { Refusal } from './kernelShapes';
import type { MaterialSpec, SeamType } from './analysis/Material';
import type { FaceBendCheck } from './analysis/SheetStock';
import type { GrainPlacement as GrainRadians, MaterialStrainUse } from './analysis/MaterialStrain';
import type { PieceSeams } from './analysis/PieceSeams';
import { faceCutReport, neighbors } from './analysis/CutReport';
import { fabricNet } from './analysis/FabricNet';
import { membranePattern } from './analysis/MembranePattern';
import { reliefSlit } from './analysis/ReliefSlit';
import { memberTwistOf, type LinearStock, type MemberTwistCheck } from './analysis/LinearStock';
import { isRefusal, refuse, type FabricationRefusalCode } from './analysis/FabricationRefusal';

/**
 * A point of a flat pattern, in model units.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FlatPoint {
    /** Along the flat pattern's x axis. */
    readonly x: number;
    /** Along the flat pattern's y axis. */
    readonly y: number;
}

/**
 * How much of a material's limits a strain uses: each part as a fraction
 * of the material's limit for it, where 1 is at the limit and over 1 is
 * over it, whatever the material.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface StrainUse {
    /** Along the material's main direction (its grain, warp or length). */
    readonly along: number;
    /** Across the main direction. */
    readonly across: number;
    /** Shear: the change in the right angle between the two directions. */
    readonly shear: number;
    /** The largest of the three. */
    readonly worst: number;
    /** Which part is the largest. */
    readonly governing: 'along' | 'across' | 'shear';
}

/**
 * One seam of a piece: a run of its outline with a stable key, which the
 * piece across the seam carries too.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CutSeam {
    /** The run's key, the same on the piece across it. */
    readonly key: string;
    /** On an edge of the model face, on a fold between strips, or on the side between gores. */
    readonly kind: 'edge' | 'fold' | 'gore-side';
    /** The seam line's length, in model units. */
    readonly length: number;
    /** The seam allowance outside the seam line, in model units. */
    readonly allowance: number;
    /** How many match marks are notched along it. */
    readonly markCount: number;
    /** The key of the piece across this seam in the same result, or `null` (another face, or a free edge). */
    readonly neighbor: string | null;
}

/**
 * One piece to cut.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CutPiece {
    /** The piece's key, which a {@link CutSeam}'s `neighbor` names. */
    readonly key: string;
    /** A strip of a ruled face, a gore of a patch, or a whole face whose strips stay joined at folds. */
    readonly kind: 'strip' | 'gore' | 'folded';
    /** The seam lines, laid flat. */
    readonly outline: readonly FlatPoint[];
    /** The line to cut: the outline offset by each seam's allowance and half the kerf. */
    readonly cutPath: readonly FlatPoint[];
    /** The folds a `folded` piece is scored along, each from one end to the other. */
    readonly folds: readonly (readonly [FlatPoint, FlatPoint])[];
    /** The angle of the material's main direction from +x, in degrees. */
    readonly grainDegrees: number;
    /** The cut path's extent along and across the main direction, in model units. */
    readonly size: {
        /** Along the main direction. */
        readonly along: number;
        /** Across the main direction. */
        readonly across: number;
    };
    /** The outline's area. */
    readonly area: number;
    /** The cut path's length. */
    readonly cutLength: number;
    /** Does the piece fit the material's stock? */
    readonly fitsStock: boolean;
    /** The piece's worst strain on the surface, as a use of the material's limits. */
    readonly strain: StrainUse;
    /** The piece's seams. */
    readonly seams: readonly CutSeam[];
}

/**
 * A face cut from a material: its pieces, each with its seams, match
 * marks, strain against the material's limits and fit to the stock.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CutPlan {
    /** The face cut. */
    readonly faceId: string;
    /** Strips along a ruled face's rulings, or gores of a patch. */
    readonly route: 'strips' | 'gores';
    /** The pieces to cut. */
    readonly pieces: readonly CutPiece[];
    /** The worst strain over every piece. */
    readonly worst: StrainUse;
    /** Every piece within the material's limits and its stock, and the face's bend within the material's radii. */
    readonly withinLimits: boolean;
    /** The face's bend against the material's radii; `null` when its surface cannot be read. */
    readonly bend: FaceBendCheck | null;
    /** Sums over the pieces, in model units. */
    readonly totals: {
        /** The pieces' area. */
        readonly area: number;
        /** The length of every cut path. */
        readonly cutLength: number;
        /** The length of every seam line. */
        readonly seamLength: number;
        /** How many match marks are notched. */
        readonly markCount: number;
    };
}

/**
 * The host's choices for {@link planCuts}.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CutPlanOptions {
    /** The spacing of match marks along each seam, in model units. */
    readonly markSpacing: number;
    /** Where the material's main direction runs in each piece. Default `length`. */
    readonly grain?: GrainPlacement;
    /** Cut a face split into strips apart at its folds (default), or keep it whole and score the folds. */
    readonly cutFolds?: boolean;
    /** The material's seam to use. Default its first. */
    readonly seamType?: SeamType;
}

/**
 * Where the material's main direction (its grain, warp or length) runs in
 * each piece: along the piece's `length` (a strip's rulings, a gore's long
 * sides), across its `width`, or at a fixed angle from the piece's length.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type GrainPlacement = 'length' | 'width' | {
    /** The angle from the piece's length, in degrees. */
    readonly degrees: number;
};

/**
 * The host's choices for {@link patternMembrane}.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MembraneOptions {
    /** The spacing of match marks along each seam, in model units. */
    readonly markSpacing: number;
    /** The family of lines the panels are cut along. Default the one that needs fewer panels. */
    readonly ruling?: 'u' | 'v';
    /** The material's seam to use. Default its first. */
    readonly seamType?: SeamType;
}

/**
 * The host's choices for {@link placeReliefSlit}.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ReliefSlitOptions {
    /** The family of lines the slit runs along. Default the first the face has. */
    readonly ruling?: 'u' | 'v';
    /** The piece, as the part of the face between two parameters from 0 to 1. Default the whole face. */
    readonly span?: readonly [number, number];
    /** Where the slit runs, as a parameter inside `span`. Default beside the piece's worst strain. */
    readonly at?: number;
    /** The edge the slit is cut from. Default the edge nearer the worst strain. */
    readonly from?: 'start' | 'end';
    /** Where the material's main direction runs in the piece. Default `length`. */
    readonly grain?: GrainPlacement;
}

/**
 * The host's choices for {@link patternWoven}.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface WovenOptions {
    /** The spacing of match marks along each seam, in model units. */
    readonly markSpacing: number;
    /** The family of lines the panels are cut along. Default the one that needs fewer panels. */
    readonly ruling?: 'u' | 'v';
    /** The material's seam to use. Default its first. */
    readonly seamType?: SeamType;
    /** The side of a net cell, in model units. Default a fraction of the face's size. */
    readonly step?: number;
}

/**
 * One panel of a face patterned in a woven fabric.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface WovenPanel {
    /** The panel's key, which a {@link CutSeam}'s `neighbor` names. */
    readonly key: string;
    /** The seam lines, laid flat on the straight grain. */
    readonly outline: readonly FlatPoint[];
    /** The line to cut: the outline offset by each seam's allowance and half the kerf. */
    readonly cutPath: readonly FlatPoint[];
    /** The panel's seams. */
    readonly seams: readonly CutSeam[];
    /** The largest change in the angle between the yarns, in degrees. */
    readonly maxShearDegrees: number;
    /** That change as a fraction of the material's bias limit, where 1 is at the limit. */
    readonly biasUse: number;
}

/**
 * A face patterned in a woven fabric whose yarns shear but do not stretch.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface WovenPattern {
    /** The face patterned. */
    readonly faceId: string;
    /** The panels to cut. */
    readonly panels: readonly WovenPanel[];
    /** Every panel within the material's bias limit. */
    readonly withinLimits: boolean;
}

/**
 * One panel of a face patterned in a membrane.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MembranePanel {
    /** The panel's key, which a {@link CutSeam}'s `neighbor` names. */
    readonly key: string;
    /** The compensated seam lines, laid flat: cut short so the panel hangs in tension. */
    readonly outline: readonly FlatPoint[];
    /** The line to cut: the outline offset by each seam's allowance and half the kerf. */
    readonly cutPath: readonly FlatPoint[];
    /** The panel's seams. */
    readonly seams: readonly CutSeam[];
    /** The angle of the roll's length (the warp) from +x, in degrees. */
    readonly grainDegrees: number;
    /** The cut path's extent along and across the roll, in model units. */
    readonly size: {
        /** Along the roll. */
        readonly along: number;
        /** Across the roll. */
        readonly across: number;
    };
    /** Does the panel fit the roll's width? */
    readonly fitsRoll: boolean;
    /** The installed panel's worst strain, as a use of the material's limits. */
    readonly strain: StrainUse;
}

/**
 * A face patterned in a membrane cut from a roll.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MembranePattern {
    /** The face patterned. */
    readonly faceId: string;
    /** The panels to cut. */
    readonly panels: readonly MembranePanel[];
    /** The roll width a panel may take once the seams and the kerf are off, in model units. */
    readonly usableWidth: number;
    /** The panels' area over the roll area they use. */
    readonly yield: number;
    /** Every panel fits the roll and is in tension within the material's limits. */
    readonly withinLimits: boolean;
}

/**
 * The wedge between the lips of a relief slit, laid flat: a gusset added
 * where the lips open, or a dart cut away where they cross.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SlitWedge {
    /** A gusset to add where the lips open, or a dart to cut away where they cross. */
    readonly kind: 'gusset' | 'dart';
    /** The wedge, laid flat. */
    readonly outline: readonly FlatPoint[];
    /** Its width at the piece's edge, in model units. */
    readonly width: number;
    /** Its area. */
    readonly area: number;
}

/**
 * A relief slit placed and sized on one piece.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ReliefSlit {
    /** The face the piece lies on. */
    readonly faceId: string;
    /** Where the slit runs, as a parameter across the face from 0 to 1. */
    readonly at: number;
    /** The edge it is cut from. */
    readonly from: 'start' | 'end';
    /** Its length, in model units. */
    readonly length: number;
    /** Its length as a fraction of the piece's. */
    readonly fraction: number;
    /** The slit piece, laid flat. */
    readonly outline: readonly FlatPoint[];
    /** The wedge between the slit's lips. */
    readonly wedge: SlitWedge;
    /** The piece's worst strain whole. */
    readonly before: StrainUse;
    /** The piece's worst strain slit. */
    readonly after: StrainUse;
    /** The slit piece within the material's limits. */
    readonly withinLimits: boolean;
}

const DEGREES = 180 / Math.PI;
const point = (p: { readonly x: number; readonly y: number }): FlatPoint => ({ x: p.x, y: p.y });
const points = (ps: readonly { readonly x: number; readonly y: number }[]): FlatPoint[] => ps.map(point);
const use = (u: MaterialStrainUse): StrainUse => ({ along: u.along, across: u.across, shear: u.shear, worst: u.worst, governing: u.governing });
const refused = (error: Refusal<FabricationRefusalCode>) => ({ ok: false as const, error: { code: error.code, message: error.message, kind: error.kind } });
const grainOf = (g: GrainPlacement | undefined): GrainRadians | undefined =>
    (g === undefined || g === 'length' || g === 'width' ? g : { angle: g.degrees / DEGREES });

function faceById(mesh: HalfEdgeMesh, faceId: string): Face | Refusal<FabricationRefusalCode> {
    return mesh.faces.get(faceId) ?? refuse('unknown-face', `No face has the id ${faceId}.`);
}

/** Each piece's seams summarized, naming the piece across each run. */
function seamsOf(keys: readonly string[], seams: readonly PieceSeams[]): CutSeam[][] {
    const across = neighbors(keys, seams);
    return seams.map((s, i) => s.runs.map((run) => ({
        key: run.key, kind: run.kind, length: run.length, allowance: run.allowance,
        markCount: run.marks.length, neighbor: across(i, run.key),
    })));
}

/**
 * Cuts a face from a material: the face is split into strips along its
 * rulings (a ruled face) or gores (a patch) at the material's strain
 * limit, and each piece is laid flat with its seams, match marks, cut
 * path, strain in the material's own axes and fit to the stock. The face's
 * bend is checked against the material's radii.
 *
 * The plan makes no choice a user would: where the grain runs, whether to
 * cut the strips apart at their folds, the seam type and the mark spacing
 * are the host's, in `options`.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function planCuts(model: Model | HalfEdgeMesh, params: {
    /** The face to cut, by id. */
    readonly faceId: string;
    /** The material it is cut from. */
    readonly material: MaterialSpec;
}, options: CutPlanOptions): {
    /** It was done. */
    readonly ok: true;
    /** The result. */
    readonly plan: CutPlan;
} | {
    /** It was refused. */
    readonly ok: false;
    /** Why: its code and a sentence a host may show. */
    readonly error: Refusal<FabricationRefusalCode>;
} {
    const mesh = meshOf(model);
    const face = faceById(mesh, params.faceId);
    if (isRefusal(face)) return refused(face);
    const r = faceCutReport(mesh, face, params.material, { ...options, grain: grainOf(options.grain) });
    if (isRefusal(r)) return refused(r);
    const plan: CutPlan = {
        faceId: r.faceId, route: r.route, worst: use(r.worst), withinLimits: r.withinLimits, bend: r.bend,
        totals: { area: r.totals.area, cutLength: r.totals.cutLength, seamLength: r.totals.seamLength, markCount: r.totals.marks },
        pieces: r.pieces.map((p) => ({
            key: p.key, kind: p.kind, outline: points(p.outline), cutPath: points(p.cutPath),
            folds: p.folds.map(([a, b]) => [point(a), point(b)] as const),
            grainDegrees: p.grainAngle * DEGREES, size: { along: p.size.along, across: p.size.across },
            area: p.area, cutLength: p.cutLength, fitsStock: p.fitsStock,
            strain: use(p.strain.use),
            seams: p.seams.map((s) => ({ key: s.key, kind: s.kind, length: s.length, allowance: s.allowance, markCount: s.marks, neighbor: s.neighbor })),
        })),
    };
    return { ok: true, plan };
}

/**
 * `plan` as plain JSON a host can save or send: points as `[x, y]`, and an
 * infinite value (a limit of 0 exceeded, a flat face's bend radius) as
 * `null`.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function cutPlanJson(plan: CutPlan): Record<string, unknown> {
    const num = (x: number): number | null => (Number.isFinite(x) ? x : null);
    const pair = (p: FlatPoint): [number, number] => [p.x, p.y];
    const useJson = (u: StrainUse) => ({ along: num(u.along), across: num(u.across), shear: num(u.shear), worst: num(u.worst), governing: u.governing });
    return {
        faceId: plan.faceId,
        route: plan.route,
        worst: useJson(plan.worst),
        withinLimits: plan.withinLimits,
        bend: plan.bend && {
            radius: num(plan.bend.radius), required: num(plan.bend.required),
            margin: num(plan.bend.margin), ok: plan.bend.ok,
        },
        totals: { ...plan.totals },
        pieces: plan.pieces.map((p) => ({
            key: p.key, kind: p.kind,
            outline: p.outline.map(pair), cutPath: p.cutPath.map(pair), folds: p.folds.map(([a, b]) => [pair(a), pair(b)]),
            grainDegrees: p.grainDegrees, size: { ...p.size }, area: p.area, cutLength: p.cutLength,
            fitsStock: p.fitsStock, strain: useJson(p.strain), seams: p.seams.map((s) => ({ ...s })),
        })),
    };
}

/**
 * Patterns a face in a woven fabric whose yarns shear but do not stretch.
 * Laid on a curved surface the yarns form a Chebyshev net, every cell a
 * rhombus of the same side, so each panel is cut on the straight grain. A
 * face that curves past the material's bias limit is cut into more
 * panels, each with its own net.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function patternWoven(model: Model | HalfEdgeMesh, params: {
    /** The face to pattern, by id. */
    readonly faceId: string;
    /** The woven material, which must have a bias limit. */
    readonly material: MaterialSpec;
}, options: WovenOptions): {
    /** It was done. */
    readonly ok: true;
    /** The result. */
    readonly pattern: WovenPattern;
} | {
    /** It was refused. */
    readonly ok: false;
    /** Why: its code and a sentence a host may show. */
    readonly error: Refusal<FabricationRefusalCode>;
} {
    const mesh = meshOf(model);
    const face = faceById(mesh, params.faceId);
    if (isRefusal(face)) return refused(face);
    const r = fabricNet(face, params.material, options);
    if (isRefusal(r)) return refused(r);
    const keys = r.panels.map((p) => `${r.faceId}:${p.index}`);
    const seams = seamsOf(keys, r.panels.map((p) => p.seams));
    const pattern: WovenPattern = {
        faceId: r.faceId, withinLimits: r.withinLimits,
        panels: r.panels.map((p, i) => ({
            key: keys[i], outline: points(p.outline), cutPath: points(p.seams.cutPath), seams: seams[i],
            maxShearDegrees: p.maxShear * DEGREES, biasUse: p.shearUse,
        })),
    };
    return { ok: true, pattern };
}

/**
 * Patterns a face in a coated membrane cut from a roll and installed in
 * tension. The face is cut along one family of its lines into panels as
 * wide as the roll allows, each laid flat with the least strain and cut
 * short by the material's compensation so that, stretched onto the
 * surface, it is in tension everywhere.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function patternMembrane(model: Model | HalfEdgeMesh, params: {
    /** The face to pattern, by id. */
    readonly faceId: string;
    /** The membrane, which must be cut from a roll. */
    readonly material: MaterialSpec;
}, options: MembraneOptions): {
    /** It was done. */
    readonly ok: true;
    /** The result. */
    readonly pattern: MembranePattern;
} | {
    /** It was refused. */
    readonly ok: false;
    /** Why: its code and a sentence a host may show. */
    readonly error: Refusal<FabricationRefusalCode>;
} {
    const mesh = meshOf(model);
    const face = faceById(mesh, params.faceId);
    if (isRefusal(face)) return refused(face);
    const r = membranePattern(face, params.material, options);
    if (isRefusal(r)) return refused(r);
    const keys = r.panels.map((p) => `${r.faceId}:${p.index}`);
    const seams = seamsOf(keys, r.panels.map((p) => p.seams));
    const pattern: MembranePattern = {
        faceId: r.faceId, usableWidth: r.usableWidth, yield: r.yield, withinLimits: r.withinLimits,
        panels: r.panels.map((p, i) => ({
            key: keys[i], outline: points(p.outline), cutPath: points(p.seams.cutPath), seams: seams[i],
            grainDegrees: p.warpAngle * DEGREES, size: { along: p.size.along, across: p.size.across },
            fitsRoll: p.fitsRoll, strain: use(p.installed.use),
        })),
    };
    return { ok: true, pattern };
}

/**
 * Places and sizes a relief slit: a cut along a ruling, from one edge of
 * a piece, that lets the piece lie on a twisted face with less strain
 * than it takes whole. The slit goes where `options.at` asks, or beside
 * the piece's worst strain, and is as long as the strain field needs.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function placeReliefSlit(model: Model | HalfEdgeMesh, params: {
    /** The face the piece lies on, by id. */
    readonly faceId: string;
    /** The material the piece is cut from. */
    readonly material: MaterialSpec;
}, options: ReliefSlitOptions = {}): {
    /** It was done. */
    readonly ok: true;
    /** The result. */
    readonly slit: ReliefSlit;
} | {
    /** It was refused. */
    readonly ok: false;
    /** Why: its code and a sentence a host may show. */
    readonly error: Refusal<FabricationRefusalCode>;
} {
    const mesh = meshOf(model);
    const face = faceById(mesh, params.faceId);
    if (isRefusal(face)) return refused(face);
    const r = reliefSlit(face, params.material, { ...options, grain: grainOf(options.grain) });
    if (isRefusal(r)) return refused(r);
    const slit: ReliefSlit = {
        faceId: r.faceId, at: r.at, from: r.from, length: r.length, fraction: r.fraction,
        outline: points(r.outline),
        wedge: { kind: r.wedge.kind, outline: points(r.wedge.outline), width: r.wedge.width, area: r.wedge.area },
        before: use(r.before), after: use(r.after), withinLimits: r.withinLimits,
    };
    return { ok: true, slit };
}

/**
 * Checks framing members laid along the rulings of a twisted ruled face
 * against the stock's twist budget: the worst ruling's twist over its
 * length, against the stock's largest twist rate. `null` for an unknown
 * face, or a face without rulings.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkMemberTwist(model: Model | HalfEdgeMesh, params: {
    /** The face the members lie on, by id. */
    readonly faceId: string;
    /** The stock the members are cut from. */
    readonly stock: LinearStock;
}): MemberTwistCheck | null {
    const mesh = meshOf(model);
    const face = mesh.faces.get(params.faceId);
    return face ? memberTwistOf(mesh, face, params.stock) : null;
}
