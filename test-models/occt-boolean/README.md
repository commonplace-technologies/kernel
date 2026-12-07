# OpenCASCADE Boolean check

OpenCASCADE's own Boolean tests (`tests/boolean` in its repository) whose
operands are primitives: boxes, cylinders, cones, spheres and tori, moved,
turned or converted to NURBS. That is 1,269 of its 4,055 cases. Each case
here is the same Boolean run as an edit of the kernel. The result is
checked with the validator and measured on the faces' own surfaces, and the
measures are compared with OpenCASCADE's result of the same Boolean of the
same operands.

The check is a regression record. Each case's outcome is kept in
[`record.json`](record.json), and a run fails when a case the record holds
as passing does not pass, or when a result that was exact comes from the
fallback engine or with faceted faces. OpenCASCADE's results are where the
reference measures come from; the check does not score one kernel against
the other.

## What a case checks

The STEP file holds the two operands, the object first and the tool
second. The kernel reads it with `readStep` from
`@commonplace-technologies/kernel-step`, then runs `unite`, `subtract` or
`intersect` from `@commonplace-technologies/kernel` on the object, with the
postcondition gate on, as a program using the packages would.
OpenCASCADE's `boptuc` (the tool less the object) is `subtract` with the
operands swapped.

| Outcome | Meaning |
|---|---|
| `ok` | The result passes the validator and its area, volume, volume centroid and closed-shell count agree with OpenCASCADE's to `rel` (1e-6 of each measure's size; the centroid to 1e-6 of the box's diagonal). Where OpenCASCADE's result is empty, the edit leaves nothing. |
| `wrong` | A result that misses one of them, or fails the validator. |
| `refused` | The edit refused, with its code. |
| `read-failed`, `threw`, `timeout` | The file was not read as two closed solids, the run threw, or the case ran past its time limit. |

`engine` says whether the exact engine or the fallback made the result,
and `faceted` how many curved faces were left as flat facets.

## Where the operands come from

Nothing of OpenCASCADE is committed. [`manifest.json`](manifest.json)
holds each case's name, the SHA-256 of its operand file, and OpenCASCADE's
measures. `scripts/occt/build.py` replays each test script with
OpenCASCADE (the Python package `cadquery-ocp`, at the version the manifest
names) and writes the operands into a cache folder; each file is checked
against its pinned SHA-256. In CI the cache is kept between runs.

OpenCASCADE is LGPL-2.1 with the OCCT exception, by Open Cascade SAS.

## Running it

```sh
python -m venv .venv && .venv/bin/pip install cadquery-ocp==8.0.1.1.0
git init occt && git -C occt fetch --depth 1 https://github.com/Open-Cascade-SAS/OCCT <occtCommit> && git -C occt checkout FETCH_HEAD
.venv/bin/python -I scripts/occt/build.py occt --cache-only   # about 4 minutes on 4 cores
npm run occt                                                   # about 80 s on 4 cores
```

`OCCT_CACHE` names the cache folder (default `~/.cache/kernel-occt`),
`OCCT_ONLY=<id>,<id>` runs those cases, `OCCT_JOBS` sets how many run at
once, and `OCCT_WRITE=1 npm run occt` writes the run's outcomes into the
record. Commit the record with the change that moved it.
