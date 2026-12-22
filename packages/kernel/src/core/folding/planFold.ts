/**
 * ADR-123 D4 — one fold, planned: read the sheet, choose the ground, solve.
 * The Fold verb commits what this plans and the Fold tool previews it, so
 * both run this one function on the same operands and the step lands where
 * the preview showed (the solver is deterministic from the same start).
 *
 * @module
 */
import { say, sentences } from '../messages/say';
import { sentencesAtLoad } from '../messages/sayAtLoad';
import type { KernelQuery } from '../half-edge/KernelQuery';
import { readFoldSheet, type FoldSheet, type FoldSheetRefusal } from './FoldSheet';
import { RigidFoldSolver, preferenceFromMarks, type FoldDriveOutcome } from './RigidFoldSolver';
import { PanelContact, type ContactLayers } from './PanelContact';
import { LAYER_CHECK_MAX_PANELS } from './LayerOrder';
import { layerOrderFromSteps } from './LayerHistory';
import { flatFoldAngles } from './FoldedLayers';
import { plateBodies, type PlateBodies } from './PlateContact';
import { plateExtent } from './SheetPlate';
import type { SheetMaterial } from './SheetPlate';
import { readModelObstacles } from './ModelObstacles';
import { bendSheet } from './BendPanels';
import { driveToState, foldStepsOn } from './FoldSequence';
import { creaseOrderOf, type FoldLayerPair } from './StackOrder';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { LINEAR_REL } from '../math/ScaleRelativeTolerance';
import { FOLD_LOCKED_DRIFT, FOLD_STEP_ANGLE } from '../math/tolerances/folding';
import { reshapeFolded, type FreeformRefusal } from './FreeformSolver';
import { FlexFoldSolver } from './FlexFoldSolver';
import { readFlexLimits, type FlexStrainLimits } from './FlexFoldParts';
import { hypot3 } from '../math/hypot';

/**
 * What to fold: the sheet's faces, the panel that stays still, and either
 * crease angles to drive or a progress towards the marks.
 * @internal
 */
export interface FoldPlanRequest {
    readonly faceIds: readonly string[];
    /** Default: the largest panel. */
    readonly groundFaceId?: string;
    /** Creases (either half's edge id) to drive, to a fold angle in degrees: positive a mountain. */
    readonly angles?: readonly { readonly edgeId: string; readonly degrees: number }[];
    /** Instead of angles: how far every marked crease folds towards its mark, 0 to 1. */
    readonly progress?: number;
    /** With angles: whether marks choose the branch leaving flat (default true). */
    readonly followMarks?: boolean;
    /**
     * The angles are a whole state of the sheet (a step
     * of a fold sequence), every crease listed to reach its angle; they
     * are driven one at a time (`FoldSequence.driveToState`), and marks
     * are not followed. A state Fold finds no rigid path to is refused
     * (`no-rigid-path`), not left partway. Default false: the angles
     * listed are driven together and the rest move as the mechanism
     * makes them.
     */
    readonly whole?: boolean;
    /**
     * With a whole state: which faces end on top where it stacks panels,
     * as pairs (`over` ends above `under`), or `'random'`, an order drawn
     * from `seed`. The creases are then folded in turn, the one carrying
     * each `under` before the one carrying its `over` (`StackOrder`);
     * a state no such order reaches is refused, never reached the other
     * way up.
     */
    readonly layers?: 'random' | readonly FoldLayerPair[];
    /** With `layers: 'random'`: the seed its order is drawn from (default 0). */
    readonly seed?: number;
    /**
     * Instead of angles, go to step `step` of the sheet's
     * stored fold sequence (`HalfEdge.foldSteps`; 0 is the sheet laid
     * flat), as a whole state.
     */
    readonly step?: number;
    /**
     * Panels that would pass through each other, or through the rest of
     * the model: `stop` short of them (the default), or `pass` through
     * (ADR-123 Q4). Panels, or a panel and a face, already through each
     * other are not stopped by each other. `slip`: with `allowedStrain`,
     * panels that meet slide over each other, frictionless, and the fold
     * goes on (`SlipContact`); it stops at contact only where
     * sliding cannot go on. A rigid fold reads `slip` as `stop`.
     */
    readonly contact?: 'stop' | 'pass' | 'slip';
    /**
     * ADR-123 phase 3: let panels of four corners or more bend along
     * their diagonals (`BendPanels.bendSheet`). Default false: every panel rigid.
     */
    readonly bend?: boolean;
    /**
     * ADR-135 T5: the sheet's material. Contact then tests its plates
     * (`PlateContact.plateBodies`), not its zero-thickness faces; a
     * material the sheet cannot be plated in is refused (`plate`).
     */
    readonly material?: SheetMaterial;
    /**
     * How far the sheet may stretch or squeeze as it folds, as a
     * fraction (the material's `allowedStrain`; 0.002 is 0.2 %), read by
     * {@link planFlexFold}; {@link planFold} folds rigid.
     */
    readonly allowedStrain?: number | FlexStrainLimits;
    /** With limits that differ along and across: the grain's direction, model space (`FlexFoldOptions.grain`). */
    readonly grain?: readonly number[];
}

