/**
 * ADR-123 D3 — rigid folding of a sheet: Tachi, "Simulation of Rigid
 * Origami" (4OSME, 2009), on the arrays {@link readFoldSheet} reads.
 *
 * The state is one fold angle per crease, kept as the change since the
 * sheet was read (`delta`). Panels are rigid. Positions follow from the
 * angles by walking a spanning tree of panels out from the ground panel,
 * each crossing turning the next panel about its crease. A closed loop of
 * panels round an interior vertex must come back to where it started:
 * that is the constraint, three equations per interior vertex.
 *
 * **The Jacobian.** Going round an interior vertex the panels' angular
 * velocities add up crease by crease, so closure to first order is
 * `Σ ρ̇ₖ aₖ = 0`, with `aₖ` the k-th crease's direction leaving the vertex
 * as the model stands. Those unit vectors are the entries of the 3M×N
 * Jacobian `C` (Tachi's eq. 8), so it is assembled without derivatives.
 *
 * **A step** (Tachi's eq. 14 with some angles held): the driven creases
 * move by what the gesture asks; the free ones move by the least-norm
 * change that keeps every vertex closed to first order and also pulls
 * back the drift `r` the earlier steps left:
 *
 *     Δρ_free = Δρ₀ − Cᵀ (C Cᵀ + εI)⁻¹ (C Δρ₀ + C_held Δρ_held + r)
 *
 * solved directly by a sparse Cholesky factor ({@link SparseNormalSolver};
 * the paper uses conjugate gradients, which near a flat state do not
 * reach the accuracy Newton needs). Each step is then
 * closed by Newton iterations on the residual until every vertex closes
 * to `tolerance`; a step that will not close is halved, and a drive that
 * cannot move at all is reported `locked` (a rigid pattern, or a closed
 * vertex in the paper's sense).
 *
 * Pure arithmetic on typed arrays: nothing here reads or writes the model.
 *
 * @module
 */
import { creaseTargetDegrees, type CreaseMark } from './CreaseMark';
import { MOUNTAIN_SIGN, type FoldRingEntry, type FoldSheet } from './FoldSheet';
import { SparseNormalSolver } from './NormalSolve';
import { FOLD_CLOSURE, FOLD_LOCKED_DRIFT, FOLD_MIN_STEP, FOLD_OVERSHOOT } from '../math/tolerances/folding';
import { PARAM_RESOLUTION, UNIT_ZERO } from '../math/tolerances/basis';
import { hypot3 } from '../math/hypot';

/**
 * How a drive ended.
 * @internal
 */
export type FoldDriveOutcome =
    /** Every driven crease is at its target and every vertex closes. */
    | 'reached'
    /** The mechanism cannot move the driven creases any further. */
    | 'locked'
    /** A crease would fold through itself (past ±180°). */
    | 'angle-limit'
    /** Two panels would pass through each other ({@link FoldSolverOptions.blocked}). */
    | 'contact';

/**
 * What {@link RigidFoldSolver.drive} did.
 * @internal
 */
export interface FoldDriveResult {
    outcome: FoldDriveOutcome;
    /** Steps taken. */
    steps: number;
    /** The largest rotation (radians) any vertex's loop still misses by. */
    residual: number;
}

/**
 * Settings for {@link RigidFoldSolver}.
 * @internal
 */
export interface FoldSolverOptions {
    /** The ground panel, which never moves. Default 0. */
    ground?: number;
    /** The largest change of a driven angle in one step, radians. Default 2°. */
    maxStep?: number;
    /** How closely each vertex's loop must close, radians. Default `FOLD_CLOSURE`. */
    tolerance?: number;
    /**
     * Whether the sheet as it now stands may not be reached (panels pass
     * through each other, `PanelContact`). A drive stops short of such a
     * state, as close as its least step takes it (`contact`).
     */
    blocked?: (solver: RigidFoldSolver) => boolean;
}

const DEFAULT_MAX_STEP = (2 * Math.PI) / 180;
const DEFAULT_TOLERANCE = FOLD_CLOSURE;
const NEWTON_ITERATIONS = 12;
const EPSILON = UNIT_ZERO;
const MIN_STEP = FOLD_MIN_STEP;
/**
 * How far past ±180° a crease may read and still be shut, not folded
 * through itself: a crease shut by an earlier fold sits at π give or take
 * rounding (π + 4e-16 seen), and read strictly it stopped every later
 * drive at `angle-limit` (a square folded in half could not then be
 * folded in quarters).
 */
const SHUT_SLACK = UNIT_ZERO;
/**
 * A drive whose last this many steps together turned no crease further
 * than {@link FOLD_LOCKED_DRIFT} is creeping against a lock: each step
 * closes only at the least step, so it would take the whole step budget
 * (minutes) to report what it reports now.
 */
const CREEP_WINDOW = 256;
/** {@link StepSize}: steps taken after a contact before its ceiling lifts by a doubling. */
const CONTACT_CEILING_LIFT = 4;

/**
 * Rigid folding of one sheet.
 * @internal
 */
