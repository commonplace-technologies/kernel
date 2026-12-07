/**
 * Folding with flex: a sheet whose edges may stretch or shrink a little
 * as it folds, up to a material's `allowedStrain` (the same fraction as
 * `SheetStock.allowedStrain`; 0.002 is 0.2 %). Paper gives more than
 * sheet metal; neither gives none, and a pattern that locks rigid (a
 * pleated hypar, Demaine et al. 2011) folds further on a little give.
 *
 * {@link RigidFoldSolver} keeps every panel rigid and solves for crease
 * angles. Here the unknowns are the sheet's vertex positions, so a panel
 * may change shape, and the model is a bar framework, as Origami
 * Simulator's (Ghassaei et al., 7OSME 2018) is, but with the material's
 * limit as a hard cap and not a spring:
 *
 * - a **flexible edge** (every panel on it a triangle) carries a strain
 *   `s = ℓ/L − 1` against its rest length `L` (its length in the flat
 *   sheet). Strain costs energy `½ Σ s²`, so the sheet stretches only
 *   where folding needs it, and `|s|` never passes the allowed strain;
 * - a panel of four corners or more stays rigid and flat (bars between
 *   three anchor corners and from them to every other corner, and each
 *   further corner in the anchors' plane);
 * - the driven creases reach their angles exactly; a crease never folds
 *   through itself (past ±180°, held shut there instead).
 *
 * **A step** moves the driven angles (or the progress towards the marks)
 * a little, then (1) takes Gauss–Newton steps on the strain energy with
 * the hard conditions as heavy penalties, and (2) projects onto the hard
 * conditions exactly by least-norm Newton steps, the edges at their cap
 * held there (an active set). Both solve sparse normal equations
 * ({@link SparseNormalSolver}). A step that will not project is halved; a
 * drive that cannot move at all is `locked`, as the rigid solver's.
 *
 * At allowed strain 0 the Fold verb uses {@link RigidFoldSolver}, so
 * nothing about a rigid fold changes.
 *
 * Pure arithmetic on typed arrays: nothing here reads or writes the model.
 *
 * @module
 */
import { creaseTargetDegrees } from './CreaseMark';
import { MOUNTAIN_SIGN, type FoldSheet } from './FoldSheet';
import type { FoldDriveResult } from './RigidFoldSolver';
import { SparseNormalSolver } from './NormalSolve';
import { FOLD_CLOSURE, FOLD_LOCKED_DRIFT, FOLD_MIN_STEP } from '../math/tolerances/folding';
import { PARAM_RESOLUTION, UNIT_ZERO } from '../math/tolerances/basis';

/**
 * Settings for {@link FlexFoldSolver}.
 * @internal
 */
export interface FlexFoldOptions {
    /** The ground panel, which never moves. Default 0. */
    readonly ground?: number;
    /** The largest strain any flexible edge may take, stretched or squeezed: a fraction, above 0 and below 1. */
    readonly allowedStrain: number;
    /**
     * The strain edge `a`–`b` (vertex indices) already carries as the
     * sheet is read, from an earlier flexible fold; 0 when it carries
     * none. Its rest length is its length now over `1 + strain`.
     */
    readonly strainOf?: (a: number, b: number) => number;
    /** The largest change of a driven angle in one step, radians. Default 2°. */
    readonly maxStep?: number;
    /** Whether the sheet at `positions` (model units, 3 per vertex) may not be reached (`PanelContact.step`). */
    readonly blocked?: (positions: Float64Array) => boolean;
    /** Where `blocked` now measures from: the function returned goes back there (`PanelContact.mark`). */
    readonly blockedMark?: () => () => void;
}

const DEFAULT_MAX_STEP = (2 * Math.PI) / 180;
/** The weight of a hard condition while the energy is lowered; the projection then meets it exactly. */
const HARD_WEIGHT = 1 / Math.sqrt(UNIT_ZERO) / 1e3; // 1e3
/**
 * The weight pulling a marked crease towards its share of the progress
 * (per radian; strain weighs 1). Light, so the sheet folds as its
 * mechanism lets it and strains only where the progress needs it: at 1
 * a pleated hypar bay locked at half the progress it reaches rigid, and
 * at 0.1 a 3 × 3 grid of bays strained to a 5 % cap by 50° of progress
 * on a path that folds rigid to contact.
 */
const MARK_WEIGHT = 0.01;
/** The weight nudging a free marked crease its mark's way as a drive leaves flat (first iteration of a step only). */
const PREFER_WEIGHT = 0.1;
/**
 * The farthest one energy step moves any vertex, as a part of the
 * sheet's size. Unbounded, the first step off flat leapt to a strained
 * branch the cap then held (a 3 × 3 hypar grid at its cap by 10°).
 */
const GN_TRUST = 0.02;
/** The weight pulling a whole state's creases towards their step's angles (per radian; strain weighs 1). */
const PULL_WEIGHT = 1;
/** A pulled step must bring the farthest crease this part of the step closer to its angle, or it is refused. */
const PULL_PROGRESS = 0.1;
/** How far from a whole state's angles the pull hands over to driving them exact. */
const POLISH = DEFAULT_MAX_STEP;
/** Damping of the energy steps: the sheet's mechanisms cost no energy to first order. */
const ENERGY_DAMPING = PARAM_RESOLUTION;
/** Damping of the projection's least-norm steps: the least, and the first tried (Levenberg–Marquardt). */
const PROJECT_DAMPING = UNIT_ZERO;
const PROJECT_START_DAMPING = PARAM_RESOLUTION;
/** How closely the hard conditions are met (radians, strains, parts of the sheet's size). */
const PROJECT_TOLERANCE = FOLD_CLOSURE;
const ENERGY_ITERATIONS = 40;
const PROJECT_ITERATIONS = 60;
/** A crease may read this far past ±180° and still be shut, not folded through itself. */
const SHUT_SLACK = UNIT_ZERO;

