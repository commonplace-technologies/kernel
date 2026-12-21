import type { ImportDefinition, Vec3 } from '@commonplace-technologies/kernel/step-support';
type Face = ImportDefinition['faces'][number];
/**
 * The corner of the triangle `t` that lies along the opposite side,
 * strictly between its ends (a cap), or -1. With `tol` 0 the test is the
 * builder's own share of the side's length.
 * @internal
 */
export declare function capCorner(t: readonly Vec3[], tol: number): number;
/** @internal */
export interface LeftOutClosure {
    /** The definition's faces without the left-out ones, closed over them. */
    faces: Face[];
    /** Left-out faces with two corners nearer than the tolerance, joined into one. */
    joined: number;
    /** Caps whose middle corner was put on the side it lies along. */
    split: number;
    /** Kept faces that lost their area to the joins and were left out too. */
    collapsed: number;
    /** The left-out faces (indices into the definition) that are faces again, their near corners joined. */
    restored: number[];
}
/**
 * The faces of `def` without those in `leftOut` (indices into
 * `def.faces`), closed over the left-out triangles. `tol` is the length
 * the oracle judged by (`oracleTolerance`), or 0 for triangles with no
 * area at all (only caps are closed over then). A left-out face with
 * holes is only left out.
 * @internal
 */
export declare function closeOverLeftOutTriangles(def: ImportDefinition, leftOut: ReadonlySet<number>, tol: number): LeftOutClosure;
export {};
