---
title: "Erase"
---

# Erase

`erase` deletes vertices, edges and faces of a model by id, as one undo
step. It is a modeler's Delete, with the ids as operands:
the two run the same code, and erase the same ids to the same result.

```ts
import { erase, undo } from '@commonplace-technologies/kernel';

const done = await erase(model, { entityIds: [faceId, edgeId, cornerId] });
done.ok;      // true
done.value;   // { edgesErased, verticesErased, verticesHealed, facesMerged, facesDeleted }
done.removed; // the ids the step removed: drop them from the selection
undo(model); // puts every one back, ids included
```

## What each id takes with it

| Id | What happens |
|---|---|
| A face | The face goes. Its edges and corners stay: on a closed solid, the solid opens. |
| An edge between two flat faces in one plane | The two faces become one (the inverse of drawing the line that split them). A corner left as a straight pass-through heals, so a split then an erase gives the face back. |
| Any other edge of a face's boundary | The faces it bounds go with it; their other edges stay as lines. |
| A line with no face on either side | The line goes; a corner left with no edge goes too. A face the line was drawn into is unchanged. An edge the line split where it ended on it (a line, a circle, an arc, a face's side) is whole again. An arc is erased the same way. |
| A corner where two straight edges meet in line, or two arcs of one circle | It heals: the two edges become one, and the faces stay. |
| Any other corner | Its edges go, as above, and so does the corner. |

An edge id is either half of the edge. Edges are erased first, then
corners, then faces, so a face an erased edge already took, or an id
named twice, is skipped.

## Ids

Every id the step does not list in `removed` survives. An erase makes no
new vertices or faces, but where faces merge, or a face is re-derived
from the lines drawn in it, the kept face's boundary can be rebuilt with
new half-edge ids: those are in `created.halfEdges`. A host that holds
edge ids reads both lists.

## Refusals

Besides the [general codes](REFUSALS.md#the-general-codes), `erase`
refuses with one of its own:

| Code | Meaning |
|---|---|
| `unknown-entity` | An id names no vertex, edge or face of the model. The message names the first. |

`entityIds: []` is `invalid-operands`. A result the validator would reject is
`postcondition-refused`, the model as it was. `canRun(model, 'erase', { entityIds })`
answers the same checks without erasing anything, and
`erase(model, { entityIds }, { dryRun: true })` reports what the step would remove.