/** One residual's entries: the vertices it reads (repeats allowed) and, per free entry, its slot, axis and variable. */
interface Pattern {
    /** Start of each residual's free entries. */
    readonly start: Int32Array;
    /** Each free entry: the slot (index into the residual's vertex list), axis, and variable. */
    readonly slot: Int32Array;
    readonly axis: Int32Array;
    readonly variable: Int32Array;
}

/** The role a crease's angle plays in a step. */
const Role = { Free: 0, Driven: 1, Shut: 2, Mark: 3, Prefer: 4, Pull: 5 } as const;
type Role = (typeof Role)[keyof typeof Role];

/**
 * Flexible folding of one sheet.
 * @internal
 */
export class FlexFoldSolver {
    readonly sheet: FoldSheet;
    readonly ground: number;
    readonly allowedStrain: number;
    /** Each crease's fold angle minus its angle when the sheet was read. */
    readonly delta: Float64Array;
    private readonly maxStep: number;
    private readonly blocked?: (positions: Float64Array) => boolean;
    private readonly blockedMark?: () => () => void;
    /** Positions now, model units, 3 per vertex. */
    private readonly x: Float64Array;
    private readonly scale: number;
    /** Each vertex's first variable, or −1 for a vertex of the ground panel. */
    private readonly varOf: Int32Array;
    private readonly variables: number;
    /** Bars: ends, rest length, whether flexible. */
    private readonly barA: Int32Array;
    private readonly barB: Int32Array;
    private readonly rest: Float64Array;
    private readonly flexible: Uint8Array;
    /** Bars by their ends' key, for {@link strainOfEdge}. */
    private readonly barByKey: Map<number, number>;
    /** Planarity conditions: the corner, the three anchors, and the anchors' cross product's length at rest. */
    private readonly planeV: Int32Array;
    private readonly planeNorm: Float64Array;
    /** Each crease's 8 vertices: start, end, its out panel's anchors, its in panel's anchors. */
    private readonly creaseVerts: Int32Array;
    /** Each crease's angle now, unwrapped from read time. */
    private readonly cur: Float64Array;
    /** Marked creases: sign (+1 mountain) and target magnitude, radians; 0 unmarked. */
    private readonly markSign: Float64Array;
    private readonly markTarget: Float64Array;
    private readonly markTotal: number;
    /** The marked creases, in order. */
    private readonly marked: Int32Array;

    private readonly gn: { readonly pattern: Pattern; readonly solver: SparseNormalSolver; readonly values: Float64Array; readonly r: Float64Array; readonly skip: Uint8Array };
    private readonly proj: { readonly pattern: Pattern; readonly solver: SparseNormalSolver; readonly values: Float64Array; readonly h: Float64Array };
    /** Per step: each flexible bar's cap (+1 or −1 when held at ±ε), each crease's role and target. */
    private readonly cap: Int8Array;
    private readonly role: Uint8Array;
    private readonly target: Float64Array;
    /** In a progress drive, the progress the step must reach; NaN otherwise. */
    private goal = NaN;

