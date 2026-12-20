# ADR-300: Every edit is a verb, and a verb that would leave the model invalid is refused

**Status:** Accepted. The validator gate on every edit was decided
2026-07-17; the verb contract (one step, typed refusals, `canRun`, dry
runs) was settled in November 2026, before the first release.

## Context

A modeling kernel is used by a host that cannot see inside it: an
interactive modeler, a script, an agent. Such a host needs three things
from every edit. It needs to know before acting whether an edit will be
accepted, so that a tool can be grayed out or a preview drawn. It needs
an edit to happen whole or not at all. And it needs an edit that the
kernel gets wrong to be refused, not to leave a model that is quietly
invalid and fails three edits later, far from the cause.

## Decision

**One public entry per edit.** Every edit the public API offers is a
verb: an async function `(ctx, operands, options?)` that resolves to a
`VerbResult`. Drawing a line, offsetting a face, a Boolean, a fold, an
erase: each is a verb. A verb's body runs as one step of the context's
history, so undo takes it back whole. The result names the entities the step created and
removed, by id.

**Refusals are typed values.** A verb that cannot do what it was asked
resolves with `ok: false` and an error carrying a `code` from that verb's
own list, a sentence written for the user, and for a gate refusal the
validator rules that broke. The codes are part of the API, checked by
the type system per verb; a kernel failure that no rule of the verb names
comes back as `threw`, never as a code from another list. A refused verb
leaves the model, its history and its ids exactly as they were.

**Asking first.** `canRun(ctx, verb, operands)` runs the checks the
commit runs before it builds anything, on the same code, and answers
`ok` or the commit's own code and sentence. An amount the user has not
chosen yet (a distance, an angle) may be left out.

**Dry runs.** Every verb takes `{ dryRun: true }`: it runs the commit on
a copy of the edited mesh and keeps nothing. The answer is the commit's,
because it is the commit's code path, and it can carry a drawing of the
model the commit would leave. A preview and the commit cannot disagree.

**The validator.** The validator (public as `validate`) checks a model
against a numbered list of rules, about forty: twins pair up, face loops close and continue, the
ring around each vertex is a ring (ADR-109), a flat face is flat, a ruled
or developable face satisfies its kind's invariant, inner loops lie
inside and run opposite (ADR-006), each curve ends at its own vertices,
the Euler–Poincaré relation holds on a closed shell (Mäntylä,
*An Introduction to Solid Modeling*, 1988, §4.4), and more. The rules
are numbered so that a refusal and a bug report can name the rule. The
validator never throws.

**The gate.** After every edit, the validator runs on the result and its
violations are compared with the model's own before the edit. An edit
that introduces a violation is refused (`postcondition-refused`) and
rolled back. The test is "did this edit introduce a violation", not "is
the model valid": a model that was already invalid (an old bug, an
imported file) can still be edited, and is not bricked by a fault it
already had. Violations name stable entity ids, so the comparison is a
set difference. The check costs about a microsecond per vertex; on a
very large model it can be shed, and when it is, the host is told once
for that model.

## Consequences

- A kernel bug in an edit surfaces as a refusal at that edit, with the
  rules it broke, rather than as a corrupt model later.
- Every verb pays for one validation, and the validator is the dominant
  linear-time pass of an edit. It is kept fast and measured.
- Adding or removing a verb's refusal code is a change to the API,
  called out in the release notes.

## In the code

- `packages/kernel/src/core/verbs/VerbCore.ts`, `packages/kernel/src/core/verbs/verbCodes.ts`, `packages/kernel/src/core/kernelCanRun.ts`
- `packages/kernel/src/core/commands/MeshPostconditionGate.ts`
- `packages/kernel/src/core/half-edge/MeshValidator.ts`
- [`docs/kernel/VERBS.md`](../kernel/VERBS.md), [`docs/kernel/REFUSALS.md`](../kernel/REFUSALS.md), [`docs/kernel/DRY_RUN.md`](../kernel/DRY_RUN.md)
