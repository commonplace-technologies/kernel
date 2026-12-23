/**
 * ADR-123 — Mark Crease and Fold as core verbs. Mark Crease writes a
 * crease's mountain / valley mark (intent, never geometry); Fold turns a
 * flat sheet's panels rigidly about its creases (`RigidFoldSolver`,
 * Tachi 2009) and moves its vertices; with `bend`, a panel of four
 * corners or more may bend, and each diagonal it bent along becomes an
 * edge, splitting its face (ADR-123 phase 3). Nothing else is made or
 * removed. Each is one undo step, and each refuses with the model
 * unchanged.
 *
 * The Fold tool commits through {@link fold} with the same operands its
 * preview solved, so the step lands exactly where the preview showed: the
 * solver is deterministic from the same start.
 * @internal
 */
import type { Point3 } from '../half-edge/KernelQuery';
import { z } from 'zod';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { kernelQuery } from '../half-edge/KernelQuery';
import { checkFoldOperands, checkReshapeOperands, flexes, planFlexFold, planFold, planReshape } from '../folding/planFold';
import { readFoldSheet, type FoldSheet } from '../folding/FoldSheet';
import { checkSheetIsometry, sheetReferenceOf } from '../folding/SheetIsometry';
import { extendFoldRecord, foldStepsOn } from '../folding/FoldSequence';
import type { FoldDriveOutcome } from '../folding/RigidFoldSolver';
import { FlexFoldSolver } from '../folding/FlexFoldSolver';
import { sheetMaterialFrom, type PlainSheetMaterial } from '../folding/SheetPlate';
import { tightFolds, type TightFold } from '../folding/TightFolds';
import { reindexMovedVertices } from '../half-edge/ReindexMovedVertices';
import { FOLD_FLAT_ANGLE, SHEET_ISOMETRY_REL } from '../math/tolerances/folding';
import { stateChangeStep } from './stateChangeStep';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { FOLD_CODES, MARK_CREASE_CODES } from './verbCodes';
import { drawFilledFromArrangement } from '../half-edge/FaceDetection';
import { carryGeometryWithVertices } from '../half-edge/CarryTransform';
import { Matrix4 } from '../math/linear';
import { say, sentences } from '../messages/say';

function editedMesh(ctx: MeshVerbContext): HalfEdgeMesh | undefined {
    try { return activeMesh(ctx); } catch { return undefined; }
}

// ── Mark Crease ─────────────────────────────────────────────────────────

/**
 * The operands of {@link markCrease}.
 * @internal
 */
export const markCreaseParams = z.object({
    edgeIds: z
        .array(z.string().min(1))
        .min(1)
        .describe("Edge ids of the mesh (either half). Edges without a face on each side are skipped."),
    kind: z
        .enum(['mountain', 'valley', 'none'])
        .describe('Mountain or valley seen from the faces\' front; none clears the mark.'),
    degrees: z
        .number()
        .min(0)
        .max(180)
        .optional()
        .describe('The fold angle the mark asks for, 0 (flat) to 180 (folded shut). Default 180.'),
});

/**
 * {@link markCreaseParams} as a plain type, so a signature that takes it
 * names no zod type (plan 132 W3). `foldVerb.types.test.ts` keeps it equal
 * to the schema's input and output.
 * @internal
 */
export interface MarkCreaseParams {
    /** Edge ids of the mesh (either half). Edges without a face on each side are skipped. */
    readonly edgeIds: readonly string[];
    /** Mountain or valley seen from the faces' front; `none` clears the mark. */
    readonly kind: 'mountain' | 'valley' | 'none';
    /** The fold angle the mark asks for, 0 (flat) to 180 (folded shut). Default 180. */
    readonly degrees?: number | undefined;
}

/**
 * Mark (or clear) the creases among `edgeIds`, as one undo step named
 * `Mark Crease`. Refuses with `not-a-crease` when none has a face on each
 * side, and `nothing-to-mark` when every one is already so marked.
 * @internal
 */
