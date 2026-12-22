/**
 * A fold sequence: a sheet laid flat, then the states
 * it is folded through, each a fold angle per crease. A step is its crease
 * angles, and its positions are derived from them (ADR-091), the panels
 * carried from the ground through the creases ({@link RigidFoldSolver.pose});
 * the flat sheet is step 0, no record. The model stores each crease's
 * angle at each step on the crease (`HalfEdge.foldSteps`,
 * decision 2026-11-25): the Fold verb appends ({@link extendFoldRecord}), and
 * {@link storedFoldSteps} reads it back. A FOLD file carries a sequence as
 * frames (the FOLD file reader).
 *
 * @module
 */
import { say } from '../messages/say';
import { sentencesAtLoad } from '../messages/sayAtLoad';
import type { KernelQuery } from '../half-edge/KernelQuery';
import { readFoldSheet, type FoldSheet, type FoldSheetRefusal } from './FoldSheet';
import { RigidFoldSolver, type FoldDriveResult } from './RigidFoldSolver';
import { FOLD_FLAT_ANGLE, FOLD_STEP_ANGLE } from '../math/tolerances/folding';

/**
 * One state of a fold sequence: each crease's fold angle, radians, in the
 * order of the sheet's creases (positive a mountain).
 * @internal
 */
export interface FoldStep {
    readonly title?: string;
    readonly angles: Float64Array;
}

/**
 * A sheet's fold history, or why the states given are not one sheet folded.
 * @internal
 */
export type FoldHistoryRead =
    | { readonly ok: true; readonly sheet: FoldSheet; readonly steps: readonly FoldStep[] }
    | { readonly ok: false; readonly reason: FoldSheetRefusal | 'creases-changed'; readonly detail?: string };

/**
 * The fold history of the sheet `faceIds` make, read from the model at
 * each of `states` in turn (the document before and after each Fold): the
 * sheet as the first state has it, and a step for each state whose crease
 * angles differ from the one before (the flat state is no step: it is the
 * sequence's start). Every state must have the same creases, by edge; a
 * Fold that bent a panel adds one, and its history starts there.
 * @internal
 */
export function foldHistory(states: readonly KernelQuery[], faceIds: readonly string[]): FoldHistoryRead {
    try {
        return readHistory(states, faceIds);
    } catch (err) {
        if (err instanceof FoldHistoryError) return { ok: false, reason: err.reason };
        throw err;
    }
}

function readHistory(states: readonly KernelQuery[], faceIds: readonly string[]): FoldHistoryRead {
    if (!states.length) return { ok: false, reason: 'empty' };
    const first = readFoldSheet(states[0], faceIds);
    if (!first.ok) return first;
    const { sheet } = first;
    const steps: FoldStep[] = [];
    let last = new Float64Array(sheet.creases.length);
    states.forEach((q, s) => {
        const read = s === 0 ? first : readFoldSheet(q, faceIds);
        if (!read.ok) throw new FoldHistoryError(read.reason);
        if (read.sheet.creases.length !== sheet.creases.length) throw new FoldHistoryError('creases-changed');
        const angles = Float64Array.from(sheet.creases, (c) => {
            const k = read.sheet.creaseByEdge.get(c.edgeId);
            if (k === undefined) throw new FoldHistoryError('creases-changed');
            return read.sheet.creases[k].angle0;
        });
        if (angles.every((a, c) => Math.abs(a - last[c]) < FOLD_FLAT_ANGLE)) return;
        steps.push({ angles });
        last = angles;
    });
    return { ok: true, sheet, steps };
}

class FoldHistoryError extends Error {
    readonly reason: FoldSheetRefusal | 'creases-changed';
    constructor(reason: FoldSheetRefusal | 'creases-changed') {
        super(reason);
        this.reason = reason;
    }
}

/**
 * Where `step` puts the sheet's vertices (3 per vertex), `ground` staying
 * where the sheet has it laid flat (or as read, when it is flat already),
 * or `null` when its angles are not a state the sheet can take (its loops
 * fail to close by more than {@link FOLD_STEP_ANGLE}).
 * @internal
 */
