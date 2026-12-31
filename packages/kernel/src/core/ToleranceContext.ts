/**
 * ToleranceContext — the one stated source of the host's tolerance model.
 *
 * The model has three layers. This module is the entry point to all of
 * them; the values themselves stay where they are defined, and this module
 * hands out the SAME objects and numbers (it copies nothing it could let
 * drift):
 *
 *  1. **User-facing values** ({@link ToleranceConfig}): the model-unit
 *     coincidence band (`linear`), the angular band (`angular`) and the
 *     screen-space pick apertures. Runtime-reconfigurable through
 *     {@link ToleranceContext.update}; `linear` is auto-scaled from the
 *     model's size by the host's tolerance auto-scale (ADR-083 Phase 1, decision B).
 *  2. **Kernel-internal constants** (`TOLERANCES` in
 *     {@link file://./math/KernelTolerances.ts KernelTolerances}, ADR-041),
 *     each classified by physical dimension in `TOLERANCE_DIMENSIONS`
 *     (ADR-083 D1). Frozen: no runtime configuration. Read through
 *     {@link ToleranceContext.kernel} / {@link ToleranceContext.kernelDimensions}.
 *  3. **Scale-relative constants** (the `*_REL` ratios in
 *     {@link file://./math/ScaleRelativeTolerance.ts ScaleRelativeTolerance},
 *     ADR-083 D2): dimensionless ratios a deriver multiplies by an operand's
 *     own length scale (`scaleFor`). Read through
 *     {@link ToleranceContext.scaleRelative}.
 *
 * `describeToleranceModel` (in `ToleranceModel.ts`, kept off the first-paint
 * bundle) returns every tolerance of the three layers as one list — value, dimension, layer and where it is documented —
 * so a tolerant-modeling kernel placed behind `IGeometryKernel` can be
 * configured from one object to match this one (ADR-041, amendment of
 * 2026-10-19).
 *
 * Kernel call sites keep importing `TOLERANCES` and the derivers directly;
 * reading `toleranceContext.kernel.<key>` instead gives the identical
 * number (the same frozen object), so either spelling is correct. Module
 * constants defined outside the table (each kernel module's own named
 * bands) are not in the list; the raw-literal audit in
 * `KernelTolerances.test.ts` ratchets them toward the table.
 * @module
 */

import { Vector3 } from './math/linear';
import type { Vector3Like } from './math/Vec3Like';
import { TOLERANCES, TOLERANCE_DIMENSIONS } from './math/KernelTolerances';
import {
  WELD_REL,
  LINEAR_REL,
  PLANARITY_REL,
  FACE_PLANARITY_REL,
  AREA_REL,
  CHORD_DEV_REL,
  RESIDUAL_REL,
  COPY_MATCH_REL,
  DEGENERATE_DISTANCE_REL,
  coordinateFloor,
} from './math/ScaleRelativeTolerance';
import { ANGULAR_RESOLUTION, REFERENCE_SIZE, decades } from './math/tolerances/basis';
import { getLinearRel, noteHostToleranceWrite } from './half-edge/useExactTopology';

/**
 * User-facing tolerance configuration (layer 1 of the model above).
 * @internal
 */
export interface ToleranceConfig {
  /** Point coincidence tolerance in model units (default: 1e-6) */
  readonly linearTolerance: number;
  /** Angular tolerance in radians for coplanarity/collinearity (default: 1e-4) */
  readonly angularTolerance: number;
  /** Screen-space pick aperture in pixels for vertex snapping (default: 20) */
  readonly vertexAperture: number;
  /** Screen-space pick aperture in pixels for edge snapping (default: 20) */
  readonly edgeAperture: number;
  /** Screen-space pick aperture in pixels for intersection snapping (default: 15) */
  readonly intersectionAperture: number;
}

/** @internal */
export const DEFAULT_TOLERANCES: ToleranceConfig = {
  linearTolerance: LINEAR_REL * REFERENCE_SIZE, // 1e-6
  angularTolerance: decades(ANGULAR_RESOLUTION, 2), // 1e-4
  vertexAperture: 20,
  edgeAperture: 20,
  intersectionAperture: 15,
};

/**
 * The weld settings of a {@link ToleranceContext} a model keeps as its own.
 * @internal
 */
export interface WeldSettings {
  /** The weld, in model units (the default while unset). */
  readonly weld: number;
  /** Whether the weld was set, by hand or from a model's size. */
  readonly set: boolean;
  /** The operand-first ratio an empty Context armed with, or `null`. */
  readonly operandRatio: number | null;
}

/**
 * The scale-relative ratios of `ScaleRelativeTolerance.ts` (layer 3), the
 * same numbers re-exported under one frozen table. Each is dimensionless;
 * its deriver multiplies it by an operand length scale.
 * @internal
 */