    constructor(sheet: FoldSheet, options: FlexFoldOptions) {
        if (!(options.allowedStrain > 0 && options.allowedStrain < 1)) throw new RangeError('FlexFoldSolver: allowedStrain must be above 0 and below 1.');
        this.sheet = sheet;
        this.ground = options.ground ?? 0;
        this.allowedStrain = options.allowedStrain;
        this.maxStep = options.maxStep ?? DEFAULT_MAX_STEP;
        this.blocked = options.blocked;
        this.blockedMark = options.blockedMark;
        this.scale = sheet.scale;
        const nv = sheet.vertexIds.length;
        this.x = Float64Array.from(sheet.positions);
        this.delta = new Float64Array(sheet.creases.length);

        const fixed = new Uint8Array(nv);
        for (const v of loopVertices(sheet, this.ground)) fixed[v] = 1;
        this.varOf = new Int32Array(nv).fill(-1);
        let nvar = 0;
        for (let v = 0; v < nv; v++) if (!fixed[v]) { this.varOf[v] = nvar; nvar += 3; }
        this.variables = nvar;

        // Which edges are flexible: every panel on them a triangle.
        const key = (a: number, b: number) => (a < b ? a * nv + b : b * nv + a);
        const onPolygon = new Set<number>();
        sheet.panelVertices.forEach((loop, p) => {
            if (loop.length === 3 && !(sheet.panelHoles[p]?.length)) return;
            for (const l of [loop, ...(sheet.panelHoles[p] ?? [])]) for (let k = 0; k < l.length; k++) onPolygon.add(key(l[k], l[(k + 1) % l.length]));
        });
        const barA: number[] = [], barB: number[] = [], flex: number[] = [];
        this.barByKey = new Map();
        const addBar = (a: number, b: number, flexibleBar: boolean) => {
            const k = key(a, b);
            if (this.barByKey.has(k)) return;
            this.barByKey.set(k, barA.length);
            barA.push(a); barB.push(b); flex.push(flexibleBar ? 1 : 0);
        };
        const planes: number[] = [];
        const planeNorm: number[] = [];
        const anchors: (readonly [number, number, number])[] = [];
        sheet.panelVertices.forEach((loop, p) => {
            const anchor = anchorsOf(sheet, p);
            anchors.push(anchor);
            if (loop.length === 3 && !(sheet.panelHoles[p]?.length)) {
                for (let k = 0; k < 3; k++) addBar(loop[k], loop[(k + 1) % 3], !onPolygon.has(key(loop[k], loop[(k + 1) % 3])));
                return;
            }
            const [a, b, c] = anchor;
            addBar(a, b, false); addBar(b, c, false); addBar(a, c, false);
            const n = cross3(sheet.positions, a, b, c);
            for (const v of loopVertices(sheet, p)) {
                if (v === a || v === b || v === c) continue;
                addBar(v, a, false); addBar(v, b, false);
                planes.push(v, a, b, c);
                planeNorm.push(Math.hypot(n[0], n[1], n[2]));
            }
        });
        this.barA = Int32Array.from(barA);
        this.barB = Int32Array.from(barB);
        this.flexible = Uint8Array.from(flex);
        this.rest = new Float64Array(barA.length);
        for (let i = 0; i < barA.length; i++) {
            const l = dist(this.x, barA[i], barB[i]);
            const s = this.flexible[i] ? options.strainOf?.(barA[i], barB[i]) ?? 0 : 0;
            this.rest[i] = l / (1 + s);
        }
        this.planeV = Int32Array.from(planes);
        this.planeNorm = Float64Array.from(planeNorm);

        const nc = sheet.creases.length;
        this.creaseVerts = new Int32Array(nc * 8);
        sheet.creases.forEach((c, i) => {
            this.creaseVerts.set([c.start, c.end, ...anchors[c.out], ...anchors[c.in]], i * 8);
        });
        this.cur = new Float64Array(nc);
        sheet.creases.forEach((c, i) => { this.cur[i] = c.angle0 + wrap(this.rawAngle(i) - c.angle0); });
        this.markSign = new Float64Array(nc);
        this.markTarget = new Float64Array(nc);
        let total = 0;
        sheet.creases.forEach((c, i) => {
            if (!c.mark) return;
            this.markSign[i] = c.mark.kind === 'mountain' ? MOUNTAIN_SIGN : -MOUNTAIN_SIGN;
            this.markTarget[i] = (creaseTargetDegrees(c.mark) * Math.PI) / 180;
            total += this.markTarget[i];
        });
        this.markTotal = total;
        this.cap = new Int8Array(barA.length);
        this.role = new Uint8Array(nc);
        this.target = new Float64Array(nc);

        // Residuals, energy side: bars (strain, or a rigid bar's penalty),
        // caps (one per bar), planes, creases.
        const nb = barA.length, np = planeNorm.length;
        const residualVerts: number[][] = [];
        for (let i = 0; i < nb; i++) residualVerts.push([barA[i], barB[i]]);
        for (let i = 0; i < nb; i++) residualVerts.push([barA[i], barB[i]]);
        for (let i = 0; i < np; i++) residualVerts.push([planes[i * 4], planes[i * 4 + 1], planes[i * 4 + 2], planes[i * 4 + 3]]);
        for (let i = 0; i < nc; i++) residualVerts.push([...this.creaseVerts.subarray(i * 8, i * 8 + 8)]);
        const gnPattern = patternOf(residualVerts, this.varOf);
        const gnCount = residualVerts.length;
        this.gn = {
            pattern: gnPattern,
            solver: new SparseNormalSolver(nvar, gnCount, gnPattern.variable, rowsOf(gnPattern, gnCount)),
            values: new Float64Array(gnPattern.slot.length),
            r: new Float64Array(gnCount),
            skip: new Uint8Array(gnCount),
        };
        // Projection side: bars, planes, creases, then the progress row.
        const projVerts: number[][] = [];
        for (let i = 0; i < nb; i++) projVerts.push([barA[i], barB[i]]);
        for (let i = 0; i < np; i++) projVerts.push([planes[i * 4], planes[i * 4 + 1], planes[i * 4 + 2], planes[i * 4 + 3]]);
        for (let i = 0; i < nc; i++) projVerts.push([...this.creaseVerts.subarray(i * 8, i * 8 + 8)]);
        const markedVerts: number[] = [];
        const marked: number[] = [];
        for (let i = 0; i < nc; i++) if (this.markSign[i]) { marked.push(i); markedVerts.push(...this.creaseVerts.subarray(i * 8, i * 8 + 8)); }
        this.marked = Int32Array.from(marked);
        projVerts.push(markedVerts);
        const projPattern = patternOf(projVerts, this.varOf);
        this.proj = {
            pattern: projPattern,
            solver: new SparseNormalSolver(projVerts.length, nvar, rowsOf(projPattern, projVerts.length), projPattern.variable),
            values: new Float64Array(projPattern.slot.length),
            h: new Float64Array(projVerts.length),
        };
    }

    /** The number of creases. */
    get creaseCount(): number {
        return this.sheet.creases.length;
    }

    /** Crease `c`'s fold angle now, radians (positive is a mountain). */
    angle(c: number): number {
        return this.cur[c];
    }

    /** The sheet's vertices now, 3 per vertex, model units. */
    positions(): Float64Array {
        return Float64Array.from(this.x);
    }

    /** The strain of edge `a`–`b` (vertex indices) now, or null when it is no panel side or diagonal. */
    strainOfEdge(a: number, b: number): number | null {
        const nv = this.sheet.vertexIds.length;
        const i = this.barByKey.get(a < b ? a * nv + b : b * nv + a);
        return i === undefined ? null : dist(this.x, a, b) / this.rest[i] - 1;
    }

    /** The largest strain (stretch or squeeze, as a fraction) of any edge now. */
    worstStrain(): number {
        let worst = 0;
        for (let i = 0; i < this.rest.length; i++) worst = Math.max(worst, Math.abs(dist(this.x, this.barA[i], this.barB[i]) / this.rest[i] - 1));
        return worst;
    }

    /** Not kept: a flexible fold's panels are straight-sided and placed by their corners. */
    panelMotion(_p: number): Float64Array {
        throw new Error('FlexFoldSolver: panels are placed by their corners; a panel with a curved side does not flex.');
    }