/**
 * Whether `allowedStrain` asks for flex: a number above 0, or limits with
 * one above 0.
 * @internal
 */
export function flexes(allowedStrain: number | FlexStrainLimits | undefined): boolean {
    if (allowedStrain === undefined) return false;
    if (typeof allowedStrain === 'number') return allowedStrain > 0;
    const { along, across } = allowedStrain;
    return along.tension > 0 || along.compression > 0 || across.tension > 0 || across.compression > 0;
}

/**
 * Why a fold cannot be planned: the sheet's reason, or one of the operands'.
 * @internal
 */
export type FoldPlanRefusal = FoldSheetRefusal | 'not-in-operand' | 'unknown-crease' | 'nothing-to-fold' | 'locked' | 'contact' | 'no-rigid-path' | 'steps-lost' | 'no-such-step' | 'plate' | 'not-flexible';

/**
 * A ground face that is not one of the folded faces: `not-in-operand`
 * when the model has the face (it lies outside the sheet being folded),
 * `unknown-face` when it has none by that id.
 * @internal
 */
export function groundRefusal<R>(q: KernelQuery, groundFaceId: string, no: (code: 'unknown-face' | 'not-in-operand', message: string) => R): R {
    return q.kindOf(groundFaceId) === 'face'
        ? no('not-in-operand', sentences(say('fold/not-in-operand#ground')))
        : no('unknown-face', sentences(say('fold/unknown-face#ground')));
}

/**
 * A planned fold, or why there is none.
 * @internal
 */
export type FoldPlan<Solver = RigidFoldSolver> =
    | {
        readonly ok: true;
        readonly sheet: FoldSheet;
        readonly solver: Solver;
        readonly ground: number;
        readonly outcome: FoldDriveOutcome;
        /** With outcome `contact`: the faces that met where the fold stopped ({@link PanelContact.touchingFaceIds}). */
        readonly touchingFaceIds?: readonly string[];
        /** With `layers`: the states the fold passed, each crease's angle (radians), to store as steps (`FoldDriveResult.via`). */
        readonly via?: readonly Float64Array[];
    }
    | {
        readonly ok: false;
        readonly code: FoldPlanRefusal;
        readonly message: string;
        /** With `contact`: the faces that would pass through each other. */
        readonly touchingFaceIds?: readonly string[];
    };

/**
 * The sentence each refusal is given in.
 * @internal
 */
export const FOLD_REFUSALS: Readonly<Record<FoldPlanRefusal, string>> = {
    empty: sentencesAtLoad(say('fold/empty')),
    'unknown-face': sentencesAtLoad(say('fold/unknown-face')),
    'not-in-operand': sentencesAtLoad(say('fold/not-in-operand#ground')),
    'not-flat': sentencesAtLoad(say('fold/not-flat')),
    'not-connected': sentencesAtLoad(say('fold/not-connected')),
    'not-a-disk': sentencesAtLoad(say('fold/not-a-disk')),
    'branching-edge': sentencesAtLoad(say('fold/branching-edge')),
    'curved-edge': sentencesAtLoad(say('fold/curved-edge')),
    'corrupt-ring': sentencesAtLoad(say('fold/corrupt-ring')),
    'unknown-crease': sentencesAtLoad(say('fold/unknown-crease')),
    'nothing-to-fold': sentencesAtLoad(say('fold/nothing-to-fold')),
    locked: sentencesAtLoad(say('fold/locked')),
    contact: sentencesAtLoad(say('fold/contact')),
    'no-rigid-path': sentencesAtLoad(say('fold/no-rigid-path')),
    'steps-lost': sentencesAtLoad(say('fold/steps-lost')),
    'no-such-step': sentencesAtLoad(say('fold/no-such-step')),
    plate: sentencesAtLoad(say('fold/plate')),
    'not-flexible': sentencesAtLoad(say('fold/not-flexible')),
};

