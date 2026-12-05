/**
 * ADR-018 — alphabet aggregation across phases.
 *
 * Phase 1 shipped L1 (Euler ops) + L2 (a single L2 constructor —
 * `extrudeFace`). Phase 2 adds L3 (surface kinds — cuboid shells,
 * polygon prisms, developable Beziers) and L4 (signed-manifold
 * composition — void shells via reverse winding).
 *
 * **F5 family extension** (2026-05-11). The eight `F5_FAMILY_OPS`
 * generators (in `L3-surfaces.ts`) and three `F5_MIX_OPS` scenarios
 * (in `L4-composition.ts`) target the new face / edge kinds shipped in
 * They are kept out of the
 * default Phase 1 / Phase 2 alphabets so existing fuzz runs stay
 * deterministic; the `MIX_NEW_KINDS_ALPHABET` aggregates them with
 * the supporting L1 + L2 + cuboid/prism generators for the targeted
 * smoke run in `fuzz.test.ts` (`describe('F5 family — new face/edge ...')`).
 *
 * `DEFAULT_ALPHABET` contains L1 + L2 only — backward compatible with
 * Phase 1 fuzz runs. `PHASE_2_ALPHABET` is the fuller alphabet used
 * by the new test suites in `fuzz.test.ts` and by the soak run.
 * `MIX_NEW_KINDS_ALPHABET` is the F5-family-aware superset.
 *
 * Tests can compose narrower alphabets (e.g. L1 only, or L3 only)
 * for targeted regression coverage by importing the per-layer arrays
 * directly.
 */
import type { FuzzOp } from '../FuzzOp';
import { L1_OPS } from './L1-euler';
import { L2_OPS } from './L2-constructors';
import {
    L3_OPS,
    F5_FAMILY_OPS,
} from './L3-surfaces';
import {
    L4_OPS,
    F5_MIX_OPS,
} from './L4-composition';

/** @internal */
export const DEFAULT_ALPHABET: FuzzOp[] = [...L1_OPS, ...L2_OPS];
/** @internal */
export const PHASE_2_ALPHABET: FuzzOp[] = [...L1_OPS, ...L2_OPS, ...L3_OPS, ...L4_OPS];

/**
 * F5 family alphabet (ADR-018 + ADR-009 §11 + ADR-031). The eight new-
 * kind generators + three mix scenarios + a small supporting subset of
 * L1 / L3 / L4 ops so the fuzzer has structure to tear into. The
 * weighting from each op's `weight` field still applies; new-kind ops
 * are uniformly weight 1 here, with the L1 vertex authoring ops at
 * their default higher weights to keep arg-arity supply reasonable.
 * @internal
 */
export const MIX_NEW_KINDS_ALPHABET: FuzzOp[] = [
    ...L1_OPS,
    ...L2_OPS,
    ...L3_OPS,
    ...L4_OPS,
    ...F5_FAMILY_OPS,
    ...F5_MIX_OPS,
];

export { L1_OPS, L2_OPS, L3_OPS, L4_OPS, F5_FAMILY_OPS, F5_MIX_OPS };