    /**
     * How far the marked creases have folded towards their marks, 0 to 1
     * (`RigidFoldSolver.markProgress`'s measure). `null` when none is marked.
     */
    markProgress(): number | null {
        if (this.markTotal <= 0) return null;
        let done = 0;
        for (let i = 0; i < this.cur.length; i++) done += this.markSign[i] * this.cur[i];
        return done / this.markTotal;
    }

    /**
     * Fold until each crease in `targets` (crease index → angle, radians)
     * reaches its angle, the rest moving as the sheet's least strain
     * makes them. `prefer` (a weight per crease) nudges free creases a
     * mark's way as the sheet leaves flat.
     */
    drive(targets: ReadonlyMap<number, number>, prefer?: Float64Array): FoldDriveResult {
        const n = this.creaseCount;
        for (const [c, t] of targets) {
            if (!(Number.isInteger(c) && c >= 0 && c < n)) throw new RangeError(`FlexFoldSolver.drive: ${c} is not a crease of the sheet.`);
            if (!Number.isFinite(t)) throw new RangeError(`FlexFoldSolver.drive: crease ${c}'s target ${t} is not a finite angle.`);
        }
        const left = () => {
            let remaining = 0;
            for (const [c, t] of targets) remaining = Math.max(remaining, Math.abs(t - this.cur[c]));
            return remaining;
        };
        const aim = (role: Role) => (step: number, remaining: number) => {
            const k = Math.min(1, step / remaining);
            this.role.fill(Role.Free);
            for (const [c, t] of targets) { this.role[c] = role; this.target[c] = this.cur[c] + (t - this.cur[c]) * k; }
            if (prefer) {
                for (let c = 0; c < n; c++) {
                    if (this.role[c] !== Role.Free || !prefer[c]) continue;
                    this.role[c] = Role.Prefer;
                    this.target[c] = this.cur[c] + prefer[c] * Math.min(step, remaining);
                }
            }
            this.goal = NaN;
        };
        // Far from the targets the angles are pulled, not held: the sheet
        // takes the least-strain way there (from flat, a straight line in
        // angles is far from one: held exact, a 3 × 3 grid of hypar bays
        // strained to its cap at the first step), then the last stretch
        // is driven exact. Where the pull stops short, the straight line
        // is tried from the start too, and the drive that got closer kept:
        // between close states (a crumple's stages) it is the way clear of
        // the paper.
        const exact = () => this.run(() => { const r = left(); return r <= FOLD_CLOSURE ? null : r; }, aim(Role.Driven));
        if (left() <= POLISH) return exact();
        const start = this.keep();
        const soft = this.run(() => { const r = left(); return r <= POLISH ? null : r; }, aim(Role.Pull), left);
        if (soft.outcome === 'reached') return exact();
        const pulled = this.keep(), pulledGap = left();
        start();
        const straight = exact();
        if (straight.outcome === 'reached' || left() <= pulledGap) return straight;
        pulled();
        return this.result(soft.outcome, soft.steps);
    }

    /**
     * Fold every marked crease together towards its mark until
     * {@link markProgress} is `fraction`; unmarked creases move as the
     * least strain makes them.
     */
    foldMarks(fraction: number): FoldDriveResult {
        const goal = Math.min(1, Math.max(0, fraction));
        let largest = 0;
        for (let i = 0; i < this.cur.length; i++) largest = Math.max(largest, this.markTarget[i]);
        return this.run(() => {
            const p = this.markProgress();
            if (p === null || Math.abs(goal - p) <= PARAM_RESOLUTION) return null;
            return Math.abs(goal - p) * largest;
        }, (step, remaining) => {
            const p = this.markProgress()!;
            const next = p + (goal - p) * Math.min(1, step / remaining);
            this.role.fill(Role.Free);
            for (let c = 0; c < this.cur.length; c++) {
                if (!this.markSign[c]) continue;
                this.role[c] = Role.Mark;
                this.target[c] = this.markSign[c] * this.markTarget[c] * next;
            }
            this.goal = next;
        });
    }

    // ── internals ────────────────────────────────────────────────────────

    /**
     * The drive loop both drives share: `remaining` says how far there is
     * to go (null: there), `aim` sets the step's roles and targets. With
     * `gap`, a step that does not bring it down by part of the step
     * ({@link PULL_PROGRESS}) is refused like one that fails.
     */
    private run(remaining: () => number | null, aim: (step: number, remaining: number) => void, gap?: () => number): FoldDriveResult {
        let step = this.maxStep;
        let steps = 0;
        const savedX = new Float64Array(this.x.length);
        const savedCur = new Float64Array(this.cur.length);
        const start = Float64Array.from(this.cur);
        let window = 0;
        let touched = false;
        for (let guard = 0; guard < 100000; guard++) {
            const left = remaining();
            if (left === null) return this.result('reached', steps);
            aim(step, left);
            savedX.set(this.x);
            savedCur.set(this.cur);
            const ok = this.solveStep() && (!gap || gap() < left - step * PULL_PROGRESS);
            const contact = ok && this.blocked?.(this.x) === true;
            if (!ok || contact) {
                this.x.set(savedX);
                this.cur.set(savedCur);
                touched ||= contact;
                if (step > FOLD_MIN_STEP) { step /= 2; continue; }
                if (touched) return this.result('contact', steps);
                return this.result(this.anyShut() ? 'angle-limit' : 'locked', steps);
            }
            steps++;
            touched = false;
            step = Math.min(this.maxStep, step * 2);
            // A drive creeping against a lock: in 256 steps no crease turned further than the drift bar.
            if (++window >= 256) {
                let moved = 0;
                for (let c = 0; c < this.cur.length; c++) moved = Math.max(moved, Math.abs(this.cur[c] - start[c]));
                start.set(this.cur);
                window = 0;
                if (moved < Math.min(FOLD_LOCKED_DRIFT, 64 * this.maxStep)) return this.result('locked', steps);
            }
        }
        return this.result('locked', steps);
    }