export const SCALE_RELATIVE_TOLERANCES = Object.freeze({
  /** Two points closer than this times an operand's size are one point. */
  WELD_REL,
  /** The default linear tolerance, as a share of an operand's size. */
  LINEAR_REL,
  /** How far a point may lie off a plane and still be on it, as a share of the face's size. */
  PLANARITY_REL,
  /** How far a flat face's vertices may lie off its plane, as a share of the face's size. */
  FACE_PLANARITY_REL,
  /** A loop whose area is under this share of its size squared is degenerate. */
  AREA_REL,
  /** How far a chord may stand off the curve it stands for, as a share of the size. */
  CHORD_DEV_REL,
  /** How far a fitted point may lie off its fit, as a share of the size. */
  RESIDUAL_REL,
  /** Two points closer than this share of the size are copies of one point. */
  COPY_MATCH_REL,
  /** A move or offset shorter than this share of the size is too short to build. */
  DEGENERATE_DISTANCE_REL,
} as const);

/** @internal */
export type ScaleRelativeKey = keyof typeof SCALE_RELATIVE_TOLERANCES;

/**
 * Singleton tolerance context -- the user-facing values are reconfigurable at
 * runtime; the kernel and scale-relative layers are frozen and read-only.
 *
 * @internal
 */
export class ToleranceContext {
  private config: ToleranceConfig;
  private linearIsSet: boolean;
  /** The ratio an empty Context armed with (the runtime `linearRel`); `null` when not armed. */
  private operandRel: number | null = null;
  /** The extents of the operands in scope, innermost last ({@link withOperand}). */
  private readonly operandExtents: number[] = [];
  /** The welds of the operations in scope, innermost last ({@link withLinear}). */
  private readonly scopedWelds: number[] = [];

  constructor(config: Partial<ToleranceConfig> = {}) {
    checkToleranceConfig(config);
    this.config = { ...DEFAULT_TOLERANCES, ...config };
    this.linearIsSet = config.linearTolerance !== undefined;
  }

  /** The linear tolerance in force: the distance within which two points are one point. */
  get linear(): number {
    const base = this.modelLinear;
    // Only the host's weld is lowered: unset, it is the default; an
    // operation's own (`withLinear`) is already its operands'.
    if (!this.linearIsSet || this.scopedWelds.length > 0) return base;
    const own = this.ownOperandWeld(getLinearRel());
    return own !== null && own < base ? own : base;
  }
  /**
   * The weld the operand in scope ({@link withOperand}) has of its own:
   * the operand ratio × its extent, or `null` with no operand of any size
   * in scope. Local tolerance (ADR-083 D2, amendment 2026-12-09): a weld
   * the host set from the whole model's size is a ceiling, never imposed
   * on a smaller operand, so a millimeter detail on a site plan welds at
   * a millionth of a millimeter, not of the site.
   */
  private ownOperandWeld(ratio: number): number | null {
    const extent = this.operandExtents[this.operandExtents.length - 1];
    return extent !== undefined && extent > 0 ? (this.operandRel ?? ratio) * extent : null;
  }
  /**
   * Whether `linear` was set (by the auto-scale from a model's size, or by
   * hand) rather than left at its default. ADR-083: with no model size yet,
   * the cutter weld keeps the legacy 1e-4 (decision 2026-10-17).
   */
  get linearSet(): boolean { return this.linearIsSet || this.scopedWelds.length > 0; }
  /**
   * The weld the host set on the Context (by hand or by the auto-scale from
   * a model's size), or `null` while it is unset. No operation's own weld
   * and no operand in scope changes it: it is what a saved model records
   * (`saveMesh`).
   * @internal
   */
  get hostLinear(): number | null { return this.linearIsSet ? this.config.linearTolerance : null; }
  /**
   * Whether `linear` is an operation's own weld ({@link withLinear}), not
   * the Context's (set by the auto-scale or by hand).
   */
  get linearScoped(): boolean { return this.scopedWelds.length > 0; }
  /**
   * Run `callback` with `weld` as `linear`, for one operation on operands of
   * their own size (`withOperandWeld`), and the weld before it back
   * however `callback` ends. Nests; the innermost wins. Nothing is written to
   * the Context's settings: the Context's weld, whether it was set, and
   * {@link armOperandFirst} are as they were, and no one reading them
   * after the call sees the operation's weld (the weld is the call's, as the Boolean's band is).
   */
  withLinear<T>(weld: number, callback: () => T): T {
    if (!(weld > 0 && weld < Infinity)) throw new RangeError(`withLinear: the weld must be a finite positive length, not ${weld}.`);
    this.scopedWelds.push(weld);
    try {
      return synchronous('withLinear', callback());
    } finally {
      this.scopedWelds.pop();
    }
  }
  /**
   * `multiple` × `linear`: a gesture or refusal minimum that follows the
   * model's weld, so a watch and a site keep the same gestures (plan 041
   * P3, class 7 D1; decision 2026-10-21, "Follow tolerance"). With
   * `linear` unset it is `multiple` × 1e-6, the absolute value each such
   * minimum had before. The multiples are named where they are defined,
   * under `packages/kernel/src/core/math/tolerances/` (`*_LINEAR`).
   */
  linearTimes(multiple: number): number { return multiple * (this.operandLinear ?? this.linear); }
  /** The weld the host or an operation set, before {@link linear} lowers it for an operand in scope. */
  private get modelLinear(): number {
    const n = this.scopedWelds.length;
    return n > 0 ? this.scopedWelds[n - 1] : this.config.linearTolerance;
  }