export function markCrease(
    ctx: MeshVerbContext,
    params: MarkCreaseParams,
    run?: VerbRunOptions,
): VerbOutcome<{ markedEdgeCount: number }, typeof MARK_CREASE_CODES> {
    const mark = params.kind === 'none'
        ? undefined
        : params.degrees === undefined ? { kind: params.kind } : { kind: params.kind, angle: params.degrees };
    const same = (a: typeof mark, b: typeof mark) => a?.kind === b?.kind && a?.angle === b?.angle;
    return runVerb(ctx, {
        name: sentences(say('step.mark-crease')),
        codes: MARK_CREASE_CODES,
        mesh: editedMesh(ctx),
        check: () => {
            const mesh = activeMesh(ctx);
            const creases = [...new Set(params.edgeIds)]
                .map((id) => mesh.halfEdges.get(id))
                .filter((h): h is NonNullable<typeof h> => !!h && !!h.face && !!h.twin?.face);
            if (creases.length === 0) {
                throw new VerbOperandError(say('not-a-crease'));
            }
            // Asked here too, so `canRun` refuses what the commit would.
            if (creases.every((h) => same(h.crease, mark) && same(h.twin!.crease, mark))) {
                throw new VerbOperandError(say('nothing-to-mark'));
            }
            return { mesh, creases };
        },
        body: (_notify, { mesh, creases }) => {
            return stateChangeStep(ctx.commandManager, mesh, sentences(say('step.mark-crease')), () => {
                let marked = 0;
                const seen = new Set<string>();
                for (const h of creases) {
                    const twin = h.twin!;
                    if (seen.has(h.id) || seen.has(twin.id)) continue;
                    seen.add(h.id);
                    if (same(h.crease, mark) && same(twin.crease, mark)) continue;
                    if (mark) {
                        h.crease = { ...mark };
                        twin.crease = { ...mark };
                    } else {
                        h.crease = undefined;
                        twin.crease = undefined;
                    }
                    marked++;
                }
                if (marked === 0) throw new VerbOperandError(say('nothing-to-mark'));
                return { markedEdgeCount: marked };
            });
        },
    }, run);
}

// ── Fold ────────────────────────────────────────────────────────────────

/**
 * The operands of {@link fold}.
 * @internal
 */
