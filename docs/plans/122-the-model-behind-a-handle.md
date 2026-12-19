# Plan: the model behind a handle

**Status:** Proposed, 19 December 2026. To be built before 1.0.
**Decision records:** [ADR-306](../decisions/306-public-api-stability.md)
(tiers and the frozen surface), [ADR-122](../decisions/122-kernel-memory.md)
(kernel memory), [ADR-307](../decisions/307-an-agent-drives-the-kernel-through-its-verbs.md)
(an agent drives the kernel through its verbs),
[ADR-301](../decisions/301-the-mesh-file-format.md) (the file format).
**Follows:** the kernel's internal encapsulation work (slices H0 to H8,
finished 26 November 2026), which moved the operations out of
`HalfEdgeMesh` and put every write of a half-edge link behind kernel
primitives. One item of that work was left open: the package still
exports the mesh class and its entity objects. This plan finishes it.

Words marked † are proposals. Every new public word (noun, verb, field,
option) goes to the owner for review before it ships; the table under
[Words for review](#words-for-review) collects them.

## What we commit to

A host holds a model and names the things in it by id. Every read is a
question asked of the model; every change is a verb. No kernel object, and
no field of one, is reachable from a published entry. The kernel owns the
data.

What that buys: the storage, the half-edge structure, the caches and any
later change to them (column storage, a WebAssembly core, a different
index) can change in any release without breaking a host, because no host
can see them. Once people build on exposed internals, those internals are
frozen. This plan closes that door before 1.0 makes the surface a promise.

## Where main stands

Measured on main at `e27d53c`. The exported-name counts use the TypeScript
checker over each entry's exports, matching the declared types for the
mesh and its entity classes.

| Measure | Value |
|---|---|
| Names in the `@public` tier | 7. Six of them are the half-edge structure: `HalfEdgeMesh`, `Face`, `HalfEdge`, `Vertex`, `FaceLoopSelector`, `ContainmentResult` |
| Already marked for removal in 0.2.0 | The five entity types, and every member of `HalfEdgeMesh` except `constructor`, `id` and `clone` (`scripts/kernel/deprecations.json`) |
| Exported names whose types mention the mesh or an entity object | 56 in their own declarations: 37 on the main entry, 11 on `./fabrication`, 3 public, 5 in the STL, FOLD and MCP packages. Following types through, 111 reach one: every verb does, through `VerbOptions` (its tessellation options carry a visibility callback that takes entity objects), and the Booleans through their `other` operand |
| Functions that take a `Face` object rather than an id | 7 (`checkFaceBend`, `checkFaceTwist`, `checkMaterialBend`, `checkMaterialTwist`, `checkSheetBuild`, `checkMaterialBuild`, `faceSurfaceAreaOrNull`), plus 5 sub-region functions already deprecated |
| How a host reads | `kernelQuery(mesh)`, which answers in plain records by id, and `kernelTessellation(mesh)`, whose frames are keyed by id. Both are already shaped for a handle |
| How a host undoes | `ctx.commandManager.undo()`: a host's word (`commandManager`) on the context the verbs take |
| What the edit context carries | The mesh's history, plus a document and a path into it (`sceneGraph`, `activePath`, the active camera): the shape of one particular host |
| An edge's id | The id of one of its half-edges, the smallest among its uses (`RadialRingCore.edgeOf`). It changes when a face is added to the edge or removed from it |
| A body's id | None. Bodies are found on each query by union–find (disjoint-set union with path compression) over the vertices |
| What `Body` means | Three things: a connected piece of a model (`BodyRecord`), a mesh a reader returns with its placement (`Body`), and a named mesh in the MCP server |
| Run-time opacity | None. The deprecation marks the shipped declarations only; every member stays callable from JavaScript |

Who reaches past the query today: the MCP package (5 files type the
mesh), the kernel chat page (one read of `mesh.faces.size`), and the
Modeler, where about 135 application files outside its mirrored kernel
files import the mesh or other internal kernel files, and 39 of them walk
half-edge links (`twin`, `halfEdges`, `outerLoop`) themselves.

## The sentence, before and after

Today:

```ts
const mesh = new HalfEdgeMesh();
const ctx = meshVerbContext(mesh);
const box = await draw.cuboid(ctx, { base, height: 2.5 });
const q = kernelQuery(mesh);
ctx.commandManager.undo();
```

After (recommended form, words to be reviewed):

```ts
const model = new Model();                              // Model†
const box = await draw.cuboid(model, { base, height: 2.5 });
const q = query(model);                                 // query†
undo(model);                                            // undo†
```

"In this model, draw a cuboid on this base, 2.5 high." The model is the
subject of every sentence; ids are the proper nouns; the query answers
questions; the verbs change things.

## Design

### D1. One noun the host holds: an opaque `Model`†

`Model` is a handle. It has no public fields. It keeps only the three
members 0.2.0 already keeps on the mesh class: the constructor, `id` and
`clone`. The kernel finds the model's data from the handle through a
module-private table, so nothing about the data can be reached by walking
the handle's properties, and `JSON.stringify(model)` gives `{}`.

Every function on a published entry that takes `HalfEdgeMesh` today takes
`Model`. For one release both are accepted, and the mesh class is marked
deprecated.

### D2. The model carries its own undo history

A model cannot be edited consistently apart from its history, so they
travel together: the verbs take the model as their subject, and undo and
redo are verbs (`undo(model)`†, `redo(model)`†, each answering `false`
when there is nothing to do). A host that keeps one undo history across
several models (a document with nested definitions) passes its history
when it makes each model: `new Model({ history })`†.

The edit context (`meshVerbContext`, `MeshVerbContext`) then has nothing
left to carry, and is retired. The document and path it carries today are
the host's business: a host edits a nested definition by passing that
definition's model. The one thing the kernel read from the document, the
active camera a drawn entity records in its lineage, becomes an adverb on
the drawing verbs (`{ cameraId }`†).

The alternative is two nouns, a model and an edit context made from it
(`editContext(model)`, as the draft style guide has it). It keeps the
kernel's grammar as drafted, at the cost of a second noun whose only job
is to hold the history. This plan recommends one noun.

### D3. Proper nouns that last

Ids are already the kernel's own, never reused, and kept through save and
load. Two kinds of thing need work:

- **An edge keeps its id when a face is added to it.** An edge is named
  by its smallest half-edge id, and a face added later could take the
  name, because ids were a random tag and a counter. Ids are made to sort
  by when they were drawn (the tag starts with the hour its session
  began, and the counter is written after its digit count), so a later
  face's half-edges never sort first. Nothing new is stored or saved, and
  no saved id changes. An edge's id still changes when the half-edge it
  names is removed; `became` records that.
- **Bodies get ids.** `BodyRecord` gains `id`: the smallest id among the
  body's faces, which is its oldest face's. So a face added to a body
  leaves its id; when a body is cut in two, the piece holding that face
  keeps it; when bodies join, the older one's survives. `bodyOf(id)`
  answers to it. The verb reply's `became` gains `bodies`† beside
  `faces` and `halfEdges`.

Ids may also be given types of their own, `FaceId`†, `EdgeId`†,
`VertexId`†, `BodyId`†: strings at run time, distinct to the type checker,
so passing an edge id where a face id belongs fails to compile. They cost
nothing at run time; a host that reads ids back from its own storage
casts them once. This plan recommends them.

### D4. Every read is a question to the query

The 56 names that mention the mesh in their own declarations go one of four ways (the other 55 reach it only through `VerbOptions` and the Boolean operand, and are cleared by M2 and M4):

| Group | Names | Where they go |
|---|---|---|
| Take the model as subject | verbs, `saveMesh`, `kernelTessellation`, `paperModel`, `viewDrawing`, `unfold`, `validate`, `checkFlatFold`, the `./fabrication` planners | Take `Model` in place of the mesh; no other change |
| Read-only functions over the mesh | `computeMassProperties`, `computeSignedVolume`, `computeEulerPoincareCounts`, `isMeshClosed` | Questions on the query (most already exist there: `massProperties`, `counts`); the free functions retire |
| Take a `Face` object | the six fabrication checks | Take a face id, on the query (`q.checkBend(faceId, material)`, as the draft style guide has it). `faceSurfaceAreaOrNull` is already deprecated for `massProperties({ faceIds })` |
| Plumbing | `meshUnion`, `meshDifference`, `meshIntersection`, the sub-region functions, `MeshHostContext` | Removed from the published entries (the Booleans and sub-region functions already have verb replacements) |
| Entity objects inside options | `VisibilityContext` (its callback is handed a face, half-edge or vertex), the Boolean verbs' `other` operand (a mesh) | The callback is handed an id; `other` is a `Model` |

The rule after this: a published declaration never names a kernel
internal type. A check holds it (see M0).

### D5. Readers and writers trade in models

A reader returns models, each with where it stands; a writer takes them.
The record that pairs a model with its placement needs a name that is not
`Body`, because a body is a connected piece of a model. This plan
proposes `PlacedModel`† (`{ model, matrix }`). `Part` reads well too, but
the paper layout already uses part for a cut piece of sheet. The MCP
server's named meshes become named models, so `body` leaves its tool
words.

### D6. Opaque at run time, not only in the types

A test makes a model, runs a verb, and walks every property the handle and
its prototype expose; it fails on any reachable kernel object. The
internal entries (`./core`, `./step-support`) stay for the kernel's own
packages, are tagged internal, carry no stability promise, and say so in
their documentation.

### D7. No slower

A call through the handle costs one table lookup. Hosts read in bulk where
speed matters (tessellation frames, id lists), so a host that walked
entity fields for speed needs a batch read in the query, not a field. The
kernel benchmark runs before and after each slice; a slice that slows a
case by more than 2% does not merge.

## Words

The owner approved every word below on 19 December 2026, with the
recommendations above: one noun (the model carries its history) and
typed ids.

| Today | Proposed | Where |
|---|---|---|
| `HalfEdgeMesh` | `Model` | D1 |
| `meshVerbContext(mesh)`, `MeshVerbContext` | retired: the model is the subject | D2 |
| `ctx.commandManager.undo()`, `.redo()` | `undo(model)`, `redo(model)` | D2 |
| `MeshHistory` | `History`, passed as `new Model({ history })` | D2 |
| active camera read from the document | `{ cameraId }` on the drawing verbs | D2 |
| edge id = smallest half-edge id | an edge id that lasts (no new word) | D3 |
| `BodyRecord` without an id | `BodyRecord.id`; `became.bodies`, `BodyBecame` | D3 |
| plain `string` ids | `FaceId`, `EdgeId`, `VertexId`, `BodyId` | D3 |
| `kernelQuery(mesh)` | `query(model)` | D4 |
| `kernelTessellation(mesh)` | `tessellate(model)` | D4 |
| `saveMesh`, `loadMesh` | `saveModel`, `loadModel` (the file's own format name does not change) | D4 |
| `Body` (reader result) | `PlacedModel` | D5 |
| MCP `body` | `model` | D5 |

`query` and `tessellate` are the draft style guide's words (rules G5 and
V6), listed again because this plan is where they would ship.

## Slices

Each slice is one pull request, flat on main. Names arrive additively with
the earlier ones deprecated, and the earlier ones leave in the next minor
release, as the 0.1.5 to 0.2.0 deprecations did. No slice changes a
geometric result, so the corpus record must not move.

| # | Slice | Size (thread-days) | Gate |
|---|---|---|---|
| M0 | **Count what leaks.** A script lists every published name whose declaration reaches a kernel internal type; `check:api` fails if the count rises. Baseline 111 | 0.5 | Reproduces the table above |
| M1 | **Words.** A review page with the table above, in sentences; nothing named ships before the owner's answer | 0.5 | Owner's answers recorded |
| M2 | **The handle.** `Model` with its private table; every function that takes the mesh takes either; the mesh class deprecated | 2 to 3 | Full suite, package smoke test, benchmark |
| M3 | **History in the model.** `undo`, `redo`, the history option, the camera adverb; the edit context deprecated | 1.5 to 2 | Undo and dry-run suites; the build-a-modeler walk-through runs on the new words |
| M4 | **Reads by id.** The read-only functions move to the query; the `Face`-taking checks take ids; plumbing leaves the entries | 2 | Leak count down by those names |
| M5 | **Ids that last.** Ids that sort by age (no file change), body ids, `became.bodies`, id types | 3 to 4 | Save/load round trip and fuzz; `became` tests extended to bodies |
| M6 | **Packages.** STEP, IFC, STL, FOLD, DXF and civil readers and writers trade in `PlacedModel`; the MCP server and the chat page move to `Model` | 2 | Each package's smoke test; leak count 0 outside `./core` |
| M7 | **Guides and examples** rewritten on the new sentence | 1 to 1.5 | Owner's review (public prose) |
| M8 | **Removal release.** The deprecated names leave; the opacity test (D6) joins the suite | 1 | Leak count 0; opacity test green |

Total for the kernel: about 14 to 17 thread-days, sized bottom-up from the
counts above. Modeler's move onto the handle (about 135 application files)
is Modeler work, asked for through a kernel-request issue when M2 lands;
until then it keeps using the kernel files it carries as a mirror.

Order: M0 and M1 first. M2, then M3 and M4 in either order. M5 is
independent of M2 to M4 and can run beside them. M6 after M2. M7 after M3
to M6. M8 last, in the release after the one that ships M2 to M7.

## Not in this plan

- Changing how the kernel stores entities (column storage, ADR-122). This
  plan makes such a change safe for hosts; it does not make it.
- Who may write topology inside the kernel. That boundary is internal and
  already held by a ratchet at zero writes outside `src/core/half-edge/`.
- Renaming verbs, options or refusal codes beyond the words above.
- The Modeler's own migration, beyond asking for it.

## Risks

- **Two names for one release.** Hosts see both `HalfEdgeMesh` and
  `Model` while the deprecations stand. The removal release ends it, and
  the deprecation notes say what replaces each name.
- **Hosts that read fields for speed.** The Modeler walks half-edge
  links and reads positions directly in hot paths. Before M8 removes anything, each such read
  needs a batch question on the query that is as fast; the benchmark and
  the Modeler's own draw-scale measurement decide.
- **Ids that sort by age depend on the clock.** A session tag starts with
  the hour its session began. Two sessions started in the same hour sort
  by their random part, and a machine whose clock runs behind draws ids
  that sort early. Either way, an edge one of those sessions extends can
  take a new id, as every edge could before. The order is in the ids
  themselves, so it is the same in every session that reads them.
- **Body keep rules are a naming choice.** Which piece keeps a body's id
  after a split has no single right answer. The rule chosen (the piece
  holding the oldest face) needs nothing stored and gives every query the
  same answer.
