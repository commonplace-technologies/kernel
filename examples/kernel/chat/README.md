# Kernel chat

Build a model by talking to Claude. The page has a 3D view of the model and a
chat beside it. Claude works through the kernel's
[MCP tools](../../../src/kernel-mcp/README.md): it makes boxes and profiles,
pushes and pulls faces, bends sheets, cuts openings, looks at what it built and
exports it. The view redraws after every edit.

You can also give Claude something to work from: a hand sketch, a photo or
rendering, or a set of drawings. Attach images (PNG, JPEG, WebP) or a PDF with
"Attach", or drop or paste them into the chat. Claude reads sizes from written
dimensions and scale bars first, then from things of known size, and says which
sizes it assumed. Images are scaled to 1568 pixels on their long side before
they are sent; send a drawing set with small lettering as a PDF.

Hosted at <https://commonplace-technologies.github.io/kernel/chat/>.

## Your key stays with you

The page asks for your own Anthropic API key, and use of it is billed to your
account. The key is kept in your browser only: in its local storage, or for the
open tab alone if you untick "Remember it in this browser". The page sends it
only to `api.anthropic.com`, straight from your browser. There is no
Commonplace server in between, and the page loads no outside scripts.

The kernel itself runs in the page, in a web worker, so the model is built on
your computer. Saving the model or exporting it (STEP, STL, OBJ, or a paper
pattern as PDF or SVG) offers the file as a download in the chat. "Open" loads
a model saved from the page.

"API key" changes or forgets the key. "New" starts an empty model and a new
conversation. The footer shows about what the conversation has cost so far, at
the model's list prices.

## Run it from a clone

```sh
npm ci
npm run chat:kernel        # http://localhost:3312
npm run build:kernel-chat  # static files in dist-kernel-chat/
```