export const foldParams = z.object({
    faceIds: z
        .array(z.string().min(1))
        .min(1)
        .describe("The sheet: face ids of the mesh, flat, straight-edged, connected, one piece with no holes."),
    groundFaceId: z
        .string()
        .min(1)
        .optional()
        .describe('The panel that stays still. Default: the largest.'),
    angles: z
        .array(z.object({
            edgeId: z.string().min(1).describe('A crease of the sheet (either half).'),
            degrees: z.number().min(-180).max(180).describe('Its fold angle: positive a mountain, negative a valley, 0 flat.'),
        }))
        .min(1)
        .optional()
        .describe('Creases to drive to a fold angle; the rest move as the mechanism makes them. Marked creases choose the branch when the sheet leaves flat.'),
    progress: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe('Instead of angles: fold every marked crease together until they are this far to their marks (0 flat, 1 every mark at its angle).'),
    followMarks: z
        .boolean()
        .optional()
        .describe('With angles: whether marked creases choose the branch as the sheet leaves flat (default true). False lets the mechanism take its own. It names no motion: alone it is refused (nothing-to-fold); to fold every marked crease to its mark, give progress 1.'),
    whole: z
        .boolean()
        .optional()
        .describe('With angles: they are a whole state of the sheet, a step of a fold sequence; every crease listed reaches its angle (default false: the rest move as the mechanism makes them). Marks are not followed. A state Fold finds no way to with stiff panels is refused (no-rigid-path), not left partway.'),
    layers: z
        .union([z.literal('random'), z.array(z.object({ over: z.string().min(1).describe('A face of the sheet that ends above under.'), under: z.string().min(1).describe('A face of the sheet that ends below over.') }))])
        .optional()
        .describe("With whole: which faces end on top where the state stacks panels: pairs { over, under }, or 'random', an order drawn from seed. The creases are folded in turn so that each over ends above its under; a state no such order reaches is refused, never reached the other way up."),
    seed: z
        .number()
        .int()
        .optional()
        .describe("With layers 'random': the seed its order is drawn from (default 0); the same seed gives the same layers."),
    step: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('Instead of angles: go to this step of the sheet\'s stored fold sequence (0 the sheet laid flat), as a whole state. The stored steps are not changed.'),
    contact: z
        .enum(['stop', 'pass', 'slip'])
        .optional()
        .describe("Panels that would pass through each other: 'stop' short of them (default; the outcome is then 'contact'), 'pass' through, or (with allowedStrain) 'slip' along each other and fold on, stopping only where sliding cannot go on; a fold without allowedStrain reads 'slip' as 'stop'."),
    bend: z
        .boolean()
        .optional()
        .describe('Let panels of four corners or more bend along their diagonals; each diagonal that bends becomes an edge (default false: every panel rigid).'),
    reshape: z
        .object({
            vertexId: z.string().min(1).describe('A vertex of the sheet, not on the ground panel.'),
            to: z.tuple([z.number(), z.number(), z.number()]).describe("Where to move it, in the mesh's frame."),
            flatFoldable: z.boolean().optional().describe('Keep every interior vertex flat-foldable (Kawasaki) too (default false).'),
        })
        .optional()
        .describe('Instead of angles: reshape the folded sheet by moving one vertex; the crease pattern changes so every panel stays flat and every interior vertex still unfolds flat. The stored fold steps are dropped.'),
    material: z
        .object({
            thickness: z.number().positive().describe('The plate\'s thickness, in model units.'),
            side: z.enum(['front', 'middle', 'back']).describe('Where the plate lies against the sheet\'s faces: in front of them, centered on them, or behind them.'),
            joint: z.enum(['bend', 'hinge']).optional().describe('How a crease joins its plates: bent round a radius (default), or a hinge between separate plates.'),
            radius: z.number().min(0).optional().describe('A bend\'s inside radius (default 0).'),
            kFactor: z.number().min(0).max(0.5).optional().describe('Where the neutral layer lies, as a fraction of the thickness from the inside (default DIN 6935 from the radius).'),
            maxFold: z.number().min(0).max(180).optional().describe('The largest fold, degrees, hinged plates are trimmed for (default 150).'),
            minFoldRadius: z
                .object({
                    axisAlongGrain: z.number().positive().describe('The smallest radius about an axis along the grain.'),
                    axisAcrossGrain: z.number().positive().describe('The smallest radius about an axis across the grain.'),
                })
                .optional()
                .describe('The smallest inside radius the material folds to without cracking (a sheet stock\'s minFoldRadius): folds tighter than it are reported in tightFolds, not refused. Which radius applies comes from the angle between the crease and `grain`; without a grain, the stricter.'),
            bendTable: z
                .array(z.object({
                    degrees: z.number().gt(0).max(180).describe('The fold angle, degrees.'),
                    radius: z.number().min(0).describe('The inside bend radius.'),
                    allowance: z.number().positive().describe('The length the bend takes of the flat.'),
                }))
                .optional()
                .describe('The shop\'s bend table, measured allowances by angle and radius: a bend whose radius is in it takes its allowance (by straight-line interpolation in angle, the nearest row\'s past either end), unless its crease gives its own kFactor; any other bend reads kFactor, then DIN 6935.'),
            creases: z
                .array(z.object({
                    edgeId: z.string().min(1),
                    joint: z.enum(['bend', 'hinge']).optional(),
                    radius: z.number().min(0).optional(),
                    kFactor: z.number().min(0).max(0.5).optional(),
                }))
                .optional()
                .describe('Creases joined otherwise than the sheet, by edge id (either half).'),
        })
        .optional()
        .describe('The sheet\'s material: contact then tests its plates, not its faces (with allowedStrain too, and slip keeps the plates apart), and a sheet the material cannot be plated in is refused (plate).'),
    allowedStrain: z
        .union([
            z.number().min(0).lt(1),
            z.object({
                along: z.object({ tension: z.number().min(0).lt(1), compression: z.number().min(0).lt(1) }),
                across: z.object({ tension: z.number().min(0).lt(1), compression: z.number().min(0).lt(1) }),
            }),
        ])
        .optional()
        .describe('How far the sheet may stretch or squeeze as it folds, from its flat shape: one fraction every way (about 0.002 for sheet metal, 0.02 to 0.05 for paper), or a material\'s stretch limits, tension and compression along its grain and across it (a material preset\'s `stretch`; give `grain`). Read in every direction, the measure a flat pattern\'s strain map reports. Default 0: panels rigid. Otherwise triangles and four-sided panels may change shape, and four-sided panels may also twist; never past the limits, and only as much as the fold needs. A four-sided panel that twisted or changed shape becomes two flat triangles along the diagonal that kept its length best (in bentEdgeIds). Each edge\'s strain is kept, so a later fold, or folding back to flat, starts from the flat sheet. Panels of five sides or more stay rigid. Needs straight-sided panels, without bend (not-flexible). With a material, the plates keep apart, slipping too.'),
    grain: z
        .tuple([z.number().finite(), z.number().finite(), z.number().finite()])
        .optional()
        .describe('The grain\'s direction, read in the ground panel\'s plane and carried across the sheet as it lies flat: for allowedStrain limits that differ along and across (not-flexible without it, or when it lies across the ground panel), and for a material\'s minFoldRadius.'),
});