export function placeStep(sheet: FoldSheet, ground: number, step: FoldStep): Float64Array | null {
    const solver = new RigidFoldSolver(sheet, { ground });
    return solver.pose(step.angles) <= FOLD_STEP_ANGLE ? solver.positions() : null;
}

/**
 * The orders a search may fold the creases of a whole state in
 * ({@link driveToState}): each crease in `after` only once those it lists
 * are at their angles (a face folded down onto another is under it); and,
 * given `random` (a seeded generator, 0 to 1), the creases free to go
 * tried in a shuffled order rather than the sheet's.
 * @internal
 */
export interface CreaseOrder {
    readonly after: ReadonlyMap<number, readonly number[]>;
    readonly random?: () => number;
}

/**
 * What {@link driveToState} drives: the rigid solver, or the flexible one
 * (`FlexFoldSolver`).
 * @internal
 */
export interface StateDriver {
    readonly creaseCount: number;
    tries: number;
    tryLimit: number;
    angle(c: number): number;
    drive(targets: ReadonlyMap<number, number>, prefer?: Float64Array): FoldDriveResult;
    mark(): () => void;
    residualNorm(): number;
}

/**
 * Fold from where `solver` is to a whole state: every crease in `targets`
 * (crease → angle, radians) to its angle. Driving them all at once would
 * move each in proportion, which no mechanism of more than one crease
 * does; so one crease is driven at a time, the one furthest from its
 * angle, each reached one held there while the next is driven, and the
 * free creases leaning towards their angles so the sheet takes the branch
 * the state lies on. Where that stops short (panels meet: a strip folded
 * into a stack; or the creases lock: a map folded the wrong way first),
 * the creases are folded in an order found by search ({@link foldInTurn});
 * found none, the sheet is left where the first drive stopped. `firstDrive`
 * replaces that first drive (the flexible solver drives every crease at
 * once, along the least strain). With `order` the creases are folded in
 * turn from the start, in an order it allows ({@link CreaseOrder}); found
 * none, the sheet is left where it was, `locked`.
 * @internal
 */
export function driveToState(solver: StateDriver, targets: ReadonlyMap<number, number>, firstDrive: (solver: StateDriver, targets: ReadonlyMap<number, number>) => FoldDriveResult = driveGreedy, order?: CreaseOrder): FoldDriveResult {
    // An order asked for is kept: only the search keeps it.
    if (order) return foldInTurn(solver, targets, order) ?? { outcome: 'locked', steps: 0, residual: solver.residualNorm() };
    const start = solver.mark();
    const first = firstDrive(solver, targets);
    if (first.outcome === 'reached') return first;
    const end = solver.mark();
    start();
    const found = foldInTurn(solver, targets);
    if (found) return { outcome: found.outcome, steps: found.steps, residual: found.residual };
    end();
    return first;
}

/** Drives a search for a path may try, in all. */
const SEARCH_DRIVES = 400;
/**
 * Steps a search may try (taken or refused), times the sheet's creases:
 * its cost, bounded the same on any machine. The orders found in the
 * FOLD corpus cost under 3e4; a sheet that cannot fold so gives up in
 * seconds.
 */
const SEARCH_WORK = 1e5;

/**
 * Fold to a whole state one crease at a time, in an order found by a
 * depth-first search: a crease driven to its angle with the creases
 * already at theirs held, the rest either leaning towards their angles or
 * left to move least; reached, the search goes on from there, else it
 * goes back and tries the next. The order a strip folded into a stack, or
 * a map folded first one way then the other, must be folded in.
 */
