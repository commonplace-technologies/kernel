# Known Limitations

## What does not work yet

Each entry below is something the kernel is known not to do, or to do only in part. Most are refusals: the edit is refused with a code and a sentence, and the model is left as it was. A few give a valid model that is coarser than asked for, such as a sweep that follows a curve's chords. One, the range of the exact arithmetic, is not checked while the kernel runs. Each links to its full entry, which names the regression test that pins it.

- [A sheet developed between two rails that no developable surface joins](live/a-rail-pair-with-no-developable-chain-makes-one-ruled-face.md) becomes one twisted ruled face, and the kernel says it will not lay flat exactly.
- [Offsetting a sphere or torus](live/a-revolved-sphere-or-torus-offsets-only-whole-and-only-where-it-meets-its-neighbors-smoothly.md) works only on the whole solid, and only where its curved pieces meet their neighbors smoothly.
- [A sweep whose profile turns off a flat path](live/a-sweep-whose-frame-turns-off-a-flat-curve-follows-its-chords.md), in a few frame and path combinations, follows the path's chords or is refused.
- [Moving, rotating or scaling part of a solid while its neighbors stay flat](live/adr-100-what-the-bend-re-solve-still-refuses.md) is refused where most curved neighbors would have to move, or where the faces around it cannot all stay flat and joined.
- [Rounding an edge](live/adr-108-k9-row-3-fillet-rounds-one-straight-edge-between-two-flat-face.md) works on one straight edge between two flat faces; a round that ends at a corner where more than three edges meet, or at an end face not square to the edge, is refused.
- [An imported sheet that cannot be oriented](live/an-imported-surface-that-cannot-be-oriented-is-left-out.md), such as a Möbius band, is left out and listed as not carried over.
- [The faceted Boolean on curved faces with holes](live/bsp-boolean-inner-loops-on-curved-faces-ruled-strips-trim-h.md), the fallback behind the exact one, refuses a few holed curved walls it cannot trim.
- [Offsetting a curved wall left by a cut through a rim](live/offset-of-a-trimmed-rail-wall-refuses-what-it-cannot-carry.md) refuses some walls by what they carry, such as a circle drawn on a circle.
- [Pushing a curved wall far beside another curved face](live/offset-sweep-beside-a-curved-neighbor-refuses-what-it-cannot-close.md) is refused in three narrow cases.
- [The exact arithmetic](live/the-exact-predicates-hold-only-within-a-range-of-magnitudes.md) holds for coordinate differences from about 1e-50 to 1e50; nothing checks that range yet.
- [Two solids touching only at a corner](live/two-solids-touching-only-at-a-vertex-stay-apart.md) stay two solids, by design.

The entries themselves are engineering notes, written for whoever fixes them. Those that have been fixed are kept in [`retired/`](retired/), each with the date and the test that shows the fix.

## How the entries are kept

One file per limitation, and one regression file per limitation, so two PRs that touch different limitations never edit the same lines. Apart from the plain-language list above, nothing lists them by hand: **`npm run limitations` prints the index** (title, link and a one-line status for each, generated from these files), and `node scripts/limitations-index.mjs --check` validates them.

- `live/<slug>.md` — a limitation that is still true. Each is exercised by a regression in [`src/core/half-edge/limitations/`](../../src/core/half-edge/limitations/): it passes (the mitigation holds) or is annotated `it.fails` (the bug is alive).
- `retired/<slug>.md` — a limitation that no longer reproduces, with the date and the test that proves it.
- `src/core/half-edge/limitations/<slug>.test.ts` — the regression, one top-level `describe` per file, named after the limitation's slug where there is one. It starts with a `// Regression for docs/limitations/<live|retired>/<slug>.md` header. Helpers and fixtures used by more than one regression go in `shared.testutil.ts` there.

The index's status line is the first sentence after the entry's bold lead-in for a live entry, and the italic `*fixed / retired YYYY-MM-DD …*` phrase it opens with for a retired one; write those first so the index reads well.

## Adding one

1. Create `live/<short-slug>.md`: a `# Title` line, then the entry as a single paragraph beginning `**Title** — …` (what is wrong, how it is mitigated, the structural close, the regression test).
2. Add the regression as a new file, `src/core/half-edge/limitations/<short-slug>.test.ts`, with the header line above, importing only what it uses (from `shared.testutil.ts` for shared helpers). Name it in the entry as `` `src/core/half-edge/limitations/<short-slug>.test.ts > "<describe title>"` ``.
3. Add one plain-language line for it to "What does not work yet" above (the check fails without it). Do not list it anywhere else by hand (the index is generated), and do not add to another limitation's test file.

## Retiring one

`git mv live/<slug>.md retired/<slug>.md`, remove its line from "What does not work yet", record the date and the closing test in the file, and update the regression file's `// Regression for docs/limitations/…` header to `retired/`. `node scripts/limitations-index.mjs --check` reports any doc or header still pointing at `live/`.

A retired entry's regression that needs host-application code (the live composer, the scene graph, the app's undo history, an importer) moves beside that code in the host app, named after the file it tests (`<File>.<slug>.test.ts`). That keeps the kernel package's tests free of host-application code. Its header and every doc that names it then give the new path. A live entry's regression stays in `src/core/half-edge/limitations/`.

## Checks (`node scripts/limitations-index.mjs --check`)

- every file has a `# Title` first line and a first paragraph;
- every live entry names a regression under `src/core/half-edge/limitations/` that exists (a test file with the entry's slug also counts);
- no tracked markdown file or regression header names a `docs/limitations/{live,retired}/…md` or `src/core/half-edge/limitations/…test.ts` path that does not exist;
- `src/core/half-edge/KnownLimitations.test.ts` (the old single file) does not come back;
- "What does not work yet" links every live entry and no other.

Links inside an entry are relative to its own directory (`../../../src/...`).
