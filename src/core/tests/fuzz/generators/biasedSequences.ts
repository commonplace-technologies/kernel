/**
 * ADR-018 Phase 2 — biased sequence generators.
 *
 * Random uniform-weighted op sequences are good at surfacing single-op
 * regressions but inefficient at hitting *interaction* bugs that
 * require a specific multi-step setup. Phase 2's biased generators
 * pre-shape the sequence skeleton — author N cuboid shells, then
 * extrude their faces, then move vertices — so the fuzzer's seed
 * budget probes the configurations the ADRs and recent bugs flag as
 * tricky:
 *
 *   - **Multi-shell topology** — N cuboids
 *     authored back-to-back, then operations applied across the union.
 *
 *   - **Multi-void composition** (ADR-007) — mix `+1` cuboid shells
 *     with `−1` void shells, AABBs that overlap, touch, or fully
 *     contain each other.
 *
 *   - **Ruled-surface twist** (ADR-002) — extrude a quad face, then
 *     translate one corner vertex perpendicular to the face plane by
 *     varying ε. The auto-fold path runs; ruled-quad descriptors must
 *     stay well-formed.
 *
 *   - **F5 new-kind mix** (ADR-009 §11 + ADR-031, 2026-05-11) — heavy
 *     weighting toward the eight F5-family generators in `L3-surfaces`
 *     and the three F5-mix scenarios in `L4-composition`, with a thin
 *     leading prefix of L1 ops so the new-kind authoring runs against
 *     a non-empty mesh. See `arbMixNewKindsSequence` below.
 *
 * Each generator returns an `fc.Arbitrary<FuzzSequenceItem[]>` that
 * the harness consumes identically to the Phase 1 random generator.
 * fast-check shrinking still works — the biased skeleton has fewer
 * structural shrinks (the count parameter shrinks toward the floor),
 * but per-step arg shrinking is unchanged.
 */
import * as fc from 'fast-check';
import type { FuzzSequenceItem } from '../GeometricFuzzer';
import type { FuzzOp } from '../FuzzOp';

const arbCoord = fc.float({ min: Math.fround(-50), max: Math.fround(50), noNaN: true, noDefaultInfinity: true });
const arbExtent = fc.float({ min: Math.fround(0.5), max: Math.fround(15), noNaN: true, noDefaultInfinity: true });

/**
 * Multi-shell skeleton: author 2-5 cuboid shells with positions drawn
 * from a wide-enough range that AABBs typically don't overlap, then
 * apply 0-15 random follow-up ops drawn from a follow-up alphabet
 * (caller-supplied).
 *
 * The follow-up phase is what surfaces the multi-shell-aware bugs:
 * `extrudeFace` picking a face on shell 2 while shell 1's geometry is
 * still in the half-edge graph; `moveVertex` translating a vertex of
 * shell 1 into territory close to shell 2's vertices; etc.
 * @internal
 */
export function arbMultiShellSequence(
    followUpAlphabet: { name: string; arbArgs: fc.Arbitrary<unknown> }[],
): fc.Arbitrary<FuzzSequenceItem[]> {
    return fc.record({
        shellCount: fc.integer({ min: 2, max: 5 }),
        shellArgs: fc.array(
            fc.record({
                minX: arbCoord,
                minY: arbCoord,
                minZ: arbCoord,
                extX: arbExtent,
                extY: arbExtent,
                extZ: arbExtent,
            }),
            { minLength: 5, maxLength: 5 },
        ),
        followUps: fc.array(
            fc.oneof(
                ...followUpAlphabet.map((op) => ({
                    weight: 1,
                    arbitrary: op.arbArgs.map((args): FuzzSequenceItem => ({
                        opName: op.name,
                        args,
                    })),
                })),
            ),
            { minLength: 0, maxLength: 15 },
        ),
    }).map(({ shellCount, shellArgs, followUps }) => {
        const shells: FuzzSequenceItem[] = shellArgs
            .slice(0, shellCount)
            .map((args) => ({
                opName: 'addCuboidShell',
                args,
            }));
        return [...shells, ...followUps];
    });
}