function foldInTurn(solver: StateDriver, targets: ReadonlyMap<number, number>, order?: CreaseOrder): FoldDriveResult | null {
    let budget = SEARCH_DRIVES;
    const tried0 = solver.tries;
    let steps = 0;
    const n = solver.creaseCount;
    const failed = new Set<string>();
    // The states the drives found so far reached, in order.
    const via: Float64Array[] = [];
    const atTarget = () => {
        const done: number[] = [];
        for (const [c, t] of targets) if (Math.abs(t - solver.angle(c)) <= FOLD_STEP_ANGLE) done.push(c);
        return done;
    };
    // A crease folded shut on the other side from its angle has its layers
    // the other way round: no later drive that holds it opens it again.
    const shutWrongWay = () => {
        for (const [c, t] of targets) {
            const a = solver.angle(c);
            if (Math.PI - Math.abs(a) <= FOLD_STEP_ANGLE && Math.abs(t) > FOLD_STEP_ANGLE && Math.sign(a) !== Math.sign(t)) return true;
        }
        return false;
    };
    const search = (): boolean => {
        const done = atTarget();
        if (done.length === targets.size) return true;
        const key = done.join(',');
        if (failed.has(key)) return false;
        const isDone = new Set(done);
        const open = [...targets.keys()].filter((c) => !isDone.has(c) && (order?.after.get(c) ?? []).every((d) => isDone.has(d)));
        if (order?.random) for (let i = open.length - 1; i > 0; i--) { const j = Math.floor(order.random() * (i + 1)); [open[i], open[j]] = [open[j], open[i]]; }
        // A crease another drive from here already brought to its angle gives that drive's state again.
        const covered = new Set<number>();
        for (const c of open) {
            if (covered.has(c)) continue;
            for (const lean of [false, true]) {
                if (budget-- <= 0 || (solver.tries - tried0) * n > SEARCH_WORK) return false;
                const back = solver.mark();
                const held = new Map<number, number>();
                for (const d of done) held.set(d, targets.get(d)!);
                held.set(c, targets.get(c)!);
                const prefer = new Float64Array(n);
                if (lean) {
                    const gap = Math.abs(targets.get(c)! - solver.angle(c)) || 1;
                    for (const o of open) if (o !== c) prefer[o] = (targets.get(o)! - solver.angle(o)) / gap;
                }
                const r = solver.drive(held, prefer);
                steps += r.steps;
                if (r.outcome === 'reached' && !shutWrongWay()) {
                    const now = atTarget();
                    for (const d of now) covered.add(d);
                    via.push(Float64Array.from({ length: n }, (_, k) => solver.angle(k)));
                    if (search()) return true;
                    via.pop();
                    back();
                    break;
                }
                back();
            }
        }
        failed.add(key);
        return false;
    };
    const limit = solver.tryLimit;
    solver.tryLimit = Math.min(limit, tried0 + SEARCH_WORK / Math.max(1, n));
    const ok = search();
    solver.tryLimit = limit;
    // The last state is the one reached: not on the way.
    return ok ? { outcome: 'reached', steps, residual: solver.residualNorm(), via: via.slice(0, -1) } : null;
}

function driveGreedy(solver: StateDriver, targets: ReadonlyMap<number, number>): FoldDriveResult {
    const held = new Map<number, number>();
    let result: FoldDriveResult = { outcome: 'reached', steps: 0, residual: solver.residualNorm() };
    let steps = 0;
    for (let round = 0; round <= targets.size; round++) {
        let worst = -1;
        let gap = FOLD_STEP_ANGLE;
        for (const [c, t] of targets) {
            const g = Math.abs(t - solver.angle(c));
            if (g > gap) { gap = g; worst = c; }
        }
        if (worst < 0) return { ...result, steps };
        held.set(worst, targets.get(worst)!);
        const prefer = new Float64Array(solver.creaseCount);
        for (const [c, t] of targets) if (!held.has(c)) prefer[c] = (t - solver.angle(c)) / gap;
        result = solver.drive(held, prefer);
        steps += result.steps;
        if (result.outcome !== 'reached') return { ...result, steps };
    }
    return { ...result, steps };
}

/**
 * What the person is told when a sheet's stored fold steps no longer fold it.
 * @internal
 */
export const FOLD_STEPS_LOST = sentencesAtLoad(say('fold/steps-lost'));

/**
 * A sheet's stored fold sequence (`HalfEdge.foldSteps`), or why there is
 * none to read: the faces are not a sheet, or an edit since the steps were
 * folded (a crease split, or erased where it was folded) means the sheet
 * no longer folds from its sheet ({@link FOLD_STEPS_LOST}). A sheet never
 * folded by the Fold verb reads as no steps.
 * @internal
 */
