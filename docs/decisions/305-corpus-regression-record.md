# ADR-305: Public models are run against the kernel's own record, not scored

**Status:** Accepted 2026-12-07.

## Context

A kernel's claims about soundness are worth what the evidence behind them
is worth, and evidence on the author's own test shapes is weak. Public
CAD corpora (OpenCASCADE's Boolean tests, NIST's test parts, machining
feature blocks, the ABC dataset, DeepCAD's sketch-and-extrude sequences)
are better: other people made them, and they hold the shapes people
actually model.

Two ways of reporting such runs were weighed. A score (percent passed,
side by side with another kernel) invites a contest the kernel is not in:
it is a kernel for paper surfaces, not a general mechanical one, and
much of a mechanical corpus is outside what it sets out to do. A record
says what happened to each case and holds the next run to it.

## Decision

**A regression record, in the open.** Each suite's `record.json` holds,
for every case, the outcome of each step on the run that last wrote it:
`ok`, `near`, `wrong`, `unchecked`, `refused` (with its code),
`read-failed`, `threw` or `timeout`. Each run is held to that record. A
step the record holds as `ok` that comes out otherwise turns the run red;
so does a `near` that comes out `wrong`, and an exact Boolean result that
comes from the fallback engine or is faceted. A step that does better is
listed as improved, and the record is rewritten in the change that
improved it.

**The steps** run through the two packages' public surface, with the
validator gate on, as a program using the packages would: read the model;
subtract a box from it; push faces out and in; and for OpenCASCADE's
cases, run the same Boolean.

**OpenCASCADE is a reference for measures only.** Where a step checks
geometry, the model's area, volume, centroid and closed shells are
compared with OpenCASCADE's measures of the same model or result, to 10⁻⁶
of each. OpenCASCADE is credited as that source. There is no side-by-side
score.

**Honest about what fails.** Where a step does not pass, the record says
so and why. The models are not committed; each manifest pins each file by
its SHA-256 hash and says where it comes from, and its license.

**Nightly, and published.** The corpus runs nightly on hosted runners,
and the report is published with the documentation.

## Consequences

- A change that breaks a case that used to pass cannot merge unnoticed.
- The record shows the kernel's real reach, refusals included, rather
  than a number.
- Metamorphic checks (union plus intersection holds the operands' volume;
  results do not change under a rigid motion of the pair) run against the
  kernel's own results, with no reference, and find faults the measures
  miss.

## In the code

- `test-models/corpus/README.md`, `test-models/corpus/` (manifests and records)
- `scripts/corpus/run.mjs`, `scripts/corpus/metamorphic.ts`
- `.github/workflows/corpus.yml`
