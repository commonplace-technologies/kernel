/**
 * The STL package's 0.1 surface: the names the package exports, declared
 * here under the names it gives them. It reads an STL file (binary or
 * ASCII) into kernel bodies whose faces lie on exact planes, cylinders,
 * cones, spheres and tori fitted to the file's triangles; a part no
 * surface fits comes in as its triangles. The bodies are the kernel
 * package's `HalfEdgeMesh`. The host's own import does not load this file.
 */
import {
    readStlBodies,
    type StlFitReport as StlFitReportImpl,
    type StlReadOptions as StlReadOptionsImpl,
    type StlReadResult as StlReadResultImpl,
} from './io/stl/stlRead';

/**
 * How `readStl` reads: the unit the file's numbers are in (STL states
 * none; millimeters when left out), how far a corner may lie from the
 * surface fitted to it (in that unit; by default a millionth of the
 * mesh's size, never less than the file's own float32 rounding), `fit:
 * false` to bring the triangles in as they are, and the body's name when
 * the file gives none.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StlReadOptions = StlReadOptionsImpl;

/**
 * What the fitter found: the file's triangles, connected pieces and how
 * many are closed, the faces it made by surface, the pieces it brought in
 * as triangles and why, the farthest it moved a corner onto its surfaces,
 * the built bodies' flat and curved faces, and the fitted model as a STEP
 * file.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StlFitReport = StlFitReportImpl;

/**
 * What `readStl` read (`ok`, with the bodies in meters, their placements,
 * the unit and tolerance it read at, and the fitter's report), or why
 * nothing was built (`code`, `message`). `ledger` says in sentences what
 * was kept, changed and left out.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StlReadResult = StlReadResultImpl;

/**
 * Read an STL file (binary or ASCII) into kernel bodies. The triangles are
 * split into regions, each fitted with a plane, cylinder, cone, sphere or
 * torus; the regions become a B-rep with exact edges (lines, circles,
 * ellipses, and B-spline curves where two fitted surfaces cross in no
 * conic), which the kernel checks as it checks a STEP file's. A piece the
 * fitter or the checks refuse comes in as its own triangles.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function readStl(bytes: Uint8Array, options: StlReadOptions = {}): Promise<StlReadResult> {
    return readStlBodies(bytes, options);
}
