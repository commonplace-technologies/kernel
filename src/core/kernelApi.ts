/**
 * The kernel's 0.1 surface (ADR-132; plan 132 step 5): the names the
 * kernel package exports, each declared here under the name the package
 * gives it and bound to the module that implements it. The host keeps
 * its own names and imports the implementing modules directly; nothing in
 * the app loads this file.
 *
 * Naming (2026-11-13): a shape made from parameters is a member of
 * `draw` (`draw.line`, `draw.arc`, `draw.cuboid`); a verb that acts on
 * existing geometry is the bare verb (`loft`, `revolve`, `fillet`,
 * `sweep`). Everything is `@experimental` in 0.1.
 */
import { meshDifference as meshDifferenceImpl, meshIntersection as meshIntersectionImpl, meshUnion as meshUnionImpl } from './bsp/MeshBoolean';
import type { BooleanOptions as BooleanOptionsImpl, BooleanResult as BooleanResultImpl } from './bsp/MeshBoolean';
import type { Command as CommandImpl, CommandExecutor as CommandExecutorImpl, CommandRefusal as CommandRefusalImpl } from './commands/Command';
import { MeshHistory as MeshHistoryImpl, meshVerbContext as meshVerbContextImpl } from './commands/MeshHistory';
import { setMeshPostconditionGate as setMeshPostconditionGateImpl } from './commands/MeshPostconditionGate';
import { unfoldFaces, type Pattern as PatternImpl, type UnfoldOptions as UnfoldOptionsImpl } from './analysis/Unfolding';
import { paperModel as paperModelImpl, type PaperModel as PaperModelImpl, type PaperOptions as PaperOptionsImpl } from './analysis/PaperCraft';
import { pageSVG, pagesPDF } from './analysis/PaperOutput';
import type { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { kernelQuery } from './half-edge/KernelQuery';
import { kernelTessellation as kernelTessellationImpl } from './half-edge/KernelTessellation';
import type { KernelTessellation as KernelTessellationImpl, TessellationOptions as TessellationOptionsImpl } from './half-edge/KernelTessellation';
import { computeMassProperties as computeMassPropertiesImpl } from './half-edge/MassProperties';
import type { MassPropertiesResult as MassPropertiesResultImpl } from './half-edge/MassProperties';
import {
    computeEulerPoincareCounts as computeEulerPoincareCountsImpl,
    computeSignedVolume as computeSignedVolumeImpl,
    isMeshClosed as isMeshClosedImpl,
    validateMesh,
} from './half-edge/MeshValidator';
import { ToleranceContext as ToleranceContextImpl, toleranceContext as toleranceContextImpl } from './ToleranceContext';
import type { ToleranceConfig as ToleranceConfigImpl } from './ToleranceContext';
import { drawArc, drawCenterRadiusArc, drawCenterRadiusArcParams, drawTwoPointArc, type DrawCenterRadiusArcInput } from './verbs/arcVerb';
import { intersect as intersectImpl, move as moveImpl, subtract as subtractImpl, unite as uniteImpl } from './verbs/combineVerb';
import { bicubicPatch, type BicubicPatchParams } from './verbs/bicubicPatchVerb';
import { drawCircle, drawEllipse } from './verbs/circleVerb';
import { cuboid } from './verbs/cuboidVerb';
import { drawCurve } from './verbs/curveVerb';
import { makeDevelopable, tangentDevelopable, type MakeDevelopableParams, type TangentDevelopableParams } from './verbs/developableVerb';
import { filletCornerVerb, type FilletCornerParams } from './verbs/filletCornerVerb';
import { filletSolidEdgeVerb, type FilletSolidEdgeParams } from './verbs/filletSolidEdgeVerb';
import { checkFlatFold as checkFlatFoldImpl, type FlatFoldCheck as FlatFoldCheckImpl, type FoldVertexProblem } from './folding/FoldChecks';
import {
    foldUpNet as foldUpNetImpl, foldUpNetParams, layOutNet as layOutNetImpl, layOutNetParams,
    type FoldUpNetParams as FoldUpNetParamsImpl, type FoldUpNetValue as FoldUpNetValueImpl,
    type LayOutNetParams as LayOutNetParamsImpl, type LayOutNetValue as LayOutNetValueImpl,
} from './verbs/netVerb';
import { fold as foldImpl, foldParams, markCrease as markCreaseImpl, markCreaseParams, type FoldParams as FoldParamsImpl, type FoldValue as FoldValueImpl, type MarkCreaseParams as MarkCreaseParamsImpl } from './verbs/foldVerb';
import { flipGrain, propagateGrain, rationalizeGrain, type FlipGrainParams, type PropagateGrainParams, type RationalizeGrainParams } from './verbs/grainVerb';
import { imprintIntersections } from './verbs/imprintIntersectionsVerb';
import { drawPolyline } from './verbs/lineVerb';
import { eraseEntities, eraseEntitiesParams, type EraseParams, type EraseValue } from './verbs/eraseEntitiesVerb';
import { loft as loftImpl } from './verbs/loftVerb';
import { offsetParams, offsetVerb, type OffsetOutcome } from './verbs/offsetVerb';
import { toMatrix4, type Mat4Like } from './math/Vec3Like';
import { mergeTriangles } from './verbs/mergeTrianglesVerb';
import { patchFill, type PatchFillParams } from './verbs/patchFillVerb';
import { pathSweep } from './verbs/pathSweepVerb';
import { plotPoints } from './verbs/pointVerb';
import { drawRectangle } from './verbs/rectangleVerb';
import { revolveVerb, type RevolveParams } from './verbs/revolveVerb';
import { skin as skinImpl } from './verbs/skinVerb';
import {
    TRANSFORM_REFUSAL_CODES as TRANSFORM_REFUSAL_CODES_IMPL,
    planTransform as planTransformImpl,
    transformEntities as transformEntitiesImpl,
    type TransformOptions as TransformOptionsImpl,
    type TransformParams as TransformParamsImpl,
    type TransformPlan as TransformPlanImpl,
    type TransformSplit as TransformSplitImpl,
    type TransformValue as TransformValueImpl,
    type TransformWeld as TransformWeldImpl,
} from './verbs/transformEntitiesVerb';
import {
    type MeshVerbContext as MeshVerbContextImpl,
    type VerbError as VerbErrorImpl,
    type VerbResult as VerbResultImpl,
    type VerbRunOptions,
} from './verbs/VerbCore';
import { publicVerb } from './kernelDryRun';
export type { DryRunResult, DryRunValue, VerbOptions } from './kernelDryRun';

// --- Verbs -------------------------------------------------------------------

/**
 * The shapes drawn from parameters. Each takes a host (`meshVerbContext(mesh)`)
 * and a parameter object, commits one undoable step through the host's
 * history, and resolves to a `VerbResult`: the value, or a coded error with
 * the model as it was.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const draw = {
    /** A polyline through points; closed, it makes a face where its loop is flat. */
    line: publicVerb(drawPolyline),
    rectangle: publicVerb(drawRectangle),
    /** Free points. */
    points: publicVerb(plotPoints),
    circle: publicVerb(drawCircle),
    ellipse: publicVerb(drawEllipse),
    /** An arc through three points. */
    arc: publicVerb(drawArc),
    /** An arc from two ends and a bulge. */
    arcTwoPoint: publicVerb(drawTwoPointArc),
    /** An arc from its center, a start and a signed sweep (radians) about `normal` (default +Z). */
    arcCenterRadius: publicVerb((ctx: MeshVerbContextImpl, params: DrawCenterRadiusArcInput, run?: VerbRunOptions) => {
        const parsed = drawCenterRadiusArcParams.safeParse(params);
        return parsed.success ? drawCenterRadiusArc(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
    }),
    /** A Bézier or NURBS curve. */
    curve: publicVerb(drawCurve),
    /** A prism on a base outline: a box, or any extruded outline. */
    cuboid: publicVerb(cuboid),
} as const;

/**
 * Loft a surface through profiles.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const loft = publicVerb(loftImpl);

/**
 * Revolve a profile about an axis.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const revolve = publicVerb((ctx: MeshVerbContextImpl, params: RevolveParams, run?: VerbRunOptions): Promise<VerbResultImpl<undefined, RefusalCode<'revolve'>>> => {
    return revolveVerb(ctx, params, run);
});

/**
 * Skin a ruled surface between two rails.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const skin = publicVerb(skinImpl);

/**
 * Sweep a profile along a path.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const sweep = publicVerb(pathSweep);

/**
 * Imprint the curves where faces cross onto those faces.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const imprint = publicVerb(imprintIntersections);

/**
 * Merge triangle pairs into quads where the pair is flat or ruled.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const merge = publicVerb(mergeTriangles);

/**
 * Erase vertices, edges and faces as one undo step, as a host's
 * Delete does: an edge between two coplanar flat faces merges them, any
 * other boundary edge takes its face with it, a straight joint heals, a
 * face goes and leaves its edges. Ids: docs/kernel/ERASE.md.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const erase = publicVerb((ctx: MeshVerbContextImpl, params: EraseParams, run?: VerbRunOptions): Promise<VerbResultImpl<EraseValue, RefusalCode<'erase'>>> => {
    const parsed = eraseEntitiesParams.safeParse(params);
    return parsed.success ? eraseEntities(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
});
export type { EraseParams, EraseValue } from './verbs/eraseEntitiesVerb';

/**
 * Replace the edited mesh with its union with another solid: one undoable
 * step, or the Boolean's reason as the error code.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const unite = publicVerb(uniteImpl);

/**
 * Replace the edited mesh with itself less another solid.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const subtract = publicVerb(subtractImpl);

/**
 * Replace the edited mesh with what it shares with another solid.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const intersect = publicVerb(intersectImpl);

/**
 * Move the whole edited mesh by a rotation and a translation. A scale, a
 * mirror, a projective bottom row or an entry that is not finite is
 * refused with `not-rigid`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const move = publicVerb((ctx: MeshVerbContextImpl, params: { matrix: Mat4Like }, run?: VerbRunOptions): Promise<VerbResultImpl<undefined, RefusalCode<'move'>>> => {
    return moveImpl(ctx, { matrix: toMatrix4(params.matrix) }, run);
});

/**
 * Move, rotate or scale corners, edges and faces of the edited mesh by an
 * affine map, as one undo step: the neighbors re-solve as the bend
 * option says (twist, keep flat, fold), an edge the map closes up welds,
 * a corner that cannot stay one point splits, and after a translation
 * collinear edges and coplanar faces merge. Makes exactly what
 * {@link planTransform} plans for the same mesh and operands. A
 * reflection is refused (`reflects`); every refusal leaves the mesh
 * untouched. Ids: docs/kernel/TRANSFORM.md.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const transformEntities = publicVerb(transformEntitiesImpl);

/**
 * What {@link transformEntities} would make, with the mesh untouched: where
 * every moved vertex goes, the welds, splits and creases, the ids the
 * commit removes, and a detached preview mesh to draw (welds left open,
 * so the corner under the cursor stays). A pure function of the mesh and
 * the operands: rebuild it from the gesture's start every frame. Returns
 * the commit's refusal as a `VerbError` instead.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const planTransform = planTransformImpl;

/**
 * The refusal codes of {@link transformEntities} and {@link planTransform}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const TRANSFORM_REFUSAL_CODES = TRANSFORM_REFUSAL_CODES_IMPL;

/**
 * The operands of {@link transformEntities} and {@link planTransform}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TransformParams = TransformParamsImpl;

/**
 * How a transform answers a bend, a cylinder, an arc and a curved wall.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TransformOptions = TransformOptionsImpl;

/**
 * What {@link planTransform} answers.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TransformPlan = TransformPlanImpl;

/**
 * An edge a transform closes up, and which of its corners survives.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TransformWeld = TransformWeldImpl;

/**
 * A corner a transform splits in two.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TransformSplit = TransformSplitImpl;

/**
 * What {@link transformEntities} did.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TransformValue = TransformValueImpl;

/**
 * Offset geometry of the edited mesh, by `mode`. `push` moves one face along
 * its normal (`distance`, and `shear` to slant it), carving or extending the
 * solid; `move` moves a face set in place; `wall` gives a face set a wall of
 * one thickness; `inset` frames a flat face's outline; `chain` offsets an open
 * planar chain of lines and arcs; `group` and `ladder` move loose edges or
 * vertices by a `vector`. The result is exact or refused with a coded error.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const offset = publicVerb((ctx: MeshVerbContextImpl, params: OffsetOperands, run?: VerbRunOptions): Promise<VerbResultImpl<OffsetOutcome, RefusalCode<'offset'>>> => {
    const parsed = offsetParams.safeParse(params);
    return parsed.success ? offsetVerb(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
});

/**
 * The operands of {@link offset}: what `mode` it is, the ids it works on and
 * how far. Each mode takes the operands its own sentence names; the verb
 * refuses the rest with `invalid-operands`. Equal to the verb's schema
 * (`kernelApi.types.test.ts`), which stays internal (plan 132 W3).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface OffsetOperands {
    /** What to offset, and how. */
    mode: 'push' | 'move' | 'wall' | 'inset' | 'chain' | 'group' | 'ladder';
    /** `push` and `inset`: exactly one face; `move` and `wall`: the faces (one or more). */
    faceIds?: string[];
    /** `chain`: the chain's edges, in any order; `group`: loose edges; `ladder`: one edge. Either half-edge id. */
    edgeIds?: string[];
    /** `group`: loose vertices; `ladder`: one vertex. */
    vertexIds?: string[];
    /** Model units, for `push`, `move`, `wall`, `inset` and `chain`. */
    distance?: number;
    /** `group` and `ladder`: the offset, in the edited mesh's frame and units. */
    vector?: [number, number, number];
    /** `push` only: a slant; the moved face is also translated by this vector in its own plane. */
    shear?: [number, number, number];
    /** `chain` only: a point on the side to offset to, in the chain's plane. */
    toward?: [number, number, number];
    /** `ladder` on an arc moved in its own plane: the concentric distance. */
    arcDistance?: number;
}

