/**
 * The public read of a sheet as a mechanism ({@link foldMechanism}),
 * beside the `fold` verb: kept out of `kernelApi.ts`, which is at its size cap.
 * @module
 */
import type { Model } from './Model';
import { kernelQuery } from './half-edge/KernelQuery';
import { foldMechanism as foldMechanismImpl, type FoldClosureLoop as FoldClosureLoopImpl, type FoldMechanism as FoldMechanismImpl, type FoldMechanismCrease as FoldMechanismCreaseImpl, type FoldMechanismOptions as FoldMechanismOptionsImpl } from './folding/FoldMechanism';

/**
 * Read the sheet the faces `faceIds` make as a mechanism, the way
 * the `fold` verb solves it (Tachi, "Simulation of Rigid Origami", 2009): its
 * creases with their fold angles, the closure loops (the panels round
 * each vertex inside the sheet, and round each hole in it, must come back
 * onto themselves) with each loop's rows and their derivatives by each
 * crease's angle, and how many ways the sheet can fold from where it
 * stands. With `degrees`, the rows are read at those fold angles instead,
 * the model unmoved. For a host that moves the panels with a solver of its
 * own. Refuses with the sheet's reason when the faces are not one sheet.
 * Reads the mesh; changes nothing.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function foldMechanism(model: Model, faceIds: readonly string[], options: FoldMechanismOptionsImpl = {}): FoldMechanismImpl {
    return foldMechanismImpl(kernelQuery(model)!, faceIds, options);
}

/**
 * What {@link foldMechanism} read: the sheet's creases, its closure
 * loops and its freedoms, or why the faces are not a sheet.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldMechanism = FoldMechanismImpl;

/**
 * One crease of a {@link FoldMechanism}: its edge, its ends, the faces on
 * either side, and its fold angle in degrees.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldMechanismCrease = FoldMechanismCreaseImpl;

/**
 * One closure loop of a {@link FoldMechanism}: the creases crossed going
 * round a vertex or a hole, how far the loop is from closing, and the
 * derivatives of that by each crease's angle.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldClosureLoop = FoldClosureLoopImpl;

/**
 * The options of {@link foldMechanism}: the face that stays put, and
 * fold angles to read the rows at.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldMechanismOptions = FoldMechanismOptionsImpl;
