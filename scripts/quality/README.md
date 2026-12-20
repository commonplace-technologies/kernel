# Release quality report

Defect counts alone do not show whether the kernel is getting more
correct: more finds after the tested domain grows is not a regression, and
fewer after less testing is not progress. The release quality report gives,
for each release, the rates behind the counts, with the domain, the trial
counts, the seeds, the references and the tolerances stated.

The Quality report workflow ([`.github/workflows/quality.yml`](../../.github/workflows/quality.yml))
writes it when a release is published and attaches it to the release as
`quality-<tag>.md` and `quality-<tag>.json`. Run by hand from the Actions
tab, it reports on the branch or tag it is run from.

```sh
node scripts/corpus/fetch.mjs nist
node scripts/quality/measure.mjs --out measures.json
TSX_TSCONFIG_PATH=config/tsconfig.app.json node --import tsx scripts/quality/usability.ts > usability.json
node scripts/quality/report.mjs --release v0.2.0 --since v0.1.6 --measures measures.json --usability usability.json
node scripts/quality/report.mjs --line          # one line, from the last release to HEAD
```

`report.mjs` reads GitHub with the `gh` CLI; `--offline` leaves out the
two sections that need it.

| File | What it does |
|---|---|
| `report.mjs` | Puts the report together for one release against the release before it |
| `tally.mjs` | Counts a corpus record's steps (held by `tests/core/tests/quality/qualityReport.test.ts`) |
| `measure.mjs` | Times each operation and the peak memory on fixed external models |
| `usability.ts` | Counts what representative tasks take, and what refusal messages say |

## What each number counts

**The window.** A release is compared with the release before it: the
commits after the earlier tag, up to and including the release's own.

### Generated operations

From the nightly fuzz hunt ([`tests/core/tests/fuzz/hunt/`](../../tests/core/tests/fuzz/hunt/README.md)):
every hunt run on a commit in the window, read from the run log issue
(label `fuzz-hunt-log`), which records each run's seed, generator version,
and the cases and CPU time of each target. A **case** is one generated
model and the edits run on it (a random verb case is up to ten edits), so
the rates are per million cases, not per million edits. A **hit** is a case
that breaks one of its target's checks; the triage sorts each hit into a
root-cause bucket with a severity:

- **Wrong results accepted**: a verb reported success and the result was
  wrong (`wrong-result`: a volume or measure off, a paper face that is no
  longer paper, undo or redo that does not restore, a refusal that changed
  the model) or invalid (`invalid`: the validator refuses the model the
  verb committed). A different outcome in another frame is left out: it is
  counted below, per `verbs/frame` case. So is a result the postcondition
  gate refused.
- **Caught by the postcondition gate**: the verb built an invalid model,
  and the gate refused it and rolled it back (kind `postcondition-refused`,
  severity `invalid`). The caller got a refusal, not the model. Each is
  still a finding with a fix thread.
- **All wrong-result and invalid hits**: the two lines above plus the
  frame hits, every hit of severity `wrong-result` or `invalid`. This is
  the figure reports before 0.2.0 called "wrong results accepted"; it is
  kept beside the split so the two can be compared.
- **Crashes**: a verb threw, or a case never finished.
- **Suspect refusals**: the generator built the edit to succeed, and the
  kernel refused it with a typed code.
- **Frame-dependent outcomes**: the same edits, run again after a rigid
  motion of the whole model (`verbs/frame`), came out differently. Counted
  per million cases of `verbs/frame`, the target that compares frames.
- **Recurrence**: failure families fixed before (their issue closed as
  completed) that a run in the window hit again; the triage reopens such an
  issue and labels it `recurred`.

A run's severities come from the log (since this report was added) or, for
older runs, from the bucket's issue label (`hunt:<severity>`). A hit in a
bucket that has no issue yet is counted as unfiled.

### Refusals

Each class of refusal the exact Boolean engine still returns has an issue,
labeled with why it refuses (https://github.com/commonplace-technologies/kernel/issues/634):
`refusal:not-built` (a right answer exists and is not built yet),
`refusal:no-valid-answer`, `refusal:uncertain` and `refusal:bad-input`. The
report counts them open and closed on the day it is written. The corpus's
refused steps are counted by code at the release.

### The fixed corpus

Each suite's `record.json` at the release (see
[`test-models/corpus/`](../../test-models/corpus/README.md)): every step's
outcome on the last run that wrote it, held to OpenCASCADE's measures to
1e-6 of each measure, or `near` within 0.1%. **Exact-engine success** is the
share of Boolean steps (`boolean`, `subtract-box#i`) whose result is not
empty that pass with the exact engine's answer; **fallback frequency** is
the number answered by the BSP engine, and the number with curved faces left
faceted.

### Time and memory

`measure.mjs` runs NIST's eleven MBE PMI test parts (fetched, and checked
against their pinned SHA-256) and the 28 OpenCASCADE-written STEP files in
`test-models/import/step/occt`, through the corpus's steps: read the file,
check what was read, subtract a box from each of up to three solids, and
push two faces of each of up to three solids out and in. Each case runs in
a Node process of its own, so the process's peak resident memory
(`process.resourceUsage().maxRSS`) is that case's. The report gives each
step's median and 95th percentile (nearest rank) over every case, and the
machine it ran on: times from different machines do not compare.

### Interchange

What the readers left out of the corpus models (each left-out face or body
item is named in the reader's ledger), and how many of the corpus's write
and round-trip steps (FOLD, DXF, STL) read back as written.

### What a developer can do

- **Representative tasks**: each whole program in a package README (a
  TypeScript block that imports from a kernel package) and each program in
  `examples/kernel/`. For each, its lines of code (not blank, not comment)
  and its calls to names it imports from the kernel packages.
- **Refusal messages**: of the refusal codes a host can meet (each verb's
  own, as `docs/kernel/REFUSALS.md` lists them, and the general ones), how
  many have a sentence in the English message catalog, and how many of
  those also say what would work instead (the entry's `detail`).
- **Operands refused as invalid**: the corpus calls the packages as a host
  program does; the report counts its steps refused with `invalid-operands`.
- **Migration**: names added to and removed from the public surface
  (`scripts/kernel/api-surface.json`) since the release before, and the
  names still exported but deprecated (`scripts/kernel/deprecations.json`).
- **Time to a first working model**: measured by the clean-install test
  (https://github.com/commonplace-technologies/kernel/issues/657) once it
  runs.

The API oracle ([`scripts/kernel/api-oracle/`](../kernel/api-oracle/README.md))
scores names and shapes against published guidelines; these measures sit
beside its score, because conformity is not usability.