/**
 * {@link foldParams} as a plain type, so a signature that takes it names
 * no zod type (plan 132 W3). `foldVerb.types.test.ts` keeps it equal to the
 * schema's input and output.
 * @internal
 */
export interface FoldParams {
    /** The sheet: face ids of the mesh, flat, straight-edged, connected, one piece with no holes. */
    readonly faceIds: readonly string[];
    /** The panel that stays still. Default: the largest. */
    readonly groundFaceId?: string | undefined;
    /**
     * Creases to drive to a fold angle; the rest move as the mechanism
     * makes them. Marked creases choose the branch when the sheet leaves flat.
     */
    readonly angles?: readonly {
        /** A crease of the sheet (either half). */
        readonly edgeId: string;
        /** Its fold angle: positive a mountain, negative a valley, 0 flat. */
        readonly degrees: number;
    }[] | undefined;
    /**
     * Instead of `angles`: fold every marked crease together until they are
     * this far to their marks (0 flat, 1 every mark at its angle).
     */
    readonly progress?: number | undefined;
    /**
     * Instead of `angles`: go to this step of the sheet's stored fold
     * sequence (0 the sheet laid flat), as a whole state. The stored steps
     * are not changed.
     */
    readonly step?: number | undefined;
    /**
     * Instead of `angles`: reshape the folded sheet by moving one vertex;
     * the crease pattern changes so every panel stays flat and every
     * interior vertex still unfolds flat. The stored fold steps are dropped.
     */
    readonly reshape?: {
        /** A vertex of the sheet, not on the ground panel. */
        readonly vertexId: string;
        /** Where to move it, in the mesh's frame. */
        readonly to: Point3;
        /** Keep every interior vertex flat-foldable (Kawasaki's theorem) too. Default `false`. */
        readonly flatFoldable?: boolean | undefined;
    } | undefined;
    /**
     * The sheet's material: contact then tests its plates, not its faces,
     * and a sheet the material cannot be plated in is refused (`plate`).
     */
    readonly material?: PlainSheetMaterial | undefined;
    /**
     * The grain's direction, read in the ground panel's plane and carried
     * across the sheet as it lies flat: for `allowedStrain` limits that
     * differ along and across, and for a material's `minFoldRadius`.
     */
    readonly grain?: Point3 | undefined;
}

/**
 * The how-words of {@link fold}, given in its options (the third
 * argument); the public verb puts them beside the operands.
 * @internal
 */