/**
 * Multi-void skeleton: 1-3 `+1` cuboid hosts plus 1-3 `-1` void shells
 * authored on the same mesh, each placed by an independent base
 * coordinate. Hosts and voids occupy the same `[-50, 50]³` arbCoord
 * range, so AABB overlap is statistical rather than guaranteed — the
 * range is small enough that overlap is common but not constant. The
 * `voidOffset` parameter shifts the void's authored corner relative
 * to its base, biasing toward positions that touch or graze a host's
 * boundary. This gives the validator's interior-face /
 * sign-consistency rules non-trivial input across both overlapping
 * and disjoint multi-shell configurations.
 *
 * After authoring, 0-10 follow-up random ops run. The follow-up
 * alphabet should NOT include addCuboidShell or addVoidShell (else the
 * skeleton's bias dilutes); typically L1 + extrudeFace + moveVertex.
 * @internal
 */
export function arbMultiVoidSequence(
    followUpAlphabet: { name: string; arbArgs: fc.Arbitrary<unknown> }[],
): fc.Arbitrary<FuzzSequenceItem[]> {
    return fc.record({
        hostCount: fc.integer({ min: 1, max: 3 }),
        voidCount: fc.integer({ min: 1, max: 3 }),
        bases: fc.array(
            fc.record({
                cx: arbCoord,
                cy: arbCoord,
                cz: arbCoord,
            }),
            { minLength: 6, maxLength: 6 },
        ),
        hostExtents: fc.array(arbExtent, { minLength: 3, maxLength: 3 }),
        voidExtents: fc.array(arbExtent, { minLength: 3, maxLength: 3 }),
        // Offsets for void placement; small means "centered in host,"
        // larger means "edge-grazing or outside." Both are valid
        // surface area for the composer.
        voidOffset: fc.float({ min: Math.fround(-5), max: Math.fround(5), noNaN: true, noDefaultInfinity: true }),
        followUps: fc.array(
            fc.oneof(
                ...followUpAlphabet.map((op) => ({
                    weight: 1,
                    arbitrary: op.arbArgs.map((args): FuzzSequenceItem => ({
                        opName: op.name,
                        args,
                    })),
                })),
            ),
            { minLength: 0, maxLength: 10 },
        ),
    }).map(({ hostCount, voidCount, bases, hostExtents, voidExtents, voidOffset, followUps }) => {
        const hosts: FuzzSequenceItem[] = bases.slice(0, hostCount).map((base, i) => {
            const e = hostExtents[i];
            return {
                opName: 'addCuboidShell',
                args: {
                    minX: base.cx,
                    minY: base.cy,
                    minZ: base.cz,
                    extX: e,
                    extY: e,
                    extZ: e,
                },
            };
        });
        const voids: FuzzSequenceItem[] = bases.slice(3, 3 + voidCount).map((base, i) => {
            const e = voidExtents[i];
            return {
                opName: 'addVoidShell',
                args: {
                    minX: base.cx + voidOffset,
                    minY: base.cy + voidOffset,
                    minZ: base.cz + voidOffset,
                    extX: e,
                    extY: e,
                    extZ: e,
                },
            };
        });
        return [...hosts, ...voids, ...followUps];
    });
}

/**
 * Ruled-twist skeleton: author 1-2 cuboid shells, then translate
 * randomly-selected vertices by perturbations of varying magnitude.
 * A cuboid's faces are ruled quads, so a moved corner twists them; the
 * ruled-quad descriptors must remain well-formed under twist.
 * @internal
 */
