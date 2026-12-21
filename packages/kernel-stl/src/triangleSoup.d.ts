import type { ImportDefinition, Vec3 } from '@commonplace-technologies/kernel/step-support';
/**
 * The definition `id` of the triangles `indices` (three per triangle)
 * over the points `at(i)`; null when every triangle is degenerate.
 * @internal
 */
export declare function triangleSoupDefinition(id: string, name: string | undefined, indices: ArrayLike<number>, at: (i: number) => Vec3): ImportDefinition | null;
/**
 * The triangles of a soup (by their first index) that repeat another on
 * the same three corners, to be read as fewer. A soup states a triangle
 * twice in two ways, and either way, built as written, the shell lies on
 * itself (validator rule 36b: two faces of one component on one
 * boundary and one region):
 *
 * - **Facing the same way**: the same surface written again (a model
 *   exported as several stacked copies). It is read once.
 * - **Facing opposite ways**: a sheet of no thickness with both sides
 *   written. Joined to the rest of the soup (a fin left on a solid, the
 *   wall two touching solids share) it bounds no volume, and the pair
 *   cancels: the faces beside its edges meet as they would without it.
 *   Standing free (a double-sided panel, every edge of it in such pairs
 *   only), canceling would lose it, so one side is kept, an open sheet.
 *
 * So of the triangles on one set of corners, the copies facing one way
 * cancel those facing the other, and one of the rest (if any) is kept.
 * The corners are compared exactly: a soup's repeats are written from the
 * same numbers. Near repeats are the builder's weld's.
 * @internal
 */
export declare function repeatedTriangles(indices: ArrayLike<number>, at: (i: number) => Vec3): Set<number>;