/** `nothing-to-fold` given `followMarks: true` and no angles or progress. */
const FOLLOW_MARKS_ALONE = 'Fold needs crease angles or a progress to fold to: followMarks only chooses which way the marked creases go when angles drive the sheet. To fold every marked crease to its mark, give progress: 1.';

const refuse = (code: FoldPlanRefusal, message = FOLD_REFUSALS[code]): FoldPlan => ({ ok: false, code, message });

/** `contact`, or `locked`, as a drive stopped short with no fold to show; the contact refusal names the faces that met. */
const refuseStopped = (outcome: FoldDriveOutcome, contact: PanelContact | null, slipped: readonly string[] = []): FoldPlan =>
    outcome === 'contact' ? withTouching(refuse('contact'), contact, slipped) : refuse('locked');

/**
 * `plan` with the faces that met at `contact`'s last refused step, when
 * there are any; else those of the pairs a slipping fold held where it
 * stopped (`slipped`).
 */
function withTouching<P extends FoldPlan<unknown>>(plan: P, contact: PanelContact | null, slipped: readonly string[] = []): P {
    const met = contact?.touchingFaceIds() ?? [];
    const touchingFaceIds = met.length ? met : [...slipped];
    return touchingFaceIds.length ? { ...plan, touchingFaceIds } : plan;
}

/**
 * `sheet` with each shut crease's fold angle on the side its stored
 * steps say it folded to: the panels read ±180° alike.
 */
function signShutCreases(q: KernelQuery, sheet: FoldSheet): FoldSheet {
    const last = foldStepsOn(q, sheet)?.at(-1)?.angles;
    if (!last) return sheet;
    let changed = false;
    const creases = sheet.creases.map((c, i) => {
        if (Math.PI - Math.abs(c.angle0) > FOLD_STEP_ANGLE || Math.PI - Math.abs(last[i]) > FOLD_STEP_ANGLE) return c;
        if (Math.sign(last[i]) === Math.sign(c.angle0)) return c;
        changed = true;
        return { ...c, angle0: Math.sign(last[i]) * Math.abs(c.angle0) };
    });
    return changed ? { ...sheet, creases } : sheet;
}

/**
 * The operands of a fold, read and checked against the model before
 * anything is solved: the sheet, the step, the ground face, the crease
 * angles' edges and the material. What {@link planFold} solves from, and
 * what `canRun(ctx, 'fold', …)` answers (review: it
 * read only the sheet, so a commit refused operands it had passed).
 */
function foldOperands(q: KernelQuery, given: FoldPlanRequest):
    | { ok: true; sheet: FoldSheet; request: FoldPlanRequest; ground: number; plates: PlateBodies | undefined }
    | { ok: false; code: FoldPlanRefusal; message: string } {
    const read = readFoldSheet(q, given.faceIds);
    if (!read.ok) return refuse(read.reason) as { ok: false; code: FoldPlanRefusal; message: string };
    const no = (code: FoldPlanRefusal, message?: string) => refuse(code, message) as { ok: false; code: FoldPlanRefusal; message: string };
    let request = given;
    if (given.step !== undefined) {
        const steps = foldStepsOn(q, read.sheet);
        if (!steps) return no('steps-lost');
        if (!Number.isInteger(given.step) || given.step < 0 || given.step > steps.length) return no('no-such-step');
        const at = given.step === 0 ? null : steps[given.step - 1].angles;
        const angles = read.sheet.creases.map((c, i) => ({ edgeId: c.edgeId, degrees: at ? (at[i] * 180) / Math.PI : 0 }));
        request = { ...given, angles, whole: true, bend: false, progress: undefined };
    }
    // A crease folded shut reads +180° or −180° alike from the panels;
    // its stored steps say which side it folded to. Seed the drive from
    // that side, or opening a crease shut as −180° reads as a turn the
    // long way round from +180° and the drive locks.
    const signed = signShutCreases(q, read.sheet);
    const sheet = request.bend ? bendSheet(signed) : signed;
    if (!request.angles && request.progress === undefined) {
        // `followMarks` chooses the branch for `angles`; it names no motion
        // of its own. Folding every marked crease to its mark is `progress: 1`.
        return no('nothing-to-fold', request.followMarks === true ? FOLLOW_MARKS_ALONE : undefined);
    }
    let ground: number;
    if (request.groundFaceId !== undefined) {
        ground = sheet.panelIds.indexOf(request.groundFaceId);
        if (ground < 0) return groundRefusal(q, request.groundFaceId, no);
    } else {
        ground = largestPanel(q, sheet);
    }
    for (const { edgeId } of request.angles ?? []) {
        const canonical = q.edgeIdOf(edgeId);
        if (canonical === null || sheet.creaseByEdge.get(canonical) === undefined) return no('unknown-crease', notACrease(edgeId));
    }
    if (request.layers !== undefined) {
        if (!request.whole) return no('nothing-to-fold', sentences(say('fold/nothing-to-fold#layers')));
        if (request.layers !== 'random' && request.layers.some(({ over, under }) => !sheet.panelIds.includes(over) || !sheet.panelIds.includes(under))) return no('not-in-operand', sentences(say('fold/not-in-operand#layers')));
    }
    if (flexes(request.allowedStrain) && (request.bend || sheet.panelCurvedEdges.some((e) => e.length > 0))) return no('not-flexible');
    let plates: PlateBodies | undefined;
    if (request.contact !== 'pass' && request.material) {
        const bodies = plateBodies(sheet, request.material);
        if (!('count' in bodies)) return no('plate', bodies.message);
        plates = bodies;
    }
    return { ok: true, sheet, request, ground, plates };
}