export function arbRuledTwistSequence(
    followUpAlphabet: { name: string; arbArgs: fc.Arbitrary<unknown> }[],
): fc.Arbitrary<FuzzSequenceItem[]> {
    return fc.record({
        shellCount: fc.integer({ min: 1, max: 2 }),
        shellArgs: fc.array(
            fc.record({
                minX: arbCoord,
                minY: arbCoord,
                minZ: arbCoord,
                extX: arbExtent,
                extY: arbExtent,
                extZ: arbExtent,
            }),
            { minLength: 2, maxLength: 2 },
        ),
        twistCount: fc.integer({ min: 1, max: 8 }),
        // Vertex moves drawn from the follow-up alphabet (typically
        // moveVertex). The bias is on the SKELETON (cuboid first), so
        // letting moves come from the follow-up alphabet stays
        // composable with telemetry.
        moves: fc.array(
            fc.oneof(
                ...followUpAlphabet.map((op) => ({
                    weight: 1,
                    arbitrary: op.arbArgs.map((args): FuzzSequenceItem => ({
                        opName: op.name,
                        args,
                    })),
                })),
            ),
            { minLength: 1, maxLength: 8 },
        ),
    }).map(({ shellCount, shellArgs, twistCount, moves }) => {
        const shells: FuzzSequenceItem[] = shellArgs
            .slice(0, shellCount)
            .map((args) => ({
                opName: 'addCuboidShell',
                args,
            }));
        return [...shells, ...moves.slice(0, twistCount)];
    });
}

/**
 * Lang-Röschel mix: 0-3 random L1/L2 ops sandwiched around a
 * `makeDevelopableBezierFace` op to exercise developable-Bezier
 * authoring with prior geometry already on the mesh. The kernel's
 * `findHalfEdge` and corner-vertex resolution must work correctly
 * against arbitrary background topology.
 * @internal
 */
export function arbLangRoschelMixSequence(
    surroundAlphabet: { name: string; arbArgs: fc.Arbitrary<unknown> }[],
    bezierOp: { name: string; arbArgs: fc.Arbitrary<unknown> },
): fc.Arbitrary<FuzzSequenceItem[]> {
    return fc.record({
        prefix: fc.array(
            fc.oneof(
                ...surroundAlphabet.map((op) => ({
                    weight: 1,
                    arbitrary: op.arbArgs.map((args): FuzzSequenceItem => ({
                        opName: op.name,
                        args,
                    })),
                })),
            ),
            { minLength: 0, maxLength: 3 },
        ),
        bezier: bezierOp.arbArgs.map((args): FuzzSequenceItem => ({
            opName: bezierOp.name,
            args,
        })),
        suffix: fc.array(
            fc.oneof(
                ...surroundAlphabet.map((op) => ({
                    weight: 1,
                    arbitrary: op.arbArgs.map((args): FuzzSequenceItem => ({
                        opName: op.name,
                        args,
                    })),
                })),
            ),
            { minLength: 0, maxLength: 3 },
        ),
    }).map(({ prefix, bezier, suffix }) => [...prefix, bezier, ...suffix]);
}

/**
 * ADR-018 F5-family biased sequence — `MIX_NEW_KINDS_BIAS`.
 *
 * Heavy weighting (×6 per step) toward the eight F5-family generators
 * and three F5-mix scenarios so the fuzzer's seed budget concentrates
 * on the new face / edge kinds shipped 2026-05-09..11. A thin uniform-
 * weighted prefix of L1 ops (`addVertex`, `makeEdgeVertex`) supplies
 * background vertex state so the new-kind authoring runs against
 * non-empty meshes (some adjacency rules in `validateMesh` only fire
 * when there is pre-existing topology).
 *
 * Sequence shape:
 *
 *   [0, 3] prefix ops (each from `prefixAlphabet`, uniform weight 1)
 *   [5, 18] body ops (each from `newKindOps` with weight 6, or
 *           `prefixAlphabet` with weight 1)
 *
 * The 6:1 body weighting biases roughly 80% of body steps to a new-
 * kind op, with the remaining 20% reserved for surrounding L1 / L2
 * activity that creates the topological setup for the next new-kind
 * step (e.g. a vertex to anchor the next rational arc).
 *
 * **Bias rationale.** Random uniform weighting across an 11-new-kind
 * alphabet would still yield ~50% L1 in any 20-step sequence, leaving
 * the fuzzer's effective new-kind probe count near 10 per seed. The
 * MIX_NEW_KINDS_BIAS bumps that to ~15 per seed for the same length,
 * accelerating the saturation of the per-kind telemetry signature
 * counter.
 *
 * **Determinism.** No state is read from the mesh during arb-args
 * generation; every shrink path is reachable from the seed alone, so
 * fast-check minimization works the same way as for the existing
 * Phase-2 biased sequences.
 * @internal
 */
