# ADR-306: Every export declares its tier, and the public surface is frozen in a file

**Status:** Accepted, November 2026, for the first release.

## Context

A package whose every export is public promises everything its internals
happen to expose, and cannot change them without breaking someone. A
package with no promise at all cannot be built on. The kernel needed a
line between the two that a reviewer can see move.

## Decision

**Three tiers, declared at each export.** Every top-level export of a
package member carries exactly one tag in its documentation comment:

- `@public`: part of the stable surface.
- `@experimental`: offered, and may change in any release.
- `@internal`: not offered; exported only for the package's own files and
  tests.

A `@public` or `@experimental` export also carries `@since` (the release
that added it) and `@stability`.

**Entries export by tier.** The public entry re-exports only `@public`
names; the experimental entry and the STEP add-on only `@experimental`
ones. Each name is re-exported from the file that declares it.

**The surface is a file.** The names the entries export, each with its
tier and the file that declares it, are recorded in
`scripts/kernel/api-surface.json`. A check (`npm run check:api`) fails
when the entries and the file disagree. A change to the public API
therefore changes that file in the same pull request, where a reviewer
sees it.

**What is offered is operations, not structure** (ADR-132): queries,
verbs with typed refusals (ADR-300), Booleans, tessellation, validation
and the file format (ADR-301). Half-edge pointers are internal.

**Versions.** Semantic versioning from 0.x. While the kernel is 0.x,
most of its surface is experimental and can change between minor
releases; a change to a verb's refusal codes is called out in the release
notes. Promotion to `@public` is a deliberate change to the surface file.

## Consequences

- No export reaches the public surface by accident.
- Everything starts experimental, so early users get no stability
  promise beyond the release notes until names are promoted.

## In the code

- `scripts/kernel/check-api.mjs`, `scripts/kernel/api-surface.json`
- `packages/kernel/src/api/kernel.ts`, `packages/kernel/src/kernel/experimental.ts`, `packages/kernel-step/src/index.ts`