/** The sentence for an `angles` edge that is not a crease of the sheet. */
function notACrease(edgeId: string): string {
    return `Edge ${edgeId} is not a crease of this sheet.`;
}

/**
 * The checks {@link planFold} makes before it solves (`foldOperands`):
 * `ok`, or the refusal the fold would return for these operands.
 * @internal
 */
export function checkFoldOperands(q: KernelQuery, request: FoldPlanRequest): { ok: true } | { ok: false; code: FoldPlanRefusal; message: string } {
    const read = foldOperands(q, request);
    return read.ok ? { ok: true } : read;
}

/**
 * The checks {@link planReshape} makes before it solves: the sheet and
 * the ground face.
 * @internal
 */
export function checkReshapeOperands(q: KernelQuery, request: Pick<ReshapePlanRequest, 'faceIds' | 'groundFaceId'> & { readonly angles?: readonly { readonly edgeId: string }[] }): { ok: true } | { ok: false; code: FoldSheetRefusal | 'not-in-operand' | 'unknown-crease'; message: string } {
    const read = readFoldSheet(q, request.faceIds);
    if (!read.ok) return { ok: false, code: read.reason, message: FOLD_REFUSALS[read.reason] };
    if (request.groundFaceId !== undefined && !read.sheet.panelIds.includes(request.groundFaceId)) {
        return groundRefusal(q, request.groundFaceId, (code, message) => ({ ok: false as const, code, message }));
    }
    for (const { edgeId } of request.angles ?? []) {
        const canonical = q.edgeIdOf(edgeId);
        if (canonical === null || read.sheet.creaseByEdge.get(canonical) === undefined) {
            return { ok: false, code: 'unknown-crease', message: notACrease(edgeId) };
        }
    }
    return { ok: true };
}

/**
 * The index of the largest panel of `sheet`, by area.
 * @internal
 */
export function largestPanel(q: KernelQuery, sheet: FoldSheet): number {
    let ground = 0;
    let best = -1;
    sheet.panelIds.forEach((id, i) => {
        const area = q.face(id)?.area ?? 0;
        if (area > best) { best = area; ground = i; }
    });
    return ground;
}

/**
 * The layer order of `sheet` when it is folded flat (every crease flat or
 * shut, the shut ones signed by its stored steps or marks), for the
 * contact check to know which of two panels lying on one another is on
 * top (`PanelContact.begin`); undefined when it is not flat, has no
 * order, or has more panels than `LAYER_CHECK_MAX_PANELS`. The
 * order is read from the sheet posed exactly flat: folded, its layers
 * lie on one another only to the solver's closure.
 */
function flatLayers(q: KernelQuery, sheet: FoldSheet, ground: number): ContactLayers | undefined {
    if (sheet.panelIds.length > LAYER_CHECK_MAX_PANELS) return undefined;
    let shut = false;
    for (const c of sheet.creases) {
        const a = Math.abs(c.angle0);
        if (Math.PI - a <= FOLD_STEP_ANGLE) shut = true;
        else if (a > FOLD_STEP_ANGLE) return undefined;
    }
    if (!shut) return undefined;
    const angles = flatFoldAngles(q, sheet);
    return angles ? layersAt(q, sheet, ground, angles) : undefined;
}

