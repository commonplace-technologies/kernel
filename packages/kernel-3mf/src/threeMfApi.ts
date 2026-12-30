/**
 * The 3MF package's 0.2 surface: the names the package exports, declared
 * here under the names it gives them. It writes kernel bodies as 3MF
 * files for 3D printing. The bodies are the kernel package's models,
 * placed.
 */
import type { PlacedModel } from '@commonplace-technologies/kernel/step-support';
import {
    write3mfBodies,
    type ThreeMfWriteOptions as ThreeMfWriteOptionsImpl,
    type ThreeMfWriteResult as ThreeMfWriteResultImpl,
} from './write3mf';

/**
 * How `write3mf` writes: the unit the file states (millimeters when left
 * out, as printers read it), how far a triangle may lie from a curved face
 * (in that unit; by default each face's own size sets it, as the kernel
 * draws it), the file's title, and each model's part name (`body1`,
 * `body2`, … when left out).
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export type Write3mfOptions = ThreeMfWriteOptionsImpl;

/**
 * The file `write3mf` wrote (`bytes`, a ZIP archive) and the ledger: the
 * triangle count, what 3MF could not hold, how many faces gave no
 * triangles, the models written as surfaces because they are not closed,
 * and the colors kept.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export type Write3mfResult = ThreeMfWriteResultImpl;

/**
 * Write placed models as a 3MF file: each model a part of its own, named,
 * its faces' triangles (a curved face's within the chord tolerance of its
 * surface) over corners the faces share, so a closed model is a closed
 * part a printer fills. A model that is not closed is written as a
 * surface. The file states its unit, and a face's color becomes one of
 * the file's base materials. 3MF keeps triangles, so the exact surfaces
 * and edges are not in the file.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export function write3mf(bodies: readonly PlacedModel[], options: Write3mfOptions = {}): Write3mfResult {
    return write3mfBodies(bodies, options);
}