    /** The sheet as it stands (and where contact measures from); the function returned goes back there. */
    private keep(): () => void {
        const x = Float64Array.from(this.x), cur = Float64Array.from(this.cur);
        const contact = this.blockedMark?.();
        return () => { this.x.set(x); this.cur.set(cur); contact?.(); };
    }

    private result(outcome: FoldDriveResult['outcome'], steps: number): FoldDriveResult {
        this.sheet.creases.forEach((c, i) => { this.delta[i] = this.cur[i] - c.angle0; });
        return { outcome, steps, residual: this.hardResidual() };
    }

    /** Whether any crease is held shut at ±180°. */
    private anyShut(): boolean {
        for (let c = 0; c < this.cur.length; c++) if (Math.PI - Math.abs(this.cur[c]) <= FOLD_MIN_STEP) return true;
        return false;
    }

    /** One step to the targets {@link aim} set: lower the energy, then meet the hard conditions. */
    private solveStep(): boolean {
        this.cap.fill(0);
        for (let it = 0; it < ENERGY_ITERATIONS; it++) {
            if (!this.energyStep(it === 0)) break;
        }
        // The prefer nudge only chooses a branch; it is no condition.
        for (let c = 0; c < this.role.length; c++) if (this.role[c] === Role.Prefer) this.role[c] = Role.Free;
        return this.project();
    }

    /** One damped Gauss–Newton step on the energy; false when it no longer moves. */
    private energyStep(first: boolean): boolean {
        const before = this.fillEnergy(first);
        const { pattern, solver, values, r, skip } = this.gn;
        const b = new Float64Array(this.variables);
        for (let k = 0; k < r.length; k++) {
            if (skip[k]) continue;
            for (let e = pattern.start[k]; e < pattern.start[k + 1]; e++) b[pattern.variable[e]] -= values[e] * r[k];
        }
        const d = solver.solve(values, skip, ENERGY_DAMPING, b);
        if (!Number.isNaN(this.goal)) this.holdProgress(d);
        let largest = 0;
        for (let i = 0; i < d.length; i++) largest = Math.max(largest, Math.abs(d[i]));
        if (largest * this.scale <= UNIT_ZERO * this.scale) return false;
        if (largest > GN_TRUST) { const f = GN_TRUST / largest; for (let i = 0; i < d.length; i++) d[i] *= f; largest = GN_TRUST; }
        const save = Float64Array.from(this.x);
        const saveCur = Float64Array.from(this.cur);
        for (let t = 1; t >= 1 / 64; t /= 2) {
            this.apply(d, t);
            const after = this.energy(first);
            if (after <= before) return largest * t > PARAM_RESOLUTION;
            this.x.set(save);
            this.cur.set(saveCur);
        }
        return false;
    }

    /**
     * Make the energy step `d` keep the progress to first order: the
     * progress row is dense (every marked crease), so it is not one of
     * the step's sparse rows but a constraint on it, by the factor already
     * made: `d ← d − v (gᵀd + r) / (gᵀv)`, `v = A⁻¹g`, with `g` the
     * progress's gradient and `r` its miss. Without it the energy steps
     * left the progress to the projection, whose least-norm steps strain
     * the sheet freely (a 3 × 3 grid of hypar bays reached its strain cap
     * at a 30° fold that folds rigid).
     */
    private holdProgress(d: Float64Array): void {
        const g = new Float64Array(this.variables);
        const grad = new Float64Array(24);
        const cv = this.creaseVerts;
        for (const c of this.marked) {
            this.angleGradient(c, grad);
            const w = (this.markSign[c] / this.markTotal) * this.scale;
            for (let slot = 0; slot < 8; slot++) {
                const j = this.varOf[cv[c * 8 + slot]];
                if (j < 0) continue;
                g[j] += w * grad[slot * 3]; g[j + 1] += w * grad[slot * 3 + 1]; g[j + 2] += w * grad[slot * 3 + 2];
            }
        }
        const v = this.gn.solver.resolve(g);
        let gd = 0, gv = 0;
        for (let i = 0; i < g.length; i++) { gd += g[i] * d[i]; gv += g[i] * v[i]; }
        if (!(gv > 0)) return;
        const k = (gd + this.markProgress()! - this.goal) / gv;
        for (let i = 0; i < d.length; i++) d[i] -= v[i] * k;
    }

    /** `x += t·scale·d` over the free variables, the angles following. */
    private apply(d: Float64Array, t: number): void {
        const nv = this.varOf.length;
        for (let v = 0; v < nv; v++) {
            const j = this.varOf[v];
            if (j < 0) continue;
            this.x[v * 3] += t * this.scale * d[j];
            this.x[v * 3 + 1] += t * this.scale * d[j + 1];
            this.x[v * 3 + 2] += t * this.scale * d[j + 2];
        }
        for (let c = 0; c < this.cur.length; c++) this.cur[c] += wrap(this.rawAngle(c) - this.cur[c]);
    }

    /** The energy the Gauss–Newton steps lower, without filling Jacobians. */
    private energy(first: boolean): number {
        return this.fillEnergy(first, false);
    }

