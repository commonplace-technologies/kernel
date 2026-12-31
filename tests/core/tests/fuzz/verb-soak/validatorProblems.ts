/**
 * What the verb fuzzer holds a document to after each step: the
 * validator's problems, by signature, and rule 45's, which the validator
 * leaves out unless asked.
 * @internal
 */
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { facesMeetImplOrNull, loadFacesMeet } from '../../../../../packages/kernel/src/core/half-edge/FacesMeetCore';
import { validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { normalizeMessage as norm } from './signature';

/**
 * Load rule 45's reading. The rule reports nothing until it has loaded, so
 * a run that could not load it has not checked it: this throws then.
 * @internal
 */
export async function loadCrossings(): Promise<void> {
    await loadFacesMeet();
    if (!facesMeetImplOrNull()) throw new Error('verb fuzzer: rule 45 (FacesMeet) did not load');
}

/**
 * Rule 45's problems in `meshes` after a step, by signature: no two faces
 * of a shell that share no edge pass through each other. A step that
 * leaves one fails its sequence, so the document before a step has none
 * and is not read again. A mesh whose verb kept a shape crossing itself
 * and said so (`selfCrossing.*`, in `crossing`) is not held to it.
 * @internal
 */
export function crossingsIn(meshes: Iterable<HalfEdgeMesh>, crossing: ReadonlySet<HalfEdgeMesh>): string[] {
    const meet = facesMeetImplOrNull();
    if (!meet) return [];
    const out = new Set<string>();
    for (const mesh of meshes) {
        if (!crossing.has(mesh)) for (const e of meet.checkFacesMeet(mesh)) out.add(problemSignature(e));
    }
    return [...out];
}

/**
 * The validator's problems in `mesh`, by signature; checked as closed when every half-edge has a face.
 * @internal
 */
export function problemsOf(mesh: HalfEdgeMesh): Set<string> {
    let closed = mesh.faces.size > 0;
    for (const h of mesh.halfEdges.values()) if (!h.face) { closed = false; break; }
    return new Set(validateMesh(mesh, '+1', { expectClosed: closed }).map(problemSignature));
}

/** A validator problem without its ids and numbers, its rule tag (`[rule36]`) kept whole in front. */
function problemSignature(problem: string): string {
    const rule = problem.match(/\[rule\s*(\d+[a-z]?)\]/i);
    return rule ? `[rule${rule[1]}] ${norm(problem.replace(rule[0], ''))}` : norm(problem);
}
