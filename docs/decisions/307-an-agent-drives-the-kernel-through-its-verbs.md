# ADR-307: An AI agent drives the kernel through its verbs, over MCP

**Status:** Accepted, December 2026. Built as the
`@commonplace-technologies/kernel-mcp` package.

## Context

An AI agent can build a model from a description in words, if it has
tools to call. The question is what those tools are. An agent given the
data structure (vertices, half-edges, faces) could write a model that
no verb would make, and nothing would stop it leaving an invalid one.
An agent given only a scripting language would have to learn the
kernel's API from scratch, with no way to see what it built.

The kernel already has a surface built for programs: verbs with typed
operands, typed refusals, and a validator that refuses any edit that
would leave the model invalid (ADR-300). The Model Context Protocol
(MCP) is the standard way an agent host gives an agent outside tools.

## Decision

**The agent gets the verbs, nothing below them.** The kernel ships an
MCP server whose tools are the kernel's verbs, a few conveniences built
from them (a box, a cylinder, moving a whole body), reads, a picture of
the model, and exports.

1. **Every edit is one verb with the validator gate on.** It commits a
   valid model, or it is refused with the kernel's code and sentence
   and the model is left as it was. A refusal is returned as a tool
   error the agent can read and act on. The agent cannot leave a broken
   model behind.
2. **Edits answer with ids.** Each edit returns the ids it made and
   removed, so the agent can name what it just made. Ids are opaque
   strings, valid until an edit splits or erases their entity. Reads
   (`list_faces` filtered by the direction a face faces, `list_edges`,
   `pick`, `describe`, `measure`) find the rest.
3. **The agent looks at what it built.** `view` returns a PNG from a
   named direction, drawn by a small software rasterizer (orthographic,
   depth-buffered, lit from the viewer, edges on top). It needs no GPU
   and no dependency beyond Node's zlib, so it runs wherever the server
   does.
4. **A model is named bodies in one file.** A body is one kernel mesh, a
   separate solid or sheet. The Booleans combine two bodies, so a cutter
   is built in a body of its own. Every edit is one step on one history,
   whichever bodies it changed: the step keeps those bodies as they were
   before it, saved in the kernel's file format (ADR-301), and undo loads
   them back. Ids survive, so an id read before an undo names the same
   entity after it. The history keeps the last 100 steps.
5. **Files stay in the model's folder.** A save writes the model file
   the server was started with, and nothing reaches it until the agent
   saves. Exports are written beside the model file, or at a path inside
   its folder. A path outside
   it is refused, after following links on disk.
6. **The server uses only the public packages.** It imports
   `@commonplace-technologies/kernel` and
   `@commonplace-technologies/kernel-step`, as any program would, so it
   is also a worked example of driving the kernel from code. The
   protocol (JSON-RPC 2.0 over stdio) is implemented in the package
   itself, with each tool's input checked against its schema before the
   tool runs.

## Consequences

- The agent's limits are the kernel's. It has the paper face kinds, the
  verbs and their refusals, and nothing more.
- A refusal teaches the agent the same way it tells a program: the code
  says what kind of problem it is and the sentence says why.
- A new verb reaches agents only when it is added as a tool, with a
  schema and a description written for an agent.

## In the code

- `packages/kernel-mcp/src/` (`tools.ts`, `scene.ts`, `render.ts`, `protocol.ts`, `server.ts`)
- [`docs/kernel/AI_AGENTS.md`](../kernel/AI_AGENTS.md)