    /**
     * Fill the energy side's residuals (and, with `jacobian`, their
     * gradients, scaled to the sheet's size) and return the energy.
     */
    private fillEnergy(first: boolean, jacobian = true): number {
        const { pattern, values, r, skip } = this.gn;
        const nb = this.rest.length, np = this.planeNorm.length;
        const eps = this.allowedStrain;
        const g = new Float64Array(24);
        let energy = 0;
        const put = (k: number, w: number, value: number, slots: number) => {
            r[k] = w * value;
            energy += 0.5 * r[k] * r[k];
            if (!jacobian) return;
            for (let e = pattern.start[k]; e < pattern.start[k + 1]; e++) {
                const s = pattern.slot[e];
                values[e] = s < slots ? w * this.scale * g[s * 3 + pattern.axis[e]] : 0;
            }
        };
        for (let i = 0; i < nb; i++) {
            const s = this.barStrain(i, g);
            skip[i] = 0;
            put(i, this.flexible[i] ? 1 : HARD_WEIGHT, s, 2);
            const over = this.flexible[i] ? Math.abs(s) - eps : 0;
            skip[nb + i] = over > 0 ? 0 : 1;
            if (over > 0) put(nb + i, HARD_WEIGHT, s - Math.sign(s) * eps, 2);
            else r[nb + i] = 0;
        }
        for (let i = 0; i < np; i++) {
            const k = 2 * nb + i;
            skip[k] = 0;
            put(k, HARD_WEIGHT, this.planeValue(i, g), 4);
        }
        for (let c = 0; c < this.cur.length; c++) {
            const k = 2 * nb + np + c;
            const role = this.shutRole(c);
            const w = role === Role.Driven || role === Role.Shut ? HARD_WEIGHT : role === Role.Mark ? MARK_WEIGHT : role === Role.Pull ? PULL_WEIGHT : role === Role.Prefer && first ? PREFER_WEIGHT : 0;
            skip[k] = w > 0 ? 0 : 1;
            if (w === 0) { r[k] = 0; continue; }
            this.angleGradient(c, g);
            const t = role === Role.Shut ? Math.sign(this.cur[c]) * Math.PI : this.target[c];
            put(k, w, this.cur[c] - t, 8);
        }
        if (!Number.isNaN(this.goal)) energy += 0.5 * (HARD_WEIGHT * (this.markProgress()! - this.goal)) ** 2;
        return energy;
    }

    /** A crease's role this iteration: past ±180° it is held shut whatever it was. */
    private shutRole(c: number): Role {
        if (Math.abs(this.cur[c]) > Math.PI + SHUT_SLACK && this.role[c] !== Role.Driven) this.role[c] = Role.Shut;
        return this.role[c] as Role;
    }

    /**
     * Least-norm Newton steps onto the hard conditions: rigid bars, planes,
     * driven and shut creases, flexible bars at their cap, the progress.
     * True when they are met.
     */
    private project(): boolean {
        const { pattern, solver, values, h } = this.proj;
        const nb = this.rest.length, np = this.planeNorm.length, nc = this.cur.length;
        const eps = this.allowedStrain;
        const g = new Float64Array(24);
        const fill = (k: number, value: number, slots: number) => {
            h[k] = value;
            for (let e = pattern.start[k]; e < pattern.start[k + 1]; e++) {
                const s = pattern.slot[e];
                values[e] = s < slots ? this.scale * g[s * 3 + pattern.axis[e]] : 0;
            }
        };
        const zero = (k: number) => {
            h[k] = 0;
            for (let e = pattern.start[k]; e < pattern.start[k + 1]; e++) values[e] = 0;
        };
        // Levenberg–Marquardt on the projection: the hard rows of a large
        // sheet driven whole (every crease) are nearly dependent, and plain
        // Newton at the least damping overshot to NaN (a 3 × 3 hypar grid).
        let mu = PROJECT_START_DAMPING;
        let best = Infinity;
        const bestCap = new Int8Array(this.cap.length);
        let retried = false;
        const bestX = new Float64Array(this.x.length);
        const bestCur = new Float64Array(this.cur.length);
        for (let it = 0; it <= PROJECT_ITERATIONS; it++) {
            let worst = 0;
            for (let i = 0; i < nb; i++) {
                const s = this.barStrain(i, g);
                if (this.flexible[i] && !this.cap[i] && Math.abs(s) > eps) this.cap[i] = s > 0 ? 1 : -1;
                if (!this.flexible[i]) fill(i, s, 2);
                else if (this.cap[i]) fill(i, s - this.cap[i] * eps, 2);
                else { zero(i); continue; }
                worst = Math.max(worst, Math.abs(h[i]));
            }
            for (let i = 0; i < np; i++) {
                fill(nb + i, this.planeValue(i, g), 4);
                worst = Math.max(worst, Math.abs(h[nb + i]));
            }
            for (let c = 0; c < nc; c++) {
                const k = nb + np + c;
                const role = this.shutRole(c);
                if (role !== Role.Driven && role !== Role.Shut) { zero(k); continue; }
                this.angleGradient(c, g);
                fill(k, this.cur[c] - (role === Role.Shut ? Math.sign(this.cur[c]) * Math.PI : this.target[c]), 8);
                worst = Math.max(worst, Math.abs(h[k]));
            }
            const kp = nb + np + nc;
            if (Number.isNaN(this.goal)) {
                zero(kp);
            } else {
                // d(progress) = Σ sign·dθ / total; the row's slots are the marked creases' 8 each, in order.
                h[kp] = this.markProgress()! - this.goal;
                let at = -1;
                for (let e = pattern.start[kp]; e < pattern.start[kp + 1]; e++) {
                    const m = pattern.slot[e] >> 3;
                    if (m !== at) { at = m; this.angleGradient(this.marked[m], g); }
                    values[e] = (this.markSign[this.marked[m]] / this.markTotal) * this.scale * g[(pattern.slot[e] & 7) * 3 + pattern.axis[e]];
                }
                worst = Math.max(worst, Math.abs(h[kp]));
            }
            if (worst <= PROJECT_TOLERANCE) return this.capsHold();
            let ss = 0;
            for (let k = 0; k < h.length; k++) ss += h[k] * h[k];
            if (retried) {
                retried = false;
            } else if (!(ss < best)) {
                // The last step made it worse: back, and damp harder.
                if (best === Infinity || mu > 1) return false;
                this.x.set(bestX);
                this.cur.set(bestCur);
                this.cap.set(bestCap);
                mu *= 100;
                retried = true;
                continue;
            } else {
                best = ss;
                bestX.set(this.x);
                bestCur.set(this.cur);
                bestCap.set(this.cap);
                mu = Math.max(PROJECT_DAMPING, mu / 10);
            }
            if (it === PROJECT_ITERATIONS) return false;
            const y = solver.solve(values, null, mu, h);
            const d = new Float64Array(this.variables);
            for (let k = 0; k < h.length; k++) {
                if (y[k] === 0) continue;
                for (let e = pattern.start[k]; e < pattern.start[k + 1]; e++) d[pattern.variable[e]] -= values[e] * y[k];
            }
            this.apply(d, 1);
        }
        return false;
    }