export class RigidFoldSolver {
    readonly sheet: FoldSheet;
    readonly ground: number;
    /** Each crease's fold angle minus its angle when the sheet was read. */
    readonly delta: Float64Array;
    private readonly maxStep: number;
    private readonly tolerance: number;
    private readonly blocked?: (solver: RigidFoldSolver) => boolean;
    /** Rest crease directions, start to end, 3 per crease. */
    private readonly axis: Float64Array;
    /** Panels in tree order from the ground, the crease each was reached by, and its sign. */
    private readonly order: Int32Array;
    private readonly treeCrease: Int32Array;
    private readonly treeSign: Int8Array;
    private readonly treeParent: Int32Array;
    /** Each panel's rigid motion since read time: rotation (9, row-major) then translation (3). */
    private readonly motion: Float64Array;
    /**
     * The closure loops: each interior vertex's ring (3 rows: turn), then
     * each hole's loop (6 rows: turn, then placement over the sheet's
     * size).
     */
    private readonly loops: readonly (readonly FoldRingEntry[])[];
    /** Rows per loop, 3 or 6. */
    private readonly width: Uint8Array;
    /** Each loop's first residual row. */
    private readonly rowOffset: Int32Array;
    /** Each loop's first Jacobian number: `width` per entry. */
    private readonly entryStart: Int32Array;
    /** Each hole loop's point at rest, 3 per loop (index from the first hole loop). */
    private readonly holeRef: Float64Array;
    private readonly rows: number;
    private readonly jacobian: Float64Array;
    /** The factor of `C Cᵀ + εI`, on the Jacobian's fixed pattern. */
    private readonly normal: SparseNormalSolver;

    constructor(sheet: FoldSheet, options: FoldSolverOptions = {}) {
        this.sheet = sheet;
        this.ground = options.ground ?? 0;
        this.maxStep = options.maxStep ?? DEFAULT_MAX_STEP;
        this.tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
        // An infinite tolerance would read every drive as reached, and a
        // zero step would never move: refuse them rather than answer.
        if (!(this.maxStep > 0 && this.maxStep < Infinity)) throw new RangeError(`RigidFoldSolver: maxStep must be finite and positive, not ${this.maxStep}.`);
        if (!(this.tolerance > 0 && this.tolerance < Infinity)) throw new RangeError(`RigidFoldSolver: tolerance must be finite and positive, not ${this.tolerance}.`);
        if (!(Number.isInteger(this.ground) && this.ground >= 0 && this.ground < Math.max(1, sheet.panelIds.length))) {
            throw new RangeError(`RigidFoldSolver: ground ${this.ground} is not a panel of the sheet.`);
        }
        this.blocked = options.blocked;
        const n = sheet.creases.length;
        this.delta = new Float64Array(n);
        this.axis = new Float64Array(n * 3);
        const p = sheet.positions;
        sheet.creases.forEach((c, i) => {
            const x = p[c.end * 3] - p[c.start * 3];
            const y = p[c.end * 3 + 1] - p[c.start * 3 + 1];
            const z = p[c.end * 3 + 2] - p[c.start * 3 + 2];
            const l = hypot3(x, y, z) || 1;
            this.axis[i * 3] = x / l;
            this.axis[i * 3 + 1] = y / l;
            this.axis[i * 3 + 2] = z / l;
        });

        const panels = sheet.panelIds.length;
        this.order = new Int32Array(panels);
        this.treeCrease = new Int32Array(panels).fill(-1);
        this.treeSign = new Int8Array(panels);
        this.treeParent = new Int32Array(panels).fill(-1);
        const byPanel: number[][] = Array.from({ length: panels }, () => []);
        sheet.creases.forEach((c, i) => {
            byPanel[c.out].push(i);
            byPanel[c.in].push(i);
        });
        const seen = new Uint8Array(panels);
        seen[this.ground] = 1;
        this.order[0] = this.ground;
        let head = 0;
        let tail = 1;
        while (head < tail) {
            const from = this.order[head++];
            for (const ci of byPanel[from]) {
                const c = sheet.creases[ci];
                const to = c.out === from ? c.in : c.out;
                if (seen[to]) continue;
                seen[to] = 1;
                this.treeCrease[to] = ci;
                this.treeSign[to] = to === c.in ? 1 : -1;
                this.treeParent[to] = from;
                this.order[tail++] = to;
            }
        }

        this.motion = new Float64Array(panels * 12);
        const holes = sheet.holeLoops ?? [];
        this.loops = [...sheet.rings, ...holes.map((h) => h.entries)];
        this.width = Uint8Array.from(this.loops, (_, k) => (k < sheet.rings.length ? 3 : 6));
        this.rowOffset = new Int32Array(this.loops.length + 1);
        this.entryStart = new Int32Array(this.loops.length + 1);
        this.loops.forEach((loop, k) => {
            this.rowOffset[k + 1] = this.rowOffset[k] + this.width[k];
            this.entryStart[k + 1] = this.entryStart[k] + loop.length * this.width[k];
        });
        this.rows = this.rowOffset[this.loops.length];
        this.holeRef = Float64Array.from(holes.flatMap((h) => [...h.ref]));
        this.jacobian = new Float64Array(this.entryStart[this.loops.length]);
        const entryRow = new Int32Array(this.jacobian.length);
        const entryCol = new Int32Array(this.jacobian.length);
        this.loops.forEach((loop, k) => {
            const w = this.width[k];
            loop.forEach((entry, j) => {
                const e = this.entryStart[k] + j * w;
                for (let d = 0; d < w; d++) {
                    entryRow[e + d] = this.rowOffset[k] + d;
                    entryCol[e + d] = entry.crease;
                }
            });
        });
        this.normal = new SparseNormalSolver(this.rows, n, entryRow, entryCol);
        this.update();
    }

