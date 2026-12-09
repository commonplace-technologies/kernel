/**
 * Mesh checks shared by kernel tests and the ADR-108 D8 imprint-on-commit
 * tool tests (a host tool re-exports them): the
 * validator with rules 20 / 22 / 23 on, topology counts, the saved bytes,
 * the W13 gate armed, and a flat sheet in a frame.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh, Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
    type MeshPostconditionRefusal,
} from '../commands/MeshPostconditionGate';
import { handFace, type Frame } from '../math/CurveSurfaceIntersection.testutil';

/**

 * Validator rules 20 (coplanar fold), 22 (loop membership), 23 (face liveness).

 * @internal

 */
export const OPTS = { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true } as const;

/**

 * The mesh's errors with every opt-in rule this work touches.

 * @internal

 */
export function errorsOf(mesh: HalfEdgeMesh): string[] {
    return validateMesh(mesh, undefined, OPTS);
}

/**

 * V, E, F, H and connected components.

 * @internal

 */
export function topo(mesh: HalfEdgeMesh): { V: number; E: number; F: number; H: number; C: number } {
    const parent = new Map<string, string>();
    const find = (x: string): string => {
        while (parent.get(x) !== x) x = parent.get(x)!;
        return x;
    };
    for (const v of mesh.vertices.keys()) parent.set(v, v);
    let H = 0;
    for (const h of mesh.halfEdges.values()) {
        if (!h.twin) continue;
        const a = find(h.vertex.id), b = find(h.twin.vertex.id);
        if (a !== b) parent.set(a, b);
    }
    for (const f of mesh.faces.values()) H += f.innerLoops.length;
    return {
        V: mesh.vertices.size,
        E: mesh.halfEdges.size / 2,
        F: mesh.faces.size,
        H,
        C: new Set([...parent.keys()].map(find)).size,
    };
}

/**

 * The mesh's saved form, for byte-identical comparisons.

 * @internal

 */
export const bytes = (m: HalfEdgeMesh): string => JSON.stringify(m.toJSON());

/**

 * Arm the W13 gate; returns the refusals it raises. Call {@link disarmGate} after.

 * @internal

 */
export function armGate(): MeshPostconditionRefusal[] {
    const refusals: MeshPostconditionRefusal[] = [];
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler((r) => { refusals.push(r); });
    return refusals;
}

/**

 * @internal

 */
export function disarmGate(): void {
    setMeshPostconditionRefusalHandler(null);
    _resetMeshPostconditionGate();
}

/**

 * A flat open sheet through `pts` (local), in frame `f`, `ruled` when it is a quad.

 * @internal

 */
export function sheet(mesh: HalfEdgeMesh, f: Frame, pts: Vector3[]): Face {
    return handFace(mesh, pts.map((p) => f.map(p)), (r) => (r.length === 4
        ? { kind: 'ruled', railA: r[0], railB: r[2] }
        : { kind: 'planar' }));
}

/**

 * A point in frame `f`'s local coordinates.

 * @internal

 */
export function toLocal(f: Frame, p: Vector3): Vector3 {
    const q = p.clone().sub(f.map(new Vector3()));
    return new Vector3(
        q.dot(f.dir(new Vector3(1, 0, 0))), q.dot(f.dir(new Vector3(0, 1, 0))), q.dot(f.dir(new Vector3(0, 0, 1))),
    ).divideScalar(f.k);
}

