# ADR-043: An edit is analyzed against the face's kind before it is applied

**Status:** Accepted 2026-05-12. The analysis for every kind (Phases A
and B) built the same day; the verdict is read by the transform verb
(Phase C).

## Context

Each face kind carries an invariant: a plane is flat, a developable
Bézier patch satisfies its admission test (ADR-009), a tangent developable
is made from its directrix. Each edit (move a vertex, split a face, merge
two faces, delete an edge) can break one. Crossing a handful of kinds with
a dozen edits gives dozens of cases, and most were not defined anywhere.
Dragging a corner of a flat face out of its plane left a face that said
`planar` and was not; dragging a rail control of a developable patch
broke developability without a word until the next save.

## Decision

Each face kind has a policy that inspects a `(face, edit)` pair **before
the edit is applied** and returns an analysis:

- `resultKind`: the kind the face will have afterwards.
- `brokenInvariants`: which invariants break, each with a severity, a
  magnitude (a distance, a residual) and a sentence.
- `permitted`: `permit` (apply), `confirm` (apply only if the caller
  agrees), or `reject` (refuse, typed; the kernel never degrades a face
  silently).
- `proposals`: edits that keep the invariant, such as triangulating a
  face so each piece stays flat, or re-tagging a developable patch as
  ruled.

The edits are a closed list: translate a vertex, an edge or a face;
rotate a face; split a face by an edge or by a loop; merge two faces
across an edge; delete an edge; collapse an edge. The invariants are a
closed list too (planarity, the ruled blend, the developable ladder, the
tangent developable's construction, patch and NURBS well-formedness,
boundary curves that match the surface, manifold topology).

**Examples of the rules.** A corner of a flat face moved within its plane
is permitted; moved out of it, `confirm`, with the distance, and the
proposals "triangulate to keep it flat" or "make it a ruled face". A rail
control of a developable patch moved so that the residual stays within
tolerance is permitted; past it, `confirm`, with the residual and the
proposal to accept the face as ruled. A tangent developable's boundary
vertex moved directly, or the face split, is rejected, with the proposal
to convert it to ruled: its boundary is made from its directrix and
cannot be dragged on its own.

**Phases** the code cites: A, the analysis types and the Tier 1 policies;
B, the Tier 2 policies; C, the verdict read by a vertex move. A move
asks every face it changes but does not carry whole; a face that moves
whole keeps its kind and is not examined.

**Out of scope.** One face at a time: a move of several vertices is
analyzed face by face and the verdicts are combined. No propagation of a
constraint from one face to its neighbor.

## Consequences

- No face keeps a kind it no longer has.
- A host shows the `confirm` verdict however it likes; the kernel gives
  the sentence, the magnitude and the choices.

## In the code

- `packages/kernel/src/core/half-edge/FaceKindInvariantPolicy.ts`, `packages/kernel/src/core/half-edge/policies/`
- `packages/kernel/src/core/half-edge/analyzeVertexMoveInvariants.ts`, `packages/kernel/src/core/half-edge/FaceKindEditRequest.ts`
- `packages/kernel/src/core/verbs/transformEntitiesVerb.ts`
