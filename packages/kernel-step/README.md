# @commonplace-technologies/kernel-step

An interop add-on for `@commonplace-technologies/kernel`, the modeling kernel
for architecture based on paper surfaces: STEP (ISO 10303-21) reading and
writing. Experimental in 0.1.

[What to expect from kernel-step](https://github.com/commonplace-technologies/kernel/blob/main/src/kernel-step/EXPECTATIONS.md)
says, in plain terms, what the package reads and writes, what it changes or
refuses, and how it is tested.

- **Import** places manufactured parts in an architectural model for
  context: the components an architect buys from a catalog rather than
  models, such as plumbing fixtures or furniture, modeled in other tools.
- **Export** sends parts made with the kernel to fabrication, such as
  cabinet parts to a CNC mill.

Imported cylinders and cones are read as the kernel's own ruled faces. Other
imported freeform is carried exactly, and edited only where that can be done
exactly; an edit that cannot is refused with a reason.

```ts
import { loadKernel } from '@commonplace-technologies/kernel';
import { readStep, writeStep } from '@commonplace-technologies/kernel-step';

await loadKernel(); // once, before the first read or write

const read = await readStep(bytes); // a Uint8Array
if (!read.ok) throw new Error(`${read.code}: ${read.message}`);

const body = read.bodies.find((b) => !b.open);
if (!body) throw new Error('no closed solid in the file');
// body.model is a kernel Model: edit it with the kernel's verbs, and undo(body.model) takes an edit back.

const { text, ledger } = writeStep([{ model: body.model }], { name: 'part' });
```

- `readStep` builds exact faces or refuses a body; it does not repair. Bodies
  come back in meters with their placements, and `ledger` says what the file
  held that was not carried over. The file's own validation properties
  (volume, area, centroid), where present, are checked against what was
  built.
- A body that is a sheet-metal part (two skins a constant thickness apart,
  joined by bends) also comes back as `body.sheet`: the zero-thickness sheet
  it folds from, with each crease marked, and the material whose plate is
  the body. `body.sheet.deviation` is the farthest that plate lies from the
  file's solid. The sheet unfolds to the part's flat pattern with the
  kernel's fold verbs. `readStep(bytes, { sheets: false })` leaves this out.
- `writeStep` writes each face on its own surface. `ledger` counts the faces
  and edges written exact, fitted and left out.

`@commonplace-technologies/kernel` is a peer dependency.
