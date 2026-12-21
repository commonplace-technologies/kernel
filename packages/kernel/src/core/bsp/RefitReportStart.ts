/**
 * The empty report a curved-face re-fit (`TrimmedRailRefit.ts`) starts
 * from and fills in.
 */
import type { Writable } from '../math/Writable';
import type { TrimmedRailRefitReport } from './TrimmedRailRefit';

/**
 * A report with nothing in it.
 * @internal
 */
export function emptyRefitReport(): Writable<TrimmedRailRefitReport> {
    return { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
}