/**
 * The layer order of `sheet` posed at `angles` (one per crease, each flat
 * or shut, the shut ones signed), as {@link flatLayers} reads it;
 * undefined when the angles are not such a state, it has no order, or it
 * has more panels than `LAYER_CHECK_MAX_PANELS`.
 */
function layersAt(q: KernelQuery, sheet: FoldSheet, ground: number, angles: Float64Array): ContactLayers | undefined {
    if (sheet.panelIds.length > LAYER_CHECK_MAX_PANELS) return undefined;
    let shut = false;
    for (const a of angles) {
        if (Math.PI - Math.abs(a) <= FOLD_STEP_ANGLE) shut = true;
        else if (Math.abs(a) > FOLD_STEP_ANGLE) return undefined;
    }
    if (!shut) return undefined;
    const solver = new RigidFoldSolver(sheet, { ground });
    if (solver.pose(angles) > FOLD_STEP_ANGLE) return undefined;
    const positions = solver.positions();
    // "On top": along the ground panel's front, as it stands.
    const loop = sheet.panelVertices[ground];
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < loop.length; k++) {
        const a = loop[k] * 3, b = loop[(k + 1) % loop.length] * 3;
        x += (positions[a + 1] - positions[b + 1]) * (positions[a + 2] + positions[b + 2]);
        y += (positions[a + 2] - positions[b + 2]) * (positions[a] + positions[b]);
        z += (positions[a] - positions[b]) * (positions[a + 1] + positions[b + 1]);
    }
    const l = hypot3(x, y, z);
    if (!(l > 0)) return undefined;
    const up: [number, number, number] = [x / l, y / l, z / l];
    // The creases alone may allow more than one order; the stored steps
    // say which the sheet was folded to.
    const order = layerOrderFromSteps(sheet, positions, angles, ground, foldStepsOn(q, sheet), { up });
    return order.verdict === 'order' ? { up, above: order.above } : undefined;
}

/**
 * Whether the sheet can fold rigidly between its state as read and the
 * whole state `target` (one angle per crease): found by unfolding from
 * `target` back to the angles it was read at
 * ({@link driveToState}), with the same contact check. A path is a path
 * either way: a sheet that folds out of a state folds into it by the same
 * motion run backwards. Folding forwards leaves flat at a fork (each
 * crease may go either way) and can take the wrong branch, or meet itself
 * on the way, where unfolding has one way to go.
 */
function unfoldsFrom(q: KernelQuery, sheet: FoldSheet, ground: number, target: Float64Array, contactOf: (() => PanelContact) | null): boolean {
    let contact: PanelContact | null = null;
    const posed = new RigidFoldSolver(sheet, { ground });
    if (posed.pose(target) > FOLD_STEP_ANGLE) return false;
    if (contactOf) {
        contact = contactOf();
        if (contact.trivial) contact = null;
        else contact.begin(posed.positions(), undefined, layersAt(q, sheet, ground, target));
    }
    const c = contact;
    const solver = new RigidFoldSolver(sheet, c ? { ground, blocked: (s) => c.step(s.positions(), s), blockedMark: () => c.mark() } : { ground });
    solver.pose(target);
    const back = new Map<number, number>();
    sheet.creases.forEach((crease, i) => back.set(i, crease.angle0));
    return driveToState(solver, back).outcome === 'reached';
}

/**
 * Plan `request` against the model `q` reads, or say why not. A plan
 * whose solver did not move is refused (`nothing-to-fold` when it is
 * already there, `locked` when it could not move), and so is a whole
 * state neither search reaches (`no-rigid-path`).
 * @internal
 */
