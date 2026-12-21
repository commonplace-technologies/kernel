/**
 * The size of each step a rigid fold's drive tries, the watch that
 * stops a drive creeping against a lock (`RigidFoldSolver.drive`), and
 * the trail a drive stopped at contact backs off along.
 *
 * @module
 */
import { FOLD_LOCKED_DRIFT, FOLD_MIN_STEP } from '../math/tolerances/folding';

const MIN_STEP = FOLD_MIN_STEP;
/**
 * A drive whose last this many steps together turned no crease further
 * than {@link FOLD_LOCKED_DRIFT} is creeping against a lock: each step
 * closes only at the least step, so it would take the whole step budget
 * (minutes) to report what it reports now.
 */
const CREEP_WINDOW = 256;
/** {@link StepSize}: steps taken after a contact before its ceiling lifts by a doubling. */
const CONTACT_CEILING_LIFT = 4;
/** {@link DriveTrail}: the accepted steps a drive keeps to back off along. */
const TRAIL_STEPS = 256;

/**
 * The size of a drive's next step: halved when a step is refused, doubled
 * (up to the largest) when one is taken, down to {@link MIN_STEP}.
 *
 * A step refused at contact also sets a ceiling: the next steps stay
 * below the size that met it, so the drive closes in on the contact by
 * halving instead of growing back into it at every taken step and being
 * refused again (about half of a crumple's step attempts were such
 * refusals). The ceiling lifts by a doubling every
 * {@link CONTACT_CEILING_LIFT} steps taken, for a drive that slides past
 * what it met.
 * @internal
 */
export class StepSize {
    step: number;
    private readonly largest: number;
    private ceiling = Infinity;
    private taken = 0;

    constructor(largest: number) {
        this.largest = largest;
        this.step = largest;
    }

    /** A step was refused (`contact`: at contact). Whether there is a smaller step to try. */
    rejected(contact: boolean): boolean {
        if (contact) {
            this.ceiling = this.step;
            this.taken = 0;
        }
        if (this.step <= MIN_STEP) return false;
        this.step /= 2;
        return true;
    }

    /** Start again from the largest step allowed (under the contact ceiling): the drive's constraints changed. */
    restart(): void {
        this.step = Math.min(this.largest, this.ceiling / 2);
    }

    /** A step was taken. */
    accepted(): void {
        if (++this.taken >= CONTACT_CEILING_LIFT) {
            this.ceiling *= 2;
            this.taken = 0;
        }
        this.step = Math.min(this.largest, this.step * 2, this.ceiling / 2);
    }
}

/**
 * Watches a drive's accepted steps for creeping: every
 * {@link CREEP_WINDOW} of them, whether any crease has turned further than
 * {@link FOLD_LOCKED_DRIFT} since the window began. With a small `maxStep`
 * a drive advancing steadily could turn less than that in a window, so the
 * bar is also at most a quarter of what the window turns at full steps.
 * @internal
 */
export class CreepWatch {
    private readonly start: Float64Array;
    private readonly bar: number;
    private count = 0;

    constructor(delta: Float64Array, maxStep: number) {
        this.start = Float64Array.from(delta);
        this.bar = Math.min(FOLD_LOCKED_DRIFT, (CREEP_WINDOW * maxStep) / 4);
    }

    /** Count one accepted step; true when the window just closed having turned no crease further than the bar. */
    stalled(delta: Float64Array): boolean {
        if (++this.count < CREEP_WINDOW) return false;
        let moved = 0;
        for (let c = 0; c < delta.length; c++) moved = Math.max(moved, Math.abs(delta[c] - this.start[c]));
        this.start.set(delta);
        this.count = 0;
        return moved < this.bar;
    }
}

/**
 * Where a drive stood before each of its last accepted steps
 * ({@link TRAIL_STEPS} of them), oldest first: the states a drive stopped
 * at contact backs off along, until the panels clear by the model's
 * linear tolerance (the contact check itself reads them as meeting only
 * past `FOLD_CONTACT_REST`).
 * @internal
 */
export class DriveTrail {
    private states: Float64Array[][] = [];

    /** A drive begins: nothing behind it. */
    reset(): void {
        this.states = [];
    }

    /** The drive took a step from the state `parts` hold (copied). */
    push(...parts: Float64Array[]): void {
        this.states.push(parts.map((a) => Float64Array.from(a)));
        if (this.states.length > TRAIL_STEPS) this.states.shift();
    }

    /**
     * Back off from where the drive stopped until `clear` holds: each
     * state on the trail in turn, newest first, written into `parts`
     * (the arrays the state was pushed from), then `placed()`. Returns the
     * clear state found and the one after it that was not (the stop when it
     * is the newest), for a caller that refines between them; `null` when
     * no state on the trail is clear (`parts` then hold the oldest tried).
     */
    backOff(parts: Float64Array[], placed: () => void, clear: () => boolean): { clear: Float64Array[]; next: Float64Array[] } | null {
        let next: Float64Array[] = parts.map((a) => Float64Array.from(a));
        for (let k = this.states.length - 1; k >= 0; k--) {
            const state = this.states[k];
            state.forEach((a, i) => parts[i].set(a));
            placed();
            if (clear()) return { clear: state, next };
            next = state;
        }
        return null;
    }
}