    /** The number of creases. */
    get creaseCount(): number {
        return this.sheet.creases.length;
    }

    /** Crease `c`'s fold angle now, radians (positive is a mountain). */
    angle(c: number): number {
        return this.sheet.creases[c].angle0 + this.delta[c];
    }

    /**
     * Fold until each crease in `targets` (crease index → fold angle,
     * radians) reaches its angle, the others moving as the mechanism
     * makes them. `prefer` (one weight per crease, or none) nudges free
     * creases while they move: a mark's direction, so a sheet leaving flat
     * takes the branch its marks ask for. A free crease the drive brings
     * shut stays shut while the drive goes on, as paper's does
     * ({@link cameShut}); the drive ends at `angle-limit` only when it can
     * then go no further.
     */
    drive(targets: ReadonlyMap<number, number>, prefer?: Float64Array): FoldDriveResult {
        const n = this.creaseCount;
        for (const [c, target] of targets) {
            if (!(Number.isInteger(c) && c >= 0 && c < n)) throw new RangeError(`RigidFoldSolver.drive: ${c} is not a crease of the sheet.`);
            if (!Number.isFinite(target)) throw new RangeError(`RigidFoldSolver.drive: crease ${c}'s target ${target} is not a finite angle.`);
        }
        const held = new Uint8Array(n);
        for (const c of targets.keys()) held[c] = 1;
        const size = new StepSize(this.maxStep);
        let steps = 0;
        const saved = new Float64Array(n);
        const move = new Float64Array(n);
        const creep = new CreepWatch(this.delta, this.maxStep);
        const shut = this.shutCreases();
        const past = new Uint8Array(n);
        let shutAt = -1;
        let remaining = Infinity;
        /** How a drive that can go no further ends: right after a crease came to shut, at its angle limit. */
        const stopped = (why: 'locked' | 'contact'): FoldDriveResult => {
            const outcome = shutAt !== steps ? why : remaining <= FOLD_MIN_STEP ? 'reached' : 'angle-limit';
            return { outcome, steps, residual: this.residualNorm() };
        };
        for (let guard = 0; guard < 100000; guard++) {
            remaining = 0;
            for (const [c, target] of targets) remaining = Math.max(remaining, Math.abs(target - this.angle(c)));
            if (remaining <= this.tolerance) {
                return { outcome: 'reached', steps, residual: this.residualNorm() };
            }
            const step = size.step;
            const scale = Math.min(1, step / remaining);
            move.fill(0);
            for (const [c, target] of targets) move[c] = (target - this.angle(c)) * scale;
            if (prefer) {
                for (let c = 0; c < n; c++) if (!held[c]) move[c] = prefer[c] * Math.min(step, remaining);
            }
            saved.set(this.delta);
            const hold = this.projectShut(move, held, shut);
            const limit = this.goesPast(move, past);
            for (let c = 0; c < n; c++) this.delta[c] += move[c];
            this.update();
            const closed = this.close(hold);
            if (limit) {
                this.delta.set(saved);
                this.update();
                if (size.rejected(false)) continue;
                if (this.cameShut(past, shut)) { shutAt = steps; size.restart(); continue; }
                return { outcome: 'angle-limit', steps, residual: this.residualNorm() };
            }
            if (!closed) {
                this.delta.set(saved);
                this.update();
                if (size.rejected(false)) continue;
                return stopped('locked');
            }
            if (this.blocked?.(this)) {
                this.delta.set(saved);
                this.update();
                if (size.rejected(true)) continue;
                return stopped('contact');
            }
            steps++;
            if (creep.stalled(this.delta)) return { outcome: 'locked', steps, residual: this.residualNorm() };
            size.accepted();
        }
        return { outcome: 'locked', steps, residual: this.residualNorm() };
    }

    /**
     * How far the marked creases have folded towards their marks, 0 (flat)
     * to 1 (every mark at its angle): the sum of their signed angles over
     * the sum of their targets. `null` when no crease is marked.
     */
    markProgress(): number | null {
        let done = 0;
        let total = 0;
        this.sheet.creases.forEach((c, i) => {
            if (!c.mark) return;
            const sign = c.mark.kind === 'mountain' ? MOUNTAIN_SIGN : -MOUNTAIN_SIGN;
            done += sign * this.angle(i);
            total += markTarget(c.mark);
        });
        return total > 0 ? done / total : null;
    }

    /** The change in {@link markProgress} that a change of angles `move` makes. */
    private progressOf(move: Float64Array): number {
        let done = 0;
        let total = 0;
        this.sheet.creases.forEach((c, i) => {
            if (!c.mark) return;
            done += (c.mark.kind === 'mountain' ? MOUNTAIN_SIGN : -MOUNTAIN_SIGN) * move[i];
            total += markTarget(c.mark);
        });
        return total > 0 ? done / total : 0;
    }