export interface FoldHow {
    /**
     * With `angles`: whether marked creases choose the branch as the sheet
     * leaves flat (default `true`). `false` lets the mechanism take its own.
     * It names no motion: alone it is refused (`nothing-to-fold`); to fold
     * every marked crease to its mark, give `progress` 1.
     */
    readonly followMarks?: boolean | undefined;
    /**
     * With `angles`: they are a whole state of the sheet, a step of a fold
     * sequence; every crease listed reaches its angle (default `false`: the
     * rest move as the mechanism makes them). Marks are not followed. A
     * state Fold finds no way to with stiff panels is refused
     * (`no-rigid-path`), not left partway.
     */
    readonly whole?: boolean | undefined;
    /**
     * With `whole`: which faces end on top where the state stacks panels,
     * as pairs (`over` ends above `under`), or `'random'`, an order drawn
     * from `seed`. The creases are folded in turn so that each `over` ends
     * above its `under`; a state no such order reaches is refused, never
     * reached the other way up.
     */
    readonly layers?: 'random' | readonly {
        /** A face of the sheet that ends above `under`. */
        readonly over: string;
        /** A face of the sheet that ends below `over`. */
        readonly under: string;
    }[] | undefined;
    /** With `layers: 'random'`: the seed its order is drawn from (default 0); the same seed gives the same layers. */
    readonly seed?: number | undefined;
    /**
     * Panels that would pass through each other: `'stop'` short of them
     * (default; the outcome is then `'contact'`), `'pass'` through, or
     * (with `allowedStrain`) `'slip'` along each other and fold on,
     * frictionless, stopping at `'contact'` only where sliding cannot go
     * on. A fold without `allowedStrain` reads `'slip'` as `'stop'`.
     */
    readonly contact?: 'stop' | 'pass' | 'slip' | undefined;
    /**
     * Let panels of four corners or more bend along their diagonals; each
     * diagonal that bends becomes an edge (default `false`: every panel rigid).
     */
    readonly bend?: boolean | undefined;
    /**
     * How far the sheet may stretch or squeeze as it folds, from its flat
     * shape: one fraction every way (about 0.002 for sheet metal, 0.02 to
     * 0.05 for paper), or a material's stretch limits along its grain and
     * across it (give `grain`). Default 0: panels rigid. Otherwise triangles
     * and four-sided panels may change shape, and four-sided panels may
     * also twist; never past the limits, and only as much as the fold
     * needs. Panels of five sides or more stay rigid.
     */
    readonly allowedStrain?: number | {
        /** The limits along the grain. */
        readonly along: {
            /** The largest stretch, as a fraction. */
            readonly tension: number;
            /** The largest squeeze, as a fraction. */
            readonly compression: number;
        };
        /** The limits across the grain. */
        readonly across: {
            /** The largest stretch, as a fraction. */
            readonly tension: number;
            /** The largest squeeze, as a fraction. */
            readonly compression: number;
        };
    } | undefined;
}

/**
 * What {@link fold} did.
 * @internal
 */
export interface FoldValue {
    /** `reached`, or why the mechanism stopped short (the fold is committed where it stopped). */
    readonly outcome: FoldDriveOutcome;
    /** Every crease's fold angle after the step, degrees, by edge id. */
    readonly angles: Record<string, number>;
    /** The vertices moved. */
    readonly movedVertexIds: readonly string[];
    /** The edges made where a panel bent (`bend`), or where a four-sided panel twisted or changed shape under `allowedStrain` (it is written as two flat triangles). */
    readonly bentEdgeIds: readonly string[];
    /**
     * With outcome `contact`: the faces that met where the fold stopped, by
     * id: the sheet's own, then any of the model's. A Fold refused as
     * `contact` names the faces that would pass through each other on its
     * error, under the same name.
     */
    readonly touchingFaceIds?: readonly string[];
    /**
     * Plan 202 K7 §6 rule 5: does the sheet still fold from the sheet
     * it was? `kept` when every panel side and corner is unchanged (a rigid
     * fold, certified here rather than inferred); `lost` when a reshape
     * changed them ({@link sheetLoss} says so); `unchecked` when panels
     * bent, which splits them into new ones; `strained` when a fold with
     * `allowedStrain` left the sheet stretched or squeezed from the flat
     * sheet (by {@link strain} at most, each edge's in {@link edgeStrains}).
     */
    readonly sheet: 'kept' | 'lost' | 'unchecked' | 'strained';
    /** With `sheet: 'lost'`: the stated loss, "no longer folds from its sheet". */
    readonly sheetLoss?: string;
    /**
     * With `allowedStrain`: the largest strain anywhere in the sheet after
     * the step, a fraction (0 when none): the largest principal stretch or
     * squeeze of any panel against the flat sheet, the measure a flat
     * pattern's strain map reports, and at least any edge's.
     */
    readonly strain?: number;
    /**
     * With `allowedStrain`: how much of its limits the sheet uses after the
     * step, the worst strain over its limit in that direction (1 at the
     * limit; 0 when none), as a flat piece is rated against a material.
     */
    readonly strainUse?: number;
    /** With `allowedStrain`: each strained edge's strain from the flat sheet, signed (stretched positive), by edge id; unstrained edges left out. */
    readonly edgeStrains?: Record<string, number>;
    /**
     * With a material's `minFoldRadius`: each fold tighter than the
     * material allows about its axis (empty when none). The fold is made
     * all the same; a shop could not fold these without cracking.
     */
    readonly tightFolds?: readonly TightFold[];
}

