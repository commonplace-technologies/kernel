/**
 * The glTF package's 0.2 surface: the names the package exports, declared
 * here under the names it gives them. It writes kernel bodies as binary
 * glTF (`.glb`). The bodies are the kernel package's models, placed.
 */
import type { PlacedModel } from '@commonplace-technologies/kernel/step-support';
import {
    writeGltfBodies,
    type GltfWriteOptions as GltfWriteOptionsImpl,
    type GltfWriteResult as GltfWriteResultImpl,
} from './gltfWrite';

/**
 * How `writeGltf` writes: how far a triangle may lie from a curved face
 * (in meters; by default each face's own size sets it, as the kernel
 * draws it), the scene's name, and each model's name (`body1`, `body2`,
 * … when left out). glTF fixes the unit (meters) and the up axis (Y), so
 * neither is an option.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export type GltfWriteOptions = GltfWriteOptionsImpl;

/**
 * The file `writeGltf` wrote (`bytes`, a `.glb`), and the ledger: the
 * triangle count, what glTF could not hold, the turn from Z up to Y up,
 * and how many faces gave no triangles.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export type GltfWriteResult = GltfWriteResultImpl;

/**
 * Write placed models as one binary glTF 2.0 file (`.glb`), for the web,
 * AR and renderers: each model a node and a mesh, every face's triangles
 * (a curved face's within the chord tolerance of its surface), in meters
 * and turned from the kernel's Z up to glTF's Y up. Normals are smooth
 * across a face and sharp at its edges. A face's color becomes a
 * material; a model that is not closed, such as a sheet, is drawn on both
 * sides. glTF keeps triangles, so the exact surfaces and edges are not in
 * the file, and the kernel does not read it back.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export function writeGltf(bodies: readonly PlacedModel[], options: GltfWriteOptions = {}): GltfWriteResult {
    return writeGltfBodies(bodies, options);
}
