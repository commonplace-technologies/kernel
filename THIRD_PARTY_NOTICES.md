# Third-party notices

What this repository uses or carries that was made by others: ported code,
a typeface, npm packages, standards and test data. The published works the algorithms
come from are in [REFERENCES.md](REFERENCES.md).

## Ported code

- **Robust geometric predicates**, Jonathan Richard Shewchuk,
  `predicates.c` (1996), placed in the public domain by its author.
  `packages/kernel/src/core/math/ExactArithmetic.ts` and `packages/kernel/src/core/math/ExactPredicates.ts`
  are a TypeScript port of its expansion arithmetic and its adaptive
  `orient2d`, `orient3d`, `incircle` and `insphere`, following the paper
  (Shewchuk, *Discrete & Computational Geometry* 18, 1997) and checked
  against the C code operation for operation.

- **three.js math**, three.js authors, r181 (`src/math/`), under the MIT
  License. The kernel's vectors, matrices, quaternions, Euler angles,
  boxes, spheres, planes, segments and rays (`packages/kernel/src/core/math/linear/`) are
  a TypeScript port of three.js's math classes, their arithmetic
  unchanged, so the kernel needs no `three` at run time (ADR-132 §4).
  `packages/kernel/src/core/math/PinnedThreeMath.ts` keeps r181's answers for routines
  whose results changed in later releases, and
  `packages/kernel/src/core/io/cssColor.ts` reads CSS colors as r181's
  `Color.setStyle` does. Its license:

  > The MIT License
  >
  > Copyright © 2010-2025 three.js authors
  >
  > Permission is hereby granted, free of charge, to any person obtaining a copy
  > of this software and associated documentation files (the "Software"), to deal
  > in the Software without restriction, including without limitation the rights
  > to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
  > copies of the Software, and to permit persons to whom the Software is
  > furnished to do so, subject to the following conditions:
  >
  > The above copyright notice and this permission notice shall be included in
  > all copies or substantial portions of the Software.
  >
  > THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
  > IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
  > FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  > AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
  > LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  > OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
  > THE SOFTWARE.

- **fdlibm**, Sun Microsystems, version 5.3, with the FreeBSD project's
  later revisions of the sine and cosine kernels and the cube root.
  `packages/kernel/src/core/math/fdlibm.ts` and
  `packages/kernel/src/core/math/fdlibmExpLog.ts` are a TypeScript port,
  so that sine, cosine, arctangent and the rest give the same bits in
  every JavaScript engine. `log2` is not fdlibm's: it is built on the
  ported `log`. Its notice:

  > Copyright (C) 1993-2004 by Sun Microsystems, Inc. All rights reserved.
  >
  > Developed at SunSoft, a Sun Microsystems, Inc. business.
  > Permission to use, copy, modify, and distribute this
  > software is freely granted, provided that this notice
  > is preserved.

- **earcut**, Mapbox, version 3.0.2, under the ISC License:
  `packages/kernel/src/core/math/earcut.ts` is a TypeScript copy of its
  polygon triangulation, with a step count added so a polygon that would
  take earcut's slowest paths stops. Its notice:

  > ISC License
  >
  > Copyright (c) 2024, Mapbox
  >
  > Permission to use, copy, modify, and/or distribute this software for any purpose
  > with or without fee is hereby granted, provided that the above copyright notice
  > and this permission notice appear in all copies.
  >
  > THE SOFTWARE IS PROVIDED "AS IS" AND ISC DISCLAIMS ALL WARRANTIES WITH REGARD TO
  > THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS.
  > IN NO EVENT SHALL ISC BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR
  > CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE,
  > DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS
  > ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS
  > SOFTWARE.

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
| [`zod`](https://github.com/colinhacks/zod) | MIT, © Colin McDonnell | Validating verb arguments |

Runtime dependency of `@commonplace-technologies/kernel-3dm`, installed
from npm and not bundled into the package:

| Package | License | Used for |
|---|---|---|
| [`rhino3dm`](https://github.com/mcneel/rhino3dm) | MIT, © Robert McNeel & Associates | Reading and writing Rhino `.3dm` files |

`rhino3dm` is McNeel's [openNURBS](https://github.com/mcneel/opennurbs)
toolkit compiled to WebAssembly, and its WebAssembly file carries
openNURBS (© Robert McNeel & Associates, under the openNURBS license in
that repository) and the parts of [zlib](https://zlib.net/) openNURBS uses
(zlib License, © Jean-loup Gailly and Mark Adler). Rhinoceros is a
registered trademark of Robert McNeel & Associates; the package names
the format only to say which files it reads and writes.

Optional peer dependency of `@commonplace-technologies/kernel`, imported
only by its `./three` entry (the three.js adapter):

| Package | License | Used for |
|---|---|---|
| [`three`](https://github.com/mrdoob/three.js) | MIT, © 2010-2025 three.js authors | Converting the kernel's values to three.js classes and its tessellation to `BufferGeometry` |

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
- `test-models/import/fold/`: the five example files of the FOLD
  specification ([edemaine/fold](https://github.com/edemaine/fold),
  `examples/`, commit 824f9fa), Erik Demaine, Jason Ku and Robert Lang,
  under the MIT License (its text beside them, in `LICENSE`).
- `test-models/cases/` and
  `test-models/kernel/`: made by the kernel's authors.
- `packages/kernel/src/core/math/oracle/*.wolfram.json`: reference numbers (values and
  signs) computed in Wolfram Language by the scripts in
  `scripts/wolfram-oracle/`, from inputs those scripts state. They hold
  numbers only. The predicates fixture is also re-derived without Wolfram
  by `scripts/wolfram-oracle/predicates.py` in exact rational arithmetic.
- Public corpora that some tests read when present (they are not in this
  repository and are fetched separately): DeepCAD (Rundi Wu, Chang Xiao and
  Changxi Zheng, ICCV 2021), ABC (Sebastian Koch et al., CVPR 2019),
  Thingi10K (Qingnan Zhou and Alec Jacobson, 2016), MFCAD, the NIST MBE PMI
  test models (U.S. Government work), the CAx-IF test models, Open
  CASCADE's test data, and the FOLD files of Origami Simulator (Amanda
  Ghassaei, MIT) and Rabbit Ear (Amber Kraft, GPL-3.0). Each is used under
  its own terms; none is redistributed here.
