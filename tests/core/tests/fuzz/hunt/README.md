# The fuzz hunt

The hunt looks for kernel bugs at scale. It is separate from the gate.

| | Gate (`fuzz-nightly.yml`) | Hunt (`fuzz-hunt.yml`) |
|---|---|---|
| When | 12:00 UTC daily | 06:00 UTC daily, or by hand |
| Budget | one seed, 2,000 sequences a property | 12 shards × 110 minutes (at most 12 at once), a new seed every batch |
| On a failure | stops that property | keeps going, and keeps every failure |
| Output | the one `fuzz-soak` issue, red job | one `fuzz-hunt` issue per root-cause bucket, green job |
| Counts toward the green-night gate | yes | **no** |

A hunt find never touches the gate or its run of green nights.

## How it works

1. **Hunt** (`hunt.test.ts`). Each shard draws batches of cases from every
   registered target (`targets.ts`), with a new seed per batch (from the run
   number, the shard and the round). It runs every case and sorts each
   failure into a bucket (`signature.ts`). It spends 80% of its time hunting
   and the rest shrinking. Its output is rewritten after every batch. The
   case it is running is written to `<out>.inflight.json` first, so a case
   that hangs is reported even when the job timeout kills the shard.
2. **Bucket** (`signature.ts`). A bucket key is: the failure kind, the step,
   the refusal code (else the validator rule, else the normalized message
   stem), the top kernel stack frame (function and file, no line), and the
   engine path. The target is not in the key, so one root reached from two
   fuzzers is one bucket. Geometry tags (near-coincident, far from origin,
   sliver, tangent, coincident) are reported but not keyed.
3. **Shrink** (`shrink.ts`). One case per bucket, worst first. It drops
   steps (ddmin over every step list), then simplifies every number (0, 1,
   −1, integers, powers of ten, halves, fewer digits) and every `true`. It
   keeps a change only while the case still fails *in the same bucket*.
4. **Triage** (`scripts/fuzz-hunt/triage.mjs`). It merges the shards and
   writes `summary.md`, `buckets.json` and one guard test per bucket. It
   then keeps one GitHub issue per bucket:
   - a new bucket opens an issue labeled `fuzz-hunt`, `hunt:<severity>`
     and `needs-thread` (at most 15 a night; the rest wait);
   - an open bucket gets its counts and last-seen date updated;
   - a bucket whose issue was closed as completed **reopens** it, labeled
     `recurred`. One closed as not planned stays closed.
5. **Guard**. Each issue carries a ready-to-commit
   `guards/hunt-<bucket>.test.ts` that replays the shrunk case as
   `it.fails`. The fix's PR commits it and flips it to `it`.
   (`guard.ts`: the test fails if the case still fails, in this bucket or
   any other.)

Severity sets the handling. `wrong-result`, `invalid` and `crash` get a fix
thread at once. A `refusal` (a clean typed refusal) waits for a batch.

## Fix handoff

`node scripts/fuzz-hunt/handoff.mjs` lists the open `needs-thread` issues,
worst first, each with the brief its fix thread starts from (refusals are
left out unless `--severity` names them). One thread per bucket, never two:
once a thread takes a bucket, `handoff.mjs --mark <issue>` swaps
`needs-thread` for `thread-started`.

A fix thread delivers:

1. a root-cause line (what in the kernel is wrong);
2. the guard, flipped to `it`, passing;
3. a hunt rerun on its branch showing the bucket is gone;
4. `npm run fuzz:soak` green against a same-main baseline.

John merges. Close the issue as completed when the fix merges; the hunt
reopens it if the bucket comes back.

## Adding a target

A target is a fuzzer that can draw a case from a fast-check arbitrary and
run it deterministically (`HuntTarget.ts`). The case must be plain JSON
with its parameters in it as numbers, so the shrinker can work on it
without knowing what the steps mean. `run` returns the failure; it never
throws for a finding. Add one line to `targets.ts`.

The verb, fold and draw soaks join as `verbs/random`,
`verbs/session`, `verbs/scale`, `verbs/survey`, `verbs/part`,
`verbs/revolve-push`, `verbs/straddle`, `verbs/frame`
(`../verb-soak/`), `folds/patterns` (`../fold-soak/`) and `draw/sheets`
(`../draw-soak/`). `verbs/random` and `verbs/frame` also mix in the verbs
of `../verb-soak/moreSteps.ts` (erase, fillet, patch, develop, regrain,
merge, annotate, insert, foldLayers, foldCurvedCrease, section, and
drawing ellipses, curves and points), which the pull-request property
and the nightly gate leave out. `verbs/session` runs 100 to 300 steps of
every verb with save, reload, undo and redo between them.
`verbs/scale`, `verbs/survey` and `verbs/part` run the random sequences
elsewhere (`../verb-soak/place.ts`): at millimeter scale and at a
thousandth of the size, millions of units from the origin at survey
coordinates, and starting from a part read from a STEP file, on a grid
sized to the part.
Their cases differ a lot in cost: a fold, straddling or drawing case runs
in tens of milliseconds, a revolve-push case in up to about 25 s, a random
verb sequence can take over a minute, and a session from half a minute to
a few minutes. So a batch of `verbs/random` may
hold only a few cases before the batch cap ends it; give it its own
shard, or more minutes, when it needs more cases.

## Running it locally

```sh
FUZZ_HUNT_MINUTES=10 npm run fuzz:hunt           # every target, 10 minutes
FUZZ_HUNT_TARGETS=kernel/phase-2 npm run fuzz:hunt
npm run fuzz:hunt:selftest                       # a target that fails on purpose: checks the pipeline
```

The output is in `hunt-out/`: the shard JSON, and `triage/` with
`summary.md`, `buckets.json` and `guards/`. Issues are filed only with
`--issues` (the scheduled run).

The hunt workflow can also run on a branch: **Actions → Fuzz hunt → Run
workflow**, with `file_issues` off.