    /** Whether every flexible bar is within its cap (to the projection's tolerance). */
    private capsHold(): boolean {
        const g = new Float64Array(6);
        for (let i = 0; i < this.rest.length; i++) {
            if (this.flexible[i] && Math.abs(this.barStrain(i, g)) > this.allowedStrain + PROJECT_TOLERANCE) return false;
        }
        return true;
    }

    /** The largest miss of any hard condition, for the drive's result. */
    private hardResidual(): number {
        const g = new Float64Array(24);
        let worst = 0;
        for (let i = 0; i < this.rest.length; i++) if (!this.flexible[i]) worst = Math.max(worst, Math.abs(this.barStrain(i, g)));
        for (let i = 0; i < this.planeNorm.length; i++) worst = Math.max(worst, Math.abs(this.planeValue(i, g)));
        return worst;
    }

    /** Bar `i`'s strain, its gradient into `g` (slots 0, 1). */
    private barStrain(i: number, g: Float64Array): number {
        const a = this.barA[i] * 3, b = this.barB[i] * 3, x = this.x;
        const dx = x[b] - x[a], dy = x[b + 1] - x[a + 1], dz = x[b + 2] - x[a + 2];
        const l = Math.hypot(dx, dy, dz);
        const k = 1 / (l * this.rest[i]);
        g[0] = -dx * k; g[1] = -dy * k; g[2] = -dz * k;
        g[3] = dx * k; g[4] = dy * k; g[5] = dz * k;
        return l / this.rest[i] - 1;
    }

    /**
     * Plane condition `i`: the corner's height over the anchors' plane, as
     * a part of the sheet's size (the triple product over the anchors'
     * cross product at rest); its gradient into `g` (slots: corner, a, b, c).
     */
    private planeValue(i: number, g: Float64Array): number {
        const x = this.x;
        const v = this.planeV[i * 4] * 3, a = this.planeV[i * 4 + 1] * 3, b = this.planeV[i * 4 + 2] * 3, c = this.planeV[i * 4 + 3] * 3;
        const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
        const wx = x[c] - x[a], wy = x[c + 1] - x[a + 1], wz = x[c + 2] - x[a + 2];
        const px = x[v] - x[a], py = x[v + 1] - x[a + 1], pz = x[v + 2] - x[a + 2];
        const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
        const k = 1 / (this.planeNorm[i] * this.scale);
        // ∂/∂v = n; ∂/∂b = w × p; ∂/∂c = p × u; ∂/∂a = −(sum).
        const bx = wy * pz - wz * py, by = wz * px - wx * pz, bz = wx * py - wy * px;
        const cx = py * uz - pz * uy, cy = pz * ux - px * uz, cz = px * uy - py * ux;
        g[0] = nx * k; g[1] = ny * k; g[2] = nz * k;
        g[3] = -(nx + bx + cx) * k; g[4] = -(ny + by + cy) * k; g[5] = -(nz + bz + cz) * k;
        g[6] = bx * k; g[7] = by * k; g[8] = bz * k;
        g[9] = cx * k; g[10] = cy * k; g[11] = cz * k;
        return (nx * px + ny * py + nz * pz) * k;
    }

    /**
     * Crease `c`'s fold angle in (−π, π]: the turn of its in panel's
     * normal from its out panel's about the crease, start to end.
     */
    private rawAngle(c: number): number {
        const [y, x] = this.angleParts(c, null);
        return Math.atan2(y, x);
    }

    /** The angle's gradient into `g`: 8 slots (start, end, out anchors, in anchors). */
    private angleGradient(c: number, g: Float64Array): void {
        this.angleParts(c, g);
    }

    /**
     * `θ = atan2(y, x)` with `x = n₁·n₂`, `y = (n₁ × n₂)·â`: the panels'
     * (unnormalized) normals from their anchors, `â` the crease's unit
     * direction. With `g`, the gradient of θ.
     */
    private angleParts(c: number, g: Float64Array | null): [number, number] {
        const x = this.x, cv = this.creaseVerts, o = c * 8;
        const s = cv[o] * 3, t = cv[o + 1] * 3;
        let ex = x[t] - x[s], ey = x[t + 1] - x[s + 1], ez = x[t + 2] - x[s + 2];
        const el = Math.hypot(ex, ey, ez);
        ex /= el; ey /= el; ez /= el;
        const n1 = normalAt(x, cv[o + 2], cv[o + 3], cv[o + 4]);
        const n2 = normalAt(x, cv[o + 5], cv[o + 6], cv[o + 7]);
        const mx = n1[1] * n2[2] - n1[2] * n2[1], my = n1[2] * n2[0] - n1[0] * n2[2], mz = n1[0] * n2[1] - n1[1] * n2[0];
        const X = n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2];
        const Y = mx * ex + my * ey + mz * ez;
        if (!g) return [Y, X];
        g.fill(0);
        const q = X * X + Y * Y;
        const fx = -Y / q, fy = X / q; // dθ = fx·dX + fy·dY
        // dX = dn1·n2 + n1·dn2; dY = dn1·(n2 × â) + dn2·(â × n1) + (n1 × n2)·dâ.
        const n2a = [n2[1] * ez - n2[2] * ey, n2[2] * ex - n2[0] * ez, n2[0] * ey - n2[1] * ex];
        const an1 = [ey * n1[2] - ez * n1[1], ez * n1[0] - ex * n1[2], ex * n1[1] - ey * n1[0]];
        const u1 = [fx * n2[0] + fy * n2a[0], fx * n2[1] + fy * n2a[1], fx * n2[2] + fy * n2a[2]];
        const u2 = [fx * n1[0] + fy * an1[0], fx * n1[1] + fy * an1[1], fx * n1[2] + fy * an1[2]];
        normalGradient(x, cv[o + 2], cv[o + 3], cv[o + 4], u1, g, 2);
        normalGradient(x, cv[o + 5], cv[o + 6], cv[o + 7], u2, g, 5);
        // dâ = (I − â âᵀ) de / |e|.
        const md = mx * ex + my * ey + mz * ez;
        const kx = (fy * (mx - md * ex)) / el, ky = (fy * (my - md * ey)) / el, kz = (fy * (mz - md * ez)) / el;
        g[0] -= kx; g[1] -= ky; g[2] -= kz;
        g[3] += kx; g[4] += ky; g[5] += kz;
        return [Y, X];
    }
}