export function planFold(q: KernelQuery, given: FoldPlanRequest): FoldPlan {
    const read = foldOperands(q, given);
    if (!read.ok) return read;
    const { sheet, request, ground, plates } = read;
    let blocked: ((s: RigidFoldSolver) => boolean) | undefined;
    let blockedMark: (() => () => void) | undefined;
    let contact: PanelContact | null = null;
    if (request.contact !== 'pass') {
        // Against the sheet itself and the model it can
        // reach, step by step; a pair already through each other is left out.
        const c = new PanelContact(sheet, readModelObstacles(q, sheet, ground, request.faceIds), plates);
        if (!c.trivial) {
            c.begin(sheet.positions, undefined, flatLayers(q, sheet, ground));
            blocked = (s) => c.step(s.positions(), s);
            blockedMark = () => c.mark();
            contact = c;
        }
    }
    const solver = new RigidFoldSolver(sheet, { ground, blocked, blockedMark });
    // A fold stopped at contact may leave panels crossing as deep as the
    // contact check's resolution (`FOLD_CONTACT_REST`), which the
    // rest of the kernel reads as crossing: back it off until they clear
    // by the linear tolerance.
    const backOff = (): void => {
        const clearance = new PanelContact(sheet, readModelObstacles(q, sheet, ground, request.faceIds), plates, LINEAR_REL, LINEAR_REL);
        clearance.begin(sheet.positions, undefined, flatLayers(q, sheet, ground));
        solver.backOff(() => clearance.clearAt(solver.positions(), solver));
    };
    let outcome: FoldDriveOutcome;
    let via: readonly Float64Array[] | undefined;
    if (request.angles) {
        const targets = new Map<number, number>();
        // Every edge named is a crease of the sheet (`foldOperands`).
        for (const { edgeId, degrees } of request.angles) targets.set(sheet.creaseByEdge.get(q.edgeIdOf(edgeId)!)!, (degrees * Math.PI) / 180);
        if (request.whole) {
            const target = new Float64Array(sheet.creases.length);
            for (const [c, t] of targets) target[c] = t;
            // A state with paper through paper is reached by no path: say
            // so before searching for one (the unfolding below starts at the
            // state, so it would leave that pair out and pass).
            if (contact && targets.size === sheet.creases.length) {
                const posed = new RigidFoldSolver(sheet, { ground });
                if (posed.pose(target) <= FOLD_STEP_ANGLE && contact.throughAt(posed.positions())) return withTouching(refuse('contact'), contact);
            }
            const order = request.layers === undefined ? undefined : creaseOrderOf(sheet, request.layers, request.seed);
            const driven = driveToState(solver, targets, undefined, order);
            outcome = driven.outcome;
            via = driven.via;
            // Unfolding from the state keeps no order: not with layers asked for.
            if (outcome !== 'reached' && !order && targets.size === sheet.creases.length) {
                const contactOf = request.contact === 'pass' ? null : () => new PanelContact(sheet, readModelObstacles(q, sheet, ground, request.faceIds), plates);
                if (unfoldsFrom(q, sheet, ground, target, contactOf)) {
                    solver.pose(target);
                    outcome = 'reached';
                }
            }
            // A whole state is reached or refused, never left partway: the
            // states found by neither search need panels to bend or layers
            // to slide on the way, which rigid Fold does not model.
            if (outcome !== 'reached') return refuse('no-rigid-path');
        } else {
            const prefer = request.followMarks === false ? null : preferenceFromMarks(sheet);
            outcome = solver.drive(targets, prefer?.some((x) => x !== 0) ? prefer : undefined).outcome;
        }
    } else {
        outcome = solver.foldMarks(request.progress!).outcome;
    }
    if (outcome === 'contact' && contact) backOff();
    if (solver.delta.every((d) => Math.abs(d) < UNIT_ZERO)) {
        return outcome === 'reached'
            ? refuse('nothing-to-fold', sentences(say('fold/nothing-to-fold#already')))
            : refuseStopped(outcome, contact);
    }
    // Stopped short having only crept (a closed vertex at flat): no fold.
    if (outcome !== 'reached' && solver.delta.every((d) => Math.abs(d) < FOLD_LOCKED_DRIFT)) {
        return refuseStopped(outcome, contact);
    }
    const plan: FoldPlan = { ok: true, sheet, solver, ground, outcome, ...(via?.length ? { via } : {}) };
    return outcome === 'contact' ? withTouching(plan, contact) : plan;
}

/**
 * {@link planFold} with flex: the sheet's edges may strain up to
 * `given.allowedStrain` (above 0), each measured from the flat sheet
 * (`HalfEdge.foldStrain`), solved by {@link FlexFoldSolver}. A whole
 * state's angles are driven together. ({@link planFold} reads no
 * `allowedStrain`: it folds rigid.)
 * @internal
 */
