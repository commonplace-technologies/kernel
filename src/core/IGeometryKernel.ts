import type { Vec3Out } from './math/Vec3Like';

/**
 * Something a kernel method writes a point into: three's `Vector3` is one.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Vec3Target {
    /** Set the three coordinates. */
    set(x: number, y: number, z: number): unknown;
}

/**
 * The axis-aligned box {@link IGeometryKernel.boundingBox} gives: its
 * corners, and the `Box3`-style helpers that write its center or size into
 * a target and return the target.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface KernelBoundingBox {
    /** The lowest corner. */
    readonly min: Vec3Out;
    /** The highest corner. */
    readonly max: Vec3Out;
    /** Write the box's center into `target`, and return it. */
    center<T extends Vec3Target>(target: T): T;
    /** Write the box's size along x, y and z into `target`, and return it. */
    size<T extends Vec3Target>(target: T): T;
    /** The earlier name of `center`, kept until 0.2.0. @deprecated Use `center`. */
    getCenter<T extends Vec3Target>(target: T): T;
    /** The earlier name of `size`, kept until 0.2.0. @deprecated Use `size`. */
    getSize<T extends Vec3Target>(target: T): T;
}

/**
 * Abstract interface for all geometry kernels in the host.
 *
 * Per ADR-008, the kernel is a single `HalfEdgeMesh`; non-linear edge
 * geometry is carried via `EdgeCurve` on half-edges rather than in a
 * parallel kernel. The `type` discriminant is retained so tools and the
 * command system can program against the interface and future-ADR
 * curve-family extensions land without interface churn.
 *
 * @since 2025-Q4
 * @stability stable
 * @public
 */
export interface IGeometryKernel {
    /**
     * Discriminant that identifies the kernel implementation. Reserved
     * for future variants; the only value today is `'half-edge'`.
     */
    readonly type: 'half-edge';

    /**
     * Unique identifier for this kernel instance.
     *
     * Typically corresponds to a context definition ID in the scene
     * graph, allowing commands and the undo system to locate the correct
     * kernel after deserialization.
     */
    readonly id: string;

    /**
     * Arbitrary key/value configuration specific to the kernel implementation.
     *
     * Examples: face-detection BFS limits, rendering chord deviation.
     */
    readonly config: Record<string, unknown>;

    /**
     * Optional callback invoked when the kernel encounters a non-fatal
     * condition (e.g. degenerate face, dangling half-edge).
     *
     * Set to `null` to suppress warnings.
     *
     * @param msg - Human-readable warning message.
     */
    readonly onWarning: ((msg: string) => void) | null;

    /**
     * Computes the axis-aligned bounding box of all geometry in the kernel.
     *
     * Returns `null` if the kernel contains no geometry (e.g. an empty mesh).
     * The returned object includes helper methods compatible with the Three.js
     * `Box3` API for convenience.
     *
     * @returns The bounding box with `min`/`max` corners and `center`/`size`
     *          helpers, or `null` if the kernel is empty.
     */
    boundingBox(): KernelBoundingBox | null;

    /** The earlier name of `boundingBox`, kept until 0.2.0. @deprecated Use `boundingBox`. */
    getBoundingBox(): KernelBoundingBox | null;

    /**
     * Deletes a set of entities (vertices, edges, and/or faces) by their IDs.
     *
     * The kernel is responsible for maintaining topological consistency after
     * deletion (e.g. removing dangling half-edges when a face is deleted).
     *
     * @param ids - The set of entity IDs to remove.
     */
    deleteEntities(ids: Set<string>): void;

    /**
     * Serializes the entire kernel state to a plain JSON-compatible object.
     *
     * The format is kernel-specific but must round-trip through
     * {@link fromJSON}. Used by {@link SnapshotCommand} for undo/redo.
     *
     * @returns A JSON-serializable representation of all geometry and topology.
     */
    toJSON(): unknown;

    /**
     * Replaces the kernel's state with a previously serialized snapshot.
     *
     * Must accept the output of {@link toJSON} and restore the kernel to
     * an identical state. Used by the undo/redo system.
     *
     * @param data - A snapshot previously produced by {@link toJSON}.
     */
    fromJSON(data: unknown): void;

    /**
     * Creates an independent deep copy of this kernel.
     *
     * The clone shares no mutable state with the original, making it safe
     * for speculative operations or background processing.
     *
     * @returns A new `IGeometryKernel` instance with identical geometry.
     */
    clone(): IGeometryKernel;

    // getRenderData(): any; — reserved for future generic render-buffer API
}