/** The sheet verdict of a step, against the sheet it started from. */
function sheetVerdict(start: FoldSheet, mesh: HalfEdgeMesh): Pick<FoldValue, 'sheet' | 'sheetLoss'> {
    const v = checkSheetIsometry(sheetReferenceOf(start), kernelQuery(mesh)!);
    if (v.status === 'kept') return { sheet: 'kept' };
    if (v.status === 'lost') return { sheet: 'lost', sheetLoss: v.loss };
    return { sheet: 'unchecked' };
}

/**
 * Store each sheet edge's strain on both its halves (`HalfEdge.foldStrain`;
 * cleared where it is back within {@link SHEET_ISOMETRY_REL} of the flat
 * sheet), and say what was stored.
 */
function recordStrains(mesh: HalfEdgeMesh, sheet: FoldSheet, solver: FlexFoldSolver, splitFaceIds: readonly string[]): { strain: number; strainUse: number; edgeStrains: Record<string, number> } {
    const index = new Map(sheet.vertexIds.map((id, i) => [id, i] as const));
    const q = kernelQuery(mesh)!;
    const edgeStrains: Record<string, number> = {};
    let strain = 0;
    const seen = new Set<string>();
    for (const id of [...sheet.panelIds, ...splitFaceIds]) {
        for (const e of q.face(id)?.edgeIds ?? []) {
            const canonical = q.edgeIdOf(e) ?? e;
            if (seen.has(canonical)) continue;
            seen.add(canonical);
            const h = mesh.halfEdges.get(canonical);
            const r = q.edge(canonical);
            if (!h || !r || r.start === null) continue;
            const s = solver.strainOfEdge(index.get(r.start)!, index.get(r.end)!) ?? 0;
            const kept = Math.abs(s) > SHEET_ISOMETRY_REL ? s : undefined;
            if (h.foldStrain !== kept) h.foldStrain = kept;
            if (h.twin && h.twin.foldStrain !== kept) h.twin.foldStrain = kept;
            if (kept === undefined) continue;
            edgeStrains[canonical] = kept;
        }
    }
    // The sheet's strain: its panels' largest principal strain, the flat
    // pattern's strain map's measure, at least any edge's.
    const worst = solver.worstStrain();
    if (worst > SHEET_ISOMETRY_REL) strain = worst;
    return { strain, strainUse: strain > 0 ? solver.strainUse() : 0, edgeStrains };
}

/** The sheet verdict of a flexible step: the flat sheet's, to its strain. */
function flexVerdict(flex: { strain: number }): Pick<FoldValue, 'sheet'> {
    return { sheet: flex.strain > 0 ? 'strained' : 'kept' };
}

const IDENTITY = new Matrix4();

/**
 * Fold a sheet, as one undo step named `Fold`. Refuses with the sheet's
 * reason (`not-flat`, `not-a-disk`, …), `unknown-crease` for a driven edge
 * that is not one of its creases, `nothing-to-fold` when the operands
 * name no motion, `locked` when the mechanism cannot move at all,
 * `contact` when its panels (given a `material`, its plates) would pass
 * through each other at once, and `plate` when the sheet cannot be plated
 * in its `material`.
 * @internal
 */
