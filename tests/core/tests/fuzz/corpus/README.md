# Fuzz corpus

Minimized failing seeds from the ADR-018 random kernel fuzzer. Each `*.json` file pins one reproducer that the corpus replayer walks on every `npm test`. A failing replay means the underlying bug regressed; a clean replay means the fix held.

## Workflow

1. `npm test` prints a minimized failure when fast-check shrinks a counterexample.
2. The error message includes a complete corpus entry JSON block — copy it into a new `YYYY-MM-DD-<slug>.json` file in this directory.
3. Open a change that contains both the corpus entry **and** the kernel fix that makes it pass; the replay test will fail on the corpus-only commit and pass once the fix lands.

## File naming

`YYYY-MM-DD-<short-slug>.json` — the date the seed was minimized + a short hint of the failure class, e.g. `2026-05-08-cuboid-mev-slit.json`.

## Format

Fields:

- `description` — one-line summary of the failure class.
- `discoveredAt` — `YYYY-MM-DD` the minimization happened.
- `meshStartJSON` — output of `HalfEdgeMesh.toJSON()` at the start of the sequence (almost always an empty mesh for fuzz-found failures, since the fuzzer starts fresh per seed).
- `sequence` — array of `{ opName, args }` items. `opName` must match a fuzz op in the alphabet (`DEFAULT_ALPHABET` from `../operations`).
- `expectedFailure` — what the run produced when minimization ended: `kind`, `opIndex`, `opName`, `errorMatch` (substring of the validator/throw message). Informational — the replay only asserts the failure no longer reproduces.

## Why we keep them forever

A corpus entry costs a few ms per `npm test` run. The alternative — letting a fixed bug regress unnoticed — is much more expensive. The plan (plan 018, §"Open questions") flags revisiting expiry once the corpus crosses ~10³ entries; well below that, indefinite retention is the right default.
