/**
 * English sentences from the core geometry code: a circle or a piece of
 * one drilled, raised or carried on a curved wall, a frame inset, a
 * revolve, a fillet's corner, a tag edit, a saved model read back, and
 * the mesh readers' bad input.
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * The core geometry code's English entries.
 * @internal
 */
export const CORE_EN = {
    // A piece of a circle drilled through its wall.
    'through-cut-unsupported#piece-joined': { message: 'That piece of a circle is joined to other geometry, so it cannot be drilled.' },
    'through-cut-unsupported#piece-reaches-edge': { message: 'That circle reaches the edge of its wall, so a piece of it cannot be drilled.' },
    'through-cut-unsupported#piece-neighbors-hole': { message: 'The circles beside that piece could not be drawn again around the hole.' },
    'through-cut-unsupported#piece-neighbors-wall': { message: 'The circles beside that piece could not be drawn again on the drilled wall.' },
    'through-cut-unsupported#not-a-piece': { message: 'That face is not a piece of a circle drawn on a curved wall.' },
    'through-cut-unsupported#piece-raised': { message: 'A raised or recessed piece of a circle cannot be drilled.', detail: 'Push it back to its wall first.' },
    'through-cut-unsupported#piece-holds-circles': { message: 'A piece of a circle with circles drawn inside it cannot be drilled.' },
    'through-cut-unsupported#piece-measured': { message: 'This piece of a circle could not be measured on its wall.' },
    'through-cut-unsupported#piece-too-thin': { message: 'That piece of a circle is too thin to drill.' },
    'through-cut-unsupported#piece-not-drilled': { message: 'That piece of a circle could not be drilled through the wall.' },
    'through-cut-unsupported#piece-not-clean': { message: 'That piece of a circle could not be drilled cleanly.' },
    'through-cut-unsupported#no-exit': { message: 'That push does not come out the other side of the wall.' },
    'through-cut-unsupported#in-the-way': { message: 'Something is in the way of drilling that circle straight through.' },

    // A circle, or a piece of one, raised or recessed on its wall.
    'bump-unsupported#piece-through-wall': { message: 'That would push a raised piece of a circle through the wall it stands on.', detail: 'Push it back down first.' },
    'bump-unsupported#piece-through-base': { message: 'That would push the piece of a circle through its own base.', detail: 'Try a smaller distance.' },
    'bump-unsupported#not-raisable-piece': { message: 'That face is not a piece of a circle that can be raised here.' },
    'bump-unsupported#not-raised-piece-top': { message: 'That face is not the top of a raised piece of a circle.' },
    'bump-unsupported#disc-through-wall': { message: 'That would push a raised circle through the wall it stands on.', detail: 'Push it back down first, then push it through.' },
    'bump-unsupported#disc-through-base': { message: 'That would push the circle through its own base.', detail: 'Try a smaller distance.' },
    'bump-unsupported#not-raised-disc-top': { message: 'That face is not the top of a raised circle.' },

    // A circle placed on a curved face.
    'exits-host-face#crosses-edge': { message: 'The circle crosses the edge of the curved face.' },
    'exits-host-face#center-outside': { message: 'The center is outside this face.' },
    'exits-host-face#center-in-opening': { message: 'The center is inside an existing opening.' },
    'stretch-unsupported#mirror': { message: 'A circle drawn on a wall cannot be mirrored with a stretch of the wall.' },

    // Offset: a push that would cut under a face's contents, a line chain.
    'undercuts': { message: 'That push would cut under what stands on this face.', detail: 'Push the face around it instead.' },
    'chain.not-drawn': { message: 'The offset could not be drawn.' },
    'chain.wall-not-drawn': { message: 'The wall could not be drawn.' },

    // Frame inset.
    'frame-inset.curved-edge': { message: 'A frame inset needs straight edges, and this face has a curved edge.' },
    'frame-inset.no-plane': { message: 'A frame inset needs a flat face with area, and this face has none.' },
    'frame-inset.crosses': { message: 'That distance is too large: the frame inset would cross itself.' },
    'frame-inset.crosses#safe': {
        message: 'That distance is too large: the frame inset would cross itself.',
        detail: 'The most this face allows is about {$safe :distance}.',
        params: { safe: 'distance' },
    },

    // Revolve.
    'degenerate-axis': { message: 'The axis edge has no length.' },
    'curve-evaluator-loading': { message: 'The curve evaluator a Bézier profile edge needs is still loading.', detail: 'Try again in a moment.' },

    // A fillet at a corner of three edges.
    'end-face-not-square#corner': {
        message: 'The edge at this corner is not square to the face, so rounding it would not cut the face in this arc.',
        detail: 'Select that edge and give the radius instead.',
    },

    // A line drawn where no one face can take it.
    'edge-unplaceable': { message: 'The line lies where no one face can take it (along where faces of two overlapping solids cross, for example), so nothing was drawn.' },

    // Tags.
    'tag.empty-name': { message: 'A tag needs a name.' },
    'tag.name-taken': { message: 'There is already a tag named “{$name}” here.', params: { name: 'text' } },
    'tag.unknown-parent': { message: 'That parent tag does not exist.' },
    'tag.unknown-tag': { message: 'That tag does not exist.' },
    'tag.cycle': { message: 'A tag cannot go inside itself.' },

    // The host's writer, as it starts the kernel (loadKernel).
    'writer.not-a-name': {
        message: 'The writer {$writer} is not a writer\'s name: a lowercase letter other than z, then up to 23 lowercase letters and digits.',
        note: 'writer: what the host gave, written as JSON.',
        params: { writer: 'text' },
    },

    // A saved model read back (loadMesh).
    'not-a-mesh#format': {
        message: "The document's format is {$format}, not {$expected}.",
        note: 'format: what the file says, written as JSON; expected: the mesh document format\'s name.',
        params: { format: 'text', expected: 'text' },
    },
    'not-a-mesh#no-version': { message: 'The document has no formatVersion (a date, YYYY-MM-DD).' },
    'not-a-mesh#no-arrays': { message: 'A mesh needs vertices, halfEdges and faces arrays.' },
    'newer-format': {
        message: 'The document was saved in format {$version}; this kernel reads up to {$latest}.',
        note: 'version, latest: format dates, YYYY-MM-DD.',
        params: { version: 'text', latest: 'text' },
    },
    'unreadable#records': {
        message: 'The records do not make a mesh: {$why}',
        note: 'why: the reader\'s own sentence, in English, until results carry a cause (0.2.0).',
        params: { why: 'text' },
    },
    'unreadable#record-not-object': {
        message: '.input {$kind :string} .match $kind vertex {{A vertex record is not an object.}} face {{A face record is not an object.}} * {{A half-edge record is not an object.}}',
        note: 'kind: vertex, half-edge or face.',
        params: { kind: 'text' },
    },
    'unreadable#duplicate-id': {
        message: '.input {$kind :string} .match $kind vertex {{Two vertex records have the id {$id}.}} face {{Two face records have the id {$id}.}} * {{Two half-edge records have the id {$id}.}}',
        note: 'kind: vertex, half-edge or face; id: the id, written as JSON.',
        params: { kind: 'text', id: 'text' },
    },
    'unreadable#missing-record': {
        message: '.input {$kind :string} .match $kind vertex {{Vertex {$owner} names {$field} {$ref}, which the document does not hold.}} face {{Face {$owner} names {$field} {$ref}, which the document does not hold.}} * {{Half-edge {$owner} names {$field} {$ref}, which the document does not hold.}}',
        note: 'kind: the record naming it, vertex, half-edge or face; owner: its id; field: the record\'s field as the file writes it (vertex, face, twin, next, prev, rotationNext, radialNext, halfEdge, outerLoop, innerLoops); ref: the id named, written as JSON.',
        params: { kind: 'text', owner: 'text', field: 'text', ref: 'text' },
    },
    'unreadable#bad-id': { message: "An entity's id is {$id}, not a non-empty string.", note: 'id: written as JSON.', params: { id: 'text' } },
    'unreadable#no-vertex': { message: 'Half-edge {$edge} names a vertex the document does not hold.', params: { edge: 'id' } },
    'unreadable#shared-next': { message: 'Two half-edges are followed by half-edge {$edge}.', params: { edge: 'id' } },
    'unreadable#color': { message: "Face {$face}'s color is not a string.", params: { face: 'id' } },
    'unreadable#open-loop': { message: 'A loop of face {$face} does not close.', params: { face: 'id' } },
    'unreadable#not-finite': {
        message: 'Vertex {$vertex} is at ({$x}, {$y}, {$z}), not a finite point.',
        note: 'x, y, z: as JavaScript writes them (NaN, Infinity, null).',
        params: { vertex: 'id', x: 'text', y: 'text', z: 'text' },
    },
    'unreadable#too-far': {
        message: 'Vertex {$vertex} is at ({$x :number}, {$y :number}, {$z :number}), farther out than {$limit :number} on an axis.',
        params: { vertex: 'id', x: 'number', y: 'number', z: 'number', limit: 'number' },
    },
    'unreadable#geometry-not-finite': {
        message: ".input {$place :string} .match $place edge {{The curve of half-edge {$id} holds {$value} where it needs a finite number in range.}} face {{The surface of face {$id} holds {$value} where it needs a finite number in range.}} * {{A surface the faces share holds {$value} where it needs a finite number in range.}}",
        note: 'place: edge, face or shared; id: the record\'s id (empty for shared); value: a number as JavaScript writes it (NaN, Infinity, 1e+300), or another value as JSON, cut to 40 characters.',
        params: { place: 'text', id: 'id', value: 'text' },
    },
    'unreadable#geometry-missing': {
        message: ".input {$place :string} .match $place edge {{The curve of half-edge {$id} leaves out a number it needs.}} face {{The surface of face {$id} leaves out a number it needs.}} * {{A surface the faces share leaves out a number it needs.}}",
        note: 'place: edge, face or shared; id: the record\'s id (empty for shared).',
        params: { place: 'text', id: 'id' },
    },
    'unreadable#geometry-nested': {
        message: ".input {$place :string} .match $place edge {{The curve of half-edge {$id} nests more than {$levels :integer} levels deep.}} face {{The surface of face {$id} nests more than {$levels :integer} levels deep.}} * {{A surface the faces share nests more than {$levels :integer} levels deep.}}",
        note: 'place: edge, face or shared; id: the record\'s id (empty for shared); levels: the most a stored curve or surface nests.',
        params: { place: 'text', id: 'id', levels: 'number' },
    },
    'unreadable#many-turns': {
        message: ".input {$place :string} .match $place edge {{The curve of half-edge {$id} turns {$turns :number maximumSignificantDigits=3} times; a stored curve turns once at most.}} face {{A curve in the surface of face {$id} turns {$turns :number maximumSignificantDigits=3} times; a stored curve turns once at most.}} * {{A curve in a surface the faces share turns {$turns :number maximumSignificantDigits=3} times; a stored curve turns once at most.}}",
        note: 'place: edge, face or shared; id: the record\'s id (empty for shared); turns: the sweep in full turns.',
        params: { place: 'text', id: 'id', turns: 'number' },
    },

    // Mesh readers' bad input.
    'unreadable#stl-no-area': { message: 'The STL file holds no triangles with area.' },
    'unreadable#3dm-not-3dm': { message: 'The file is not a Rhino .3dm file: it does not start with "3D Geometry File Format".' },
    'unreadable#3dm-damaged': {
        message: 'The .3dm file is damaged: near byte {$at}, a part of it runs past the end of the part that holds it.',
        params: { at: 'number' },
    },
    'too-large#3dm-memory': {
        message: 'Reading this .3dm file would take more than {$megabytes} MB of memory.',
        params: { megabytes: 'number' },
    },
    'unreadable#3dm-unparsed': {
        message: 'rhino3dm could not read the file: {$why}',
        note: 'why: rhino3dm\'s own words, in English.',
        params: { why: 'text' },
    },
    'rejected#3dm-no-bodies': {
        message: 'The file holds no surfaces, polysurfaces, extrusions or meshes to read as bodies, only {$what}.',
        note: 'what: the kinds the file holds, such as "curves and SubD objects", in English.',
        params: { what: 'text' },
    },
    'rejected#3dm-empty': {
        message: 'The file holds no objects.',
    },
    'invalid-mesh#point-not-finite': { message: 'Point {$index :integer} is not finite.', params: { index: 'number' } },
    'invalid-mesh#seam-cost': {
        message: 'seamCost has {$given :integer} entries; the mesh has {$sides :integer} triangle sides.',
        note: 'seamCost: the option\'s name, as code writes it.',
        params: { given: 'number', sides: 'number' },
    },
    'invalid-mesh#triangle-index': { message: 'Triangle index {$index} is outside the points.', params: { index: 'text' } },
} as const satisfies MessageCatalog;
