/**
 * ADR-018 Phase 1 — `FuzzOp`: a single operation in the kernel-fuzzer
 * alphabet.
 *
 * An op is a `name` + `arbArgs` (a fast-check arbitrary describing the
 * shape of the op's argument bundle) + `canApply` (precondition gate
 * keyed off current mesh state) + `apply` (mutates the mesh in place).
 *
 * Args do **not** depend on mesh state — they're indices and scalars
 * that the `apply` step uses to look up live entities. This keeps the
 * fc generation step independent of the per-step mesh state, which in
 * turn keeps replay deterministic across worktrees and fast-check
 * shrinking simple. (`apply` reduces the index modulo the relevant
 * collection size at runtime.)
 *
 * `weight` controls the layer-relative probability of being picked when
 * the alphabet is sampled; `layer` groups ops for per-phase enable
 * lists (Phase 1 ships L1 + L2; Phase 2 adds L3 + L4; see
 * plan 018).
 */
import type * as fc from 'fast-check';
import type { HalfEdgeMesh } from '../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

/** @internal */
export interface FuzzOp<Args = unknown> {
    /** Unique stable name. Used in corpus serialization and logs. */
    name: string;

    /** Layer 1–4 per ADR-018 (Euler, Constructors, Surfaces, Composition). */
    layer: 1 | 2 | 3 | 4;

    /**
     * Relative probability weight within the alphabet. Higher = more
     * likely to be picked. Tuneable per fuzz run. The `arbOpSequence`
     * generator uses these to bias the distribution toward L1 ops in
     * the early steps of a sequence (so the fuzzer has structure to
     * tear into) and L2+ ops once vertices and faces exist.
     */
    weight: number;

    /**
     * `true` iff the current mesh state can support this op. Examples:
     * `splitEdge` requires at least one half-edge; `extrudeFace`
     * requires at least one face; `addVertex` is always applicable.
     *
     * The harness skips ops whose `canApply` returns `false` rather
     * than treating them as failures — fast-check's shrinking will
     * reach minima where ops skip, and that's working as intended.
     */
    canApply(mesh: HalfEdgeMesh): boolean;

    /**
     * fast-check arbitrary for this op's args. Independent of mesh
     * state — args are indices + scalars that `apply` resolves to
     * live entities at runtime.
     */
    arbArgs: fc.Arbitrary<Args>;

    /**
     * Apply the op against the mesh. May throw — the harness
     * distinguishes throws (op-internal failure) from validator
     * violations (post-apply invariant failure) when reporting.
     */
    apply(mesh: HalfEdgeMesh, args: Args): void;

    /**
     * The op writes vertex positions as given (a raw move, a split off its
     * edge's line) with no gate, so it may leave a face whose geometry no
     * longer fits its kind (a fold, a `planar` face off flat, a face with
     * no area): from it on, the harness holds the sequence to the
     * topological rules alone, not the opt-in geometric ones (20, 24, 34;
     * `runSequence`).
     */
    writesPositions?: boolean;
}
