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
 * - a panel of three or four corners **flexes**: its strain is the map
 *   from its rest shape (its shape in the flat sheet) to where it stands,
 *   measured by its principal stretches `σ₁ ≥ σ₂` (the singular values of
 *   that map), at its one sample (a triangle) or at each of its corners (a
 *   four-sided panel, whose corner triangles are the bilinear patch's map
 *   there). That is the measure a flat pattern's strain map reports
 *   (`Arap.ts`: `σ₁ − 1` stretch, `1 − σ₂` compression), so the allowed
 *   strain means the same in both. Strain costs energy `½ Σ |E|²` (Green strain, smooth), so
 *   the sheet stretches only where folding needs it, and `σ₁ − 1` and
 *   `1 − σ₂` never pass the allowed strain. A four-sided panel may also
 *   twist out of its plane, which strains it to second order and costs a
 *   little energy besides ({@link TWIST_WEIGHT}); the plain pleated hypar,
 *   every panel four-sided, folds so. Each side keeps a strain
 *   `s = ℓ/L − 1` against its rest length `L` (stored on the edge);
 * - a panel of five corners or more, or with a hole, stays rigid and flat
 *   (bars between three anchor corners and from them to every other
 *   corner, and each further corner in the anchors' plane);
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
import { DriveTrail } from './DriveSteps';
import { SlideContact, slipLog } from './SlideContact';
import { SparseNormalSolver } from '../solve/SparseNormalSolver';
import { anchorsOf, creaseAngleParts, cross3, directionalMiss, directionalUse, dist, loopVertices, panelGrainAngles, greenStrain, patternOf, quadSplit, restLayouts, strainSamples, principalStretch, readFlexLimits, rowsOf, wrap, type FlexStrainLimits, type Pattern } from './FlexFoldParts';
import { FOLD_CLOSURE, FOLD_LOCKED_DRIFT, FOLD_MIN_STEP, FOLD_PANEL_FLAT_REL, SHEET_ISOMETRY_REL } from '../math/tolerances/folding';
import { PARAM_RESOLUTION, UNIT_ZERO } from '../math/tolerances/basis';
import { hypot3 } from '../math/hypot';

/**
 * Settings for {@link FlexFoldSolver}.
 * @internal
 */
export interface FlexFoldOptions {
    /** The ground panel, which never moves. Default 0. */
    readonly ground?: number;
    /**
     * How far a panel that flexes may stretch or squeeze: one fraction
     * (above 0, below 1) every way, or a material's limits along its grain
     * and across it ({@link FlexStrainLimits}), read in every direction.
     */
    readonly allowedStrain: number | FlexStrainLimits;
    /**
     * The grain's direction (model space, 3 numbers), read in the ground
     * panel's plane and carried across the sheet as it lies flat. Needed
     * when the limits differ along and across it.
     */
    readonly grain?: readonly number[];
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
    /** Let panels that meet slide along each other, keeping this gap (model units), rather than stop ({@link SlideContact}). */
    readonly slide?: number;
}

const DEFAULT_MAX_STEP = (2 * Math.PI) / 180;
/** The vertices a crease's angle reads: its start and end, and four corners of each panel on it. */
const CS = 10;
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
/**
 * The weight of a four-sided panel's twist (its height out of plane over
 * its size; strain weighs 1): a panel twists as far as the fold needs and
 * no further. Twist costs strain only to second order, so without it a
 * flat panel's twist is free and drifts.
 */
const TWIST_WEIGHT = 0.1;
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
/** How many times a step is taken again with the contact pairs it broke held. */
const SLIDE_ROUNDS = 4;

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
    /** The limits: tension along the grain and across it, compression along and across. */
    readonly limits: { readonly ta: number; readonly tc: number; readonly ca: number; readonly cc: number };
    /** Whether the limits are the same every way (no grain read). */
    private readonly round: boolean;
    /** Each sample's grain angle from its first edge, at rest (0 when round). */
    private readonly sampPsi: Float64Array;
    /** Each crease's fold angle minus its angle when the sheet was read. */
    readonly delta: Float64Array;
    private readonly maxStep: number;
    private readonly blocked?: (positions: Float64Array) => boolean;
    private readonly blockedMark?: () => () => void;
    /** Where the sheet stood before the latest drive's last accepted steps ({@link backOff}). */
    private readonly trail = new DriveTrail();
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
    /**
     * Planarity conditions: the corner, the three anchors, and the anchors'
     * cross product's length at rest. The first {@link planeHard} hold a
     * rigid panel flat; the rest weigh a four-sided panel's twist.
     */
    private readonly planeHard: number;
    private readonly planeV: Int32Array;
    private readonly planeNorm: Float64Array;
    /** Whether each panel flexes: a triangle or a four-sided panel, without holes. */
    private readonly flexPanel: Uint8Array;
    /** Each panel's three anchor corners (a rigid panel's normal is theirs). */
    private readonly anchors: (readonly [number, number, number])[];
    /** Strain samples: corner, its two neighbors, the inverse rest edge matrix (4 each, row-major), the panel. */
    private readonly sampO: Int32Array;
    private readonly sampP: Int32Array;
    private readonly sampQ: Int32Array;
    private readonly sampB: Float64Array;
    private readonly sampPanel: Int32Array;
    /** Each crease's {@link CS} vertices: start, end, then each side's four corners (`sideNormal`), out panel first. */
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
    private proj: { readonly pattern: Pattern; readonly solver: SparseNormalSolver; readonly values: Float64Array; readonly h: Float64Array };
    private readonly projBase: { readonly verts: number[][]; readonly proj: FlexFoldSolver['proj'] };
    private readonly slide: SlideContact | null;
    /** The contact rows the projection was last built with, by key. */
    private slideKeys = '';
    private slideHeld = new Uint8Array(0);
    /** Per step: each sample's caps held (2 per sample: stretch, squeeze), each crease's role and target. */
    private readonly cap: Uint8Array;
    private readonly role: Uint8Array;
    private readonly target: Float64Array;
    /** In a progress drive, the progress the step must reach; NaN otherwise. */
    private goal = NaN;

    constructor(sheet: FoldSheet, options: FlexFoldOptions) {
        const limits = readFlexLimits(options.allowedStrain);
        if (typeof limits === 'string') throw new RangeError(`FlexFoldSolver: ${limits}`);
        this.sheet = sheet;
        this.ground = options.ground ?? 0;
        this.limits = limits;
        this.round = limits.ta === limits.tc && limits.ca === limits.cc;
        if (!this.round && !options.grain) throw new RangeError('FlexFoldSolver: limits that differ along and across the grain need the grain.');
        this.maxStep = options.maxStep ?? DEFAULT_MAX_STEP;
        this.blocked = options.blocked;
        this.blockedMark = options.blockedMark;
        this.slide = options.slide === undefined ? null : new SlideContact(sheet, options.slide);
        this.scale = sheet.scale;
        const nv = sheet.vertexIds.length;
        this.x = Float64Array.from(sheet.positions);
        this.delta = new Float64Array(sheet.creases.length);

        const fixed = new Uint8Array(nv);
        // The ground stands still: a rigid one whole, a four-sided one that
        // flexes by three corners, so it may twist as the others do.
        const groundLoop = sheet.panelVertices[this.ground];
        const groundFlexes = groundLoop.length === 4 && !(sheet.panelHoles[this.ground]?.length);
        for (const v of groundFlexes ? anchorsOf(sheet, this.ground) : loopVertices(sheet, this.ground)) fixed[v] = 1;
        this.varOf = new Int32Array(nv).fill(-1);
        let nvar = 0;
        for (let v = 0; v < nv; v++) if (!fixed[v]) { this.varOf[v] = nvar; nvar += 3; }
        this.variables = nvar;

        // Which panels flex: triangles and four-sided panels (without
        // holes). A side is flexible when every panel on it flexes.
        this.flexPanel = Uint8Array.from(sheet.panelVertices, (loop, p) => ((loop.length === 3 || loop.length === 4) && !(sheet.panelHoles[p]?.length) ? 1 : 0));
        const key = (a: number, b: number) => (a < b ? a * nv + b : b * nv + a);
        const onRigid = new Set<number>();
        sheet.panelVertices.forEach((loop, p) => {
            if (this.flexPanel[p]) return;
            for (const l of [loop, ...(sheet.panelHoles[p] ?? [])]) for (let k = 0; k < l.length; k++) onRigid.add(key(l[k], l[(k + 1) % l.length]));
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
        this.anchors = [];
        sheet.panelVertices.forEach((loop, p) => {
            const anchor = anchorsOf(sheet, p);
            this.anchors.push(anchor);
            if (this.flexPanel[p]) {
                for (let k = 0; k < loop.length; k++) addBar(loop[k], loop[(k + 1) % loop.length], !onRigid.has(key(loop[k], loop[(k + 1) % loop.length])));
                // A four-sided panel's diagonals: its shape (with its sides) and its twist.
                if (loop.length === 4) { addBar(loop[0], loop[2], true); addBar(loop[1], loop[3], true); }
                return;
            }
            const [a, b, c] = anchor;
            addBar(a, b, false); addBar(b, c, false); addBar(a, c, false);
            const n = cross3(sheet.positions, a, b, c);
            for (const v of loopVertices(sheet, p)) {
                if (v === a || v === b || v === c) continue;
                addBar(v, a, false); addBar(v, b, false);
                planes.push(v, a, b, c);
                planeNorm.push(hypot3(n[0], n[1], n[2]));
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
        // A four-sided panel's twist, as a soft condition: its fourth
        // corner's height over its other three's plane, a part of its size
        // (planeValue's scale, over the panel's size, not the sheet's).
        this.planeHard = planeNorm.length;
        sheet.panelVertices.forEach((loop, p) => {
            if (!this.flexPanel[p] || loop.length !== 4) return;
            const n = cross3(sheet.positions, loop[0], loop[1], loop[2]);
            const size = Math.max(dist(this.x, loop[0], loop[2]), dist(this.x, loop[1], loop[3]));
            planes.push(loop[3], loop[0], loop[1], loop[2]);
            planeNorm.push((hypot3(n[0], n[1], n[2]) * size) / this.scale);
        });
        this.planeV = Int32Array.from(planes);
        this.planeNorm = Float64Array.from(planeNorm);

        const restOf = (a: number, b: number) => this.rest[this.barByKey.get(key(a, b))!];
        const { so, sp, sq, sb, sPanel } = strainSamples(sheet, this.flexPanel, restOf);
        this.sampO = so;
        this.sampP = sp;
        this.sampQ = sq;
        this.sampB = sb;
        this.sampPanel = sPanel;
        this.sampPsi = new Float64Array(so.length);
        if (!this.round) {
            const layout = restLayouts(sheet, this.flexPanel, restOf);
            const theta = panelGrainAngles(sheet, this.ground, options.grain!, layout);
            if (!theta) throw new RangeError('FlexFoldSolver: the grain lies across the ground panel, not along it.');
            for (let k = 0; k < so.length; k++) {
                const L = layout[sPanel[k]], A = L.get(so[k])!, Bv = L.get(sp[k])!;
                this.sampPsi[k] = theta[sPanel[k]] - Math.atan2(Bv[1] - A[1], Bv[0] - A[0]);
            }
        }

        const nc = sheet.creases.length;
        this.creaseVerts = new Int32Array(nc * CS);
        sheet.creases.forEach((c, i) => {
            this.creaseVerts.set([c.start, c.end, ...this.sideCorners(c.out, c.start, c.end), ...this.sideCorners(c.in, c.end, c.start)], i * CS);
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
        const ns = so.length;
        this.cap = new Uint8Array(2 * ns);
        this.role = new Uint8Array(nc);
        this.target = new Float64Array(nc);

        // Residuals, energy side: rigid bars' penalties, strain (three per
        // sample: its Green strain, smooth where its principal stretches
        // are not), caps (two per sample: stretch,
        // squeeze), planes, creases.
        const nb = barA.length, np = planeNorm.length;
        const residualVerts: number[][] = [];
        for (let i = 0; i < nb; i++) residualVerts.push([barA[i], barB[i]]);
        for (let i = 0; i < 3 * ns; i++) residualVerts.push([so[Math.floor(i / 3)], sp[Math.floor(i / 3)], sq[Math.floor(i / 3)]]);
        for (let i = 0; i < 2 * ns; i++) residualVerts.push([so[i >> 1], sp[i >> 1], sq[i >> 1]]);
        for (let i = 0; i < np; i++) residualVerts.push([planes[i * 4], planes[i * 4 + 1], planes[i * 4 + 2], planes[i * 4 + 3]]);
        for (let i = 0; i < nc; i++) residualVerts.push([...this.creaseVerts.subarray(i * CS, i * CS + CS)]);
        const gnPattern = patternOf(residualVerts, this.varOf);
        const gnCount = residualVerts.length;
        this.gn = {
            pattern: gnPattern,
            solver: new SparseNormalSolver(nvar, gnCount, gnPattern.variable, rowsOf(gnPattern, gnCount)),
            values: new Float64Array(gnPattern.slot.length),
            r: new Float64Array(gnCount),
            skip: new Uint8Array(gnCount),
        };
        // Projection side: bars, caps, planes, creases, then the progress row.
        const projVerts: number[][] = [];
        for (let i = 0; i < nb; i++) projVerts.push([barA[i], barB[i]]);
        for (let i = 0; i < 2 * ns; i++) projVerts.push([so[i >> 1], sp[i >> 1], sq[i >> 1]]);
        for (let i = 0; i < np; i++) projVerts.push([planes[i * 4], planes[i * 4 + 1], planes[i * 4 + 2], planes[i * 4 + 3]]);
        for (let i = 0; i < nc; i++) projVerts.push([...this.creaseVerts.subarray(i * CS, i * CS + CS)]);
        const markedVerts: number[] = [];
        const marked: number[] = [];
        for (let i = 0; i < nc; i++) if (this.markSign[i]) { marked.push(i); markedVerts.push(...this.creaseVerts.subarray(i * CS, i * CS + CS)); }
        this.marked = Int32Array.from(marked);
        projVerts.push(markedVerts);
        const projPattern = patternOf(projVerts, this.varOf);
        this.proj = {
            pattern: projPattern,
            solver: new SparseNormalSolver(projVerts.length, nvar, rowsOf(projPattern, projVerts.length), projPattern.variable),
            values: new Float64Array(projPattern.slot.length),
            h: new Float64Array(projVerts.length),
        };
        this.projBase = { verts: projVerts, proj: this.proj };
    }

    /** The projection's structure for the base rows and the active contact rows. */
    private slideProjection(): void {
        const rows = this.slide?.rows ?? [];
        const keys = rows.map((r) => r.key).join(',');
        if (keys === this.slideKeys) return;
        this.slideKeys = keys;
        if (!rows.length) { this.proj = this.projBase.proj; return; }
        const verts = [...this.projBase.verts, ...rows.map((r) => [...r.v])];
        const pattern = patternOf(verts, this.varOf);
        this.proj = {
            pattern,
            solver: new SparseNormalSolver(verts.length, this.variables, rowsOf(pattern, verts.length), pattern.variable),
            values: new Float64Array(pattern.slot.length),
            h: new Float64Array(verts.length),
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

    /**
     * The largest strain (stretch or squeeze, as a fraction) anywhere in
     * the sheet now: the largest principal strain of any panel that flexes
     * (`σ₁ − 1` or `1 − σ₂`, the flat pattern's strain map's measure, at
     * least any edge's), or a rigid panel's drift.
     */
    worstStrain(): number {
        const g = new Float64Array(9);
        let worst = 0;
        for (let i = 0; i < this.rest.length; i++) if (!this.flexible[i]) worst = Math.max(worst, Math.abs(dist(this.x, this.barA[i], this.barB[i]) / this.rest[i] - 1));
        for (let s = 0; s < this.sampO.length; s++) worst = Math.max(worst, this.principal(s, 0, g) - 1, 1 - this.principal(s, 1, g));
        return worst;
    }

    /**
     * For each four-sided panel that changed shape or twisted: the
     * diagonal (vertex indices) that kept its length best, along which the
     * panel is written as two flat triangles, and that diagonal's fold
     * angle (radians, signed as a crease's: start `a` to end `b`, its out
     * triangle the one that winds `a` → `b`). Panels still flat and
     * unstrained are left out.
     */
    twistedPanels(): { panel: number; a: number; b: number; angle: number; strain: number }[] {
        const out: { panel: number; a: number; b: number; angle: number; strain: number }[] = [];
        const g = new Float64Array(9);
        this.sheet.panelVertices.forEach((loop, p) => {
            if (!this.flexPanel[p] || loop.length !== 4) return;
            let strained = false;
            for (let s = 0; s < this.sampO.length; s++) {
                if (this.sampPanel[s] !== p) continue;
                if (this.principal(s, 0, g) - 1 > SHEET_ISOMETRY_REL || 1 - this.principal(s, 1, g) > SHEET_ISOMETRY_REL) strained = true;
            }
            const t = quadSplit(this.x, loop, strained, FOLD_PANEL_FLAT_REL * this.scale, this.strainOfEdge(loop[0], loop[2])!, this.strainOfEdge(loop[1], loop[3])!);
            if (t) out.push({ panel: p, ...t });
        });
        return out;
    }

    /** The four corners panel `p`'s normal at its side `a` → `b` is read from (`sideNormal`): a flexing quad's side and other corners, else its anchors, the third twice. */
    private sideCorners(p: number, a: number, b: number): [number, number, number, number] {
        const loop = this.sheet.panelVertices[p];
        if (this.flexPanel[p] && loop.length === 4) {
            const i = loop.indexOf(a);
            if (i >= 0 && loop[(i + 1) % 4] === b) return [a, b, loop[(i + 2) % 4], loop[(i + 3) % 4]];
        }
        const [x, y, z] = this.anchors[p];
        return [x, y, z, z];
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
        this.trail.reset();
        for (let guard = 0; guard < 100000; guard++) {
            const left = remaining();
            if (process.env.SLIDE_DEBUG && guard % 20 === 0) slipLog('run', guard, 'step', step, 'left', left, 'rows', this.slide?.rows.length, new Date().toISOString());
            if (left === null) return this.result('reached', steps);
            aim(step, left);
            savedX.set(this.x);
            savedCur.set(this.cur);
            let ok = this.solveStep() && (!gap || gap() < left - step * PULL_PROGRESS);
            let contact = ok && this.blocked?.(this.x) === true;
            // Sliding: hold the pairs the step broke apart, and take it again.
            for (let round = 0; contact && this.slide && round < SLIDE_ROUNDS; round++) {
                const nf = this.slide.find(savedX, this.x);
                if (process.env.SLIDE_DEBUG) slipLog('slide round', round, 'found', nf, 'rows', this.slide.rows.length, 'step', step);
                if (!nf) break;
                this.x.set(savedX);
                this.cur.set(savedCur);
                ok = this.solveStep() && (!gap || gap() < left - step * PULL_PROGRESS);
                contact = ok && this.blocked?.(this.x) === true;
                if (process.env.SLIDE_DEBUG) slipLog('  ok', ok, 'contact', contact);
            }
            if (!ok || contact) {
                this.x.set(savedX);
                this.cur.set(savedCur);
                touched ||= contact;
                if (step > FOLD_MIN_STEP) { step /= 2; continue; }
                if (touched) return this.result('contact', steps);
                return this.result(this.anyShut() ? 'angle-limit' : 'locked', steps);
            }
            steps++;
            if (this.slide) { this.slide.remember(this.x); this.slide.accept(this.x); }
            this.trail.push(savedX, savedCur);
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

    /** Back a stop at contact off along the drive's last accepted steps, each a solved state, until `clear` holds ({@link DriveTrail.backOff}); whether it does. */
    backOff(clear: () => boolean): boolean {
        const back = this.keep();
        if (clear() || this.trail.backOff([this.x, this.cur], () => this.result('contact', 0), clear)) return true;
        back();
        this.result('contact', 0);
        return false;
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
        const grad = new Float64Array(CS * 3);
        const cv = this.creaseVerts;
        for (const c of this.marked) {
            this.angleGradient(c, grad);
            const w = (this.markSign[c] / this.markTotal) * this.scale;
            for (let slot = 0; slot < CS; slot++) {
                const j = this.varOf[cv[c * CS + slot]];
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
        const nb = this.rest.length, np = this.planeNorm.length, ns = this.sampO.length;
        const g = new Float64Array(CS * 3);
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
            if (this.flexible[i]) { skip[i] = 1; r[i] = 0; continue; }
            skip[i] = 0;
            put(i, HARD_WEIGHT, this.barStrain(i, g), 2);
        }
        for (let i = 0; i < 3 * ns; i++) {
            const s = Math.floor(i / 3);
            skip[nb + i] = 0;
            put(nb + i, 1, greenStrain(this.x, this.sampO[s], this.sampP[s], this.sampQ[s], this.sampB, s * 4, i % 3, g), 3);
        }
        for (let k = nb + 3 * ns; k < nb + 5 * ns; k++) {
            const i = k - nb - 3 * ns;
            const over = this.capMiss(i, g);
            skip[k] = over > 0 ? 0 : 1;
            if (over > 0) put(k, HARD_WEIGHT, over, 3);
            else r[k] = 0;
        }
        for (let i = 0; i < np; i++) {
            const k = nb + 5 * ns + i;
            skip[k] = 0;
            put(k, i < this.planeHard ? HARD_WEIGHT : TWIST_WEIGHT, this.planeValue(i, g), 4);
        }
        for (let c = 0; c < this.cur.length; c++) {
            const k = nb + 5 * ns + np + c;
            const role = this.shutRole(c);
            const w = role === Role.Driven || role === Role.Shut ? HARD_WEIGHT : role === Role.Mark ? MARK_WEIGHT : role === Role.Pull ? PULL_WEIGHT : role === Role.Prefer && first ? PREFER_WEIGHT : 0;
            skip[k] = w > 0 ? 0 : 1;
            if (w === 0) { r[k] = 0; continue; }
            this.angleGradient(c, g);
            const t = role === Role.Shut ? Math.sign(this.cur[c]) * Math.PI : this.target[c];
            put(k, w, this.cur[c] - t, CS);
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
        this.slideProjection();
        const { pattern, solver, values, h } = this.proj;
        const slideRows = this.slide?.rows ?? [];
        if (this.slideHeld.length !== slideRows.length) this.slideHeld = new Uint8Array(slideRows.length);
        this.slideHeld.fill(0);
        const kSlide = this.projBase.verts.length;
        const gs = new Float64Array(12);
        const nb = this.rest.length, np = this.planeNorm.length, nc = this.cur.length, ns = this.sampO.length;
        const g = new Float64Array(CS * 3);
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
        const bestCap = new Uint8Array(this.cap.length);
        let retried = false;
        const bestX = new Float64Array(this.x.length);
        const bestCur = new Float64Array(this.cur.length);
        const iterations = slideRows.length ? 4 * PROJECT_ITERATIONS : PROJECT_ITERATIONS;
        for (let it = 0; it <= iterations; it++) {
            let worst = 0;
            for (let i = 0; i < nb; i++) {
                if (this.flexible[i]) { zero(i); continue; }
                fill(i, this.barStrain(i, g), 2);
                worst = Math.max(worst, Math.abs(h[i]));
            }
            // A sample past its cap is held at it for the rest of the step.
            for (let i = 0; i < 2 * ns; i++) {
                const k = nb + i;
                const miss = this.capMiss(i, g);
                if (!this.cap[i] && miss > 0) this.cap[i] = 1;
                if (!this.cap[i]) { zero(k); continue; }
                fill(k, miss, 3);
                worst = Math.max(worst, Math.abs(h[k]));
            }
            for (let i = 0; i < np; i++) {
                if (i >= this.planeHard) { zero(nb + 2 * ns + i); continue; }
                fill(nb + 2 * ns + i, this.planeValue(i, g), 4);
                worst = Math.max(worst, Math.abs(h[nb + 2 * ns + i]));
            }
            for (let c = 0; c < nc; c++) {
                const k = nb + 2 * ns + np + c;
                const role = this.shutRole(c);
                if (role !== Role.Driven && role !== Role.Shut) { zero(k); continue; }
                this.angleGradient(c, g);
                fill(k, this.cur[c] - (role === Role.Shut ? Math.sign(this.cur[c]) * Math.PI : this.target[c]), CS);
                worst = Math.max(worst, Math.abs(h[k]));
            }
            const kp = nb + 2 * ns + np + nc;
            if (Number.isNaN(this.goal)) {
                zero(kp);
            } else {
                // d(progress) = Σ sign·dθ / total; the row's slots are the marked creases' 8 each, in order.
                h[kp] = this.markProgress()! - this.goal;
                let at = -1;
                for (let e = pattern.start[kp]; e < pattern.start[kp + 1]; e++) {
                    const m = Math.floor(pattern.slot[e] / CS);
                    if (m !== at) { at = m; this.angleGradient(this.marked[m], g); }
                    values[e] = (this.markSign[this.marked[m]] / this.markTotal) * this.scale * g[(pattern.slot[e] % CS) * 3 + pattern.axis[e]];
                }
                worst = Math.max(worst, Math.abs(h[kp]));
            }
            // A contact pair the step breaks is held at its gap for the rest of the step, while it meets.
            for (let i = 0; i < slideRows.length; i++) {
                const k = kSlide + i;
                const { value, meets } = this.slide!.value(slideRows[i], this.x, gs);
                if (!meets) { this.slideHeld[i] = 0; zero(k); continue; }
                if (!this.slideHeld[i] && value < 0) this.slideHeld[i] = 1;
                // Pulled clear of its gap by the rest: the pair leaves (it would have to pull to stay).
                if (this.slideHeld[i] && value > this.slide!.gap) this.slideHeld[i] = 0;
                if (!this.slideHeld[i]) { zero(k); continue; }
                h[k] = value / this.scale;
                for (let e = pattern.start[k]; e < pattern.start[k + 1]; e++) values[e] = gs[pattern.slot[e] * 3 + pattern.axis[e]];
                // Held at its gap, it is met anywhere within half the gap of it: the gap is clearance, not a position.
                if (value < -this.slide!.gap / 2) worst = Math.max(worst, Math.abs(h[k]));
            }
            if (worst <= PROJECT_TOLERANCE) return this.capsHold();
            let ss = 0;
            for (let k = 0; k < h.length; k++) ss += h[k] * h[k];
            if (retried) {
                retried = false;
            } else if (!(ss < best)) {
                // The last step made it worse: back, and damp harder.
                if (best === Infinity || mu > (slideRows.length ? 1e4 : 1)) { if (process.env.SLIDE_DEBUG && slideRows.length) slipLog('proj gave up it', it, 'mu', mu, 'ss', ss, 'best', best); return false; }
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
            if (process.env.SLIDE_DEBUG && slideRows.length && it === iterations) {
                const cat = (a0: number, a1: number) => { let w = 0; for (let k = a0; k < a1; k++) w = Math.max(w, Math.abs(h[k])); return w.toExponential(1); };
                const nb0 = this.rest.length, ns0 = this.sampO.length, np0 = this.planeNorm.length, nc0 = this.cur.length;
                slipLog('proj fail it', it, 'mu', mu, 'bars', cat(0, nb0), 'caps', cat(nb0, nb0 + 2 * ns0), 'planes', cat(nb0 + 2 * ns0, nb0 + 2 * ns0 + np0), 'creases', cat(nb0 + 2 * ns0 + np0, nb0 + 2 * ns0 + np0 + nc0), 'progress', cat(kSlide - 1, kSlide), 'contact', cat(kSlide, h.length), 'held', this.slideHeld.reduce((a, b) => a + b, 0));
            }
            if (it === iterations) return false;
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

    /** Whether every sample is within its caps (to the projection's tolerance). */
    private capsHold(): boolean {
        const g = new Float64Array(9);
        for (let i = 0; i < 2 * this.sampO.length; i++) if (this.capMiss(i, g) > PROJECT_TOLERANCE) return false;
        return true;
    }

    /** Cap `i` (sample `i >> 1`; even: stretch, odd: squeeze): how far past its limit (principal, or the worst direction's), its gradient into `g`. */
    private capMiss(i: number, g: Float64Array): number {
        const s = i >> 1, squeeze = (i & 1) === 1;
        const { ta, tc, ca, cc } = this.limits;
        if (!this.round) {
            return directionalMiss(this.x, this.sampO[s], this.sampP[s], this.sampQ[s], this.sampB, s * 4, this.sampPsi[s], squeeze ? ca : ta, squeeze ? cc : tc, squeeze, g);
        }
        const sigma = this.principal(s, i & 1, g);
        if (squeeze) {
            for (let k = 0; k < 9; k++) g[k] = -g[k];
            return 1 - ca - sigma;
        }
        return sigma - 1 - ta;
    }

    /** How much of its limits the sheet uses now: the worst strain over its limit there (`1` at the limit), as `MaterialStrain.ts` rates a piece. */
    strainUse(): number {
        const g = new Float64Array(9);
        const { ta, ca } = this.limits;
        let worst = 0;
        for (let s = 0; s < this.sampO.length; s++) {
            if (!this.round) {
                worst = Math.max(worst, directionalUse(this.x, this.sampO[s], this.sampP[s], this.sampQ[s], this.sampB, s * 4, this.sampPsi[s], this.limits, SHEET_ISOMETRY_REL));
                continue;
            }
            const up = this.principal(s, 0, g) - 1, down = 1 - this.principal(s, 1, g);
            if (up > SHEET_ISOMETRY_REL) worst = Math.max(worst, ta > 0 ? up / ta : Infinity);
            if (down > SHEET_ISOMETRY_REL) worst = Math.max(worst, ca > 0 ? down / ca : Infinity);
        }
        return worst;
    }

    /** Sample `s`'s principal stretch, the largest (`which` 0) or the smallest (1), its gradient into `g` ({@link principalStretch}). */
    private principal(s: number, which: number, g: Float64Array): number {
        return principalStretch(this.x, this.sampO[s], this.sampP[s], this.sampQ[s], this.sampB, s * 4, which, g);
    }

    /** The largest miss of any hard condition, for the drive's result. */
    private hardResidual(): number {
        const g = new Float64Array(CS * 3);
        let worst = 0;
        for (let i = 0; i < this.rest.length; i++) if (!this.flexible[i]) worst = Math.max(worst, Math.abs(this.barStrain(i, g)));
        for (let i = 0; i < this.planeHard; i++) worst = Math.max(worst, Math.abs(this.planeValue(i, g)));
        return worst;
    }

    /** Bar `i`'s strain, its gradient into `g` (slots 0, 1). */
    private barStrain(i: number, g: Float64Array): number {
        const a = this.barA[i] * 3, b = this.barB[i] * 3, x = this.x;
        const dx = x[b] - x[a], dy = x[b + 1] - x[a + 1], dz = x[b + 2] - x[a + 2];
        const l = hypot3(dx, dy, dz);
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

    /** The angle's gradient into `g`: {@link CS} slots (start, end, each side's four corners). */
    private angleGradient(c: number, g: Float64Array): void {
        this.angleParts(c, g);
    }

    /**
     * `θ = atan2(y, x)` with `x = n₁·n₂`, `y = (n₁ × n₂)·â`: the panels'
     * (unnormalized) normals at the crease (`sideNormal`), `â` the crease's unit
     * direction. With `g`, the gradient of θ.
     */
    private angleParts(c: number, g: Float64Array | null): [number, number] {
        return creaseAngleParts(this.x, this.creaseVerts, c * CS, g);
    }
}