    /**
     * Fold every marked crease together towards its mark until
     * {@link markProgress} is `fraction` (Tachi's drive by mountain and
     * valley; the Inspector's Fold slider). Unmarked creases move as the
     * mechanism makes them. A pattern whose marks cannot all be met stops
     * where the mechanism will go no further (`locked`).
     */
    foldMarks(fraction: number): FoldDriveResult {
        const n = this.creaseCount;
        const goal = Math.min(1, Math.max(0, fraction));
        const held = new Uint8Array(n);
        const move = new Float64Array(n);
        const saved = new Float64Array(n);
        const size = new StepSize(this.maxStep);
        let steps = 0;
        const creep = new CreepWatch(this.delta, this.maxStep);
        const shut = this.shutCreases();
        for (let guard = 0; guard < 100000; guard++) {
            const progress = this.markProgress();
            if (progress === null) return { outcome: 'reached', steps, residual: this.residualNorm() };
            const gap = goal - progress;
            if (Math.abs(gap) <= PARAM_RESOLUTION) return { outcome: 'reached', steps, residual: this.residualNorm() };
            let largest = 0;
            move.fill(0);
            this.sheet.creases.forEach((c, i) => {
                if (!c.mark) return;
                const sign = c.mark.kind === 'mountain' ? MOUNTAIN_SIGN : -MOUNTAIN_SIGN;
                move[i] = sign * markTarget(c.mark) * goal - this.angle(i);
                largest = Math.max(largest, Math.abs(move[i]));
            });
            if (largest === 0) return { outcome: 'reached', steps, residual: this.residualNorm() };
            const scale = size.step / largest;
            for (let i = 0; i < n; i++) move[i] *= scale;
            saved.set(this.delta);
            const hold = this.projectShut(move, held, shut);
            // Progress is linear in the angles: take no more of the step
            // than closes the gap.
            const predicted = this.progressOf(move);
            if (predicted * gap > 0 && Math.abs(predicted) > Math.abs(gap)) {
                const k = gap / predicted;
                for (let i = 0; i < n; i++) move[i] *= k;
            }
            let limit = false;
            for (let i = 0; i < n; i++) {
                this.delta[i] += move[i];
                if (Math.abs(this.angle(i)) > Math.PI + SHUT_SLACK) limit = true;
            }
            this.update();
            const closed = this.close(hold);
            const after = this.markProgress()!;
            const overshot = Math.sign(goal - after) !== Math.sign(gap) && Math.abs(goal - after) > FOLD_OVERSHOOT;
            const stalled = Math.abs(after - progress) < UNIT_ZERO;
            const contact = !(limit || !closed || overshot || stalled) && this.blocked?.(this) === true;
            if (limit || !closed || overshot || stalled || contact) {
                this.delta.set(saved);
                this.update();
                if (size.rejected(contact)) continue;
                return { outcome: limit ? 'angle-limit' : contact ? 'contact' : 'locked', steps, residual: this.residualNorm() };
            }
            steps++;
            if (creep.stalled(this.delta)) return { outcome: 'locked', steps, residual: this.residualNorm() };
            size.accepted();
        }
        return { outcome: 'locked', steps, residual: this.residualNorm() };
    }

    /** The creases folded shut (within the least step of ±180°), 1 each. */
    private shutCreases(): Uint8Array {
        return Uint8Array.from(this.sheet.creases, (_, c) => (Math.PI - Math.abs(this.angle(c)) <= FOLD_MIN_STEP ? 1 : 0));
    }

    /** Whether step `move` carries a crease past ±180°; those it does are marked in `past` (cleared first). */
    private goesPast(move: Float64Array, past: Uint8Array): boolean {
        let any = false;
        for (let c = 0; c < past.length; c++) {
            past[c] = Math.abs(this.angle(c) + move[c]) > Math.PI + SHUT_SLACK ? 1 : 0;
            if (past[c]) any = true;
        }
        return any;
    }

    /**
     * A drive whose least step still carries a crease past ±180° has
     * brought that crease shut (to within that step). Paper folded on
     * then keeps it shut and moves on, as the creases shut when the drive
     * began are kept ({@link projectShut}): mark the creases in `past`
     * shut. Whether any was not shut already: if none, the drive stops
     * at its angle limit.
     */
    private cameShut(past: Uint8Array, shut: Uint8Array): boolean {
        let added = false;
        for (let c = 0; c < past.length; c++) {
            if (past[c] && !shut[c]) { shut[c] = 1; added = true; }
        }
        return added;
    }

    /**
     * {@link project}, except that a free crease that was folded shut when
     * the drive began (`shut`) is not carried past shut: the least-norm step
     * knows nothing of the limit and would nudge it through, and every
     * later drive of the sheet would stop at `angle-limit` before it moved.
     * Such a crease is held where it is and the step projected again; one
     * the step opens moves freely. In {@link drive}, a crease that comes
     * to shut during the drive joins them ({@link cameShut}); in
     * {@link foldMarks} it ends the drive at `angle-limit`. Returns the creases to hold
     * while the step closes: `held`, or a copy with those creases added.
     */
    private projectShut(move: Float64Array, held: Uint8Array, shut: Uint8Array): Uint8Array {
        const n = this.creaseCount;
        const want = Float64Array.from(move);
        let hold = held;
        for (let pass = 0; pass <= n; pass++) {
            this.project(move, hold);
            let added = false;
            for (let c = 0; c < n; c++) {
                if (hold[c] || !shut[c]) continue;
                const a = this.angle(c);
                if (Math.abs(a + move[c]) <= Math.abs(a)) continue;
                if (hold === held) hold = Uint8Array.from(held);
                hold[c] = 1;
                want[c] = 0;
                added = true;
            }
            if (!added) return hold;
            move.set(want);
        }
        return hold;
    }

