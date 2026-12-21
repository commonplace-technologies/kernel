/**
 * A fitted STL B-rep written as a STEP file (AP214, `AUTOMOTIVE_DESIGN`):
 * each closed shell a `MANIFOLD_SOLID_BREP`, each open one a
 * `SHELL_BASED_SURFACE_MODEL`, faces on `PLANE`, `CYLINDRICAL_SURFACE`,
 * `CONICAL_SURFACE`, `SPHERICAL_SURFACE` and `TOROIDAL_SURFACE`, edges on
 * `LINE`, `CIRCLE`, `ELLIPSE` and `B_SPLINE_CURVE_WITH_KNOTS`. The import
 * reads it back through the STEP reader, so the fitted model is assembled,
 * checked and built by the same code as a STEP file's; and the text is a
 * STEP file any CAD program opens.
 * @internal
 */
import type { StlBrep } from './stlBrep';
/**
 * The B-rep as STEP text, lengths in `unit` (`mm`, `cm` or `m`), stating
 * `uncertainty` as the file's distance accuracy.
 * @internal
 */
export declare function writeStlBrepStep(brep: StlBrep, unit_: 'mm' | 'cm' | 'm', uncertainty: number, name?: string): string;
