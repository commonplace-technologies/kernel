import { type FitSurface } from './stlSurface';
import { type V3 } from './stlMath';
/**
 * The minimax fit of `start`'s kind to `points`, from `start` (the
 * least-squares fit of the same points).
 * @internal
 */
export declare function minimaxFit(start: FitSurface, points: readonly V3[]): FitSurface;
