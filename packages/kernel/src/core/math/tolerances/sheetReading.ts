/**
 * Named tolerances of reading a solid as a sheet of constant thickness
 * (`packages/kernel/src/core/analysis/SheetReading.ts`). Each is a
 * judgment about drawn parts, stated against the basis.
 * @module
 */

import { ANGULAR_RESOLUTION, APPROXIMATION_REL, decades } from './basis';

/**
 * Two flat faces face each other, or two cylinders share an axis
 * direction, when `1 − |cos θ|` of their normals or axes is at most this
 * (θ about 0.08°). Basis: {@link ANGULAR_RESOLUTION}; a part drawn with
 * parallel skins states them parallel to the file's own precision, far
 * inside it.
 * @internal
 */
export const SHEET_PARALLEL = ANGULAR_RESOLUTION; // 1e-6

/**
 * How far, as a fraction of the thickness, a skin may depart from the
 * thickness and still be read as one sheet: a facing pair's distance, a
 * bend's two radii, or its two axes. The reading records the largest
 * departure it took. Basis: twice `decades(APPROXIMATION_REL, 4)`. Drawn
 * parts state their thickness to three or four figures, and NIST CTC 03
 * places one bend's outside axis 1.0% of the thickness off its inside
 * axis (19 µm on 1.9 mm).
 * @internal
 */
export const SHEET_THICKNESS_SPREAD = 2 * decades(APPROXIMATION_REL, 4); // 2e-2

/**
 * The thickest a sheet may be, as a fraction of its bounding-box diagonal.
 * Past it a part is a block, not a sheet. Basis: five times
 * `decades(APPROXIMATION_REL, 4)`. Sheet-metal parts in the public corpora
 * sit near 0.3% to 1%, and boards and panels near 2% to 4%.
 * @internal
 */
export const SHEET_THIN_REL = 5 * decades(APPROXIMATION_REL, 4); // 5e-2

/**
 * A flat floor is part-way into the thickness (an engraving), not at a
 * skin, when every point of it is deeper than this fraction of the
 * thickness behind the skin and this far short of the far skin. Basis:
 * {@link SHEET_THIN_REL}, the same judgment of a feature that is small
 * against the part it is cut in.
 * @internal
 */
export const SHEET_FEATURE_DEPTH = SHEET_THIN_REL; // 5e-2
