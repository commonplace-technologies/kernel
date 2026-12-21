---
title: "How the kernel works, in plain language"
---

# How the kernel works, in plain language

This page is for architects, designers, makers, writers and anyone curious
about what this kernel is, what it is for and how it goes about its work.
It uses no code. If you want to build on it, the
[developer guides](index.md) start where this page stops.

## The short version

The Commonplace kernel is a modeling kernel for architecture based on
paper surfaces. It describes buildings and objects made the way most
buildings are actually made: from material that arrives flat. Plywood,
steel plate, sheet metal, glass, card and the boards of concrete formwork
can be bent in one direction at a time but cannot stretch, and the
kernel's surfaces follow the same rule. Every such surface can be laid
back out flat, exactly, as a pattern to cut.

Four ideas run through everything below:

- **Sheet first.** The kernel's surfaces are flat, ruled or developable,
  and it always knows which. Where a shape cannot come from one sheet, as
  with the saddle-shaped hypar, it says so and offers what can be built:
  strips, creases or straight members.
- **Exact, not approximate.** Curved faces are kept as true surfaces,
  not as triangles, and the decisions that shape the model are computed
  exactly. Lengths on a cutting pattern are the lengths on the part.
- **Many ways to build a form.** Few forms are one flat sheet. Builders
  bend sheet into developable panels, build twisted surfaces from
  straight members, fold sheet into flat facets, or cut it into strips
  that nearly fit. The kernel supports all four, folding and the
  mathematics of origami included, and lays every result back out flat
  to cut.
- **Honest about limits.** An edit either succeeds completely or is
  refused with a reason. Known problems are written down and tested. And
  the kernel is not yet fast; the section on speed says how slow and why.

It is free and open source, written in TypeScript, and runs in a web
browser or in Node, with no native code and no server of its own.

## What a modeling kernel is

Every 3D design program has two halves. The half you see is the
interface: the tools, the cursor, the snapping, the panels, the rendered
view. The half you don't see keeps the model itself: which faces exist,
which edges bound them, which faces touch, what is inside a solid and
what is outside, and what happens to all of that when you cut a hole or
pull a face out by a meter.

That second half is the kernel. It answers questions like "if I subtract
this box from that wall, what is left?" and "is this shape a closed
solid?", and it refuses to do anything that would leave the model broken.
A kernel has no screen of its own. Someone builds a design tool, a
viewer, a fabrication script or a configurator on top of it.

A small number of kernels sit under most of the world's design software,
and nearly all of them were built for mechanical engineering: machined
parts, castings, fillets between curved faces. This one was built for a
different job, and the rest of this page is about what that job asks of
a kernel.

## Building from sheet

A curved plywood wall, a rolled steel canopy, a folded metal stair, a
glass facade, a concrete shell poured against bent formwork: each one
starts as a sheet, and the sheet can bend in one direction at a time but
cannot stretch. Paper behaves the same way, which is where the name comes
from. Roll a sheet of paper into a tube or a cone and it works. Try to
wrap it over a ball and it wrinkles.

The surfaces a builder meets fall into three families:

- **Flat.** A plane. Floors, walls, panels.
- **Ruled.** A surface swept by a straight line. Hold a ruler against a
  curved wall made of boards and, in one direction, it lies flush along
  its whole length. Cylinders and cones are ruled, and so is the twisted
  saddle in the middle of the figure below.
- **Developable.** A ruled surface that also unrolls flat with no
  stretching anywhere: cylinders, cones, and the general family of
  shapes a sheet takes when you bend it freely. These are the paper
  surfaces proper.

![Three surfaces side by side: a flat sheet; a ruled surface twisted between two lines, drawn with its straight rulings; and a half-cylinder beside the flat rectangle it unrolls to, its rulings still straight.](figures/surface-kinds.svg)