    /**
     * Newton iterations on the residual, holding the `held` creases, until
     * every vertex closes to tolerance. Returns whether it got there.
     */
    close(held?: Uint8Array): boolean {
        const n = this.creaseCount;
        const keep = held ?? new Uint8Array(n);
        const zero = new Float64Array(n);
        const start = Float64Array.from(this.delta);
        let closed = false;
        for (let i = 0; i < NEWTON_ITERATIONS; i++) {
            if (this.residualNorm() <= this.tolerance) { closed = true; break; }
            zero.fill(0);
            this.project(zero, keep);
            for (let c = 0; c < n; c++) this.delta[c] += zero[c];
            this.update();
        }
        // The loops close the same with a crease turned a whole turn more
        // or less, and near a flat state Newton may land there: a crease
        // read at 478620° (fold soak), stored so, and dropped as no
        // angle when the model is read back. Each crease keeps the turn
        // nearest the angle it closed from.
        let wrapped = false;
        for (let c = 0; c < n; c++) {
            const d = this.delta[c] - start[c];
            if (Math.abs(d) <= Math.PI) continue;
            this.delta[c] = start[c] + (d - 2 * Math.PI * Math.round(d / (2 * Math.PI)));
            wrapped = true;
        }
        if (wrapped) this.update();
        return closed || this.residualNorm() <= this.tolerance;
    }

    /**
     * The largest rotation (radians) by which any interior vertex's loop of
     * panels fails to close, or a hole's loop fails to close in turn or in
     * place (as a part of the sheet's size).
     */
    residualNorm(): number {
        const r = this.residual();
        let worst = 0;
        for (let i = 0; i < r.length; i += 3) worst = Math.max(worst, hypot3(r[i], r[i + 1], r[i + 2]));
        return worst;
    }

    /**
     * Put every crease at its angle in `angles` (one per
     * crease, radians), each panel carried from the ground through the
     * creases that reach it: positions derived from crease angles
     * (ADR-091), as a fold sequence's step is placed. Returns the closure
     * residual: near zero when the angles are a state the sheet can take.
     */
    pose(angles: Float64Array): number {
        this.sheet.creases.forEach((c, i) => { this.delta[i] = angles[i] - c.angle0; });
        this.update();
        return this.residualNorm();
    }

    /**
     * Lay the sheet flat: every crease to 0, each panel carried back from
     * the ground through the creases that reach it. Exact for a sheet
     * folded from flat; for one whose vertices do not develop (their
     * angles not summing to a full turn), {@link spread} says by how much
     * the panels disagree.
     */
    unfold(): void {
        this.sheet.creases.forEach((c, i) => { this.delta[i] = -c.angle0; });
        this.update();
    }

    /**
     * The sheet's vertices where the folded panels put them, 3 per vertex:
     * each the mean of the places its panels carry it to (they agree to
     * the closure tolerance times the sheet's size).
     */
    positions(): Float64Array {
        const { sheet } = this;
        const out = new Float64Array(sheet.positions.length);
        const count = new Uint16Array(sheet.vertexIds.length);
        const scratch = new Float64Array(3);
        sheet.panelVertices.forEach((_, p) => {
            for (const v of panelLoopVertices(sheet, p)) {
                this.carry(p, v, scratch);
                out[v * 3] += scratch[0];
                out[v * 3 + 1] += scratch[1];
                out[v * 3 + 2] += scratch[2];
                count[v]++;
            }
        });
        for (let v = 0; v < count.length; v++) {
            const k = count[v] || 1;
            out[v * 3] /= k;
            out[v * 3 + 1] /= k;
            out[v * 3 + 2] /= k;
        }
        return out;
    }

    /**
     * The widest disagreement between two panels about where a shared
     * vertex is, in model units. Zero for a closed fold up to rounding.
     */
    spread(): number {
        const { sheet } = this;
        const first = new Float64Array(sheet.positions.length).fill(NaN);
        const scratch = new Float64Array(3);
        let worst = 0;
        sheet.panelVertices.forEach((_, p) => {
            for (const v of panelLoopVertices(sheet, p)) {
                this.carry(p, v, scratch);
                if (Number.isNaN(first[v * 3])) {
                    first.set(scratch, v * 3);
                } else {
                    worst = Math.max(worst, hypot3(
                        scratch[0] - first[v * 3], scratch[1] - first[v * 3 + 1], scratch[2] - first[v * 3 + 2]));
                }
            }
        });
        return worst;
    }

    /**
     * Degrees of freedom here: creases less the rank of the Jacobian,
     * or `null` for a sheet too large to rank densely (over 4M entries).
     */
    degreesOfFreedom(): number | null {
        const rows = this.rows;
        const cols = this.creaseCount;
        if (rows * cols > 4_000_000) return null;
        const m = new Float64Array(rows * cols);
        this.loops.forEach((loop, k) => {
            const w = this.width[k];
            loop.forEach((entry, j) => {
                const e = this.entryStart[k] + j * w;
                for (let d = 0; d < w; d++) m[(this.rowOffset[k] + d) * cols + entry.crease] += this.jacobian[e + d];
            });
        });
        return cols - rankOf(m, rows, cols);
    }

