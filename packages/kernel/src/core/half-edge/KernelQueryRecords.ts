// Records the kernel query gives out beside its stable ones: a vertex's
// ring and a face's parameter ranges (`KernelQuery.ts`).
import type { EdgeId } from './EntityIdTypes';

/**
 * One edge at a vertex, as the vertex's ring meets it (ADR-109): the
 * members of {@link KernelQuery.vertexRing} come in ring order, so the face
 * between one member and the next is the first's `twinFace` and the
 * second's `face`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface RingMemberRecord {
    /** The edge's canonical id. */
    readonly edgeId: EdgeId;
    /** The vertex at the edge's other end. */
    readonly to: string;
    /** The face on the side of the member before it in the ring, or `null`. */
    readonly face: string | null;
    /** The face on the side of the member after it in the ring, or `null`. */
    readonly twinFace: string | null;
    /** Whether the edge is a detached wire (ADR-109): in the ring, bounding no face. */
    readonly wire: boolean;
}

/**
 * Where a face's parameters live: its plane frame (flat faces) or its surface's `(u, v)`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FaceDomain {
    /** `'plane'` when the parameters are distances in the face's plane frame, `'uv'` when they are its surface's own. */
    readonly space: 'plane' | 'uv';
    /** The smallest and largest `u` the face spans. */
    readonly u: readonly [number, number];
    /** The smallest and largest `v` the face spans. */
    readonly v: readonly [number, number];
}