/**
 * Make a developable face. With `rail`, the face one rail and its ruling
 * family make; with `directrix`, the tangent developable of that curve.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const develop = publicVerb((ctx: MeshVerbContextImpl, params: MakeDevelopableParams | TangentDevelopableParams, run?: VerbRunOptions): Promise<VerbResultImpl<{ faceId: string }, RefusalCode<'develop'>>> => {
    return 'directrix' in params ? tangentDevelopable(ctx, params, run) : makeDevelopable(ctx, params, run);
});

/**
 * Change which way faces are ruled. With `faceIds`, flip those faces; with
 * `faceId`, carry that face's direction across its neighbors; with
 * `heldFaceIds`, make the whole mesh agree with the faces held.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const regrain = publicVerb((ctx: MeshVerbContextImpl, params: FlipGrainParams | PropagateGrainParams | RationalizeGrainParams, run?: VerbRunOptions): Promise<VerbResultImpl<unknown, RefusalCode<'regrain'>>> => {
    if ('faceIds' in params) return flipGrain(ctx, params, run);
    return 'faceId' in params ? propagateGrain(ctx, params, run) : rationalizeGrain(ctx, params, run);
});

/**
 * Mark the creases among `edgeIds` mountain or valley, with the fold angle
 * each asks for, or clear them (`kind: 'none'`). A mark is intent, never
 * geometry: {@link fold} reads it to choose the branch as a sheet leaves
 * flat.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const markCrease = publicVerb((ctx: MeshVerbContextImpl, params: MarkCreaseParamsImpl, run?: VerbRunOptions): Promise<VerbResultImpl<{ markedEdgeCount: number }, RefusalCode<'markCrease'>>> => {
    const parsed = markCreaseParams.safeParse(params);
    return parsed.success ? markCreaseImpl(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
});

/**
 * The operands of {@link markCrease}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MarkCreaseParams = MarkCreaseParamsImpl;

/**
 * Fold a flat sheet rigidly about its creases (ADR-123): drive creases to
 * fold angles (`angles`), or every marked crease part of the way to its
 * mark (`progress`). The panels stay rigid, or with `bend` a panel of four
 * corners or more bends along a diagonal, which becomes an edge. Stops
 * short where panels would meet (`contact: 'stop'`) and commits where it
 * stopped; refuses with a code, the mesh untouched.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const fold = publicVerb((ctx: MeshVerbContextImpl, params: FoldParamsImpl, run?: VerbRunOptions): Promise<VerbResultImpl<FoldValueImpl, RefusalCode<'fold'>>> => {
    const parsed = foldParams.safeParse(params);
    return parsed.success ? foldImpl(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
});

/**
 * The operands of {@link fold}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldParams = FoldParamsImpl;

/**
 * What {@link fold} did: why it stopped, every crease's angle after it, the
 * vertices moved, the edges a bend made.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldValue = FoldValueImpl;

/**
 * Unfold faces into one net and draw it flat in the mesh,
 * beside them: a face per face, a crease wherever the net is hinged,
 * each crease marked with the dihedral it had. Flat,
 * straight-edged faces without holes; refuses with a code, the mesh
 * untouched.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const layOutNet = publicVerb((ctx: MeshVerbContextImpl, params: LayOutNetParamsImpl, run?: VerbRunOptions): Promise<VerbResultImpl<LayOutNetValueImpl, RefusalCode<'layOutNet'>>> => {
    const parsed = layOutNetParams.safeParse(params);
    return parsed.success ? layOutNetImpl(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
});

/**
 * The operands of {@link layOutNet}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type LayOutNetParams = LayOutNetParamsImpl;

/**
 * What {@link layOutNet} made: the net's faces, which face each unfolded
 * face became, and its creases with the angles they fold back to.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type LayOutNetValue = LayOutNetValueImpl;

/**
 * Fold a flat net up to its crease marks (or to `angles`) and join every
 * seam whose two edges meet, closing the shell. Refuses
 * with a code, the mesh untouched: the fold's reasons, `seam-gap` (a
 * seam's edges apart, named), `not-closed` (unless `requireClosed` is
 * false).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const foldUpNet = publicVerb((ctx: MeshVerbContextImpl, params: FoldUpNetParamsImpl, run?: VerbRunOptions): Promise<VerbResultImpl<FoldUpNetValueImpl, RefusalCode<'foldUpNet'>>> => {
    const parsed = foldUpNetParams.safeParse(params);
    return parsed.success ? foldUpNetImpl(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
});

/**
 * The operands of {@link foldUpNet}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldUpNetParams = FoldUpNetParamsImpl;

/**
 * What {@link foldUpNet} did: the fold's outcome and angles, the seams
 * joined, whether the shell closed, and any edge left open.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldUpNetValue = FoldUpNetValueImpl;

/**
 * Check the crease pattern of the sheet the faces `faceIds` make, flat or
 * folded: each vertex inside it against Kawasaki (alternate sector angles
 * sum to 180°), Maekawa (mountains and valleys differ by two, where every
 * crease at it is marked) and developability (sectors sum to 360°). Advice
 * only: a sheet that fails still folds rigidly as far as its creases let
 * it. With every crease marked, `layers` says whether the sheet folded
 * flat by its marks has an order of its layers in which none passes
 * through another (the global check, which a pattern can fail while
 * passing every local one). Refuses with the sheet's reason when the faces
 * are not one sheet. Reads the mesh; changes nothing.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkFlatFold(mesh: HalfEdgeMesh, faceIds: readonly string[]): FlatFoldCheckImpl {
    return checkFlatFoldImpl(kernelQuery(mesh)!, faceIds);
}

/**
 * What {@link checkFlatFold} found: the vertices that cannot fold flat,
 * each with the check it fails and by how much (degrees, or a count for
 * Maekawa), or why the faces are not a sheet.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FlatFoldCheck = FlatFoldCheckImpl;

/**
 * One vertex that cannot fold flat, in a {@link FlatFoldCheck}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FlatFoldProblem = FoldVertexProblem;

/**
 * Unfold faces (every face when `faceIds` is omitted) into nets on the
 * page: flat and developable faces exactly, the rest by the approximate
 * routes unless `exactOnly`, adjacent faces hinged along shared edges
 * where they do not overlap, each edge reported as a fold, a touch or a
 * cut with the half-edge it came from. On exact pieces each edge also
 * carries its curve on the page: a line, arc, ellipse or Bézier that is
 * the edge's own, or a cubic Bézier spline fitted within a micron per
 * meter of the part, with its stated error (`curves: false` skips them).
 * Curved edges are also given as chords within 1e-4 of the part's size.
 * With `connect: false` each face is its own island. Reads the mesh;
 * changes nothing.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function unfold(mesh: HalfEdgeMesh, faceIds?: readonly string[], options: UnfoldOptionsImpl & { connect?: boolean } = {}): PatternImpl {
    return unfoldFaces(mesh, faceIds, options);
}

/**
 * What {@link unfold} returns: its islands of pieces, and the faces it
 * left off with the reason.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Pattern = PatternImpl;

/**
 * The options of {@link unfold}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type UnfoldOptions = UnfoldOptionsImpl;

/**
 * A paper model of faces (every face when `faceIds` is omitted), ADR-112:
 * the faces unfolded into parts, each seam numbered on both sides, glue
 * flaps on straight seams, the parts laid out on pages of real paper at a
 * real scale (`scale: 'fit'` by default: the largest standard scale at
 * which every part fits a page), and each page drawn as lines and text in
 * millimeters. Write the pages with {@link paperPageSVG} and
 * {@link paperPDF}. Pass `previous` (a model's `numbering.seamIds` and
 * `partIds`) to keep numbers across a re-derivation. Reads the mesh;
 * changes nothing.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function paperModel(mesh: HalfEdgeMesh, faceIds?: readonly string[], options: PaperOptionsImpl = {}): PaperModelImpl {
    return paperModelImpl(mesh, faceIds, options);
}

/**
 * What {@link paperModel} returns.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type PaperModel = PaperModelImpl;

/**
 * The options of {@link paperModel}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type PaperOptions = PaperOptionsImpl;

/**
 * One page of a {@link paperModel} as SVG, sized in millimeters, one
 * layer per line type (cut, mountain, valley, flat, fold, score, guide)
 * and one for text, as cutting machines read them.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function paperPageSVG(page: PaperModelImpl['pages'][number]): string {
    return pageSVG(page);
}

/**
 * Every page of a {@link paperModel} as one PDF, returned as a string of
 * single-byte characters (write it as Latin-1).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function paperPDF(model: PaperModelImpl, title?: string): string {
    return pagesPDF(model.pages, title);
}

/**
 * Round a corner. With `edgeId`, the edge between two flat faces of a solid;
 * with `firstEdgeId` and `secondEdgeId`, the corner two straight edges make.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const fillet = publicVerb((ctx: MeshVerbContextImpl, params: FilletSolidEdgeParams | FilletCornerParams, run?: VerbRunOptions): Promise<VerbResultImpl<{ faceId?: string; arcIds?: string[] }, RefusalCode<'fillet'>>> => {
    return 'edgeId' in params ? filletSolidEdgeVerb(ctx, params, run) : filletCornerVerb(ctx, params, run);
});

/**
 * Make a patch face. With `edgeIds`, fill the frame those edges make; with
 * `controls`, a bicubic patch from its sixteen control points.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const patch = publicVerb((ctx: MeshVerbContextImpl, params: PatchFillParams | BicubicPatchParams, run?: VerbRunOptions): Promise<VerbResultImpl<unknown, RefusalCode<'patch'>>> => {
    return 'edgeIds' in params ? patchFill(ctx, params, run) : bicubicPatch(ctx, params, run);
});

/**
 * What a verb resolves to: `ok` with its value, or an error with a code.
 * `C` is the codes the verb may refuse with ({@link RefusalCode}); a
 * verb's own signature names them.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type VerbResult<T = undefined, C extends string = string> = VerbResultImpl<T, C>;

/**
 * A verb's refusal: a stable `code` (one of the verb's
 * {@link RefusalCode}s), a sentence a host can show as it stands, and for
 * a refused postcondition the validator rules broken.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type VerbError<C extends string = string> = VerbErrorImpl<C>;

// --- Refusals and canRun (`kernelCanRun.ts`) ----------

import { invalidOperands, type RefusalCode } from './kernelCanRun';
export { canRun, refusalCodes, type CanRunOperands, type CanRunResult, type KernelVerbName, type RefusalCode } from './kernelCanRun';

/**
 * The host a verb runs in: a document and the history its steps go to.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MeshVerbContext = MeshVerbContextImpl;

// --- Edit history ------------------------------------------------------------

/**
 * A history for one mesh: runs each step through the kernel's passes and
 * the postcondition gate, puts a refused or thrown step back, and keeps undo
 * and redo.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const MeshHistory = MeshHistoryImpl;

/**
 * An instance of `MeshHistory`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MeshHistory = MeshHistoryImpl;

/**
 * The verb host over one mesh and a `MeshHistory`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const meshVerbContext = meshVerbContextImpl;

/**
 * Turn the postcondition gate on or off. On, a step that leaves a new
 * validator error is refused and rolled back.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const setMeshPostconditionGate = setMeshPostconditionGateImpl;

/**
 * One undoable step.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Command = CommandImpl;

/**
 * What runs steps: `MeshHistory`, or a host's own.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CommandExecutor = CommandExecutorImpl;

/**
 * Why the executor did not keep a step.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CommandRefusal = CommandRefusalImpl;

// --- Query -------------------------------------------------------------------

/**
 * One thing the validator found.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ValidationProblem {
    /** The entity the problem is on, when the validator names one. */
    entity?: { kind: 'vertex' | 'half-edge' | 'face'; id: string };
    message: string;
}