    /** The rigid motion of panel `p` since read time, row-major rotation then translation. */
    panelMotion(p: number): Float64Array {
        return this.motion.subarray(p * 12, p * 12 + 12);
    }

    // ── internals ────────────────────────────────────────────────────────

    /** Where panel `p` carries vertex `v`'s rest position. */
    private carry(p: number, v: number, out: Float64Array): void {
        const m = this.motion;
        const o = p * 12;
        const x = this.sheet.positions[v * 3], y = this.sheet.positions[v * 3 + 1], z = this.sheet.positions[v * 3 + 2];
        out[0] = m[o] * x + m[o + 1] * y + m[o + 2] * z + m[o + 9];
        out[1] = m[o + 3] * x + m[o + 4] * y + m[o + 5] * z + m[o + 10];
        out[2] = m[o + 6] * x + m[o + 7] * y + m[o + 8] * z + m[o + 11];
    }

    /** Recompute every panel's motion from the angles, then the Jacobian. */
    private update(): void {
        const m = this.motion;
        const g = this.ground * 12;
        m.fill(0, g, g + 12);
        m[g] = m[g + 4] = m[g + 8] = 1;
        const r = new Float64Array(9);
        const p = this.sheet.positions;
        for (let i = 1; i < this.order.length; i++) {
            const panel = this.order[i];
            const c = this.treeCrease[panel];
            const parent = this.treeParent[panel] * 12;
            const crease = this.sheet.creases[c];
            rotation(this.axis, c * 3, this.treeSign[panel] * this.delta[c], r);
            // T = T_parent ∘ (x ↦ R (x − o) + o), o on the crease.
            const ox = p[crease.start * 3], oy = p[crease.start * 3 + 1], oz = p[crease.start * 3 + 2];
            const o = panel * 12;
            for (let a = 0; a < 3; a++) {
                for (let b = 0; b < 3; b++) {
                    m[o + a * 3 + b] = m[parent + a * 3] * r[b] + m[parent + a * 3 + 1] * r[3 + b] + m[parent + a * 3 + 2] * r[6 + b];
                }
            }
            // translation: R_parent (o − R o) + t_parent
            const qx = ox - (r[0] * ox + r[1] * oy + r[2] * oz);
            const qy = oy - (r[3] * ox + r[4] * oy + r[5] * oz);
            const qz = oz - (r[6] * ox + r[7] * oy + r[8] * oz);
            for (let a = 0; a < 3; a++) {
                m[o + 9 + a] = m[parent + a * 3] * qx + m[parent + a * 3 + 1] * qy + m[parent + a * 3 + 2] * qz + m[parent + 9 + a];
            }
        }
        // Jacobian entries: each ring member's direction leaving its vertex,
        // turned by the panel before it. Round a hole, also the motion its
        // turn gives the loop's point: ω × (point − crease), both where
        // they stand, over the sheet's size.
        const rings = this.sheet.rings.length;
        const at = new Float64Array(3);
        const ref = new Float64Array(3);
        this.loops.forEach((loop, k) => {
            const w = this.width[k];
            if (w === 6) {
                const first = loop[loop.length - 1].after * 12;
                const h = (k - rings) * 3;
                const x = this.holeRef[h], y = this.holeRef[h + 1], z = this.holeRef[h + 2];
                for (let d = 0; d < 3; d++) ref[d] = m[first + d * 3] * x + m[first + d * 3 + 1] * y + m[first + d * 3 + 2] * z + m[first + 9 + d];
            }
            loop.forEach((entry, j) => {
                const beforePanel = loop[(j + loop.length - 1) % loop.length].after;
                const before = beforePanel * 12;
                const a = entry.crease * 3;
                const dx = entry.dir * this.axis[a], dy = entry.dir * this.axis[a + 1], dz = entry.dir * this.axis[a + 2];
                const e = this.entryStart[k] + j * w;
                const ox = m[before] * dx + m[before + 1] * dy + m[before + 2] * dz;
                const oy = m[before + 3] * dx + m[before + 4] * dy + m[before + 5] * dz;
                const oz = m[before + 6] * dx + m[before + 7] * dy + m[before + 8] * dz;
                this.jacobian[e] = ox;
                this.jacobian[e + 1] = oy;
                this.jacobian[e + 2] = oz;
                if (w === 6) {
                    this.carry(beforePanel, this.sheet.creases[entry.crease].start, at);
                    const rx = ref[0] - at[0], ry = ref[1] - at[1], rz = ref[2] - at[2];
                    const s = 1 / this.sheet.scale;
                    this.jacobian[e + 3] = (oy * rz - oz * ry) * s;
                    this.jacobian[e + 4] = (oz * rx - ox * rz) * s;
                    this.jacobian[e + 5] = (ox * ry - oy * rx) * s;
                }
            });
        });
    }