export function planFlexFold(q: KernelQuery, given: FoldPlanRequest): FoldPlan<FlexFoldSolver> {
    const read = foldOperands(q, given);
    if (!read.ok) return read;
    const { sheet, request, ground, plates } = read;
    if (!flexes(request.allowedStrain)) return refuse('not-flexible', sentences(say('fold/not-flexible#no-strain'))) as FoldPlan<FlexFoldSolver>;
    const limits = readFlexLimits(request.allowedStrain!);
    if (typeof limits === 'string') return refuse('not-flexible', limits) as FoldPlan<FlexFoldSolver>;
    const round = limits.ta === limits.tc && limits.ca === limits.cc;
    if (!round && !request.grain) return refuse('not-flexible', sentences(say('fold/not-flexible#no-grain'))) as FoldPlan<FlexFoldSolver>;
    let blocked: ((x: Float64Array) => boolean) | undefined;
    let blockedMark: (() => () => void) | undefined;
    let contact: PanelContact | null = null;
    if (request.contact !== 'pass') {
        const c = new PanelContact(sheet, readModelObstacles(q, sheet, ground, request.faceIds), plates);
        if (!c.trivial) {
            c.begin(sheet.positions, undefined, flatLayers(q, sheet, ground));
            c.exactSweep = request.contact === 'slip';
            blocked = (x) => c.step(x);
            blockedMark = () => c.mark();
            contact = c;
        }
    }
    const strains = sheetEdgeStrains(q, sheet);
    const nv = sheet.vertexIds.length;
    let solver: FlexFoldSolver;
    try {
        solver = new FlexFoldSolver(sheet, {
            ground,
            allowedStrain: request.allowedStrain!,
            ...(round ? {} : { grain: request.grain }),
            strainOf: (a, b) => strains.get(a < b ? a * nv + b : b * nv + a) ?? 0,
            blocked,
            blockedMark,
            // A thick sheet slips with its plates kept apart.
            slip: request.contact === 'slip' && (request.material ? { plate: plateExtent(request.material.side, request.material.thickness), reach: plates!.reach } : true),
        });
    } catch (e) {
        // The grain lies across the ground panel.
        return refuse('not-flexible', e instanceof RangeError ? e.message.replace('FlexFoldSolver: ', '') : String(e)) as FoldPlan<FlexFoldSolver>;
    }
    let outcome: FoldDriveOutcome;
    let via: readonly Float64Array[] | undefined;
    if (request.angles) {
        const targets = new Map<number, number>();
        for (const { edgeId, degrees } of request.angles) targets.set(sheet.creaseByEdge.get(q.edgeIdOf(edgeId)!)!, (degrees * Math.PI) / 180);
        const prefer = request.whole || request.followMarks === false ? null : preferenceFromMarks(sheet);
        const drive = () => solver.drive(targets, prefer?.some((x) => x !== 0) ? prefer : undefined);
        // A whole state that driving every crease at once does not reach is folded in turn, as a rigid one is ({@link driveToState}).
        const order = request.layers === undefined ? undefined : creaseOrderOf(sheet, request.layers, request.seed);
        const driven = request.whole ? driveToState(solver, targets, drive, order) : drive();
        outcome = driven.outcome;
        via = driven.via;
    } else {
        outcome = solver.foldMarks(request.progress!).outcome;
    }
    const slipMet = () => solver.slipMet.map((p) => sheet.panelIds[p]);
    // As planFold: a stop at contact clears by the linear tolerance.
    if (outcome === 'contact' && contact) {
        const clearance = new PanelContact(sheet, readModelObstacles(q, sheet, ground, request.faceIds), plates, LINEAR_REL, LINEAR_REL);
        clearance.begin(sheet.positions, undefined, flatLayers(q, sheet, ground));
        solver.backOff(() => clearance.clearAt(solver.positions()));
    }
    if (solver.delta.every((d) => Math.abs(d) < UNIT_ZERO)) {
        return (outcome === 'reached'
            ? refuse('nothing-to-fold', sentences(say('fold/nothing-to-fold#already')))
            : refuseStopped(outcome, contact, slipMet())) as FoldPlan<FlexFoldSolver>;
    }
    if (outcome !== 'reached' && solver.delta.every((d) => Math.abs(d) < FOLD_LOCKED_DRIFT)) {
        return refuseStopped(outcome, contact, slipMet()) as FoldPlan<FlexFoldSolver>;
    }
    const plan: FoldPlan<FlexFoldSolver> = { ok: true, sheet, solver, ground, outcome, ...(via?.length ? { via } : {}) };
    return outcome === 'contact' ? withTouching(plan, contact, slipMet()) : plan;
}

/**
 * The strain each edge of `sheet` carries from earlier flexible folds
 * (`EdgeRecord.foldStrain`), keyed by its ends' vertex indices
 * (`lower * vertices + higher`); edges with none are left out.
 * @internal
 */