/** `(b − a) × (c − a)` for vertices `a`, `b`, `c` of `x`. */
function normalAt(x: Float64Array, a: number, b: number, c: number): [number, number, number] {
    const ux = x[b * 3] - x[a * 3], uy = x[b * 3 + 1] - x[a * 3 + 1], uz = x[b * 3 + 2] - x[a * 3 + 2];
    const wx = x[c * 3] - x[a * 3], wy = x[c * 3 + 1] - x[a * 3 + 1], wz = x[c * 3 + 2] - x[a * 3 + 2];
    return [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
}

/**
 * Add the gradient of `n · u` (u held), `n = (b − a) × (c − a)`, into
 * `g` at slots `at` (a), `at + 1` (b), `at + 2` (c):
 * `∂/∂b = (c − a) × u`, `∂/∂c = u × (b − a)`, `∂/∂a = (b − c) × u`.
 */
function normalGradient(x: Float64Array, a: number, b: number, c: number, u: number[], g: Float64Array, at: number): void {
    const ux = x[b * 3] - x[a * 3], uy = x[b * 3 + 1] - x[a * 3 + 1], uz = x[b * 3 + 2] - x[a * 3 + 2];
    const wx = x[c * 3] - x[a * 3], wy = x[c * 3 + 1] - x[a * 3 + 1], wz = x[c * 3 + 2] - x[a * 3 + 2];
    const gb = [wy * u[2] - wz * u[1], wz * u[0] - wx * u[2], wx * u[1] - wy * u[0]];
    const gc = [u[1] * uz - u[2] * uy, u[2] * ux - u[0] * uz, u[0] * uy - u[1] * ux];
    for (let d = 0; d < 3; d++) {
        g[at * 3 + d] += -(gb[d] + gc[d]);
        g[(at + 1) * 3 + d] += gb[d];
        g[(at + 2) * 3 + d] += gc[d];
    }
}

/** The vertices of panel `p`: its outline's, then its holes'. */
function loopVertices(sheet: FoldSheet, p: number): readonly number[] {
    const holes = sheet.panelHoles?.[p];
    return holes && holes.length ? [...sheet.panelVertices[p], ...holes.flat()] : sheet.panelVertices[p];
}

/**
 * Three corners of panel `p` its normal is read from: the outline's first
 * and the consecutive pair making the fan triangle of largest area turned
 * as the panel faces.
 */
function anchorsOf(sheet: FoldSheet, p: number): readonly [number, number, number] {
    const loop = sheet.panelVertices[p];
    const nx = sheet.panelNormals[p * 3], ny = sheet.panelNormals[p * 3 + 1], nz = sheet.panelNormals[p * 3 + 2];
    let best: [number, number, number] = [loop[0], loop[1], loop[2]];
    let bestArea = -Infinity;
    for (let i = 1; i + 1 < loop.length; i++) {
        const n = normalAt(sheet.positions, loop[0], loop[i], loop[i + 1]);
        const area = n[0] * nx + n[1] * ny + n[2] * nz;
        if (area > bestArea) { bestArea = area; best = [loop[0], loop[i], loop[i + 1]]; }
    }
    return best;
}

function cross3(x: Float64Array, a: number, b: number, c: number): [number, number, number] {
    return normalAt(x, a, b, c);
}

function dist(x: Float64Array, a: number, b: number): number {
    return Math.hypot(x[b * 3] - x[a * 3], x[b * 3 + 1] - x[a * 3 + 1], x[b * 3 + 2] - x[a * 3 + 2]);
}

/** `a` brought into (−π, π]. */
function wrap(a: number): number {
    return a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
}

/** Each residual's free entries, from the vertices it reads. */
function patternOf(residuals: readonly (readonly number[])[], varOf: Int32Array): Pattern {
    const start = new Int32Array(residuals.length + 1);
    const slot: number[] = [], axis: number[] = [], variable: number[] = [];
    residuals.forEach((verts, k) => {
        verts.forEach((v, s) => {
            const j = varOf[v];
            if (j < 0) return;
            for (let d = 0; d < 3; d++) { slot.push(s); axis.push(d); variable.push(j + d); }
        });
        start[k + 1] = slot.length;
    });
    return { start, slot: Int32Array.from(slot), axis: Int32Array.from(axis), variable: Int32Array.from(variable) };
}

/** Each entry's residual index. */
function rowsOf(p: Pattern, count: number): Int32Array {
    const out = new Int32Array(p.slot.length);
    for (let k = 0; k < count; k++) out.fill(k, p.start[k], p.start[k + 1]);
    return out;
}
