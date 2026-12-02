# Third-party notices

What this repository uses or carries that was made by others: ported code,
a typeface, npm packages, standards and test data. The published works the algorithms
come from are in [REFERENCES.md](REFERENCES.md).

## Ported code

- **Robust geometric predicates**, Jonathan Richard Shewchuk,
  `predicates.c` (1996), placed in the public domain by its author.
  `src/core/math/ExactArithmetic.ts` and `src/core/math/ExactPredicates.ts`
  are a TypeScript port of its expansion arithmetic and its adaptive
  `orient2d`, `orient3d`, `incircle` and `insphere`, following the paper
  (Shewchuk, *Discrete & Computational Geometry* 18, 1997) and checked
  against the C code operation for operation.

No other file is a port of third-party code. Where a textbook or paper also
printed a code listing, the kernel's code was written from the mathematics.

## Typeface

- **Routed Gothic**, Darren Embry (2017), under the SIL Open Font License
  1.1. The pages this repository publishes (the API reference and the
  testbed) are set in Commonplace Gothic, a modified version of it, in
  `vendor/design-system/fonts/` with the license and the notice of what was
  changed (`OFL.txt`).

## npm packages

Runtime dependencies of `@commonplace-technologies/kernel` and
`@commonplace-technologies/kernel-step`, installed from npm and not bundled
into either package:

| Package | License | Used for |
|---|---|---|
| [`three`](https://github.com/mrdoob/three.js) | MIT, © three.js authors | Vector, matrix and quaternion value types |
| [`earcut`](https://github.com/mapbox/earcut) | ISC, © Mapbox | Polygon triangulation |
| [`zod`](https://github.com/colinhacks/zod) | MIT, © Colin McDonnell | Validating verb arguments |

Development only (tests and tooling; never shipped in a package):

| Package | License | Used for |
|---|---|---|
| [`manifold-3d`](https://github.com/elalish/manifold) | Apache-2.0 | An independent check in some tests that a result is a closed solid, and of its volume |
| [`fast-check`](https://github.com/dubzzz/fast-check) | MIT | Property-based tests |
| `vitest`, `typescript`, `vite`, `esbuild`, `typedoc`, `tsx` | MIT, Apache-2.0 | Build, test and documentation |

Each package's own license file is in `node_modules/<package>/` after
`npm ci`.

## Standards

- **ISO 10303-21** (STEP physical file) and **ISO 10303-42** (geometric and
  topological representation), with the AP203, AP214 and AP242 schemas the
  STEP package reads and writes. The kernel implements the published
  standards; it contains no text of them.

## Test data

- `test-models/import/step/as1_pe_203.stp`: the AS1 assembly, the CAx
  Implementor Forum's interoperability test model, redistributed for
  conformance testing. Taken from
  [Online3DViewer](https://github.com/kovacsv/Online3DViewer) (MIT). It
  carries no license of its own.
- `test-models/import/step/occt/`: STEP files written for these tests through
  [Open CASCADE Technology](https://dev.opencascade.org/)
  (LGPL-2.1 with an exception). They are output files and contain no Open
  CASCADE code.
- `test-models/cases/` and
  `test-models/kernel/`: made by the kernel's authors.
- `src/core/math/oracle/*.wolfram.json`: reference numbers (values and
  signs) computed in Wolfram Language by the scripts in
  `scripts/wolfram-oracle/`, from inputs those scripts state. They hold
  numbers only. The predicates fixture is also re-derived without Wolfram
  by `scripts/wolfram-oracle/predicates.py` in exact rational arithmetic.
- Public corpora that some tests read when present (they are not in this
  repository and are fetched separately): DeepCAD (Rundi Wu, Chang Xiao and
  Changxi Zheng, ICCV 2021), ABC (Sebastian Koch et al., CVPR 2019),
  Thingi10K (Qingnan Zhou and Alec Jacobson, 2016), MFCAD, the NIST MBE PMI
  test models (U.S. Government work), the CAx-IF test models and Open
  CASCADE's test data. Each is used under its own terms; none is
  redistributed here.
