# Known Limitations

One file per limitation, and one regression file per limitation, so two PRs that touch different limitations never edit the same lines. Nothing lists them by hand: **`npm run limitations` prints the index** (title, link and a one-line status for each, generated from these files), and `node scripts/limitations-index.mjs --check` validates them.

- `live/<slug>.md` — a limitation that is still true. Each is exercised by a regression in [`src/core/half-edge/limitations/`](../../src/core/half-edge/limitations/): it passes (the mitigation holds) or is annotated `it.fails` (the bug is alive).
- `retired/<slug>.md` — a limitation that no longer reproduces, with the date and the test that proves it.
- `src/core/half-edge/limitations/<slug>.test.ts` — the regression, one top-level `describe` per file, named after the limitation's slug where there is one. It starts with a `// Regression for docs/limitations/<live|retired>/<slug>.md` header. Helpers and fixtures used by more than one regression go in `shared.testutil.ts` there.

The index's status line is the first sentence after the entry's bold lead-in for a live entry, and the italic `*fixed / retired YYYY-MM-DD …*` phrase it opens with for a retired one; write those first so the index reads well.

## Adding one

1. Create `live/<short-slug>.md`: a `# Title` line, then the entry as a single paragraph beginning `**Title** — …` (what is wrong, how it is mitigated, the structural close, the regression test).
2. Add the regression as a new file, `src/core/half-edge/limitations/<short-slug>.test.ts`, with the header line above, importing only what it uses (from `shared.testutil.ts` for shared helpers). Name it in the entry as `` `src/core/half-edge/limitations/<short-slug>.test.ts > "<describe title>"` ``.
3. Do not list it anywhere by hand (the index is generated), and do not add to another limitation's test file.

## Retiring one

`git mv live/<slug>.md retired/<slug>.md`, record the date and the closing test in the file, and update the regression file's `// Regression for docs/limitations/…` header to `retired/`. `node scripts/limitations-index.mjs --check` reports any doc or header still pointing at `live/`.

A retired entry's regression that needs host-application code (the live composer, the scene graph, the app's undo history, an importer) moves beside that code in the host app, named after the file it tests (`<File>.<slug>.test.ts`). That keeps the kernel package's tests free of host-application code. Its header and every doc that names it then give the new path. A live entry's regression stays in `src/core/half-edge/limitations/`.

## Checks (`node scripts/limitations-index.mjs --check`)

- every file has a `# Title` first line and a first paragraph;
- every live entry names a regression under `src/core/half-edge/limitations/` that exists (a test file with the entry's slug also counts);
- no tracked markdown file or regression header names a `docs/limitations/{live,retired}/…md` or `src/core/half-edge/limitations/…test.ts` path that does not exist;
- `src/core/half-edge/KnownLimitations.test.ts` (the old single file) does not come back.

Links inside an entry are relative to its own directory (`../../../src/...`).