export function fold(ctx: MeshVerbContext, params: FoldParams & FoldHow, run?: VerbRunOptions): VerbOutcome<FoldValue, typeof FOLD_CODES> {
    return runVerb(ctx, {
        name: params.reshape ? sentences(say('step.reshape-fold')) : sentences(say('step.fold')),
        codes: FOLD_CODES,
        mesh: editedMesh(ctx),
        check: () => {
            const mesh = activeMesh(ctx);
            // Everything the fold or the reshape reads before it solves: the
            // sheet, the ground face, a fold's step, angles and material
            // (so `canRun` refuses what the commit would).
            const q = kernelQuery(mesh)!;
            const { material, reshape: op, ...rest } = params;
            const read = op
                ? checkReshapeOperands(q, { faceIds: params.faceIds, groundFaceId: params.groundFaceId })
                : checkFoldOperands(q, material ? { ...rest, material: sheetMaterialFrom(material, (id) => q.edgeIdOf(id)) } : rest);
            if (!read.ok) throw new VerbOperandError(read.message, read.code);
            return mesh;
        },
        body: (_notify, mesh) => {
            if (params.reshape) {
                if (flexes(params.allowedStrain)) throw new VerbOperandError(say('not-flexible#reshape'));
                return reshape(ctx, mesh, params, params.reshape);
            }
            const q = kernelQuery(mesh)!;
            const { material, ...rest } = params;
            const request = material ? { ...rest, material: sheetMaterialFrom(material, (id) => q.edgeIdOf(id)) } : rest;
            const plan = flexes(params.allowedStrain) ? planFlexFold(q, request) : planFold(q, request);
            if (!plan.ok) throw new VerbOperandError(plan.message, plan.code, undefined, plan.touchingFaceIds);
            const { sheet, solver, outcome, touchingFaceIds, via, ground } = plan;
            const positions = solver.positions();
            const plateMaterial = material ? sheetMaterialFrom(material, (id) => q.edgeIdOf(id)) : undefined;
            const tight = plateMaterial?.minFoldRadius
                ? { tightFolds: tightFolds(sheet, plateMaterial, sheet.creases.map((_, i) => solver.angle(i)), ground, params.grain) }
                : {};
            const angles: Record<string, number> = {};
            const bent: { a: string; b: string; degrees: number }[] = [];
            sheet.creases.forEach((c, i) => {
                const degrees = (solver.angle(i) * 180) / Math.PI;
                if (!c.virtual) angles[c.edgeId] = degrees;
                else if (Math.abs(solver.angle(i)) > FOLD_FLAT_ANGLE) bent.push({ a: sheet.vertexIds[c.start], b: sheet.vertexIds[c.end], degrees });
            });
            // With flex: each four-sided panel that twisted or changed shape,
            // written as two flat triangles along a diagonal.
            const twisted = solver instanceof FlexFoldSolver ? solver.twistedPanels() : [];
            const movedVertexIds: string[] = [];
            const bentEdgeIds: string[] = [];
            const splitFaceIds: string[] = [];
            // The steps stored so far, and where this Fold starts.
            const prior = foldStepsOn(kernelQuery(mesh)!, sheet);
            const before = new Map<string, number>();
            for (const c of sheet.creases) if (!c.virtual) before.set(c.edgeId, (c.angle0 * 180) / Math.PI);
            return stateChangeStep(ctx.commandManager, mesh, sentences(say('step.fold')), () => {
                // Each diagonal a panel bent along becomes an edge, drawn
                // while the panel is still flat, before anything moves.
                for (const { a, b, degrees } of bent) {
                    const h = drawFilledFromArrangement(mesh, () => [mesh.makeFaceEdge(mesh.vertices.get(a)!, mesh.vertices.get(b)!)], false)[0];
                    const id = kernelQuery(mesh)!.edgeIdOf(h.id) ?? h.id;
                    bentEdgeIds.push(id);
                    angles[id] = degrees;
                }
                for (const t of twisted) {
                    const h = drawFilledFromArrangement(mesh, () => [mesh.makeFaceEdge(mesh.vertices.get(sheet.vertexIds[t.a])!, mesh.vertices.get(sheet.vertexIds[t.b])!)], false)[0];
                    const id = kernelQuery(mesh)!.edgeIdOf(h.id) ?? h.id;
                    bentEdgeIds.push(id);
                    angles[id] = (t.angle * 180) / Math.PI;
                    for (const f of [h.face, h.twin?.face]) if (f) splitFaceIds.push(f.id);
                }
                sheet.vertexIds.forEach((id, i) => {
                    const v = mesh.vertices.get(id)!;
                    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
                    if (v.position.x === x && v.position.y === y && v.position.z === z) return;
                    v.position.set(x, y, z);
                    mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
                    movedVertexIds.push(id);
                });
                // A panel's curved sides turn with it.
                sheet.panelCurvedEdges.forEach((edges, p) => {
                    if (edges.length === 0) return;
                    const m = solver.panelMotion(p);
                    const matrix = new Matrix4().set(m[0], m[1], m[2], m[9], m[3], m[4], m[5], m[10], m[6], m[7], m[8], m[11], 0, 0, 0, 1);
                    if (matrix.equals(IDENTITY)) return;
                    const corners = new Set([...sheet.panelVertices[p], ...sheet.panelHoles[p].flat()].map((v) => sheet.vertexIds[v]));
                    carryGeometryWithVertices(mesh, corners, matrix, { edges: new Set(edges) });
                });
                reindexMovedVertices(mesh, new Set(movedVertexIds));
                // Each crease keeps its angle at every step.
                if (params.step === undefined) for (const [edgeId, list] of extendFoldRecord(prior, sheet, before, new Map(Object.entries(angles)), viaDegrees(sheet, via))) {
                    const h = mesh.halfEdges.get(edgeId);
                    if (!h?.twin) continue;
                    h.foldSteps = list;
                    h.twin.foldSteps = [...list];
                }
                const flex = solver instanceof FlexFoldSolver ? recordStrains(mesh, sheet, solver, splitFaceIds) : null;
                const verdict = flex ? flexVerdict(flex) : bentEdgeIds.length ? { sheet: 'unchecked' as const } : sheetVerdict(sheet, mesh);
                const value: FoldValue = { outcome, angles, movedVertexIds, bentEdgeIds, ...(touchingFaceIds ? { touchingFaceIds: [...touchingFaceIds] } : {}), ...verdict, ...(flex ?? {}), ...tight };
                return value;
            });
        },
    }, run);
}