export function arbMixNewKindsSequence(
    prefixAlphabet: FuzzOp[],
    newKindOps: FuzzOp[],
): fc.Arbitrary<FuzzSequenceItem[]> {
    if (prefixAlphabet.length === 0) {
        throw new Error('arbMixNewKindsSequence: prefixAlphabet must be non-empty');
    }
    if (newKindOps.length === 0) {
        throw new Error('arbMixNewKindsSequence: newKindOps must be non-empty');
    }

    const prefixItem = fc.oneof(
        ...prefixAlphabet.map((op) => ({
            weight: 1,
            arbitrary: op.arbArgs.map((args): FuzzSequenceItem => ({
                opName: op.name,
                args,
            })),
        })),
    );
    const bodyItem = fc.oneof(
        ...newKindOps.map((op) => ({
            weight: 6,
            arbitrary: op.arbArgs.map((args): FuzzSequenceItem => ({
                opName: op.name,
                args,
            })),
        })),
        ...prefixAlphabet.map((op) => ({
            weight: 1,
            arbitrary: op.arbArgs.map((args): FuzzSequenceItem => ({
                opName: op.name,
                args,
            })),
        })),
    );

    return fc.record({
        prefix: fc.array(prefixItem, { minLength: 0, maxLength: 3 }),
        body: fc.array(bodyItem, { minLength: 5, maxLength: 18 }),
    }).map(({ prefix, body }) => [...prefix, ...body]);
}

/**
 * ADR-108 K9 row 4 — coincident-shell skeleton: one cuboid, then 1-4
 * prisms placed exactly on a face of what is there (out of the solid, into
 * it, or past its far side), then 0-12 follow-ups from the caller's
 * alphabet. The kernel once refused the second step; the follow-ups are where
 * shells that share corners used to go wrong (a line drawn from a shared
 * corner, resolved to the other shell's vertex).
 * @internal
 */
export function arbCoincidentShellSequence(
    prismOnFace: { name: string; arbArgs: fc.Arbitrary<unknown> },
    followUpAlphabet: { name: string; arbArgs: fc.Arbitrary<unknown> }[],
): fc.Arbitrary<FuzzSequenceItem[]> {
    return fc.record({
        base: fc.record({
            minX: arbCoord,
            minY: arbCoord,
            minZ: arbCoord,
            extX: arbExtent,
            extY: arbExtent,
            extZ: arbExtent,
        }),
        prisms: fc.array(prismOnFace.arbArgs, { minLength: 1, maxLength: 4 }),
        followUps: fc.array(
            fc.oneof(
                ...followUpAlphabet.map((op) => ({
                    weight: 1,
                    arbitrary: op.arbArgs.map((args): FuzzSequenceItem => ({ opName: op.name, args })),
                })),
            ),
            { minLength: 0, maxLength: 12 },
        ),
    }).map(({ base, prisms, followUps }) => [
        { opName: 'addCuboidShell', args: base },
        ...prisms.map((args): FuzzSequenceItem => ({ opName: prismOnFace.name, args })),
        ...followUps,
    ]);
}