export function sheetEdgeStrains(q: KernelQuery, sheet: FoldSheet): Map<number, number> {
    const index = new Map(sheet.vertexIds.map((id, i) => [id, i] as const));
    const nv = sheet.vertexIds.length;
    const out = new Map<number, number>();
    for (const id of sheet.panelIds) {
        for (const e of q.face(id)?.edgeIds ?? []) {
            const r = q.edge(e);
            if (!r?.foldStrain || r.start === null) continue;
            const a = index.get(r.start), b = index.get(r.end);
            if (a === undefined || b === undefined) continue;
            out.set(a < b ? a * nv + b : b * nv + a, r.foldStrain);
        }
    }
    return out;
}

/**
 * A reshape of a folded sheet: drag one of its
 * vertices to `to`, the crease pattern changing so every panel stays flat
 * and every interior vertex developable (`FreeformSolver.reshapeFolded`).
 * @internal
 */
export interface ReshapePlanRequest {
    readonly faceIds: readonly string[];
    /** Default: the largest panel. It holds still. */
    readonly groundFaceId?: string;
    /** The vertex dragged; not one of the ground panel's. */
    readonly vertexId: string;
    /** Where it is dragged to, in the mesh's frame. */
    readonly to: readonly [number, number, number];
    /** Keep every interior vertex flat-foldable (Kawasaki) too. Default false. */
    readonly flatFoldable?: boolean;
    /** As {@link FoldPlanRequest.contact}. */
    readonly contact?: 'stop' | 'pass';
}

/**
 * Why a reshape cannot be planned.
 * @internal
 */
export type ReshapePlanRefusal = FoldSheetRefusal | FreeformRefusal | 'not-in-operand' | 'nothing-to-fold';

/**
 * A planned reshape, or why there is none.
 * @internal
 */
export type ReshapePlan =
    | {
        readonly ok: true;
        readonly sheet: FoldSheet;
        readonly ground: number;
        /** Every vertex of the sheet after, 3 each, in the sheet's order. */
        readonly positions: Float64Array;
        readonly outcome: 'reached' | 'stopped' | 'contact';
    }
    | { readonly ok: false; readonly code: ReshapePlanRefusal; readonly message: string };

/**
 * The sentence each reshape refusal of its own is given in (the sheet's are {@link FOLD_REFUSALS}').
 * @internal
 */
export const RESHAPE_REFUSALS: Readonly<Record<FreeformRefusal | 'nothing-to-fold', string>> = {
    'has-holes': sentencesAtLoad(say('has-holes')),
    'curved-sides': sentencesAtLoad(say('curved-sides')),
    'fixed-vertex': sentencesAtLoad(say('fixed-vertex')),
    'odd-vertex': sentencesAtLoad(say('odd-vertex')),
    'not-closed': sentencesAtLoad(say('not-closed#reshape')),
    'nothing-to-fold': sentencesAtLoad(say('nothing-to-fold#reshape')),
};

/**
 * Plan `request` against the model `q` reads, or say why not.
 * @internal
 */
export function planReshape(q: KernelQuery, request: ReshapePlanRequest): ReshapePlan {
    const no = (code: ReshapePlanRefusal, message?: string): ReshapePlan =>
        ({ ok: false, code, message: message ?? (code in RESHAPE_REFUSALS ? RESHAPE_REFUSALS[code as keyof typeof RESHAPE_REFUSALS] : FOLD_REFUSALS[code as FoldSheetRefusal]) });
    const read = readFoldSheet(q, request.faceIds);
    if (!read.ok) return no(read.reason);
    const sheet = read.sheet;
    let ground: number;
    if (request.groundFaceId !== undefined) {
        ground = sheet.panelIds.indexOf(request.groundFaceId);
        if (ground < 0) return groundRefusal(q, request.groundFaceId, no);
    } else {
        ground = largestPanel(q, sheet);
    }
    let blocked: ((x: Float64Array) => boolean) | undefined;
    if (request.contact !== 'pass') {
        const contact = new PanelContact(sheet, readModelObstacles(q, sheet, ground, request.faceIds));
        if (!contact.trivial) {
            contact.begin(sheet.positions);
            blocked = (x) => contact.step(x);
        }
    }
    const r = reshapeFolded(sheet, ground, sheet.vertexIds.indexOf(request.vertexId), request.to, { flatFoldable: request.flatFoldable, blocked });
    if (!r.ok) return no(r.reason);
    if (r.positions.every((v, i) => v === sheet.positions[i])) {
        return r.outcome === 'contact' ? no('nothing-to-fold', FOLD_REFUSALS.contact) : no('nothing-to-fold');
    }
    return { ok: true, sheet, ground, positions: r.positions, outcome: r.outcome };
}