The kernel's tools make surfaces from these families, and every face
knows which family it belongs to. That one fact drives much of what
follows: whether a face can be cut from one sheet, how it lays flat, and
what happens to it when it is cut, thickened or folded. When a form a
designer wants belongs to none of them, as most forms don't, the
families become the materials for building it, in one of
[four ways](#four-ways-to-build-a-form-from-sheet).

## Exact, not faceted

Many modelers that show a curved wall actually store a polygon: a
cylinder becomes a ring of 24 or 48 thin flat strips. That is fine for a
picture and poor for building. A cutting pattern taken from the facets is
only roughly the shape of the real panel, measurements drift, and two
curved parts never quite meet.

This kernel keeps each curved face as the true surface: a cylinder is a
cylinder, with its axis and radius. The triangles you see on screen are
drawn from that surface for display only. Measuring, picking a point,
cutting and unrolling all read the surface itself. So when the kernel
unrolls a conical lampshade, the result is a true sector of a ring, with
every length on the page equal to the length on the shade.

## Making and changing shapes

In everyday terms, a tool built on the kernel can:

- **Draw** lines, rectangles, circles and arcs. A closed outline becomes
  a face.
- **Push a face** in or out by a distance, or give a sheet thickness, so
  a rectangle becomes a box and a curved sheet becomes a curved panel.
- **Make curved sheets** directly: sweep a curve along a straight
  direction (a general cylinder), toward a point (a general cone), or
  along its own tangents.
- **Turn, loft and sweep**: spin a profile around an axis like a lathe,
  stretch a skin between outlines, or drag a profile along a path.
- **Combine and cut solids**: join two solids, subtract one from another
  (a window opening through a wall), or keep only where they overlap.
  The answer is always worked out on the true surfaces: a cut through a
  curved wall is never answered with a faceted approximation, and if the
  exact result cannot be found the kernel refuses instead. Two solids
  that only touch, at a point, along a line or along an edge, stay two
  solids.
- **Move, rotate and scale** corners, edges and faces, and **erase**
  them.
- **Measure** areas, volumes and centers of mass, computed on the true
  surfaces.

Each of these keeps a face in its family where it can: a sheet pushed to
a thickness is still paper on both sides, and a window cut through a
curved panel leaves faces that still unroll exactly. Where an edit
would carry a face out of its family, the kernel either changes the face
to the family it now belongs to and says so, or refuses.

## Four ways to build a form from sheet

Few designed forms are a single flat sheet or a single cylinder. A
dome, a wave, a twisted tower or a faceted shell has to be built
somehow from material that arrives flat, and deciding how is one of the
central decisions in designing it. Builders have four main answers, and
a single design often uses several:

| Way | How it works | What is exact | What is given up |
|---|---|---|---|
| [**Bend**](#bend-developable-sheets) | Panels bent from flat sheet, each a developable surface. | Every panel unrolls exactly. | Only forms that curve one way at a time. |
| [**Rule**](#rule-hypars-and-straight-members) | Surfaces swept by straight lines, built from straight boards, sections or cables. | The surface, and every straight line on it. | The surface cannot be cut from one sheet. |
| [**Fold**](#fold-creases-and-origami) | The form broken into flat facets joined at creases. | Every facet is flat; every crease is a straight hinge. | The form is approximated by its facets. |
| [**Strip**](#strip-and-lay-flat) | A surface that cannot unroll cut into narrow strips that nearly do. | The strips' outlines and the stretch they need. | Each strip stretches a little; the kernel says how much. |

The kernel supports each of these, keeps track of which one a face
uses, and lays the result of any of them out flat as a pattern to cut.
The next four sections take them in turn.

## Bend: developable sheets

Bending is the most direct way: the panel is the sheet, curved. The
kernel makes developable faces in several ways. A curve swept along a
straight direction makes a general cylinder; swept toward a point, a
general cone; the lines tangent to a curve in space sweep out a third
kind of developable, a tangent surface, which is how a canopy blade or a
twisting ribbon can still be cut from flat stock. A profile of straight
lines turned about an axis makes cylinders, cones and flat rings, as on
a lathe.

Bent panels stay paper through the edits that follow. A sheet pushed to
a thickness keeps its far side the exact offset of the near one, with
ruled walls between, so both sides still unroll. A window cut through a
curved wall leaves faces on the wall's own surfaces, and the wall's
pattern comes out with the hole in place. A curved face that an edit
would twist into something that cannot develop is refused unless the
twist is asked for.

## Rule: hypars and straight members

Some forms cannot be bent from sheet but can still be built from
straight pieces. Take a flat rectangle and lift one corner. The four
edges stay straight, but the surface between them can no longer be
flat: it becomes a saddle. That saddle is a hyperbolic paraboloid, a hypar, and it is the
best-known ruled surface that is not a paper surface.

A hypar is ruled twice over. Through every point on it run two straight
lines that lie wholly in the surface, one from each family, so it can be
built from straight members in either direction: straight boards of
formwork, straight steel sections, a net of straight cables. That is why
architects have used it for most of a century, from Félix Candela's thin
concrete shells in Mexico to timber roofs and folded-plate canopies. What
it cannot be is bent from one flat sheet. Lay a sheet of card over a
hypar and it will not sit down without stretching or creasing.

The kernel treats the hypar as a face in its own right, and keeps both
of its truths, ruled and not developable, in view:

- **Making one.** Stretch a surface between two straight lines that do
  not share a plane, move one corner of a flat four-sided face out of
  its plane, or turn the top of a box against its bottom. Each gives a
  face that is the true hypar between its edges. When a corner move
  would bend a flat face, a tool can instead ask for a crease into two
  flat triangles, if a fold is what the design wants.
- **Choosing the grain.** A four-sided ruled face has a grain: the
  family of straight lines the boards or members run along. The kernel
  records it, and a tool can flip it face by face or carry one face's
  grain across its neighbors.
- **Cutting and combining.** Holes, openings and Booleans on hypars are
  computed on the true surface, and the cut edges follow it exactly.
- **Giving it thickness.** A hypar sheet thickened into a slab is the
  same surface shifted by the thickness, with straight side edges. The
  slab is exact, and its thickness is exact at the center but varies
  slightly toward the corners, because a saddle cannot be offset evenly
  and stay a hypar. The kernel says so with a warning rather than hiding
  it.
- **Laying it flat.** Asked for an exact pattern, the kernel refuses a
  hypar, with that reason. Asked for a pattern that may approximate, it
  lays the face out as narrow strips along its straight lines, marks the
  pattern as approximate, and reports how much it stretches, so the
  person cutting knows what they are getting.

### Three sides, four sides, or more

A hypar has four sides, but faces in a building rarely stop at four.
How the kernel treats a face depends on how many edges bound it and
what it is asked to do:

- **Flat faces** can have any number of edges, straight or curved, and
  any number of holes.
- **Three sides.** Three corners always lie in one plane, so a
  triangle never twists: moving a corner tilts it. A curved face can
  still have three sides where one end of it closes to a point, like a
  slice of a cone fanning out from its tip.
- **Four sides** are the natural case for a ruled face: two edges act
  as rails, and the straight lines run across between them. The rails
  may be straight (a hypar) or curved (a curved wall between a floor
  curve and a roof curve).
- **Five or more sides.** When a corner of a flat face with more than
  four straight edges is moved out of its plane, the kernel picks two
  of its edges, not side by side, as the end lines, and runs straight
  lines between the two chains of edges that join them. It picks the
  pair that twists the surface least. The result is one ruled face made
  of a chain of hypar strips meeting along straight lines. When no
  pair works, as on an L-shaped face whose lines would have to cross
  the notch, the face does not twist, and creasing it into flat pieces
  is the alternative.
- **Filling an opening** with a new surface (the patch) takes a frame
  of exactly four edges. It makes the most buildable surface the frame
  allows: flat if the edges lie in one plane, ruled if two opposite
  edges are straight, and a doubly curved patch only when nothing
  simpler fits. A frame of another number of edges is refused with a
  reason, and can be divided into four-sided frames first.

## Fold: creases and origami

Folding builds a form from flat facets. A folded-plate roof, a faceted
shell, a folded steel stair and a pleated screen are all one sheet, or
a few, broken along straight creases, so every piece stays flat while
the whole takes on depth and stiffness. Curved forms can be approached
the same way, by finer and finer facets, or folded directly along a
curved crease.

Folding paper is an old craft in China and Japan, and origami, its
Japanese form, is where much of the modern mathematics of folding comes from. Toshikazu
Kawasaki and Jun Maekawa each found a rule that every point where creases
meet must obey for the sheet to fold flat. Kōryō Miura's fold, the
Miura-ori, packs a sheet into a pattern of parallelograms that opens and
closes in one motion and has been used to deploy solar panels in space.
Tomohiro Tachi worked out how to simulate folding with rigid panels, and
Jun Mitani how to fold along curves. Erik Demaine and Joseph O'Rourke's
*Geometric Folding Algorithms* (2007) gathered the field's results in
one book, and Marshall Bern and Barry Hayes proved in 1996 that deciding
whether an arbitrary crease pattern folds flat is, in general,
intractable.

The kernel treats a folded sheet as one sheet of paper, with every crease
a hinge and, unless the sheet is allowed to give, every panel flat. Folding also connects to the other ways:
a flat face pushed out of plane can crease into flat pieces instead of
twisting into a hypar, and every solid can be unfolded into a net and
folded back up. What it does today:

- **Crease patterns.** Lines drawn on a flat sheet divide it into
  panels. Each crease can be marked mountain or valley, with the angle it
  should fold to. Marking is intent; nothing moves until the sheet is
  folded.
- **Checking flat folds.** The kernel checks Kawasaki's and Maekawa's
  rules at every vertex where creases meet, and says which vertex fails
  and by how much. For a sheet folded flat, it also works out which
  layer lies on which, following the constraints Jason Ku set out for his
  Flat-Folder software. Because the general question is intractable, the
  search has a budget: the answer is an order, a set of creases that
  conflict, or "undecided", never a wrong order. Real patterns almost
  always settle quickly.
- **Rigid folding.** The fold moves panels rigidly about their creases,
  as stiff card or metal would: all the way to the marked angles, part of
  the way, or with named creases set to angles and the rest following as
  the mechanism allows. Several folds in a row are kept as a sequence that
  can be stepped through and replayed. A pattern like the Miura-ori folds
  as one mechanism.
- **Collisions.** Folding stops where two panels would pass through each
  other, or through other parts of the model, and keeps the sheet where
  it stopped.
- **Bending panels.** A panel with four or more corners can be allowed to
  bend along a diagonal, as thin paper does, instead of staying rigid.
- **Give.** Real sheets stretch a little as they fold: sheet metal hardly
  at all, paper rather more. A fold can be allowed that give, as one
  fraction or as a material's limits along and across its grain. Panels
  then stretch, squeeze or twist just enough to keep folding where rigid
  panels would lock, never past the limits, and the kernel reports how
  much of them the fold used.
- **Editing while folded.** A vertex of a folded sheet can be dragged;
  the crease pattern changes so every panel stays flat and every vertex
  can still fold flat.
- **Holes and curved outlines.** A sheet may have holes and curved outer
  edges. Its creases are straight, apart from the single curved crease
  below.
- **Curved creases.** A sheet of two panels joined by one curved crease
  folds by reflection, the construction Jun Mitani described: a crease
  drawn as an arc folds into two cones, and an S-shaped crease drawn
  across a rectangle folds into two mirrored cylinders. The folded panels are exact ruled surfaces, so they bend
  without stretching and lay flat again, and the folded crease unfolds
  to the one that was drawn: exactly for an arc, and within a small
  stated deviation for an S-curve. For now each side must be a simple
  band across the crease.
- **Thickness.** A sheet can be given a material: a plate thickness and a
  bend radius. Collisions are then tested on the plates, and a net laid
  out for sheet metal gives up the right bend allowance at each fold, so
  the folded part comes out the right size.

What it does not do yet: sheets with more than one curved crease, and
design methods such as tree-based crease design, fold-and-cut, and folding a crease pattern to
cover a given 3D shape are not built. The thickness model handles folds
that do not stack many layers at one point; flat-folding thick material
with many layers at a vertex is a later step.

## Strip, and lay flat

Every part made from sheet begins as a pattern on a flat sheet, whichever
of the ways above shaped it, and working out that pattern is old craft. Philibert de l'Orme's *Le premier
tome de l'architecture* (1567) shows how to cut the stones of a trompe,
a conical vault in a corner, from templates traced off the unrolled
cone. Albrecht Dürer's *Underweysung der Messung* (1525) was the first
printed book to show solids unfolded into nets, flat patterns you cut
out and fold up. The kernel does the same work, exactly and on any shape:

- **Unrolling.** Any developable face lays flat with every length as it
  is on the surface. Each flat piece says whether it is exact. Holes and
  openings come along in place, so a window cut through a curved wall
  appears in its pattern.
- **Strips.** A face that would have to stretch, such as a hypar or a
  doubly curved patch, is refused when an exact pattern is asked for.
  Otherwise it is laid out as narrow strips, following its straight
  lines where it has them, so that the stretch each strip needs is small, and the pattern is marked
  as an approximation with its strain. This is the fourth way of
  building a form, and the kernel never passes it off as the first.
- **Nets.** Faces that share straight edges stay hinged together in one
  piece, as in Dürer's nets, and a net can be drawn into the model and
  folded back up into the solid it came from.
- **Paper models.** The kernel lays parts out on pages to print, cut and
  glue: numbered parts and seams, glue flaps, and mountain and valley
  folds in different line styles, as SVG, PDF or DXF, at a standard scale
  such as 1:25. A DXF page keeps its true arcs and curves, for a laser
  cutter or CNC router.
- **From a scan.** A scanned or sculpted shape, which arrives as a mesh of
  triangles, can be turned into the fewest flat, cylindrical and conical
  pieces that stay within a chosen distance of it, following the D-Charts
  method of Dan Julius, Vladislav Kraevoy and Alla Sheffer (2005). Where
  two such pieces meet they agree only within that distance, so the kernel
  joins them with glued seams, cut apart on the pattern and glued back
  together, rather than pretending they fold at a shared hinge.
- **Drawings.** A model can be drawn from any direction as a page of
  lines, with hidden lines removed exactly rather than from pixels, to go
  beside the patterns as assembly instructions.

## Getting the numbers right

Exact surfaces and exact patterns are only as good as the arithmetic
underneath them. A computer stores a number such as a coordinate as a
binary fraction with about sixteen significant digits (a "floating-point"
number), and almost every calculation rounds its result in the last
digit. Two routes to the same corner can land a few billionths apart,
and a face meant to be perfectly flat can end up a hair out of plane
after it is rotated. Every modeling kernel has to settle two questions
because of this: when are two nearly equal things the same thing, and
how does it make yes-or-no decisions (is this point above the plane or
below it?) when the numbers are slightly blurred?

### How the established kernels do it

The kernels behind most mechanical CAD answer the first question with
fixed tolerances, set in model units. Their published defaults:

- **Parasolid** treats two points as one when they are closer than
  10⁻⁸ of a unit (10 nanometers, read in meters), and two directions as
  parallel within 10⁻¹¹ radians (Parasolid documentation, "Session and
  Local Precision"). Models are expected to fit a box 1,000 units on a
  side centered on the origin, read in meters as ±500 m.
- **ACIS** treats two points as one when they are closer than an absolute
  resolution, `resabs`, 10⁻⁶ of a unit by default, and sets a second
  value, `resnor`, 10⁻¹⁰, as the ratio of the smallest meaningful
  quantity to the largest (ACIS documentation, "Tolerance Variables").
  Together they put the working range between 10⁻⁶ and 10⁴ units.

Both also carry "tolerant" edges and vertices with larger tolerances of
their own, to hold together geometry imported from systems that worked
to a coarser precision.

This works well for what those kernels were built for: machined parts
of a known range of sizes, in known units. The cost is that precision is
tied to a unit and a size. A model drawn in millimeters and the same
model in meters are a thousandfold apart in what counts as "the same
point", and a model much larger or much smaller than the intended range
runs out of room. Architecture runs from a 2 mm hinge pin to a site
plan a kilometer across, often in one model.

### How this kernel does it

This kernel takes two different steps, both drawn from published
computational geometry rather than from CAD practice.

**Tolerances are relative to size.** Where the kernel's own arithmetic
produces two points (two cuts meeting at a corner, say), they are the
same point when they are closer than one billionth of the size of
whatever is being edited, its bounding-box diagonal. Where a person
draws, the band is looser: points closer than one millionth of the
model's size join, a setting the tool built on the kernel can adjust.
Either way, the hinge pin and the site plan get the same relative
precision, and units do not matter: the kernel never needs to know
whether a model is in millimeters, feet or meters. Each tolerance is
tagged with what it measures. Lengths scale with the size, areas with
its square, volumes with its cube, and angles and ratios (which have no
size) stay fixed.

**Decisions are exact.** The questions that decide the shape of the
model, such as which side of a plane a point is on, whether four points
lie in one plane, or which way a loop turns, are answered exactly, not
compared against a tolerance. The kernel uses adaptive-precision
arithmetic, published by Jonathan Shewchuk in 1997 and long used in mesh
generation. It first computes the answer quickly in ordinary floating
point, together with a proven bound on the rounding error. When the bound
shows the sign of the answer cannot be wrong, which is nearly always, it
stops there. When the answer is too close to call, it recomputes it with
numbers held as exact sums of floating-point parts, which carry no
rounding at all, and takes that sign. A near-flat face, a point a
billionth off a plane, or a model rotated by an awkward angle gets the
same decision every time, instead of one that flips with the rounding.

Coordinates themselves stay ordinary floating-point numbers; only the
decisions are exact. The one place approximation remains is in deciding
which points are the same, and there the size-relative tolerances
apply. The arithmetic the exact decisions rely on (adding, subtracting
and multiplying, rounded to nearest) is fixed by the JavaScript standard,
so those decisions come out the same in every browser and on every
machine.

What this buys a designer: a model does not quietly tear because two
faces rounded apart, the same edit gives the same result whether the
model sits near the origin or a kilometer away, and when the geometry
really is too close to call, the kernel refuses with a reason instead of
guessing.

## The promises it keeps

All of the above adds up to a short list of promises a tool built on
the kernel can rely on:

- **Every edit either works completely or doesn't happen.** If an edit
  would leave a broken model, the kernel refuses, gives a reason in a
  plain sentence, and leaves the model exactly as it was. There is no
  half-done state to repair.
- **Every edit can be undone**, as one step.
- **Names stick.** Each face, edge and corner has a name that survives
  saving and reopening, so a tool can remember "this face" across
  sessions.
- **It says what became of things.** After a cut, a join, a push or a
  fold, the kernel reports what happened to every face the edit touched:
  kept, split into pieces, merged with a neighbor, made new or removed.
  A tool can carry a face's color, label or schedule entry along with it.
- **You can ask first.** A tool can ask whether an edit would work, and
  see what it would make, before making it, and nothing changes while it
  asks.
- **No wrong answers.** Where the kernel cannot give the right result, it
  refuses rather than give an approximate one. Every refusal it still
  gives is tracked in the open, marked as not built yet, as a case with
  no valid answer, as too close to call, or as bad input, so the ones
  that can be built get built.
- **Curves are curves.** Curved faces and edges are stored exactly;
  triangles are only for drawing.
- **Flat means flat.** A pattern marked exact is exact; anything
  approximate is marked so, with how much it stretches.
- **The known problems are written down.** Everything known not to work
  yet is listed in the repository, each with a test that shows the
  problem. When it is fixed, the test says so.

The kernel is checked against these promises in layers: every tool has
its own tests, and the worked examples in the main guides run as tests;
a checker with a published list of rules inspects every model an edit
leaves, and an edit that breaks a rule is refused; long runs of random
edits every night look for the cases nobody thought to test; and public
collections of CAD test files, from many sources, are read and combined
every night to check the results hold up on real-world geometry. Each
file's results are recorded in the repository, and a night that does
worse than the record fails.

## How a program talks to it

The kernel's programming interface is written to be read as plain
sentences. Every instruction has the same parts in the same order: in
this model, do this, to these things, in this way. "In this model,
subtract the tower, exactly." The things are named by their names (the
names that stick, above), and the way is a short list of settings, each
with a stated default, so a call that leaves one out still means one
thing.

Every instruction gets one of two answers. Either it was done, with the
names of what it made and what became of what it touched, or it was
refused, with a short code a program can act on and a sentence a person
can read. The sentences are kept apart from the program, in one place,
so they can be reworded or translated without changing anything else.

An instruction is plain data: names, numbers, points and settings. The
kernel is never handed a piece of program to run. That is a deliberate
limit. It means the kernel can always answer whether an instruction will
work, and the open-ended part of any design, the loops, the choices and
the rules of a particular project, stays in the tool built on top. The
kernel offers the choices; the tool, and the person using it, make them.

## Speed

Keeping those promises has a price, and today it is paid in speed. The
kernel is not fast. It is fast enough to explore with: drawing, pushing
faces, folding a sheet and laying it flat happen while you watch on
models of the size in the testbed's examples, each of which runs in
under two seconds. But heavier work is slow, and it is worth saying
plainly how slow.

On the public test files the kernel is checked against, run on an
ordinary four-core computer, a Boolean between two simple solids takes
about a tenth of a second, but combining two curved solids, such as two
crossing cylinders, can take a second or more where a mature kernel
answers in milliseconds. A mechanical part read from a file, edited a
few times and checked takes under a second when it is a small machined
block. A typical part from a public collection of real designs takes
about forty seconds. One such part in ten takes more than eight minutes,
and about one in thirty runs past the thirty minutes the test allows
it. A building model takes from a fraction of a second to ten minutes.

Some of the reasons are choices, and some are simply where the work is:

- **Correctness came first.** Every edit is checked against the full
  list of rules before it is kept, and an edit that would break one is
  undone. That check is paid on every edit, not just in testing.
- **Exact decisions cost more when they are close.** Most decisions
  finish in ordinary arithmetic, but the near-ties that the exact method
  exists for are recomputed with exact arithmetic, which is many times
  slower. Messy imported geometry is full of near-ties.
- **Curves are kept exact.** Combining two curved solids means finding
  where their true surfaces cross and cutting both along that curve,
  rather than intersecting two sets of triangles.
- **It runs as plain TypeScript on one thread.** The established
  kernels are native code, decades old, tuned by large teams and able to
  use every core of a machine. This kernel runs anywhere a web page
  runs, and pays for that portability in speed.
- **It has been tuned only lately.** The effort first went into making
  results right and refusals honest. A systematic pass on speed began in
  December, ranking the slowest steps and fixing them one by one, and it
  is far from done.

Speed is the most likely thing to improve. The usual remedies are known:
moving the hottest arithmetic to compiled code, running independent
work in parallel, caching what an edit did not change, and replacing
general solvers with direct formulas for the common surfaces. None of
them changes what the kernel promises, only how long it takes to keep
the promise.

## What it is not

- **Not a design app.** There is no screen, no cursor and no snapping in
  the kernel. Those belong to whatever tool is built on it. The testbed
  (below) lets you try it in a browser by editing short scripts.
- **Not a mechanical engineering kernel.** It does not round over the
  corners between curved faces, by design: buildings are cut from sheet,
  not machined from a block. Doubly curved surfaces that arrive from
  other tools are carried exactly, but they are not what this kernel is
  for.
- **Not a repair tool.** A model that isn't a clean solid or sheet is
  refused with a reason, not quietly patched.
- **Not finished.** The 0.1 versions are experimental. Version 0.2
  settles the names of the programming interface, and details may still
  change before 1.0.

### About other file formats

The kernel reads and writes the formats a project meets, each in an
add-on of its own, and none of them is the point:

- **STEP**, the common exchange format of engineering CAD. Reading lets
  you place manufactured parts an architect buys rather than models,
  such as plumbing fixtures or furniture from a maker's catalog, in a
  model for context. Writing sends parts to fabrication, such as cabinet
  parts to a CNC mill.
- **IFC**, the open format of building information models. Reading brings
  a building modeled in other tools in as context: its walls, slabs,
  columns and openings as exact solids, with everything else the file
  says about them kept alongside.
- **STL**, the triangle format of 3D printing and scanning. Reading
  recovers the flat, cylindrical, conical, spherical and toroidal faces
  the triangles came from; writing gives triangles to a printer.
- **FOLD**, the format origami software uses for crease patterns and
  folded states.
- **DXF**, the drawing format laser cutters, CNC routers and plotters
  read, for flat patterns and drawings out and flat drawings in.

A separate add-on evaluates the alignments of roads, rails and paths,
so a building can be designed against its site.

## Try it

The testbed runs the kernel in your browser. Each example is a short
script you can read and change, and the result is drawn beside it, with
any flat patterns laid out next to the model. It is at
https://commonplace-technologies.github.io/kernel/testbed/; open an
example by adding `?example=` and its name, such as
https://commonplace-technologies.github.io/kernel/testbed/?example=trompe.
From a copy of the repository, `npm run testbed:kernel` starts it at
`http://localhost:3310`.
Each of these follows a thread of this page:

| Example | What it shows |
|---|---|
| A trompe after de l'Orme (`trompe`) | A conical vault in a corner, cut into stones, with each stone's template unrolled. |
| Dürer's nets (`durer-nets`) | Eight classical solids, each unfolded into one flat net. |
| The Melencolia solid (`melencolia`) | The stone in Dürer's engraving *Melencolia I* (1514), and its net. |
| A folding screen (`screen`) | One sheet, six panels, folded mountain and valley in turn. |
| A turned floor lamp (`lamp`) | Base, stem and shade turned from profiles, every piece unrolled flat. |
| A chair in one ribbon (`chair`) | A side chair bent from one strip of board, and the strip laid flat. |
| A canopy blade (`canopy`) | A curved blade made from a curve's tangent lines. |
| A curved wall with an opening (`opening`) | A window cut through a curved wall, laid flat with the hole in place. |

You can also describe a model in words and let an AI agent such as Claude
build it with the kernel, look at it, and export it, with no code: see
[Build models with an AI agent](AI_AGENTS.md).

## Where it stands

The kernel is built around one question a builder asks of every surface:
can it be cut from a sheet, and if so, what is the pattern? The answer
shapes everything else. Surfaces belong to known families and stay
exact. A shape that cannot come from one sheet, like the hypar, is still
a first-class face, honestly labeled. A form is built by bending,
ruling, folding or stripping, often several at once, and each is
supported and laid back out flat as a pattern to cut, following masons,
draftsmen and paper folders from the sixteenth century to the
mathematics of origami.
Underneath, size-relative tolerances and exact decisions keep the
geometry sound at any scale, and every edit either succeeds completely
or is refused with a reason.

What it gives up for now is speed, and some reach: sheets with several
curved creases and some origami design methods are still to come, and
large imported mechanical parts are slow. Those limits are stated here, and every
known defect is listed in the repository with a test that shows it, so
each can be checked as it closes.

## Why I built this

I studied architecture at The Cooper Union, where George Chaikin
introduced me to computational geometry. His lesson, that cutting
corners always works, stayed with me: a few simple steps, done exactly
and repeated, can make a smooth curve. Since then I have kept meeting
the same gap. The tools designers draw with treat a surface as
something to show on a screen, while the people who build it have to
cut it from flat stock. This kernel is my attempt to close that gap, so
that the question a builder asks, can this be cut from a sheet and
what is the pattern, is part of the geometry from the first line
drawn. Commonplace is, for now, just me. The kernel is open source so
that others can build on it, check it and make it better.

## A few words, defined

- **Face, edge, corner.** A face is one surface of a shape, an edge is
  where two faces meet, a corner (a vertex) is where edges meet.
- **Solid and sheet.** A solid encloses a volume, like a box. A sheet is
  a surface with no inside, like a single bent panel.
- **Ruling.** One of the straight lines that sweep out a ruled surface.
  When the surface is laid flat, its rulings stay straight.
- **Developable.** Able to unroll flat without stretching.
- **Hypar.** A hyperbolic paraboloid: the saddle-shaped surface between
  four straight edges that do not lie in one plane, ruled by two
  families of straight lines. Not developable.
- **Unfold, net.** Laying faces flat on a page. A net is a set of flat
  faces still joined at their shared edges, ready to fold back up.
- **Strain.** How much a face would have to stretch to lie flat. Zero
  means it lies flat exactly.
- **Crease, mountain, valley.** A crease is a fold line in a sheet. A
  mountain fold rises toward you, a valley fold sinks away.
- **Flat-foldable.** Able to fold completely flat, every crease at 180°,
  without any panel passing through another.
- **Boolean.** Combining two solids: joining them, subtracting one from
  the other, or keeping where they overlap.
- **Refusal.** The kernel declining an edit, with a reason, and leaving
  the model untouched.
- **Floating point.** The way computers store numbers like coordinates:
  about sixteen significant digits, rounded in the last one.
- **Tolerance.** How close two things must be to count as the same
  thing. Here it is a fraction of the model's size, not a fixed length.
- **Tessellation.** The triangles made from a surface so a screen can
  draw it.

## Where next

- [The developer guides](index.md), starting with
  [Build your own modeler](BUILD_A_MODELER.md).
- [Paper surfaces](PAPER.md): unrolling, folding and nets, with the code
  that does them.
- [The examples](../../examples/kernel/README.md): runnable scripts and
  the testbed.
