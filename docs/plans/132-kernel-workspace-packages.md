# Plan 132 (sub-plan): one folder per package

**Status:** Planned 2026-12-19. W0–W5 built 2026-11-25 to 2026-11-28.
W6 built 2026-12-19, W7 built 2026-12-20; W8 and W9 to come.
Decided 2026-12-19: W6–W9 are built now, in the quiet week of 21 December,
because one folder per package is the layout contributors expect from a
multi-package repository. The triggers under [When to build](#when-to-build)
are kept as the reasons the list model would otherwise have held.
**Decision record:** [ADR-132](../decisions/132-kernel-first-release.md).
W8 amends its decision 2 ("the package is defined by a list, not a
directory"), when the list goes.
**Replaces:** the sub-plan of the same number written while the kernel's
sources lived inside a host application. Its W6 (the move) is rewritten
below as W6–W9. Its W7 (the published repository becomes a path-filtered
export) is retired: this repository is now where the kernel is written.

## Where the packages stand

Eight packages are built from this repository. Seven are defined by
`eslint-rules/kernel-package.json`, which names member folders and 230 member
files one by one; the MCP server is built from its own folder by its own
configuration. Measured on main on 19 December 2026:

| Package | Source files | Lines |
|---|---|---|
| kernel | 1,022 | 308,414 |
| kernel-step | 10 | 3,364 |
| kernel-ifc | 28 | 9,301 |
| kernel-stl | 28 | 7,223 |
| kernel-dxf | 8 | 1,745 |
| kernel-fold | 6 | 1,821 |
| kernel-civil | 1 (its code is kernel members) | 20 |
| kernel-mcp | 11 | 2,541 |

Beside them: 1,536 test files, 123 test helpers, and eight Vitest setup
files that load kernel parts before every test.

The health ratchet (`scripts/kernel/ratchets/health.json`) holds all seven
of its numbers at zero:

- no runtime import cycles among members (strongly connected components of
  the value-import graph, by Tarjan's algorithm);
- no `three` or `zod` type in the declarations a consumer reaches;
- no DOM global in the members' type-check;
- no import by a sibling package of a kernel name that the kernel's
  `./step-support` entry does not carry;
- no test beside a member that needs a non-member to run.

What the list already gives, and keeps giving without this plan:

- A closed world. A member that imports a non-member, or an npm package its
  list does not name, fails `tests/core/kernelPackage.guard.test.ts`.
- One shipped file per source module, and a `"sideEffects"` list a
  consumer's bundler can trust (W5).
- Import code that several readers share ships once, in the kernel package
  ([kernel pull 566](https://github.com/commonplace-technologies/kernel/pull/566)).
- The six packages beside the kernel are built from one table
  ([kernel pull 586](https://github.com/commonplace-technologies/kernel/pull/586)).

What it does not give:

1. **Boundaries in a form every tool knows.** Membership lives in a 332-line
   list and about 1,900 lines of our own code: the list's reader, the guard
   test, the health ratchet and its test classifier, the generator of
   `./step-support`, and a build plugin. A contributor sees a folder tree,
   not the list. A new file under `src/core/` belongs to no package until
   someone lists it.
2. **Source that says what ships.** The sibling packages import kernel
   members by relative path (349 imports in 72 source files, 134 in 38 test
   files), and `config/vite.kernel-beside.ts` rewrites each one to
   `@commonplace-technologies/kernel/step-support` at build time. The file
   in the repository and the file in the package differ.
3. **Tests and CI per package.** Every change runs the whole suite: the
   `test` job is 15 to 16 minutes (its slowest of four shards, three runs on
   main on 19 December) and the `package` job 5 to 7 minutes, whichever
   package the change touches.
4. **Committed manifests.** Each package's `package.json` is written by the
   build, from the root manifest and the list.

## When to build

On bugs and speed alone, not yet: the list holds, and the costs above are
small today. These were the triggers; the work was brought forward for how
the repository reads to a contributor (see Status).

| Trigger | Fires when | Today |
|---|---|---|
| A packaging bug class | A released package behaves differently installed than in this repository (a file missing from the package, a second copy of kernel code, a bare import the `"sideEffects"` list misses, an entry that resolves to source), and neither the guard nor the package smoke could have caught it. Or the same kind of packaging fix is made by hand a second time in one release. | None has reached an installed consumer since 0.1.1. The two nearest, duplicated import code and six copied build blocks, were fixed inside the list. |
| A speed problem | Merges that touch only the packages beside the kernel reach 20% of a month's merges, so running only their tests would save a full suite on each. Or the slowest test shard passes 25 minutes. | 28 of 477 merges since 2 December (6%). Slowest shard 15 to 16 minutes. |
| A list problem | A member is left out of its package, or a non-member ships, more than once. | Not seen. |

A reason that is neither a bug nor a speed problem would also prompt the
work: a package beside the kernel needing its own version line. This plan
keeps one version for all packages, as today; separate versions are a
release decision first.

## Target

```
packages/
  kernel/          the kernel members, their tests and test helpers
  kernel-step/
  kernel-ifc/
  kernel-stl/
  kernel-dxf/
  kernel-fold/
  kernel-civil/
  kernel-mcp/
tests/             fuzz, corpus runs, cross-package scenarios and the Vitest
                   setup files: a private workspace, never published
```

- **npm workspaces.** Each package folder holds its own committed
  `package.json` (name, version, `exports`, dependencies, `"sideEffects"`),
  a `tsconfig.json` with `composite` and project references, and `src/`.
  `tsc -b` type-checks the packages in dependency (topological) order.
- **The kernel's inner tree is kept; the other packages are flat.** The
  kernel's `core/half-edge/` stays `core/half-edge/`, under
  `packages/kernel/src/`. A package beside the kernel had its files in
  several folders (a reader's folder, an API file, an entry folder); each
  now has them together at the top of its `src/`, with its README at the
  top of its folder. Imports that cross a package line go by the
  package's name. Flattening the kernel's tree is a separate, later choice
  and not part of this plan.
- **Packages meet only by name.** A package beside the kernel imports
  `@commonplace-technologies/kernel/step-support` and the kernel's public
  entries, nothing else. TypeScript refuses an import of a file outside a
  package's root; the kernel's `exports` map refuses a deep import. These
  two replace the list and its guard.
- **One version, published in order.** All packages keep one version. The
  publish workflow publishes each workspace, the kernel first.
- **No new public names.** Package names and entries stay as they are. The
  one new name is the private tests workspace,
  `@commonplace-technologies/kernel-tests`, which is never published; it is
  listed here for review like any other name.
- **The same packages ship.** The move changes where sources live, not what
  is built. Every slice is gated on the built packages being identical
  before and after, except paths quoted in comments. One location changed
  with W7: a package beside the kernel keeps its declarations at the top
  of its `types/`, as the MCP package already did; its `exports` still
  name one entry.

## Slices

Each slice is one pull request, flat on `main`, behavior-preserving.

| # | Slice | Gate |
|---|---|---|
| W0 | **Ratchets.** The health numbers above, shrink-only. Built 2026-11-25. | Done |
| W1 | **No import cycles.** Ten cycles broken, each by moving the shared part to a module both sides import. Done 2026-11-27. | Done: 0 cycles |
| W2 | **Portable tests.** Every test beside a member runs with the members alone. | Done: 0 held tests |
| W3 | **Structural public types.** `Vec3Like` in public signatures; no `zod` in them. Since then the kernel's vectors are its own and `three` is an optional peer (ADR-132, amended 2026-12-09). | Done: 0 `three`, 0 `zod` |
| W4 | **No DOM.** The kernel type-checks with `lib: ["ES2022"]` and the globals it declares in `packages/kernel/src/kernel/host-globals.d.ts`. | Done: 0 DOM globals |
| W5 | **No deep imports.** The packages beside the kernel import it through the generated `./step-support` entry; one file per source module; `"sideEffects"` lists the modules imported for what they register. | Done: 0 internal imports |
| W6 | **Imports by name, in place.** Before any file moves, the packages beside the kernel import kernel names from `@commonplace-technologies/kernel/step-support`, which Vitest, the type-checks, the testbed and the API oracle resolve to the source entry as they already do for the other package names. The library build's rewrite plugin becomes a check that fails on a kernel file imported by path, and the guard fails the same way. Declarations still point tsc's spelled-out inferred types (`import("../core/…")`) at the entry. Built 2026-12-19 ([kernel pull 692](https://github.com/commonplace-technologies/kernel/pull/692)): 432 imports rewritten in 112 files. 109 imports in 42 test files keep their paths, because they use kernel names the entry does not carry; W7 places those tests. | Built packages identical (2,131 files); `check:kernel-package`, `check:api`, full suite, package smoke |
| W7 | **The move.** One mechanical pull request, made by `scripts/kernel/workspace-move.mjs`, which runs on any branch made before the move. It holds the table from the old folders and listed files to package folders, runs `git mv`, and rewrites every path that names a moved file: relative imports, paths built from a file's own folder, repository-rooted paths in scripts, configurations, CI workflows and `config/test-durations.json`, and Markdown links. Paths that named a folder the move splits were edited by hand. A guard refuses a file under a top-level `src/`. Built 2026-12-20 ([kernel pull 848](https://github.com/commonplace-technologies/kernel/pull/848)): 3,003 files moved, paths rewritten in 525. Open pull requests were carried across by merge commits on their branches. Each package's `package.json`, `tsconfig.json` and the root `workspaces` moved to W8, where the list they replace goes. | Built packages identical but for paths in comments and the add-on packages' declaration locations; full suite; every ratchet; package smoke bundled by Vite, by esbuild and unbundled; API surface unchanged |
| W8 | **Retire the list.** Each package folder gets its committed `package.json` (name, version, `exports`, dependencies, `"sideEffects"`) and a `tsconfig.json` with `composite` and project references, and the root `package.json` lists the `workspaces`. Each package's dependencies replace the list's `packages`; project references replace the per-package pairs of type-check configurations in `config/`; the guard shrinks to "every bare import is a dependency of its package"; the health ratchet reads package folders. `eslint-rules/kernel-package.json` and its reader go, and ADR-132's decision 2 is amended. About 1.5 thread-days. | Removing a dependency from a package's manifest fails the check; a relative import across packages fails `tsc -b` |
| W9 | **Tests per package.** CI runs the tests of the packages a change touches and of the packages that depend on them, plus the tests workspace. A change to the kernel still runs everything. About half a thread-day. | A change to the DXF package alone runs its tests and the tests workspace, not the full suite |

Dependencies: W6 before W7 (moving files that still import across packages
by path would carry the rewrite into the new layout). W8 and W9 after W7, in
either order. The declaration roll-up in
[kernel pull 560](https://github.com/commonplace-technologies/kernel/pull/560)
should land before W7: with one declaration file per entry, the move cannot
change any path a consumer's editor sees.

Total: about 4 to 5 thread-days, plus the host's half day below.

### A host that mirrors these sources

A host application can take this repository as a pinned copy of its files
at the same paths, with its own code importing some kernel files directly.
W7 changes every path. A map of folder prefixes alone is not enough: the
mirrored scripts and configurations name the new paths in their text. The
host's sync either takes the new layout as it is, or maps each file back
to the path it had before and rewrites the paths in its text with the move
script's table read backward, so the host's own imports do not change.
Either way it resolves `@commonplace-technologies/kernel/step-support` to
the mirrored entry as it resolves the other package names. Until then the
host stays pinned to the commit before W7, so nothing breaks while it
waits. About a thread-day, on the host's side.

Taking installed packages instead of a mirror is the host's own work, and
it is possible only once the host imports nothing but public entries. It is
not part of this plan.

## Risks

- **The move touches every open pull request.** That is why it is one
  mechanical change, landed on an announced day, by a script any branch can
  re-run. Git's rename detection carries most edits across; a file a branch
  adds is placed by the same table.
- **Setup files hide lazy-loading gaps.** The eight Vitest setup files load
  kernel parts before every test, so a test can pass that would fail in a
  host that never loaded the part. W7 keeps them for every package's tests,
  unchanged, so the move changes no result. Running a package's tests
  without them is separate work.
- **Workspaces can install a second copy of the kernel.** If a package's
  dependency range stopped matching the kernel's version, npm would install
  a published kernel beside the workspace one. One shared version, checked
  by W8, prevents it.
- **Test timing is keyed by path.** The CI sequencer splits shards by the
  recorded time of each test file; W7 rewrites the keys, or the first runs
  after the move split badly.
- **The decision record changes.** W8 amends ADR-132 decision 2, which is
  public text and is reviewed with that change.

## Not in this plan

- Flattening each package's inner tree (`packages/kernel/src/core/…`).
- Separate versions per package, or any new published package.
- Moving a host from a mirrored copy to installed packages.
