# @commonplace-technologies/kernel-fold

An interop add-on for `@commonplace-technologies/kernel`, the modeling kernel
for architecture based on paper surfaces: FOLD import and export.
Experimental in 0.1.

[What to expect from kernel-fold](https://github.com/commonplace-technologies/kernel/blob/main/src/kernel-fold/EXPECTATIONS.md)
says, in plain terms, what the package reads and writes, what it changes or
refuses, and how it is tested.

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

const read = await readFold(text); // the file's text, or its bytes as a Uint8Array
if (!read.ok) throw new Error(`${read.code}: ${read.message}`);
// read.mesh is the kernel's HalfEdgeMesh, in meters.
// read.foldStepCount counts the steps of its fold sequence.

const written = writeFold(read.mesh, { units: 'mm', title: 'Miura-ori' });
if (written.ok) save(written.text); // written.ledger says what could not go in as it was
```

- `readFold` reads FOLD 1.1 and earlier. The key frame is the sheet, laid
  flat. Each further frame that gives its fold angles, or its folded
  vertex coordinates (as Rabbit Ear and Origami Simulator write a folded
  form), is a step of the fold sequence; the steps' angles are kept, their
  titles are not. A key frame that is itself a folded state comes in laid
  flat, from the crease pattern a frame gives or with its faces developed
  into the plane, and the folded state is the first step. Angles read off
  coordinates whose faces are not quite rigid are moved to the nearest
  state the sheet can take, and `ledger` says by how much; a frame that
  changes the faces' shape is not a step. A file of edges alone has its
  faces traced from them, split where they cross, and a face with a hole
  comes in as a face with a hole. A file with no length unit is scaled to
  200 mm across its longer side, and `ledger` says so. A cut, marked `C`
  or made by doubling vertices, stays cut. Layer orders are counted, not read. `vertexIds` gives the mesh
  vertex each of the file's vertices became, and `stepFrames` the frame
  each step came from.
- `writeFold` writes the faces you name, or every face of the mesh. Lengths
  are in meters unless you pick another unit. FOLD has straight edges only:
  a curved crease is written as straight pieces and the note says so, and a
  sheet with a curved side is refused, with a sentence saying why. So is a
  sheet that does not lie flat (the faces round a corner adding to other
  than 360°), which has no crease pattern. Faces in more than one piece are
  written as one file, the pieces side by side.
- Tested against FOLD files from outside: the FOLD specification's
  examples, Origami Simulator's patterns and Rabbit Ear's test files
  ([the `fold` corpus suite](https://github.com/commonplace-technologies/kernel/blob/main/test-models/corpus/README.md)), and
  Rabbit Ear validates and folds the files `writeFold` writes.

`@commonplace-technologies/kernel` is a peer dependency.