  /**
   * ADR-083 decision B, operand first (decision 2026-11-11): with no
   * model size to scale the weld from, an operation takes it from its own
   * operand. A draw states its operand's extent with {@link withOperand},
   * and while `linear` is unset the weld inside is `ratio` × that extent
   * ({@link operandLinear}); with no operand in scope an unset weld stays
   * 1e-4 (decision 2026-10-17). The host's tolerance auto-scale arms this for
   * an empty Context with the runtime ratio it scales a Context by (else
   * `LINEAR_REL`), which also lets the imprint on commit read the mesh,
   * then only the sketch, as its operand. Setting `linear` (the Context
   * has a size) or {@link resetLinear} disarms it.
   */
  armOperandFirst(ratio: number): void { this.operandRel = ratio; noteHostToleranceWrite(); }
  /** Whether an empty Context has armed {@link armOperandFirst} and `linear` is still unset. */
  get operandFirstArmed(): boolean { return !this.linearSet && this.operandRel !== null; }
  /**
   * Run `callback` with an operand of `extent` (its bounding-box diagonal, model
   * units) in scope: while `linear` is unset, the weld and the
   * `linearTimes` minima inside follow it. Nests; the innermost wins.
   */
  withOperand<T>(extent: number, callback: () => T): T {
    this.operandExtents.push(extent);
    try {
      return synchronous('withOperand', callback());
    } finally {
      this.operandExtents.pop();
    }
  }
  /**
   * The weld read off the operand in scope while `linear` is unset:
   * `rel` × its extent. `null` when `linear` is set or no operand with a
   * size is in scope.
   */
  get operandLinear(): number | null {
    if (this.linearSet) return null;
    return this.ownOperandWeld(LINEAR_REL);
  }
  /**
   * The weld for a decision about features of the given sizes (edge
   * lengths, a face's extent): {@link linear}, but never more than the
   * host's ratio × the smallest of them, nor less than what coordinates
   * of `magnitude` resolve. Local tolerance (ADR-083 D2, amendment
   * 2026-12-09): two 20 cm edges a 0.4 mm groove apart on a 300 m site
   * are judged at a millionth of 20 cm, not of the site. Under an
   * operation's own weld it is `linear`, as before. With no weld set by the
   * host it is the same rule under the default weld: the features are
   * judged at their own size, as the draw that made them welded at its
   * operand's (operand first), so a line drawn 0.3 µm beside a corner on a
   * 6 mm detail is not read as running along it
   * (https://github.com/commonplace-technologies/kernel/issues/349,
   * https://github.com/commonplace-technologies/kernel/issues/265).
   */
  localLinear(magnitude: number, ...sizes: number[]): number {
    const base = this.linear;
    if (this.scopedWelds.length > 0) return base;
    let size = Infinity;
    for (const s of sizes) if (s > 0 && s < size) size = s;
    if (size === Infinity) return base;
    return Math.min(base, Math.max(getLinearRel() * size, coordinateFloor(magnitude)));
  }
  /** The angular tolerance, in radians, for telling parallel and coplanar. */
  get angular(): number { return this.config.angularTolerance; }
  /** The screen-space aperture, in pixels, for picking a vertex. */
  get vertexAperture(): number { return this.config.vertexAperture; }
  /** The screen-space aperture, in pixels, for picking an edge. */
  get edgeAperture(): number { return this.config.edgeAperture; }
  /** The screen-space aperture, in pixels, for picking an intersection. */
  get intersectionAperture(): number { return this.config.intersectionAperture; }
  /** `vertexAperture` squared. */
  get vertexApertureSq(): number { return this.config.vertexAperture ** 2; }
  /** `edgeAperture` squared. */
  get edgeApertureSq(): number { return this.config.edgeAperture ** 2; }
  /** `intersectionAperture` squared. */
  get intersectionApertureSq(): number { return this.config.intersectionAperture ** 2; }

