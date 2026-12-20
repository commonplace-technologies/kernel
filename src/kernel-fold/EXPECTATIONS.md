# What to expect from kernel-fold

![A Miura-ori crease pattern read from a FOLD file, and the same sheet folded](../../docs/kernel/figures/expectations/fold-signature.png)

*A Miura-ori read from a .fold file (left: mountain creases red, valley creases blue), and the same sheet after Fold drives one crease to 60 degrees (right). Every other crease follows, and each panel stays flat.*

## What it is, and what it isn't

`kernel-fold` reads and writes FOLD (`.fold`), the JSON format that origami software uses to exchange crease patterns and folded states. Erik Demaine, Jason Ku and Robert Lang designed it. Origami Simulator, Oripa, Rabbit Ear and many crease-pattern editors read and write it.

- **Import** brings a crease pattern in as a kernel **sheet**: flat faces joined at creases marked mountain or valley, with the file's fold sequence stored on the creases. The kernel's Fold can then take the sheet to each step.
- **Export** writes a kernel sheet as a crease pattern laid flat, followed by its fold sequence or its folded state.

It is not an origami simulator. The kernel folds a sheet as rigid panels hinged at creases, the way a folded plate of sheet metal or card behaves, and it stops where the panels would have to bend or pass through each other. It is experimental in version 0.1, and the API may change.

Two promises shape everything below:

- **The sheet you get is the sheet the file describes.** Every crease keeps its mountain or valley assignment, and the faces are the file's faces. In the test corpus, 99 of 105 files read, and all 88 that list their faces come in with every face they list.
- **Where a file says more than the kernel keeps, it tells you.** The `ledger` says what was moved, scaled, joined or left out, and by how much.

## How we expect it to be used

- **Bringing an origami pattern into architecture.** Draw a pleat, a Miura fold or a folded-plate roof in a crease-pattern editor, bring it in, and fold it at building scale with real material limits.
- **Checking whether a pattern folds.** Fold the sheet with rigid panels, and see where it locks or where panels collide. Many patterns that fold in paper don't fold rigidly, and that matters for a plate structure.
- **Sending a pattern on.** Write a sheet you designed in the kernel as FOLD, to animate it in Origami Simulator, check it in Rabbit Ear, or hand its crease pattern to a cutter or plotter.
- **Teaching and study.** Read the classic patterns and step through their fold sequences.

And these jobs it is not meant for:

- **Flat-folded origami models.** FOLD can record which layer lies on top of which when a model folds flat. The reader counts those layer orders but does not use them, so a model that folds flat in many layers can't be rebuilt from the file alone.
- **Curved-crease origami.** FOLD has straight edges only.
- **Paper that stretches.** Origami Simulator lets faces bend and stretch a little to get through a fold. The kernel's Fold keeps panels rigid, unless you give it a material that allows some strain.

## What you get back

`readFold(text)` returns a promise of:

- **The sheet**, as a kernel mesh in meters, laid flat.
- **The fold sequence**: one step for each further frame in the file that gives fold angles or folded coordinates. `foldStepCount` counts them, and `stepFrames` names the frame each came from.
- **`vertexIds`**: the mesh vertex each of the file's vertices became, so you can carry your own data across.
- **The ledger**, in plain sentences: how the file was scaled, how far any fold angle was moved to make the sheet rigid, and what was joined or left out.

`writeFold(mesh)` returns the file's text and a note on anything that could not go in as it was.

## What it reads, and what it changes

- **FOLD 1.1 and earlier**, with frames.
- **The key frame is the sheet, laid flat.** If the key frame is itself a folded state, the sheet comes in laid flat (from a crease pattern the file gives, or by unfolding its faces into the plane), and the folded state becomes the first step.
- **Folded coordinates become fold angles.** A frame that gives folded vertex positions, as Rabbit Ear and Origami Simulator write, is read as the fold angle at each crease. Where the file's faces are not quite rigid, the angles are moved to the nearest state the sheet can take, and the ledger says by how much. A frame that changes the faces' shape is not a step.
- **Edges alone are enough.** A file with no faces has them traced from its edges, split where edges cross. A face with a hole comes in as a face with a hole.
- **A file with no unit** is scaled to 200 mm across its longer side, and the ledger says so.
- **Origami Simulator's fold angles are targets, not states.** Its files give the angle each crease is meant to reach, not where it is. The reader takes the state from the coordinates.
- **A cut stays cut**, whether the file marks the edge as a cut (`C`) or makes the cut by doubling its vertices. A face loop that runs out along an edge ending inside the face, and comes back, is read with that edge left out, and the ledger says so.

