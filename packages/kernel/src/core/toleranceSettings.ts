/**
 * The kernel's tolerances as a host reads and tunes them
 * (docs/kernel/LOADING.md, "Tolerances").
 *
 * `toleranceContext` (the user-facing weld, angle and pick apertures) is
 * public already. This module adds the two things a host needed the
 * kernel's internals for: the defaults it derives its own bands from
 * ({@link KERNEL_TOLERANCES}, with `scaleFor` and `contextLinearTolerance`),
 * and the two scale-relative multipliers a developer panel dials
 * ({@link toleranceSettings}, {@link configureTolerances}). Every other
 * tolerance is the kernel's own and stays frozen.
 * @internal
 */
import { DEFAULT_TOLERANCES, toleranceContext } from './ToleranceContext';
import type { Model } from './Model';
import { meshOf, meshOrNull } from './half-edge/ModelTable';
import { setOwnTolerances, tolerancesInForce, tolerancesOf } from './ModelTolerances';
import { setLinearRel, setPlanarityRel } from './half-edge/useExactTopology';
import { TOLERANCES } from './math/KernelTolerances';
import { LINEAR_REL, PLANARITY_REL } from './math/ScaleRelativeTolerance';
import { PARAM_RESOLUTION, RESOLUTION_REL, TINY } from './math/tolerances/basis';

/**
 * The kernel's default tolerances a host reads to derive bands of its own
 * (snapping, display, typed input) that agree with the kernel's. Frozen:
 * the kernel's own tolerances are not configurable. Lengths are in model
 * units; a `…Ratio` value is a ratio a length scale multiplies.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface KernelToleranceDefaults {
    /** Weld ratio: two points closer than `linearRatio × scale` are one (the default of {@link ToleranceSettings.linearRatio}). */
    readonly linearRatio: number;
    /** Face-planarity ratio: a face is flat within `planarityRatio × extent` (the default of {@link ToleranceSettings.planarityRatio}). */
    readonly planarityRatio: number;
    /** Linear resolution ratio: below `resolutionRatio × scale` two lengths are one. */
    readonly resolutionRatio: number;
    /** Resolution of a curve or surface parameter (dimensionless). */
    readonly paramResolution: number;
    /** The floor a divisor is compared with before dividing (arithmetic, not geometry). */
    readonly tiny: number;
    /** A vector shorter than this has no direction (unit vectors' arithmetic noise). */
    readonly zeroVectorLength: number;
    /** The absolute face-planarity band at the reference size. */
    readonly facePlanarity: number;
    /** Two unit tangents are parallel when the angle between them (radians) is below this. */
    readonly tangentParallelism: number;
    /** How far inside a curve's ends, in parameter, a split may fall. */
    readonly curveSplitParamInset: number;
    /** The user-facing weld before a model's size scales it (`toleranceContext.linear`'s default). */
    readonly linearTolerance: number;
    /** The user-facing angular tolerance in radians (`toleranceContext.angular`'s default). */
    readonly angularTolerance: number;
}

/**
 * The kernel's default tolerances ({@link KernelToleranceDefaults}).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const KERNEL_TOLERANCES: KernelToleranceDefaults = Object.freeze({
    linearRatio: LINEAR_REL,
    planarityRatio: PLANARITY_REL,
    resolutionRatio: RESOLUTION_REL,
    paramResolution: PARAM_RESOLUTION,
    tiny: TINY,
    zeroVectorLength: TOLERANCES.zeroVectorLength,
    facePlanarity: TOLERANCES.facePlanarity,
    tangentParallelism: TOLERANCES.tangentParallelism,
    curveSplitParamInset: TOLERANCES.curveSplitParamInset,
    linearTolerance: DEFAULT_TOLERANCES.linearTolerance,
    angularTolerance: DEFAULT_TOLERANCES.angularTolerance,
});

/**
 * A model's tolerances: its weld and the two ratios a host may tune
 * (ADR-083). The same three a saved model records (`MeshTolerances`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ToleranceSettings {
    /**
     * The weld, in model units: two points closer than this are one.
     * Absent while it is unset: each edit then welds at
     * `linearRatio × its operand's size`.
     */
    readonly weld?: number;
    /**
     * Weld ratio: a host that scales the weld to its model sets it to
     * `linearRatio × the model's diagonal` (`contextLinearTolerance`).
     */
    readonly linearRatio: number;
    /** Face-planarity ratio: a face is flat within `planarityRatio × its extent`. */
    readonly planarityRatio: number;
}

/**
 * The {@link ToleranceSettings} `model` is edited under.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function toleranceSettings(model: Model): ToleranceSettings;
/**
 * The {@link ToleranceSettings} in force for every model with none of its
 * own. Deprecated: use `toleranceSettings(model)`.
 *
 * @deprecated Use `toleranceSettings(model)`.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function toleranceSettings(): ToleranceSettings;
export function toleranceSettings(model?: Model): ToleranceSettings {
    const t = model === undefined ? tolerancesInForce() : tolerancesOf(meshOf(model));
    return settingsOf(t.weld, t.linearRatio, t.planarityRatio);
}

/**
 * Change the {@link ToleranceSettings} of `model` named in `settings`, and
 * return them all as they now are. Other models keep theirs. A value that
 * is not a finite positive number is ignored. A change applies to the
 * model's next edit; it does not re-weld or re-check the model. Its save
 * records them, and `configureTolerances(model, KERNEL_TOLERANCES)` puts
 * the ratios back to their defaults.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function configureTolerances(model: Model, settings: Partial<ToleranceSettings>): ToleranceSettings;
/**
 * Change the {@link ToleranceSettings} named in `settings` for every model,
 * those with tolerances of their own included. Deprecated: use
 * `configureTolerances(model, settings)`.
 *
 * @deprecated Use `configureTolerances(model, settings)`.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function configureTolerances(settings: Partial<ToleranceSettings>): ToleranceSettings;
export function configureTolerances(first: Model | Partial<ToleranceSettings>, second?: Partial<ToleranceSettings>): ToleranceSettings {
    const mesh = meshOrNull(first);
    if (mesh) {
        const s = second ?? {};
        const t = tolerancesOf(mesh);
        setOwnTolerances(mesh, {
            weld: positive(s.weld) ?? t.weld,
            linearRatio: positive(s.linearRatio) ?? t.linearRatio,
            planarityRatio: positive(s.planarityRatio) ?? t.planarityRatio,
        });
        return toleranceSettings(first as Model);
    }
    const settings = first as Partial<ToleranceSettings>;
    const linear = settings.linearRatio, planarity = settings.planarityRatio, weld = positive(settings.weld);
    if (linear !== undefined) setLinearRel(linear);
    if (planarity !== undefined) setPlanarityRel(planarity);
    if (weld !== undefined) toleranceContext.update({ linearTolerance: weld });
    return toleranceSettings();
}

/** A finite positive number, or `undefined`. */
function positive(x: unknown): number | undefined {
    return typeof x === 'number' && x > 0 && x < Infinity ? x : undefined;
}

function settingsOf(weld: number | null, linearRatio: number, planarityRatio: number): ToleranceSettings {
    return weld !== null ? { weld, linearRatio, planarityRatio } : { linearRatio, planarityRatio };
}
