/**
 * The IFC package's 0.1 surface: the names the package exports, declared
 * here under the names it gives them. It reads an IFC file's building
 * elements into kernel bodies; the bodies are the kernel package's
 * `HalfEdgeMesh`. The host's own import does not load this file.
 */
import {
    readIfcBodies,
    type IfcBodiesResult as IfcBodiesResultImpl,
    type IfcBody as IfcBodyImpl,
    type IfcCutStats as IfcCutStatsImpl,
    type IfcElement as IfcElementImpl,
} from './io/ifc/ifcBodies';
import type { IfcStats as IfcStatsImpl } from './io/ifc/ifcReader';

/**
 * One body of a building element: its mesh in meters, whether it is a
 * sheet that does not close (`open`), and where it stands (`matrix`, a
 * column-major 4×4, its translation in meters).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcBody = IfcBodyImpl;

/**
 * One building element read from an IFC file: its `GlobalId`, its IFC
 * class (`IfcWall`), its name, its bodies, and the openings and clippings
 * cut in it (`cuts.made`) or left uncut because the Boolean refused them
 * (`cuts.refused`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcElement = IfcElementImpl;

/**
 * What the reader found: elements, body items by kind, openings and
 * clippings, and the items it did not read, by entity and reason.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcStats = IfcStatsImpl;

/**
 * What the openings and clippings came to: cut, missed (the cutting solid
 * did not reach the body), refused by reason, and the time they took.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcCutStats = IfcCutStatsImpl;

/**
 * What `readIfc` read (`ok`, with the elements, the file's schema, unit
 * and precision, what was read and cut, and a ledger of what was kept,
 * changed and left out), or why nothing was built (`code`, `message`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcReadResult = IfcBodiesResultImpl;

/**
 * Read an IFC file (IFC2X3, IFC4, IFC4X3; the ISO 10303-21 encoding) into
 * kernel bodies, one or more per building element. Extruded profiles come
 * in as exact solids (a circle extruded is a cylinder), faceted B-reps and
 * surface models as their flat faces, and each opening and clipping is
 * cut with the kernel's Boolean. What the reader does not read is left
 * out and counted with a reason; it is never approximated.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function readIfc(bytes: Uint8Array): Promise<IfcReadResult> {
    return readIfcBodies(bytes);
}