![The Miura-ori folding in steps](../../docs/kernel/figures/expectations/fold-miura-sequence.png)

*The Miura-ori from the top of this page, folded by Fold with one crease driven to 30, 90 and 150 degrees. Every panel stays flat, and every crease moves with the driven one.*

## What it refuses, and how you'll know

- **A file that isn't valid FOLD JSON** is refused with a sentence that says why.
- **Layer orders** are counted in the ledger and not read.
- **On export**, a sheet with a curved side is refused, because FOLD has no curves. So is a sheet that doesn't lie flat (where the faces round a corner add to other than 360°), because it has no crease pattern. A curved crease is written as straight pieces, and the note says so.
- **On export, a sheet that closes on itself**, such as a tube or a band, is refused, because a crease pattern must lie flat in one piece.

## Where it may disagree with other origami tools

- **Folding.** Origami Simulator and the kernel can disagree about whether a pattern folds. The simulator lets paper flex. The kernel's Fold is rigid, and it stops when panels collide or the creases lock, with the reason. A crane, for example, does not fold rigidly from flat.
- **Folded states.** Where a file records a folded state, the reader keeps its fold angles as a step on the creases. In the test corpus, the angles read for 38 of the 40 recorded states reproduce the file's own coordinates. One more misses them by less than a thousandth of the sheet, where the file's own faces stretch, and one file's stored steps don't read back.
- **Fold from flat.** Driving the flat sheet to a recorded state is harder than placing it there. The kernel's Fold reaches 24 of the 40 states recorded in the test corpus today. The rest stop short where panels meet or the creases lock, and say so.

### Why some classic models are refused

Some well-known models can't be folded from flat with rigid panels. Examples are the crane, the flapping bird, the square twist and the windmill. Paper gets through them by bending or sliding its panels partway through the fold, then flattening them again. The kernel refuses these on purpose, and says why.

The kernel is built for stiff sheet at building scale: plywood, metal, card and board. Bending a sheet without stretching it is central to the kernel, and a curved panel that stays curved is a shape you can cut and build. A bend that appears only partway through a fold is different. It leaves no trace in the finished part or in its flat pattern, so nothing tells a fabricator it is needed, and a stiff panel can't make it. Folding these models anyway would show a result that can't be built from the material the kernel is meant for.

![The square twist from the FOLD specification's examples: its crease pattern and the folded state the file records](../../docs/kernel/figures/expectations/fold-square-twist.png)

*The square twist from the FOLD specification's examples (folded state by Thomas Hull). The crease pattern is on the left, and the folded state the file records is on the right. Fold refuses it with `no-rigid-path`: no rigid motion takes the flat sheet to that state.*

So the kernel's Fold keeps panels rigid, unless you give it a material that allows some strain. When Fold finds no way to a state with stiff panels, it refuses with the code `no-rigid-path` and leaves the sheet as it was, never partway. The message reads: "Fold found no way to this state with stiff panels. Folding it by hand bends or slides the paper on the way, and Fold keeps every panel flat." The search is bounded, so the refusal means Fold found no rigid path, not that none exists. For the square twist, though, it is known that none exists with its usual mountain and valley creases (Silverberg and others, 2015).

The file itself still reads: its crease pattern and the fold angles of every recorded state come in, and writing the sheet back out keeps them.

## Size and speed

Reading is quick: crease patterns of about 2,500 faces read in well under a second. Folding is slower, because each step solves the whole sheet. On a four-core cloud machine, a pleat pattern of that size takes about 90 seconds to fold as far as it rigidly goes: about 30 seconds to take every crease 30% of the way, and 60 seconds for 60%.

## How it's tested, and how to report a file

The package is tested nightly against 105 FOLD files from outside: the FOLD specification's own examples, Origami Simulator's patterns, and Rabbit Ear's test files. Each file is checked four ways:

- **Read.** The sheet passes the kernel's validator, and every face the file lists is a face of the sheet.
- **State.** Each recorded folded state is placed from its angles and compared with the file's own coordinates.
- **Fold.** The kernel's Fold drives the flat sheet to each recorded state.
- **Write.** The written file meets the FOLD specification, and reads back to the same faces and fold steps.

A separate check hands every written file to Rabbit Ear, an independent FOLD library. It finds all of them valid, and folding them itself, it puts the vertices where the file says. Each outcome is kept in a regression record, so a change that makes any file worse fails the build.

**If a file reads wrong**, or a pattern you know folds refuses to, open an issue with the file and what you expected. A file that reads wrong goes into the tests, so the fix stays fixed.
