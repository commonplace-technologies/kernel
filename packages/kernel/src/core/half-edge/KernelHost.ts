/**
 * ADR-037 Phase 1 — the shape of the geometry kernel's boundary.
 *
 * The kernel stays in TypeScript, and the hedge that keeps a later WASM
 * extraction cheap is that it already looks like one: functions over
 * plain data, with nothing on the far side of the call. This module
 * states that shape as types. It adds no runtime indirection; nothing
 * calls through it.
 *
 * What the kernel (`packages/kernel/src/core/half-edge`, tests aside) may depend on:
 *
 * - itself, `core/math`, and the other pure geometry modules beside it
 *   (`bsp`, `arrangement`, `controller`, `analysis`, `spatial`, …);
 * - its own math value types, {@link KERNEL_VALUE_TYPES} from
 *   `core/math/linear`: the vectors, matrices and rays a port would
 *   marshal as arrays of numbers (nothing from `three`, ADR-132 §4);
 * - leaf libraries that are themselves pure (`earcut`, `uuid`,
 *   `manifold-3d`).
 *
 * What it may not: React, the store, `three`,
 * and the app (the scene graph, commands, tools, UI, I/O). The lint in
 * `eslint.config.js` enforces this from `eslint-rules/kernel-boundary.json`.
 * Where the app needs to hear from the kernel, the kernel offers a
 * registry and the app registers with it (`registerColumnTriangulator`, for one), never the other way round.
 *
 * The kernel's instance surface is {@link IGeometryKernel}, which
 * `HalfEdgeMesh` implements.
 *
 * The other direction has a boundary too: outside the kernel, code reads
 * it through `KernelQuery.ts` and changes it through the verbs
 * (`packages/kernel/src/core/verbs`), by entity id with plain values back
 * ({@link IsPlainData}). The files that still reach into half-edge
 * internals are a host's own shrink-only list.
 * @internal
 */
import type { Box3, Line3, Matrix3, Matrix4, Plane, Quaternion, Ray, Vector2, Vector3 } from '../math/linear';
import type { IGeometryKernel } from '../IGeometryKernel';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';

/**
 * The kernel's math value types (`core/math/linear`).
 * @internal
 */
export const KERNEL_VALUE_TYPES = [
    'Box3', 'Line3', 'Matrix3', 'Matrix4', 'Plane', 'Quaternion', 'Ray', 'Vector2', 'Vector3',
] as const;

/**
 * A math value the kernel may take or return.
 * @internal
 */
export type KernelValue = Box3 | Line3 | Matrix3 | Matrix4 | Plane | Quaternion | Ray | Vector2 | Vector3;

/**
 * Plain data across the boundary: what a WASM port could marshal. Numbers,
 * strings, booleans, the math value types, and arrays and records of
 * them. A class instance with behavior (a `HalfEdgeMesh`, a scene node)
 * is not plain data; a kernel function that takes a mesh is a method of
 * the kernel's instance surface ({@link KernelHost}).
 * @internal
 */
export type KernelData =
    | number
    | string
    | boolean
    | null
    | undefined
    | KernelValue
    | readonly KernelData[]
    | { readonly [key: string]: KernelData };

/**
 * A kernel entry point: a function from plain data to plain data.
 * @internal
 */
export type KernelFunction<Args extends readonly KernelData[], Result extends KernelData | void> =
    (...args: Args) => Result;

/**
 * The kernel's instance surface, as the app sees it.
 * @internal
 */
export type KernelHost = IGeometryKernel;

/**
 * Whether `T` is plain data a caller may hold after the call: numbers,
 * strings, booleans, the math value types, and arrays and records of
 * them. A kernel entity (`HalfEdge`, `Face`, `Vertex`), the mesh, a
 * `Map` or `Set`, and anything with a method are not: they are the data
 * structure itself, or live references into it. This is {@link KernelData}
 * as a check, so that an `interface` (which has no index signature) can
 * pass it too. An `unknown` member passes: it is opaque data its producer
 * vouches for (a JSON snapshot); the check is for the typed leaks.
 * @internal
 */
export type IsPlainData<T> = false extends PlainMember<T> ? false : true;

type PlainMember<T> =
    unknown extends T ? true
        : T extends HalfEdge | Face | Vertex | HalfEdgeMesh ? false
        : T extends string | number | boolean | null | undefined | void | KernelValue ? true
            : T extends (...args: never[]) => unknown ? false
                : T extends ReadonlyMap<unknown, unknown> | ReadonlySet<unknown> ? false
                    : T extends readonly (infer E)[] ? PlainMember<E>
                        : T extends object ? (false extends { [K in keyof T]-?: PlainMember<T[K]> }[keyof T] ? false : true)
                            : false;