/**
 * Check a mesh against the kernel's invariants. `expectClosed` also requires
 * every edge with a face on one side to have one on the other (a free line
 * is allowed) and the shells to count as closed surfaces. A closed solid is
 * checked as one without asking, and is expected to face outward; `sign`
 * `'-1'` says it is a void (no `interior` face, wound inward).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function validate(mesh: HalfEdgeMesh, options: { expectClosed?: boolean; sign?: '+1' | '-1' } = {}): { ok: boolean; problems: ValidationProblem[] } {
    const KINDS = { Vertex: 'vertex', HalfEdge: 'half-edge', Face: 'face' } as const;
    // A mesh given out by the kernel's verbs has been through the history's
    // orientation pass, so a closed solid is checked as one facing outward
    // unless the caller says it is a void (a void's
    // mesh is wound outward too in the host, whose sign is the Context's).
    const problems = validateMesh(mesh, options.sign ?? '+1', { expectClosed: options.expectClosed }).map((message): ValidationProblem => {
        const m = /^(Vertex|HalfEdge|Face) ([^\s:]+):/.exec(message);
        return m ? { entity: { kind: KINDS[m[1] as keyof typeof KINDS], id: m[2] }, message } : { message };
    });
    return { ok: problems.length === 0, problems };
}

/**
 * Whether every edge has a face on both sides.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const isMeshClosed = isMeshClosedImpl;

/**
 * V, E, F, H, shells and genus, for the Euler-Poincaré check.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const computeEulerPoincareCounts = computeEulerPoincareCountsImpl;

/**
 * The signed volume a closed mesh encloses.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const computeSignedVolume = computeSignedVolumeImpl;

/**
 * Volume, area, centroid and inertia.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const computeMassProperties = computeMassPropertiesImpl;

/**
 * What `computeMassProperties` returns.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MassPropertiesResult = MassPropertiesResultImpl;

// --- Boolean -----------------------------------------------------------------

/**
 * The three functions run as the `unite`, `subtract` and `intersect` verbs
 * do (ADR-118 D1): the exact engine first, and where it refuses, the BSP
 * engine with each cut curved wall put back on its own surface. An option
 * the caller sets wins: `exactFirst: false` is the BSP engine alone,
 * `exactOnly: true` refuses (`exact-refused`) where the exact engine does.
 * The exact engine loads with the rest of the kernel: before
 * `await loadKernel()` it is skipped and the BSP engine answers.
 */
