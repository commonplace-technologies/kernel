/**
 * The folds of a sheet tighter than its material allows: each bent
 * crease's inside radius against the smallest radius the material folds
 * to without cracking (`SheetMaterial.minFoldRadius`), about the crease's
 * own axis.
 *
 * Which limit applies is read from the angle between the crease and the
 * grain, in the flat sheet: the two published radii blended by `cos²` and
 * `sin²` of that angle, as `requiredBendRadius` blends a sheet stock's.
 * Without a grain, or when the grain lies across the ground panel, the
 * stricter of the two. A report, not a refusal: the geometry is valid, a
 * shop just can't bend it.
 *
 * @module
 */
import * as libm from '../math/fdlibm';
import { FOLD_FLAT_ANGLE } from '../math/tolerances/folding';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import type { FoldSheet } from './FoldSheet';
import { panelGrainAngles, restLayouts } from './FlexFoldParts';
import { creaseJoint, type MinFoldRadius, type SheetMaterial } from './SheetPlate';

/**
 * One fold tighter than its material allows.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface TightFold {
    /** The crease's edge. */
    readonly edgeId: string;
    /** The bend's inside radius. */
    readonly radius: number;
    /** The smallest radius the material bends to about this crease's axis. */
    readonly minFoldRadius: number;
}

/**
 * The smallest radius about an axis at `angle` (radians) from the grain:
 * the two radii blended by `cos²` and `sin²`; `null`, the stricter.
 * @internal
 */
export function minRadiusAt(limit: MinFoldRadius, angle: number | null): number {
    const { axisAlongGrain: along, axisAcrossGrain: across } = limit;
    if (angle === null || along === across) return Math.max(along, across);
    const c = libm.cos(angle);
    const c2 = c * c;
    return along * c2 + across * (1 - c2);
}

/**
 * Each bent crease of `sheet` (fold angle `angles[i]`, radians, past flat)
 * whose radius under `material` is under its material's smallest radius,
 * by more than rounding. Empty when `material` states no limit.
 * @internal
 */
export function tightFolds(
    sheet: FoldSheet,
    material: SheetMaterial,
    angles: ArrayLike<number>,
    ground: number,
    grain?: readonly number[],
): TightFold[] {
    const limit = material.minFoldRadius;
    if (!limit) return [];
    // Rigid panels: each laid out as it stands (no side flexes).
    const layouts = grain && limit.axisAlongGrain !== limit.axisAcrossGrain
        ? restLayouts(sheet, new Uint8Array(sheet.panelIds.length), () => 0)
        : null;
    const grainAngles = layouts ? panelGrainAngles(sheet, ground, grain!, layouts) : null;
    const out: TightFold[] = [];
    sheet.creases.forEach((c, i) => {
        if (c.virtual || !(Math.abs(angles[i]) > FOLD_FLAT_ANGLE)) return;
        const { joint, radius } = creaseJoint(sheet, material, i);
        if (joint !== 'bend') return;
        let angle: number | null = null;
        if (grainAngles && layouts && !Number.isNaN(grainAngles[c.out])) {
            const L = layouts[c.out];
            const a = L.get(c.start)!, b = L.get(c.end)!;
            angle = libm.atan2(b[1] - a[1], b[0] - a[0]) - grainAngles[c.out];
        }
        const min = minRadiusAt(limit, angle);
        if (radius < min * (1 - RESOLUTION_REL)) out.push({ edgeId: c.edgeId, radius, minFoldRadius: min });
    });
    return out;
}