    /**
     * Each interior vertex's closure error as a rotation vector in model
     * space (3 per vertex): the product of the turns round its ring,
     * which is the identity when the loop closes (Tachi's F = I), as its
     * angle times its axis. (Its skew part alone, `sin θ` times the axis,
     * read a loop that misses by half a turn as closed.)
     */
    private residual(): Float64Array {
        const out = new Float64Array(this.rows);
        const acc = new Float64Array(9);
        const turn = new Float64Array(9);
        const tmp = new Float64Array(9);
        const axis = new Float64Array(3);
        const t = new Float64Array(3);
        const p = this.sheet.positions;
        const rings = this.sheet.rings.length;
        this.loops.forEach((loop, k) => {
            const hole = this.width[k] === 6;
            acc.fill(0);
            acc[0] = acc[4] = acc[8] = 1;
            t.fill(0);
            for (const entry of loop) {
                const a = entry.crease * 3;
                axis[0] = entry.dir * this.axis[a];
                axis[1] = entry.dir * this.axis[a + 1];
                axis[2] = entry.dir * this.axis[a + 2];
                rotation(axis, 0, this.delta[entry.crease], turn);
                if (hole) {
                    // acc ∘ (x ↦ turn (x − o) + o): t += acc (o − turn o).
                    const o = this.sheet.creases[entry.crease].start * 3;
                    const ox = p[o], oy = p[o + 1], oz = p[o + 2];
                    const qx = ox - (turn[0] * ox + turn[1] * oy + turn[2] * oz);
                    const qy = oy - (turn[3] * ox + turn[4] * oy + turn[5] * oz);
                    const qz = oz - (turn[6] * ox + turn[7] * oy + turn[8] * oz);
                    const nx = acc[0] * qx + acc[1] * qy + acc[2] * qz + t[0];
                    const ny = acc[3] * qx + acc[4] * qy + acc[5] * qz + t[1];
                    const nz = acc[6] * qx + acc[7] * qy + acc[8] * qz + t[2];
                    t[0] = nx; t[1] = ny; t[2] = nz;
                }
                multiply(acc, turn, tmp);
                acc.set(tmp);
            }
            // The rotation vector θ·axis (the log of M), in the first panel's rest frame.
            rotationVector(acc, axis);
            const vx = axis[0], vy = axis[1], vz = axis[2];
            const before = loop[loop.length - 1].after * 12;
            const m = this.motion;
            const r = this.rowOffset[k];
            out[r] = m[before] * vx + m[before + 1] * vy + m[before + 2] * vz;
            out[r + 1] = m[before + 3] * vx + m[before + 4] * vy + m[before + 5] * vz;
            out[r + 2] = m[before + 6] * vx + m[before + 7] * vy + m[before + 8] * vz;
            if (hole) {
                // Where the loop carries its point, less the point, over the sheet's size.
                const h = (k - rings) * 3;
                const x = this.holeRef[h], y = this.holeRef[h + 1], z = this.holeRef[h + 2];
                const s = 1 / this.sheet.scale;
                const dx = (acc[0] * x + acc[1] * y + acc[2] * z + t[0] - x) * s;
                const dy = (acc[3] * x + acc[4] * y + acc[5] * z + t[1] - y) * s;
                const dz = (acc[6] * x + acc[7] * y + acc[8] * z + t[2] - z) * s;
                out[r + 3] = m[before] * dx + m[before + 1] * dy + m[before + 2] * dz;
                out[r + 4] = m[before + 3] * dx + m[before + 4] * dy + m[before + 5] * dz;
                out[r + 5] = m[before + 6] * dx + m[before + 7] * dy + m[before + 8] * dz;
            }
        });
        return out;
    }

    /**
     * Replace `move` (the wished-for change, held creases already set) by
     * the change that also keeps every vertex closed and removes the
     * residual: held creases keep their entries, free ones are corrected
     * by the least-norm amount.
     */
    private project(move: Float64Array, held: Uint8Array): void {
        if (this.rows === 0) return;
        const b = this.residual();
        this.applyC(move, b, true);
        const y = this.solveNormal(b, held);
        const t = new Float64Array(this.creaseCount);
        this.applyCT(y, t);
        for (let c = 0; c < t.length; c++) if (!held[c]) move[c] -= t[c];
    }

    /** `out (+)= C x`. */
    private applyC(x: Float64Array, out: Float64Array, add: boolean): void {
        if (!add) out.fill(0);
        this.loops.forEach((loop, k) => {
            const w = this.width[k];
            const r = this.rowOffset[k];
            loop.forEach((entry, j) => {
                const e = this.entryStart[k] + j * w;
                const v = x[entry.crease];
                for (let d = 0; d < w; d++) out[r + d] += this.jacobian[e + d] * v;
            });
        });
    }

    /** `out = Cᵀ y`. */
    private applyCT(y: Float64Array, out: Float64Array): void {
        out.fill(0);
        this.loops.forEach((loop, k) => {
            const w = this.width[k];
            const r = this.rowOffset[k];
            loop.forEach((entry, j) => {
                const e = this.entryStart[k] + j * w;
                let sum = 0;
                for (let d = 0; d < w; d++) sum += this.jacobian[e + d] * y[r + d];
                out[entry.crease] += sum;
            });
        });
    }

    /** Solve `(C_free C_freeᵀ + εI) y = b` directly ({@link SparseNormalSolver}). */
    private solveNormal(b: Float64Array, held: Uint8Array): Float64Array {
        return this.normal.solve(this.jacobian, held, EPSILON, b);
    }
}

