---
title: "The MCP server, in detail"
---

# The MCP server, in detail

`@commonplace-technologies/kernel-mcp` serves the kernel to an AI agent over
the [Model Context Protocol](https://modelcontextprotocol.io). This page is
its contract: the protocol it speaks, the scene it keeps, what every reply and
refusal carries, and how a host embeds it. Every tool, with every field, is
in [MCP_TOOLS.md](MCP_TOOLS.md), which is written from what the server lists
and checked against it. To set it up in an agent, read
[AI_AGENTS.md](AI_AGENTS.md).

## The protocol

The server speaks JSON-RPC 2.0. Run as a command, it reads one message per
line on standard input and writes one per line on standard output; its log
goes to standard error.

| | |
|---|---|
| Protocol versions | `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` (`PROTOCOL_VERSIONS`). The server answers `initialize` with the version the client asked for when it knows it, else the newest. |
| Server name | `commonplace-kernel`, with the package's version. |
| Capabilities | `tools` always; `resources` and `prompts` when it has any. `listChanged` is false for all three, except `tools.listChanged`, which is true when ids are listed as enums (below). Nothing is subscribable. |
| Methods | `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list` (always empty), `resources/read`, `prompts/list`, `prompts/get`. Notifications `notifications/initialized` and `notifications/cancelled` are accepted and need no answer. |
| Instructions | `initialize` returns instructions for the agent: the coordinate frame, the units, how models and ids work, a typical first move. They are `INSTRUCTIONS` in the package. |

**One call at a time.** The command answers messages in the order they
arrive, each after the one before has finished, because an edit must see the
edit before it. A `notifications/cancelled` is read as it arrives, ahead of
the calls waiting: a call it names that has not started is dropped and gets
no answer, as the protocol says. It does not stop a call that is running:
the kernel's verbs run to the end or refuse. A host that embeds the server
must keep this order too.

**Protocol errors and tool errors are different.** A message the server
cannot read is a JSON-RPC error:

| Code | When |
|---|---|
| `-32700` | The line is not JSON. |
| `-32600` | The message is not JSON-RPC 2.0. |
| `-32601` | No such method. |
| `-32602` | No such tool or prompt. |
| `-32002` | No such resource. |
| `-32603` | The server failed answering. |

A tool call the server can read always succeeds at the protocol level. When the
tool refuses, the result says so with `isError: true` (see Refusals below),
so the agent can read why and try again.

## The scene

A session holds one **scene**: named **models**, the scene's **units**, and an
undo history across all the models.

- **Models** are separate solids, sheets or sets of wires. A name is 1 to 64
  characters: letters, digits, spaces, `_`, `.` and `-`, starting with a
  letter or digit (`MODEL_NAME`). Most tools take `model`, which defaults to
  `"main"`. A drawing tool given a model that does not exist makes it; any
  other tool refuses with `unknown-model`. Models are listed in the order
  they were made.
- **Booleans read two models and change one.** `unite`, `subtract` and
  `intersect` make `model` the result and leave `other` as it was.
  `delete_model` removes a model, so an agent builds a cutter in its own
  model, subtracts it and then deletes it.
- **Units** are `mm`, `cm`, `m`, `in` or `ft` (`UNITS`), meters by default.
  They say what a number means; changing them moves nothing. Exports and the
  paper pattern read lengths in them.
- **Coordinates** are `[x, y, z]` in scene units, right-handed, with Z up.
  Angles are in degrees.
- **Ids** of faces, edges and vertices are the kernel's own: opaque strings,
  unique within a model, which stay valid until an edit splits or erases their
  entity. An edge is named once, by one id, though the kernel holds two
  half-edges for it.

### History

Every edit is one **step**: the models it touches, as they were before it,
and the units. `undo` puts them back and `redo` replays the step. The history
keeps the last 100 steps. A new edit clears what could be redone. Refused
edits and dry runs leave no step; a model a refused drawing made for itself is
removed again.

The step records each touched model in full (the kernel's saved form), not
the kernel's own undo. Undo restores a model's ids along with its geometry.

### The file

`save` writes the scene to its file as JSON: `format`
`"commonplace-kernel-model"`, `version` 2, `units`, and `models`, each a name
and the model as the kernel saves it (`saveModel`). Empty models are not
written. The command writes beside the file and renames over it, so a failed
save never leaves half a file. Nothing reaches the disk until `save`.

A scene file of version 1, whose models were called bodies, opens the same
way, and so does a single model saved by the kernel, which opens as the
model `main`. A file the server cannot read is an error when the command
starts.

## Tools

The tools fall into four groups. [MCP_TOOLS.md](MCP_TOOLS.md) lists each
with its fields, their types, defaults and meaning.

| Group | Tools | Annotations |
|---|---|---|
| Reads | `scene_summary`, `list_faces`, `list_edges`, `describe`, `pick`, `measure`, `view` | read-only, idempotent |
| Edits | the drawing and modeling tools, `unite`, `subtract`, `intersect`, `transform_model`, `transform_entities`, `mirror`, `mark_crease`, `fold`, `delete_model`, `set_units` | `erase`, `subtract`, `intersect` and `delete_model` are marked destructive |
| History and file | `undo`, `redo`, `save` | |
| Exports | `export_scene`, `export_paper_pattern` | read-only: they write a file and change no model |

With `--read-only`, the server offers the reads and the exports only.

**A tool that runs one kernel verb speaks the verb's language.** It is named
by the verb, or by a plain word for it (`erase`, `offset`, `fold`), and its
fields have the names of the verb's operands (`entityIds`, `hostFaceId`,
`firstRailEdgeId`, `profile`, `axis`). The scene's own fields are `model`,
`other` and `dryRun`. A few tools build an operand from friendlier fields:
`transform_entities` and `transform_model` take `translate`, `rotate`,
`scale` and `about` and build the kernel's matrix; `make_box` and
`make_cylinder` build the kernel's `draw.cuboid` base. A test holds every
other field to the verb's operand names.

**No field excludes another.** Where an operand takes one of several shapes,
it is one field whose `kind` says which (`curve: { kind: 'through', points }`,
`profile: { kind: 'face', faceId }`), as in the kernel.

## Replies

Every reply is a tool result with two parts that say the same thing:
`content`, a sentence for the agent followed by the facts as JSON text, and
`structuredContent`, the same facts as data. `view` answers with a PNG
image instead.

An edit that ran answers with:

| Field | What it is |
|---|---|
| `model` | The model it changed. |
| `created` | The ids it made: `faces`, `edges` (each edge once), `vertices`. |
| `removed` | How many `faces`, `edges` and `vertices` it removed. |
| `faces` | When it made 24 faces or fewer: each one's id, surface kind, whether it is flat, its outward normal (flat faces only), area, center, and how many edges and holes it has, so the agent can choose the next face without listing. |
| `became` | When the kernel says what became of faces and bodies the edit changed (split, merged, kept), as the kernel gives it. |
| `notices` | The kernel's notices, each `{ level, code, message }`: things the agent should know that did not stop the edit. |
| `value` | The verb's own value, where it has one, as the kernel gives it. |

A **dry run** (`dryRun: true`, on every edit) asks whether the edit would
run without making it. An edit that is one verb runs the verb on a copy of
the model. It answers `{ model, wouldRun: true, notices }` or the refusal
the edit would give, and the scene does not change. The scene's own edits
(`delete_model`, `set_units`, `undo`, `redo`) answer `{ wouldRun: true }`, with
`model` when they name one, or the refusal the edit would give.

## Refusals

A refusal is a result with `isError: true`. Its `structuredContent` is the
kernel's refusal, passed whole:

| Field | What it is |
|---|---|
| `code` | The reason, a stable code to branch on. |
| `message` | The reason, in one plain sentence. |
| `kind` | Where the reason lies: `operands`, `reference`, `geometry`, `loading` or `internal` (see [REFUSALS.md](REFUSALS.md)). |
| `violations` | For `postcondition-refused`: the validator rules the edit would have broken. |
| `cause` | For `threw`: the internal tag or text, for bug reports. |
| `notices` | The kernel's notices from the attempt, when it gave any. |

The text says the same, ending "The model is unchanged." Every edit runs with
the kernel's postcondition gate on, so a refusal always leaves the model as it
was.

Most codes are the kernel's own, and [REFUSALS.md](REFUSALS.md) lists them by
verb. The server adds these:

| Code | Kind | When |
|---|---|---|
| `invalid-operands` | `operands` | The fields do not fit the tool's schema (a field the tool does not know is refused, so a misspelled one is caught), or say something the tool cannot build (an axis with no length). The message names each field at fault. |
| `threw` | `internal` | The tool failed inside the server or the kernel. |
| `unknown-model` | `reference` | No model has that name. |
| `unknown-face`, `unknown-entity` | `reference` | A read named an id the model does not have. |
| `model-exists` | `reference` | `transform_model` was asked to copy to a name in use. |
| `same-operand` | `reference` | A Boolean named one model as both `model` and `other`. |
| `nothing-to-undo`, `nothing-to-redo` | `reference` | The history has no step to take back or replay. |
| `empty` | `geometry` | `export_scene` found no faces to export. |

## Ids as enums

With `--id-enums` on the command line, or `createServer(session, { idEnums:
true })`, every id field in the listed tools carries an `enum` of the ids that
exist now: face fields list faces, edge fields edges, vertex fields
vertices, and `entityIds` all three, across every model. The server then
declares `tools.listChanged` and sends `notifications/tools/list_changed`
after each call that may have changed the scene (any tool not marked
read-only), so the client lists the tools again.

A client that decodes its calls against the schema then cannot name an id
that does not exist. It is off by default, because the lists grow with the
scene and are sent again after every edit.

## Pictures

`view` renders the scene with the kernel's tessellation: faces shaded by
their angle to the camera, with edges and wires drawn over them, from a named view (`iso`, `iso-back`,
`top`, `bottom`, `front`, `back`, `left`, `right`) or a direction, framed on
the models shown, as a square PNG of 128 to 1600 pixels (640 by default).
Its pixels are its own renderer's, not a viewport's.

## Exports

`export_scene` writes STEP (true curved surfaces), STL or OBJ (triangles);
`export_paper_pattern` lays each face flat for cutting, as a PDF of pages or
one SVG. They write beside the scene file and answer with the file's path.

The command writes only inside the scene file's folder. It refuses a path
that leads outside it, through `..` or a link, a path that is itself a
link, and the scene file itself. A host that embeds the server decides
where exports go (`Session.writeExport`).

## Resources and prompts

| URI | What it is |
|---|---|
| `scene://summary` | The units, and each model's name and counts, as JSON. |
| `scene://file` | The whole scene as `save` would write it. |

The prompt `build` (offered only when the scene may change) takes a
`description` and asks the agent to build it in steps, looking at the scene
as it goes.

## In your own host

The package exports the server itself, for a host that carries messages its
own way, such as a web page that runs it in a worker:

| Export | What it is |
|---|---|
| `createServer(session, setup?)` | The server for a session. `setup.idEnums` lists ids as enums. |
| `McpServer` | `handle(message)` answers one JSON-RPC message (or `null` for a notification); `handleLine(line)` reads one line first; `takeNotifications()` returns the notifications to send after the response. |
| `Session` | What the server works on: `scene`, `path` (the name answers use), `editable`, and the host's `save`, `writeExport` and `encodePng`. |
| `Scene` | The scene: models, units, history, `toFile()` and `Scene.fromFile(data)`. |
| `encodePng`, `renderImage`, `VIEWS` | The picture, for a host that draws its own. |
| `INSTRUCTIONS`, `SERVER_NAME`, `SERVER_VERSION`, `PROTOCOL_VERSIONS` | What `initialize` answers with. |

Each has its doc comment in the package's types, and the API reference
lists them with the kernel's own. The host must call `loadKernel()` before the first
call, keep calls in order, and write what `takeNotifications()` returns
after each response.