export type StoredFoldSteps =
    | { readonly ok: true; readonly sheet: FoldSheet; readonly steps: readonly FoldStep[] }
    | { readonly ok: false; readonly reason: FoldSheetRefusal; readonly message?: undefined }
    | { readonly ok: false; readonly reason: 'steps-lost'; readonly message: string; readonly sheet: FoldSheet };

/**
 * Read the fold sequence stored on the creases of the sheet `faceIds`
 * make. A crease with no record was flat at every step (drawn after
 * them); one whose count differs from the rest, or a step whose loops do
 * not close, ends the sequence.
 * @internal
 */
export function storedFoldSteps(q: KernelQuery, faceIds: readonly string[]): StoredFoldSteps {
    const read = readFoldSheet(q, faceIds);
    if (!read.ok) return { ok: false, reason: read.reason };
    const steps = foldStepsOn(q, read.sheet);
    return steps ? { ok: true, sheet: read.sheet, steps } : { ok: false, reason: 'steps-lost', message: FOLD_STEPS_LOST, sheet: read.sheet };
}

/**
 * The steps stored on `sheet`'s creases (`q` reads the model the sheet
 * was read from), or `null` when they no longer fold it.
 * @internal
 */
export function foldStepsOn(q: KernelQuery, sheet: FoldSheet): FoldStep[] | null {
    const records = sheet.creases.map((c) => (c.virtual ? undefined : q.edge(c.edgeId)?.foldSteps));
    const n = Math.max(0, ...records.map((r) => r?.length ?? 0));
    if (records.some((r) => r !== undefined && r.length !== n)) return null;
    const steps: FoldStep[] = [];
    for (let k = 0; k < n; k++) {
        const step = { angles: Float64Array.from(records, (r) => ((r?.[k] ?? 0) * Math.PI) / 180) };
        if (!placeStep(sheet, 0, step)) return null;
        steps.push(step);
    }
    return steps;
}

/**
 * The record a Fold leaves on the sheet's creases: the
 * steps stored before it (`prior`, from {@link foldStepsOn}; `null` when
 * they were lost), then the state the
 * Fold started from when it is not the last step (the sheet was folded
 * some other way, or the record was lost), then the states it passed
 * when its order mattered (`via`: the creases of a whole state folded in
 * an order asked for, which says how its layers stack), then the state it
 * ended in.
 * `before` and `after` are each crease's angle in degrees by edge id
 * (`after` names the edges a bend made too); the result is each crease of
 * `after`'s list, degrees, one per step, 0 where a step left it flat.
 * @internal
 */
export function extendFoldRecord(
    prior: readonly FoldStep[] | null,
    sheet: FoldSheet,
    before: ReadonlyMap<string, number>,
    after: ReadonlyMap<string, number>,
    via: readonly ReadonlyMap<string, number>[] = [],
): Map<string, number[]> {
    const steps: ReadonlyMap<string, number>[] = (prior ?? []).map((step) => {
        const m = new Map<string, number>();
        sheet.creases.forEach((c, i) => { if (!c.virtual) m.set(c.edgeId, (step.angles[i] * 180) / Math.PI); });
        return m;
    });
    const flat = (FOLD_FLAT_ANGLE * 180) / Math.PI;
    const differs = (a: ReadonlyMap<string, number> | undefined, b: ReadonlyMap<string, number>) =>
        [...b].some(([k, d]) => Math.abs(d - (a?.get(k) ?? 0)) > flat) || [...(a ?? [])].some(([k, d]) => !b.has(k) && Math.abs(d) > flat);
    for (const s of [before, ...via, after]) if (differs(steps.at(-1), s)) steps.push(s);
    const out = new Map<string, number[]>();
    // A crease folded flat may read a hair past ±180° (the loops closed
    // within tolerance); the record holds fold angles, ±180° at most.
    const angle = (d: number) => Math.min(180, Math.max(-180, d));
    for (const edgeId of after.keys()) out.set(edgeId, steps.map((s) => angle(s.get(edgeId) ?? 0)));
    return out;
}