/**
 * Watches a drive's accepted steps for creeping: every
 * {@link CREEP_WINDOW} of them, whether any crease has turned further than
 * {@link FOLD_LOCKED_DRIFT} since the window began. With a small `maxStep`
 * a drive advancing steadily could turn less than that in a window, so the
 * bar is also at most a quarter of what the window turns at full steps.
 */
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
 */
class StepSize {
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

class CreepWatch {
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
 * The direction each marked crease asks to fold in (+1 a mountain's sign,
 * −1 a valley's, 0 unmarked), for {@link RigidFoldSolver.drive}'s
 * `prefer`.
 * @internal
 */
export function preferenceFromMarks(sheet: FoldSheet): Float64Array {
    return Float64Array.from(sheet.creases, (c) =>
        c.mark ? (c.mark.kind === 'mountain' ? MOUNTAIN_SIGN : -MOUNTAIN_SIGN) : 0);
}

/** A mark's target fold angle, radians. */
function markTarget(mark: CreaseMark): number {
    return (creaseTargetDegrees(mark) * Math.PI) / 180;
}

/** Panel `p`'s vertices: its outline's, then its holes'. */
function panelLoopVertices(sheet: FoldSheet, p: number): readonly number[] {
    const holes = sheet.panelHoles?.[p];
    return holes && holes.length ? [...sheet.panelVertices[p], ...holes.flat()] : sheet.panelVertices[p];
}

/** `out` = the rotation by `angle` about the unit vector at `axis[o..o+2]` (Rodrigues), row-major. */
function rotation(axis: Float64Array, o: number, angle: number, out: Float64Array): void {
    const x = axis[o], y = axis[o + 1], z = axis[o + 2];
    const c = Math.cos(angle), s = Math.sin(angle), k = 1 - c;
    out[0] = c + x * x * k; out[1] = x * y * k - z * s; out[2] = x * z * k + y * s;
    out[3] = y * x * k + z * s; out[4] = c + y * y * k; out[5] = y * z * k - x * s;
    out[6] = z * x * k - y * s; out[7] = z * y * k + x * s; out[8] = c + z * z * k;
}

/** `out = a b` for row-major 3×3 matrices. */
function multiply(a: Float64Array, b: Float64Array, out: Float64Array): void {
    for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
            out[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
        }
    }
}

/** Rank of a dense row-major matrix, by elimination with partial pivoting. */
function rankOf(m: Float64Array, rows: number, cols: number): number {
    let rank = 0;
    for (let col = 0; col < cols && rank < rows; col++) {
        let pivot = rank;
        for (let r = rank + 1; r < rows; r++) if (Math.abs(m[r * cols + col]) > Math.abs(m[pivot * cols + col])) pivot = r;
        if (Math.abs(m[pivot * cols + col]) < PARAM_RESOLUTION) continue;
        if (pivot !== rank) {
            for (let k = 0; k < cols; k++) {
                const t = m[rank * cols + k];
                m[rank * cols + k] = m[pivot * cols + k];
                m[pivot * cols + k] = t;
            }
        }
        for (let r = rank + 1; r < rows; r++) {
            const f = m[r * cols + col] / m[rank * cols + col];
            if (f === 0) continue;
            for (let k = col; k < cols; k++) m[r * cols + k] -= f * m[rank * cols + k];
        }
        rank++;
    }
    return rank;
}

/**
 * The rotation vector `θ·axis` of the rotation `m` (row-major 3×3), into
 * `out`: the log map, `θ` in `[0, π]` from the trace and the skew part
 * together, and near `θ = π` (where the skew part vanishes) the axis from
 * the symmetric part `(M + I)/2 = a·aᵀ`.
 */
function rotationVector(m: Float64Array, out: Float64Array): void {
    const sx = (m[7] - m[5]) / 2, sy = (m[2] - m[6]) / 2, sz = (m[3] - m[1]) / 2;
    const sin = hypot3(sx, sy, sz);
    const cos = Math.max(-1, Math.min(1, (m[0] + m[4] + m[8] - 1) / 2));
    const theta = Math.atan2(sin, cos);
    if (cos > 0 || sin > Math.SQRT1_2) {
        // Away from a half turn: the skew part's direction is the axis.
        const k = sin > 0 ? theta / sin : 1;
        out[0] = sx * k; out[1] = sy * k; out[2] = sz * k;
        return;
    }
    // Near a half turn: the column of (M + I)/2 with the largest norm is
    // the axis times one of its components; the skew part, while it is
    // not lost, says which way it points.
    let best = 0, bestNorm = -1;
    for (let c = 0; c < 3; c++) {
        const x = (m[c] + (c === 0 ? 1 : 0)) / 2, y = (m[3 + c] + (c === 1 ? 1 : 0)) / 2, z = (m[6 + c] + (c === 2 ? 1 : 0)) / 2;
        const norm = hypot3(x, y, z);
        if (norm > bestNorm) { bestNorm = norm; best = c; }
    }
    let ax = (m[best] + (best === 0 ? 1 : 0)) / 2, ay = (m[3 + best] + (best === 1 ? 1 : 0)) / 2, az = (m[6 + best] + (best === 2 ? 1 : 0)) / 2;
    const len = hypot3(ax, ay, az);
    ax /= len; ay /= len; az /= len;
    if (ax * sx + ay * sy + az * sz < 0) { ax = -ax; ay = -ay; az = -az; }
    out[0] = ax * theta; out[1] = ay * theta; out[2] = az * theta;
}
