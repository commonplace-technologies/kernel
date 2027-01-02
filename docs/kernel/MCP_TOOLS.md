---
title: "MCP server: every tool"
---

# MCP server: every tool

<!-- Written by scripts/kernel/mcp-reference.ts from what the server lists. Do not edit by hand. -->

The kernel's MCP server offers 40 tools, 2 resources and 1 prompt. Started with `--read-only`, it offers the 11 tools marked "read-only too". How the server works, what every reply and refusal carries, and how a host embeds it: [MCP.md](MCP.md).

In the tables, a field is `required`, `optional`, or shows the value it takes when left out. Coordinates are `[x, y, z]` in scene units with Z up. A field that takes one of several shapes names the shape in `kind`, and each shape's own fields say which shape they belong to.

## Tools

| Tool | Title | Read-only too |
|---|---|---|
| [`scene_summary`](#scene_summary) | Scene summary | yes |
| [`list_faces`](#list_faces) | List faces | yes |
| [`list_edges`](#list_edges) | List edges | yes |
| [`describe`](#describe) | Describe an entity | yes |
| [`pick`](#pick) | Pick along a ray | yes |
| [`measure`](#measure) | Measure and check | yes |
| [`section`](#section) | Cut a section | yes |
| [`view_lines`](#view_lines) | Read a view's lines | yes |
| [`view`](#view) | Look at the scene | yes |
| [`make_box`](#make_box) | Make a box |  |
| [`make_cylinder`](#make_cylinder) | Make a cylinder |  |
| [`draw_line`](#draw_line) | Draw lines |  |
| [`draw_rectangle`](#draw_rectangle) | Draw a rectangle |  |
| [`draw_circle`](#draw_circle) | Draw a circle |  |
| [`draw_arc`](#draw_arc) | Draw an arc |  |
| [`draw_curve`](#draw_curve) | Draw a curve |  |
| [`offset`](#offset) | Offset (push, pull, walls) |  |
| [`revolve`](#revolve) | Revolve |  |
| [`loft`](#loft) | Loft |  |
| [`sweep`](#sweep) | Sweep along a path |  |
| [`skin`](#skin) | Skin between two edges |  |
| [`develop`](#develop) | Make a paper surface |  |
| [`fillet`](#fillet) | Round an edge |  |
| [`patch`](#patch) | Fill an opening |  |
| [`erase`](#erase) | Erase |  |
| [`unite`](#unite) | Unite |  |
| [`subtract`](#subtract) | Subtract |  |
| [`intersect`](#intersect) | Intersect |  |
| [`transform_model`](#transform_model) | Move, turn or copy a model |  |
| [`transform_entities`](#transform_entities) | Move, turn or scale parts of a model |  |
| [`mirror`](#mirror) | Mirror |  |
| [`mark_crease`](#mark_crease) | Mark creases |  |
| [`fold`](#fold) | Fold |  |
| [`delete_model`](#delete_model) | Delete a model |  |
| [`undo`](#undo) | Undo |  |
| [`redo`](#redo) | Redo |  |
| [`set_units`](#set_units) | Set units |  |
| [`save`](#save) | Save |  |
| [`export_scene`](#export_scene) | Export | yes |
| [`export_paper_pattern`](#export_paper_pattern) | Paper pattern | yes |

### scene_summary

**Scene summary.** The models in the scene, each with its face, edge and vertex counts, whether it is a closed solid, its volume, surface area and bounding box; the units; the undo history. Start here.

Reads only: the scene is the same after it.

It takes no fields.

### list_faces

**List faces.** The faces of a model with id, surface kind, flat or not, outward normal (flat faces), area and center. Filter with `facing` (an outward direction, e.g. [0, 0, 1] for faces looking up) and sort by distance from `near`. This is how to find a face id to push, draw on or erase.

Reads only: the scene is the same after it.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `facing` | [x, y, z] | optional | Only flat faces whose outward normal is within `withinDegrees` of this direction. |
| `withinDegrees` | number, ≥ 0 and ≤ 180 | `10` | How far, in degrees, a face may turn from `facing` and still be listed. Default 10. |
| `near` | [x, y, z] | optional | Sort by the distance of each face center from this point, nearest first. |
| `limit` | integer, ≥ 1 and ≤ 500 | `60` | The most faces to list. Default 60; `total` in the reply counts them all. |

### list_edges

**List edges.** The edges of a model, or of one face: id, curve kind, start and end points, length, and whether it is a wire (no face on either side, as a path or rail is). Use it to find edge ids for sweep paths, loft rails, skin, fillet and creases.

Reads only: the scene is the same after it.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `faceId` | id | optional | Only the edges around this face (its holes too). |
| `wiresOnly` | boolean | `false` | Only wires: edges with no face on either side. Default false. |
| `limit` | integer, ≥ 1 and ≤ 500 | `80` | The most edges to list. Default 80; `total` in the reply counts them all. |

### describe

**Describe an entity.** Everything the kernel reads about one face, edge or vertex: its record and, for a face or edge, its exact surface or curve (plane, cylinder, arc, …).

Reads only: the scene is the same after it.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `id` | string | required | A face, edge (either half-edge) or vertex id. |

### pick

**Pick along a ray.** The first face a ray meets, with the point it meets it at: e.g. from [x, y, 100] looking [0, 0, -1] finds the face on top at (x, y).

Reads only: the scene is the same after it.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `from` | [x, y, z] | required | Where the ray starts, as [x, y, z] in scene units (Z is up). |
| `direction` | [x, y, z] | required | The direction it looks, [x, y, z]. |

### measure

**Measure and check.** A model's volume, surface area, center of mass and bounds, and the kernel validator's verdict (problems, if any).

Reads only: the scene is the same after it.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |

### section

**Cut a section.** Where a plane cuts the models: a plan (normal [0, 0, 1], looking down) or a section, without changing anything. Returns the areas to fill, each an outline and its holes as points in the plane (u across, v up the page, as frame says), its exact area and the faces its outline runs along; and lines where the plane crosses an open sheet. A plane lying on a face gives the area just behind it.

Reads only: the scene is the same after it.

| Field | Type | Given | What it is |
|---|---|---|---|
| `origin` | [x, y, z] | required | A point on the plane. |
| `normal` | [x, y, z] | required | The plane's normal, toward the viewer: [0, 0, 1] for a plan. |
| `models` | list of string | optional | Only these models. Default all. |
| `within` | object | optional | Keep only this strip of the plane. |
| `within.u` | [number, number] | optional | The range of u to keep, lower first. |
| `within.v` | [number, number] | optional | The range of v to keep, lower first. |

### view_lines

**Read a view's lines.** The geometry of a drawing seen from a direction, without changing anything: every piece of every edge and silhouette, each marked hidden or not, and where each face shows, as points in the view (u right, v up, as frame says). With cut, only what lies beyond the plane is seen and the section there is summed up: a plan (view top, cut at eye height) or a section drawing.

Reads only: the scene is the same after it.

| Field | Type | Given | What it is |
|---|---|---|---|
| `view` | `iso`, `iso-back`, `top`, `bottom`, `front`, `back`, `left`, `right` | `front` | iso looks from the front right, above; top looks down; front looks along +Y. |
| `direction` | [x, y, z] | optional | Instead of `view`: the direction the eye looks along. |
| `cut` | object | optional | A plane to cut at, facing the eye: only what lies beyond it is seen. |
| `cut.origin` | [x, y, z] | optional | A point on the plane. |
| `cut.normal` | [x, y, z] | optional | The plane's normal: along the direction looked, either way. |
| `beyond` | number, > 0 | optional | How far past the cut to look. Needs cut. |
| `models` | list of string | optional | Only these models. Default all. |
| `within` | object | optional | Keep only this strip of the view. |
| `within.u` | [number, number] | optional | The range of u to keep, lower first. |
| `within.v` | [number, number] | optional | The range of v to keep, lower first. |

### view

**Look at the scene.** A picture of the scene (PNG): faces shaded, edges drawn, each model its own color. Look after each few edits to check the shape is what you meant.

Reads only: the scene is the same after it.

| Field | Type | Given | What it is |
|---|---|---|---|
| `view` | `iso`, `iso-back`, `top`, `bottom`, `front`, `back`, `left`, `right` | `iso` | iso looks from the front right, above; top looks down; front looks along +Y. |
| `direction` | [x, y, z] | optional | Instead of `view`: the direction the camera looks along. |
| `models` | list of string | optional | Only these models. Default all. |
| `size` | integer, ≥ 128 and ≤ 1600 | `640` | The width and height of the picture, in pixels. Default 640. |

### make_box

**Make a box.** A closed box with its sides along the axes, from one corner and its size. For a box turned in plan, make it and then turn it with transform_model.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string (a model name) | `main` | The model to work on. Default "main". Drawing into a model that does not exist makes it. |
| `corner` | [x, y, z] | required | The corner with the smallest x, y and z, as [x, y, z] in scene units (Z is up). |
| `size` | [number, > 0, number, > 0, number, > 0] | required | [width along x, depth along y, height along z]. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### make_cylinder

**Make a cylinder.** A closed cylinder (or a wedge of one) from the center of its base, radius, height and axis.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string (a model name) | `main` | The model to work on. Default "main". Drawing into a model that does not exist makes it. |
| `center` | [x, y, z] | required | The center of the base, as [x, y, z] in scene units (Z is up). |
| `radius` | number, > 0 | required | The radius, in scene units. |
| `height` | number, > 0 | required | The height along the axis, in scene units. |
| `axis` | [x, y, z] | `[0,0,1]` | The direction the cylinder rises along. Default up, [0, 0, 1]. |
| `sweepDegrees` | number, > 0 and ≤ 360 | `360` | Less than 360 makes a wedge. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### draw_line

**Draw lines.** A polyline through the points. Closed and flat, it makes a face (a profile to push, revolve or loft). Open, it makes wires (a path to sweep along, a rail). Points on an existing vertex weld to it; a line drawn across a face divides the face, so drawing on a face is how to mark a region to push or pull.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string (a model name) | `main` | The model to work on. Default "main". Drawing into a model that does not exist makes it. |
| `points` | list of [x, y, z] (at least 2) | required | The points in order, [x, y, z] in scene units. |
| `closed` | boolean | `false` | Join the last point back to the first (at least three points). |
| `surfaceHostFaceId` | id | optional | A curved face to draw on (a cylinder wall, a ruled face); the points must lie on it. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### draw_rectangle

**Draw a rectangle.** A rectangular face from its four corners in order (its sides must meet at right angles). Drawn on a face, it divides that face: then push the new face with offset.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string (a model name) | `main` | The model to work on. Default "main". Drawing into a model that does not exist makes it. |
| `corners` | [[x, y, z], [x, y, z], [x, y, z], [x, y, z]] | required | The corners in order around it. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### draw_circle

**Draw a circle.** A circular face. With `hostFaceId` it is drawn on that face (flat or a curved wall) and divides it, ready to push into a hole or a boss.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string (a model name) | `main` | The model to work on. Default "main". Drawing into a model that does not exist makes it. |
| `center` | [x, y, z] | required | The center, as [x, y, z] in scene units (Z is up). |
| `radius` | number, > 0 | required | The radius, in scene units. |
| `normal` | [x, y, z] | `[0,0,1]` | The circle's plane normal. Ignored on a face, which gives the plane. |
| `hostFaceId` | id | optional | A face to draw on: the center must lie on it. |
| `start` | [x, y, z] | optional | Where the circle's one vertex goes: a point on the circle, as [x, y, z] in scene units (Z is up). |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### draw_arc

**Draw an arc.** A circular arc through three points: a wire, for paths, rails and profiles.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string (a model name) | `main` | The model to work on. Default "main". Drawing into a model that does not exist makes it. |
| `start` | [x, y, z] | required | The start, as [x, y, z] in scene units (Z is up). |
| `through` | [x, y, z] | required | A point between the ends, as [x, y, z] in scene units (Z is up). |
| `end` | [x, y, z] | required | The end, as [x, y, z] in scene units (Z is up). |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### draw_curve

**Draw a curve.** A cubic Bézier curve, from four control points or four points it passes through: a wire, for rails and paths.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string (a model name) | `main` | The model to work on. Default "main". Drawing into a model that does not exist makes it. |
| `curve` | object, by `kind`: `controls` or `through` | required | The curve. |
| `curve.points` | [[x, y, z], [x, y, z], [x, y, z], [x, y, z]] | required | When `kind` is `controls`: four Bézier control points: start, handle, handle, end. |
| `curve.points` | [[x, y, z], [x, y, z], [x, y, z], [x, y, z]] | required | When `kind` is `through`: four points the curve passes through, in order, the first and last its ends. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### offset

**Offset (push, pull, walls).** One verb, seven modes. push: move ONE face along its normal; positive pulls out (extends the solid or extrudes a flat face into a solid), negative pushes in (a pocket, or a hole when it reaches the far side). move: faces along their normals, neighbors following. wall: give sheet faces a thickness. inset: draw a face's outline again inside it (a frame). chain: the offset of an open flat chain of edges. group/ladder: sweep loose edges or vertices by a vector into faces or edges.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `mode` | `push`, `move`, `wall`, `inset`, `chain`, `group`, `ladder` | `push` | Which offset: see the tool description. Default push. |
| `faceIds` | list of ids | optional | push and inset: exactly one face; move and wall: one or more. |
| `edgeIds` | list of ids | optional | chain: the chain; group: loose edges; ladder: one edge. |
| `vertexIds` | list of ids | optional | group: loose vertices; ladder: one vertex. |
| `distance` | number | optional | push, move, wall, inset, chain: how far, in scene units. |
| `vector` | [x, y, z] | optional | group and ladder: the offset vector. |
| `shear` | [x, y, z] | optional | push only: also slide the moved face by this vector in its plane, so the walls lean. |
| `toward` | [x, y, z] | optional | chain only: a point on the side to offset to. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### revolve

**Revolve.** Turn a profile about an axis: a closed profile face makes a solid of revolution (a ring, a vase, a column base); an open chain of wires makes a shell (a dome). The profile must lie on one side of the axis.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `profile` | object, by `kind`: `face` or `wire` | required | What to revolve: a face, or an open chain of wires. |
| `profile.faceId` | id | required | When `kind` is `face`: the face to revolve. |
| `profile.edgeIds` | list of ids (at least 1) | required | When `kind` is `wire`: the edges of an open chain of wires. |
| `axis` | object | required | The axis, through two points. |
| `axis.from` | [x, y, z] | required | A point on the axis, as [x, y, z] in scene units (Z is up). |
| `axis.to` | [x, y, z] | required | A second point on the axis, as [x, y, z] in scene units (Z is up). |
| `degrees` | number, > 0 and ≤ 360 | `360` | How far to turn, in degrees, right-handed about the axis from `from` to `to`. Default 360, a closed solid. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### loft

**Loft.** A solid from one profile face to one or more others, in order (a tapering tower, a transition). The target faces are consumed; the source stays as the bottom.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `sourceFaceId` | id | required | The first profile: a flat face, which stays as the bottom. |
| `targetFaceIds` | list of ids (at least 1) | required | The profiles to loft through, in order: flat faces, consumed by the loft. |
| `railEdgeIds` | list of ids | optional | Guide rails: loose edges from a source corner to the matching last-target corner. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### sweep

**Sweep along a path.** Sweep a profile face along a path of wires (draw the path with draw_line, draw_arc or draw_curve): a handrail, a molding, a pipe. The path is consumed.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `profileFaceId` | id | required | The profile: a flat face. |
| `pathEdgeIds` | list of ids (at least 1) | required | The path's edges, any order. |
| `orientation` | `follow`, `keep` | `follow` | follow turns the profile with the path; keep does not. |
| `position` | `center`, `keep` | `center` | center moves the profile onto the path; keep sweeps it where it is drawn. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### skin

**Skin between two edges.** The ruled face between two edges (rails): a paper surface, made of straight lines from one rail to the other. Two curves drawn with draw_curve make a curved sheet.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `firstRailEdgeId` | id | required | The first edge. |
| `secondRailEdgeId` | id | required | The second edge. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### develop

**Make a paper surface.** A developable sheet (bends from flat stock without stretching) from a cubic rail and a ruling family: cylindrical (the rail moved by `offset` is the other edge) or conic (the rail scaled about `apex`). Thicken it with offset mode wall or push; lay it flat with export_paper_pattern.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string (a model name) | `main` | The model to work on. Default "main". Drawing into a model that does not exist makes it. |
| `rail` | object, by `kind`: `controls` or `through` | required | The rail. |
| `rail.points` | [[x, y, z], [x, y, z], [x, y, z], [x, y, z]] | required | When `kind` is `controls`: four Bézier control points: start, handle, handle, end. |
| `rail.points` | [[x, y, z], [x, y, z], [x, y, z], [x, y, z]] | required | When `kind` is `through`: four points the curve passes through, in order, the first and last its ends. |
| `family` | object, by `kind`: `cylindrical` or `conic` | required | How the rulings run: cylindrical (all parallel) or conic (all through one apex). |
| `family.offset` | [x, y, z] | required | When `kind` is `cylindrical`: the ruling vector: the far edge is the rail moved by it. |
| `family.apex` | [x, y, z] | required | When `kind` is `conic`: the point every ruling passes through. |
| `family.scale` | number | required | When `kind` is `conic`: scale about the apex taking the rail to its partner; not 0 or 1. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### fillet

**Round an edge.** Round a straight edge between two flat faces of a solid (edgeId), or the corner between two straight lines (firstEdgeId and secondEdgeId), at a radius.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `edgeId` | id | optional | A straight edge between two flat faces of a solid, to round. |
| `firstEdgeId` | id | optional | Instead of edgeId: the first of two straight lines meeting at a corner, to round the corner between them. |
| `secondEdgeId` | id | optional | With firstEdgeId: the second line. |
| `radius` | number, > 0 | required | The radius of the round, in scene units. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### patch

**Fill an opening.** Fill a closed loop of edges with a face (e.g. after erasing a face, or across a loop of drawn curves).

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `edgeIds` | list of ids (at least 1) | required | The edges of one closed loop, any order. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### erase

**Erase.** Erase faces, edges or vertices. Erasing a face of a solid leaves an opening; erasing an edge between two coplanar faces merges them.

Changes the scene, and may remove what the agent made (undo brings it back).

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `entityIds` | list of ids (at least 1) | required | The faces, edges and vertices to erase. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### unite

**Unite.** Join `other` into `model`: `model` becomes the union. `other` stays as it was; delete it with delete_model when it is no longer wanted. Without `other`, join the bodies named in `bodyIds` with one another; with both, `other` joins only those bodies.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model that becomes the result. |
| `other` | string | optional | The other model, left as it was. |
| `bodyIds` | list of ids (at least 1) | optional | The bodies of `model` that change, from the model summary; every other body is left as it was. Left out, the whole model. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### subtract

**Subtract.** Cut `other` out of `model`: `model` becomes what is left. `other` stays as it was. To cut a hole, make the cutter in its own model (e.g. make_cylinder with model "cutter"), subtract it, then delete it with delete_model. A cutter can also be bodies of `model` itself (`cutterBodyIds`), used up unless `keepCutter` is true; `bodyIds` limits the cut to the bodies named.

Changes the scene, and may remove what the agent made (undo brings it back).

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model that becomes the result. |
| `other` | string | optional | The other model, left as it was. |
| `bodyIds` | list of ids (at least 1) | optional | The bodies of `model` that change, from the model summary; every other body is left as it was. Left out, the whole model. |
| `cutterBodyIds` | list of ids (at least 1) | optional | Bodies of `model` that cut the others, in place of `other`. They are used up unless `keepCutter` is true. |
| `keepCutter` | boolean | optional | Keep the cutter bodies after the cut. Default false. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### intersect

**Intersect.** Keep only what `model` and `other` share: `model` becomes the common part. `other` stays as it was. Without `other`, keep what the bodies named in `bodyIds` share with one another.

Changes the scene, and may remove what the agent made (undo brings it back).

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model that becomes the result. |
| `other` | string | optional | The other model, left as it was. |
| `bodyIds` | list of ids (at least 1) | optional | The bodies of `model` that change, from the model summary; every other body is left as it was. Left out, the whole model. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### transform_model

**Move, turn or copy a model.** Move a whole model rigidly: rotate about `about`, then translate. With `copyTo`, the moved copy is a new model and the original stays (for repeating elements: columns, fins, panels).

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `translate` | [x, y, z] | optional | How far to move, [x, y, z] in scene units, after any rotation. |
| `rotate` | object | optional | A rotation about `about` (default the origin). |
| `rotate.axis` | [x, y, z] | optional | The axis direction, [x, y, z]. [0, 0, 1] turns about the vertical. |
| `rotate.degrees` | number | optional | The angle in degrees, right-handed about the axis. |
| `about` | [x, y, z] | optional | The point the rotation turns about. Default the origin. |
| `copyTo` | string (a model name) | optional | Make the result a new model with this name. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### transform_entities

**Move, turn or scale parts of a model.** Move, rotate or scale faces, edges or vertices of a model; the faces around them stretch to follow (a flat face that would bend becomes a ruled, twisted face). E.g. move the top face of a box sideways to make it lean, or scale it about its center to taper it.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `entityIds` | list of ids (at least 1) | required | The faces, edges and vertices to move. |
| `translate` | [x, y, z] | optional | How far to move, [x, y, z] in scene units, after any rotation and scale. |
| `rotate` | object | optional | A rotation about `about` (default the origin). |
| `rotate.axis` | [x, y, z] | optional | The axis direction, [x, y, z]. [0, 0, 1] turns about the vertical. |
| `rotate.degrees` | number | optional | The angle in degrees, right-handed about the axis. |
| `scale` | [number, > 0, number, > 0, number, > 0] | optional | Scale factors along x, y and z, [s, s, s] to scale evenly. |
| `about` | [x, y, z] | optional | The point rotation and scale are about. Default the origin. |
| `bend` | `twist`, `flat`, `fold` | `twist` | What a flat face that would bend does: twist (ruled), flat (neighbors re-solve), fold (creased). |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### mirror

**Mirror.** Reflect bodies across a plane, as a mirror shows them: a left hand becomes a right hand. With `copy`, the bodies stay and their mirror images are added (draw one half of a symmetric part, then mirror a copy). The model summary lists the bodies.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `plane` | object | required | The plane to mirror in. |
| `plane.origin` | [x, y, z] | required | A point on the plane, [x, y, z] in scene units. |
| `plane.normal` | [x, y, z] | required | The plane's normal, [x, y, z]. Any length but zero. |
| `bodyIds` | list of ids (at least 1) | optional | The bodies to mirror. Left out, the whole model. |
| `copy` | boolean | optional | Keep the bodies and add their mirror images. Default false. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### mark_crease

**Mark creases.** Mark edges between faces as mountain or valley folds (with an optional fold angle), or clear them (none).

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `edgeIds` | list of ids (at least 1) | required | The edges to mark: each between two faces. |
| `kind` | `mountain`, `valley`, `none` | required | mountain or valley marks a fold; none clears the mark. |
| `degrees` | number | optional | The fold angle to mark, in degrees: how far the faces turn from flat. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### fold

**Fold.** Fold a sheet along its creases: the faces turn about the crease edges, the ground face stays put. Give angles per crease, or follow the marked crease angles.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `faceIds` | list of ids (at least 1) | required | The faces of the sheet to fold. |
| `groundFaceId` | id | optional | The face that stays put. |
| `angles` | list of objects | optional | The angle to fold each crease to, in degrees from flat. Creases left out stay as they are. |
| `angles[].edgeId` | id | required | A crease of the sheet. |
| `angles[].degrees` | number | required | Its fold angle, in degrees from flat. |
| `followMarks` | boolean | optional | Fold every marked crease to its marked angle. |
| `progress` | number, ≥ 0 and ≤ 1 | optional | How far through the fold, 0 to 1. Default 1. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### delete_model

**Delete a model.** Remove a whole model. Undo brings it back.

Changes the scene, and may remove what the agent made (undo brings it back).

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | required | The model to delete. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### undo

**Undo.** Take back the last edit.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### redo

**Redo.** Put back the last edit undo took back.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### set_units

**Set units.** Say what the scene's numbers mean (millimeters, meters, inches, …). It moves nothing; exports and the paper pattern read lengths in these units. Default meters.

Changes the scene; undo takes it back.

| Field | Type | Given | What it is |
|---|---|---|---|
| `units` | `mm`, `cm`, `m`, `in`, `ft` | required | The unit one scene unit stands for. Coordinates keep their numbers; exports and the paper pattern read lengths in this unit. |
| `dryRun` | boolean | optional | Ask whether the edit would run, without making it: the scene does not change. |

### save

**Save.** Write the scene to its file. Nothing reaches the file until you save.

Changes the scene; undo takes it back.

It takes no fields.

### export_scene

**Export.** Write the scene as STEP (exact surfaces, for CAD and fabrication), STL (for 3D printing) or OBJ (for viewers and rendering). The file goes beside the scene's file unless `path` names one inside its folder.

Reads only: the scene is the same after it.

| Field | Type | Given | What it is |
|---|---|---|---|
| `format` | `step`, `stl`, `obj` | required | step keeps true curved surfaces; stl and obj are triangles. |
| `models` | list of string | optional | Only these models. Default all. |
| `path` | string | optional | A file name or path relative to the scene's folder. |

### export_paper_pattern

**Paper pattern.** Lay a model flat for cutting from sheet: every face unfolded, seams numbered, glue flaps added, parts laid out on pages at a standard scale, as a PDF (or one SVG per page); the answer gives each piece's flat size in scene units. Faces that would have to stretch are listed as refused. For a sheet thickened to stock (offset wall or push), pass only the faces of one side in faceIds: that is the blank to cut, without the edge strips.

Reads only: the scene is the same after it.

| Field | Type | Given | What it is |
|---|---|---|---|
| `model` | string | `main` | The model to work on. Default "main". |
| `faceIds` | list of ids | optional | Only these faces. Default every face. |
| `format` | `pdf`, `svg` | `pdf` | pdf: pages to print; svg: one drawing. Default pdf. |
| `paper` | `A4`, `A3`, `A2`, `A1`, `A0`, `A5`, `Letter`, `Legal`, `Tabloid` | `A4` | The sheet size of a PDF page. Default A4. |
| `ratio` | number, > 0 | optional | Model to paper: 1 is full size, 0.02 is 1:50. Default: the largest standard scale that fits. |
| `path` | string | optional | A file name or path relative to the scene's folder. |

## Resources

| URI | Title | Type | What it is |
|---|---|---|---|
| `scene://summary` | Scene summary | `application/json` | The models and their counts. |
| `scene://file` | Scene file | `application/json` | The whole scene as it would be saved (JSON). |

## Prompts

### build

**Build.** Build a scene from a description, checking it by eye as it goes. Offered only when the scene may change.

| Argument | Given | What it is |
|---|---|---|
| `description` | required | What to build, with sizes. |
