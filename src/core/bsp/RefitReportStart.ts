/**
 * The empty report a curved-face re-fit (`TrimmedRailRefit.ts`) starts
 * from and fills in.
 */
import { withDeprecatedNames } from '../deprecatedNames';
import type { Writable } from '../math/Writable';
import type { TrimmedRailRefitReport } from './TrimmedRailRefit';

/**
 * A report with nothing in it.
 * @internal
 */
export function emptyRefitReport(): Writable<TrimmedRailRefitReport> {
    const report = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 } as unknown as Writable<TrimmedRailRefitReport>;
    return withDeprecatedNames(report, REPORT_NAMES);
}

/** The report's earlier field names (until 0.2.0). */
const REPORT_NAMES = { curvedFacets: 'curvedFacetCount', leftFaceted: 'stillFacetedCount' } as const;