/**
 * The Fold verb's `reshape`, as one undo step named
 * `Reshape Fold`. The sheet's stored fold steps are dropped: they folded a
 * pattern the sheet no longer has.
 */
function reshape(ctx: MeshVerbContext, mesh: HalfEdgeMesh, params: FoldParams & FoldHow, op: NonNullable<FoldParams['reshape']>): { committed: boolean; value: FoldValue } {
    const plan = planReshape(kernelQuery(mesh)!, { faceIds: params.faceIds, groundFaceId: params.groundFaceId, vertexId: op.vertexId, to: op.to, flatFoldable: op.flatFoldable, contact: params.contact === 'slip' ? 'stop' : params.contact });
    if (!plan.ok) throw new VerbOperandError(plan.message, plan.code);
    const { sheet, positions } = plan;
    return stateChangeStep(ctx.commandManager, mesh, sentences(say('step.reshape-fold')), () => {
        const movedVertexIds: string[] = [];
        sheet.vertexIds.forEach((id, i) => {
            const v = mesh.vertices.get(id)!;
            const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
            if (v.position.x === x && v.position.y === y && v.position.z === z) return;
            v.position.set(x, y, z);
            mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
            movedVertexIds.push(id);
        });
        reindexMovedVertices(mesh, new Set(movedVertexIds));
        for (const c of sheet.creases) {
            const h = mesh.halfEdges.get(c.edgeId);
            if (h?.foldSteps) h.foldSteps = undefined;
            if (h?.twin?.foldSteps) h.twin.foldSteps = undefined;
        }
        const after = readFoldSheet(kernelQuery(mesh)!, sheet.panelIds);
        const angles: Record<string, number> = {};
        if (after.ok) for (const c of after.sheet.creases) if (!c.virtual) angles[c.edgeId] = (c.angle0 * 180) / Math.PI;
        const outcome: FoldValue['outcome'] = plan.outcome === 'stopped' ? 'locked' : plan.outcome;
        return { outcome, angles, movedVertexIds, bentEdgeIds: [], ...sheetVerdict(sheet, mesh) };
    });
}

/** The states a fold passed (`FoldPlan.via`, radians by crease) as degrees by edge id, for its record. */
function viaDegrees(sheet: FoldSheet, via: readonly Float64Array[] | undefined): Map<string, number>[] {
    return (via ?? []).map((a) => {
        const m = new Map<string, number>();
        sheet.creases.forEach((c, i) => { if (!c.virtual) m.set(c.edgeId, (a[i] * 180) / Math.PI); });
        return m;
    });
}
