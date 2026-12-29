/**
 * The OBJ package's 0.2 surface: the names the package exports, declared
 * here under the names it gives them. It writes kernel bodies as
 * Wavefront OBJ. The bodies are the kernel package's models, placed.
 */
import type { PlacedModel } from '@commonplace-technologies/kernel/step-support';
import {
    writeObjBodies,
    type ObjWriteOptions as ObjWriteOptionsImpl,
    type ObjWriteResult as ObjWriteResultImpl,
} from './objWrite';

/**
 * How `writeObj` writes: the unit the file's numbers are in (meters when
 * left out, as viewers and renderers read OBJ), how far a triangle may lie
 * from a curved face (in that unit; by default each face's own size sets
 * it, as the kernel draws it), the name in the file's first line, each
 * model's object name (`body1`, `body2`, … when left out), and the file
 * name the OBJ gives for its materials (`materials.mtl` when left out).
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export type ObjWriteOptions = ObjWriteOptionsImpl;

/**
 * The file `writeObj` wrote (`text`), the MTL file it names when some face
 * has a color (`materials`), and the ledger: the triangle count, what OBJ
 * could not hold, and how many faces gave no triangles.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export type ObjWriteResult = ObjWriteResultImpl;

/**
 * Write placed models as a Wavefront OBJ file: each model an object, each
 * face a group named by its id, every face's triangles (a curved face's
 * within the chord tolerance of its surface) over corners the faces share,
 * so the file closes where the body does. Vertex normals are smooth across
 * a face and sharp at its edges. A face's color becomes a material in the
 * companion MTL file. OBJ keeps triangles, so the exact surfaces and edges
 * are not in the file.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export function writeObj(bodies: readonly PlacedModel[], options: ObjWriteOptions = {}): ObjWriteResult {
    return writeObjBodies(bodies, options);
}