function withExactFirst(options: BooleanOptionsImpl | undefined): BooleanOptionsImpl {
    return { exactFirst: true, refitCurvedFaces: true, ...options };
}

/**
 * The union of two solids, as a new mesh or a reason it was refused. The
 * exact engine runs first, as in {@link unite}.
 *
 * @deprecated Use {@link unite}, which edits the mesh as one undoable step
 * and reports the engine that answered. To be removed in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function meshUnion(a: HalfEdgeMesh, b: HalfEdgeMesh, options?: BooleanOptionsImpl): BooleanResultImpl {
    return meshUnionImpl(a, b, withExactFirst(options));
}

/**
 * The intersection of two solids, as a new mesh or a reason it was
 * refused. The exact engine runs first, as in {@link intersect}.
 *
 * @deprecated Use {@link intersect}, which edits the mesh as one undoable
 * step and reports the engine that answered. To be removed in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function meshIntersection(a: HalfEdgeMesh, b: HalfEdgeMesh, options?: BooleanOptionsImpl): BooleanResultImpl {
    return meshIntersectionImpl(a, b, withExactFirst(options));
}

/**
 * The first solid less the second, as a new mesh or a reason it was
 * refused. The exact engine runs first, as in {@link subtract}.
 *
 * @deprecated Use {@link subtract}, which edits the mesh as one undoable
 * step and reports the engine that answered. To be removed in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function meshDifference(a: HalfEdgeMesh, b: HalfEdgeMesh, options?: BooleanOptionsImpl): BooleanResultImpl {
    return meshDifferenceImpl(a, b, withExactFirst(options));
}

/**
 * A Boolean's result: the mesh and which engine answered, or the reason.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type BooleanResult = BooleanResultImpl;

/**
 * Options for a Boolean.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type BooleanOptions = BooleanOptionsImpl;

// --- Tessellation ------------------------------------------------------------

/**
 * The tessellation of a mesh: triangles per face and polylines per edge.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const kernelTessellation = kernelTessellationImpl;

/**
 * What `kernelTessellation` returns.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type KernelTessellation = KernelTessellationImpl;

/**
 * Options for tessellating.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TessellationOptions = TessellationOptionsImpl;

// --- Tolerance ---------------------------------------------------------------

/**
 * The tolerances operations run under, scaled to the model.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const ToleranceContext = ToleranceContextImpl;

/**
 * An instance of `ToleranceContext`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ToleranceContext = ToleranceContextImpl;

/**
 * The context the kernel reads.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const toleranceContext = toleranceContextImpl;

/**
 * The tolerances a context holds.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ToleranceConfig = ToleranceConfigImpl;