  /** Check if two points are coincident within linear tolerance */
  arePointsEqual(a: Vector3Like, b: Vector3Like): boolean {
    const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
    return dx * dx + dy * dy + dz * dz < this.linear ** 2;
  }

  /** Check if an angle (in radians) is within angular tolerance of zero */
  isAngleZero(radians: number): boolean {
    return Math.abs(radians) < this.config.angularTolerance;
  }

  /**
   * Update configuration at runtime. A value outside its range (see
   * {@link ToleranceConfig}: the weld and the angle finite and positive,
   * an aperture finite and not negative) throws a `RangeError` and
   * changes nothing.
   */
  update(partial: Partial<ToleranceConfig>): void {
    checkToleranceConfig(partial);
    this.config = { ...this.config, ...partial };
    if (partial.linearTolerance !== undefined) {
      this.linearIsSet = true;
      this.operandRel = null;
    }
    noteHostToleranceWrite();
  }

  /** Put `linear` back to its default, mark it unset, and disarm {@link armOperandFirst}. */
  resetLinear(): void {
    this.config = { ...this.config, linearTolerance: DEFAULT_TOLERANCES.linearTolerance };
    this.linearIsSet = false;
    this.operandRel = null;
    noteHostToleranceWrite();
  }

  /**
   * The weld settings a model keeps as its own (`ModelTolerances.ts`):
   * the weld, whether it was set, and the operand-first ratio.
   * @internal
   */
  weldSettings(): WeldSettings {
    return { weld: this.config.linearTolerance, set: this.linearIsSet, operandRatio: this.operandRel };
  }

  /**
   * Put `s` in force without counting a host write: a model's own weld
   * for one call, and the one before it back after. Scoped welds
   * ({@link withLinear}) and operands in scope are the call's and stay.
   * @internal
   */
  putWeldSettings(s: WeldSettings): void {
    if (this.config.linearTolerance !== s.weld) this.config = { ...this.config, linearTolerance: s.weld };
    this.linearIsSet = s.set;
    this.operandRel = s.operandRatio;
  }

  /**
   * The kernel-internal table (ADR-041): the `TOLERANCES` object itself.
   * Its bands are the kernel's own numerical choices, not settings.
   * No host should read or tune these bands.
   * @internal
   */
  get kernel(): typeof TOLERANCES { return TOLERANCES; }

  /**
   * The ADR-083 D1 dimension of every kernel entry: `TOLERANCE_DIMENSIONS` itself.
   * @internal
   */
  get kernelDimensions(): typeof TOLERANCE_DIMENSIONS { return TOLERANCE_DIMENSIONS; }

  /** The scale-relative ratios (ADR-083 D2): {@link SCALE_RELATIVE_TOLERANCES}. */
  get scaleRelative(): typeof SCALE_RELATIVE_TOLERANCES { return SCALE_RELATIVE_TOLERANCES; }
}

/**
 * Throw a `RangeError` naming the first value of `config` outside its
 * range: NaN reads every point as apart (no comparison with it holds),
 * Infinity every finite pair as one, and a negative weld compares as a
 * positive one squared but not linearly.
 */
function checkToleranceConfig(config: Partial<ToleranceConfig>): void {
  for (const key of ['linearTolerance', 'angularTolerance'] as const) {
    const v = config[key];
    if (v !== undefined && !(v > 0 && v < Infinity)) throw new RangeError(`ToleranceContext: ${key} must be finite and positive, not ${v}.`);
  }
  for (const key of ['vertexAperture', 'edgeAperture', 'intersectionAperture'] as const) {
    const v = config[key];
    if (v !== undefined && !(v >= 0 && v < Infinity)) throw new RangeError(`ToleranceContext: ${key} must be finite and not negative, not ${v}.`);
  }
}

/**
 * A scope ({@link ToleranceContext.withLinear}, `withOperand`) holds only
 * while its callback runs: a callback that returns a promise would carry
 * on after the scope had closed, under the outer tolerance. Refuse one.
 */
function synchronous<T>(name: string, result: T): T {
  if (result !== null && (typeof result === 'object' || typeof result === 'function') && typeof (result as { then?: unknown }).then === 'function') {
    throw new TypeError(`${name}: the callback returned a promise; a tolerance scope holds only for a synchronous callback.`);
  }
  return result;
}

/** @internal */
export const toleranceContext = new ToleranceContext();

/**
 * The extent of an operand given by its points: their bounding box's
 * diagonal, for {@link ToleranceContext.withOperand}.
 * @internal
 */
export function operandExtentOf(points: Iterable<Vector3>): number {
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = new Vector3(-Infinity, -Infinity, -Infinity);
  let any = false;
  for (const p of points) { min.min(p); max.max(p); any = true; }
  return any ? min.distanceTo(max) : 0;
}
