# @commonplace-technologies/kernel-fold

An interop add-on for `@commonplace-technologies/kernel`, the modeling kernel
for architecture based on paper surfaces: FOLD import and export.
Experimental in 0.1.

FOLD (`.fold`) is the JSON format that origami software uses to exchange
crease patterns and folded states. It was designed by Erik Demaine, Jason Ku
and Robert Lang ([specification](https://github.com/edemaine/fold)). Origami
Simulator, Oripa, Rabbit Ear and many crease-pattern editors read and write
it.

- **Import** brings a crease pattern in as a kernel sheet. Each face of the
  file becomes a flat face, its mountain and valley creases are marked, and
  its fold sequence is stored on the creases, so the kernel's Fold can take
  the sheet to each step.
- **Export** writes a kernel sheet as a crease pattern, laid flat, followed
  by its fold sequence or its folded state.

```ts
import { loadKernel } from '@commonplace-technologies/kernel';
import { readFold, writeFold } from '@commonplace-technologies/kernel-fold';

await loadKernel(); // once, before the first read

const read = readFold(text); // the file's text, or its bytes as a Uint8Array
if (!read.ok) throw new Error(`${read.code}: ${read.message}`);
// read.mesh is the kernel's HalfEdgeMesh, in meters.
// read.foldSteps counts the steps of its fold sequence.

const written = writeFold(read.mesh, { units: 'mm', title: 'Miura-ori' });
if (written.ok) save(written.text); // written.note says what could not go in as it was
```

- `readFold` reads FOLD 1.1 and earlier. The top-level frame is the sheet.
  Each further frame that gives its fold angles is a step of the fold
  sequence (the steps' angles are kept, their titles are not). A file of
  edges alone has its faces traced from them, and a face with a hole comes
  in as a face with a hole. A file with no length unit is scaled to 200 mm
  across its longer side, and `ledger` says so. A cut, marked `C` or made by
  doubling vertices, stays cut. Layer
  orders and other frames are counted, not read.
- `writeFold` writes the faces you name, or every face of the mesh. Lengths
  are in meters unless you pick another unit. FOLD has straight edges only:
  a curved crease is written as straight pieces and the note says so, and a
  sheet with a curved side is refused, with a sentence saying why.

`@commonplace-technologies/kernel` is a peer dependency.
