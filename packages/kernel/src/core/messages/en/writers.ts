/**
 * English sentences for the ledger a file writer returns: what went into
 * the file exactly, what changed on the way out, and what the format
 * could not hold. Each sentence follows a count and a subject ("12
 * faces: …"), so it does not repeat them.
 * @internal
 */

/**
 * The writer ledger entries.
 * @internal
 */
export const WRITERS_EN = {
    'ledger.write.exact-surfaces': {
        message: 'Written on their exact surfaces.',
    },
    'ledger.write.fitted-surfaces': {
        message: 'Written on surfaces fitted within {$tolerance :distance}; the largest gap is {$worst :distance}.',
        params: { tolerance: 'distance', worst: 'distance' },
    },
    'ledger.write.fitted-before': {
        message: 'Written on surfaces fitted to a triangle mesh before this write, within {$gap :distance} of it: a reading of the mesh, not the geometry the mesh was made from.',
        params: { gap: 'distance' },
    },
    'ledger.write.fitted-before#no-gap': {
        message: 'Written on surfaces fitted to a triangle mesh before this write: a reading of the mesh, not the geometry the mesh was made from.',
    },
    'ledger.write.mesh-facets': {
        message: 'Written as the flat facets of a triangle mesh: the surfaces the mesh stood for are not in the model.',
    },
    'ledger.write.mesh-edges': {
        message: 'Written on the curves where faces fitted to or taken from a triangle mesh meet: they follow those faces, not the geometry the mesh was made from.',
    },
    'ledger.write.exact-curves': {
        message: 'Written on their exact curves.',
    },
    'ledger.write.fitted-curves': {
        message: 'Written on curves fitted within {$tolerance :distance}.',
        params: { tolerance: 'distance' },
    },
    'ledger.write.sampled-curves': {
        message: 'Written as curves through points sampled along them.',
    },
    'ledger.write.faces-left-out': {
        message: 'Left out of the file: they could not be written as surfaces the format holds.',
    },
    'ledger.write.3dm-bent-faces': {
        message: 'Flat faces whose corners lie off one plane: written on a plane, their edges up to {$gap :distance} from it, as tolerant edges.',
        params: { gap: 'distance' },
    },
    'ledger.write.3dm-bent-split': {
        message: 'Flat faces whose corners lie off one plane: each written as the flat triangles its corners span.',
    },
    'ledger.write.3dm-brep-refused': {
        message: 'Left out of the file: openNURBS did not accept the Brep they make ({$why}).',
        note: 'why: openNURBS\'s own reason, in English, not translated.',
        params: { why: 'text' },
    },
    'ledger.write.3dm-meshes': {
        message: 'Facets of triangle meshes read in, written back as Rhino mesh objects.',
    },
    'ledger.write.3dm-wires': {
        message: 'Edges that bound no face: a .3dm Brep holds only edges of faces, so they are not in the file.',
    },
    'ledger.write.triangles': {
        message: '.input {$triangles :integer} .match $triangles one {{Written as one triangle.}} * {{Written as {$triangles} triangles; curved faces lie within the chord tolerance of their surfaces.}}',
        params: { triangles: 'number' },
    },
    'ledger.write.stl-holds-triangles': {
        message: 'STL holds triangles only, so the exact surfaces, the edges and the faces\' names are not in the file.',
    },
    'ledger.write.3mf-holds-triangles': {
        message: '3MF holds triangles, so the exact surfaces and edges are not in the file; each model is a part of its own, named in the file.',
    },
    'ledger.write.3mf-open-surfaces': {
        message: 'Not closed, so written as surfaces, which a printer\'s software may show but not fill.',
    },
    'ledger.write.3mf-colors': {
        message: 'Written as the file\'s base materials, one for each color.',
    },
    'ledger.write.obj-holds-triangles': {
        message: 'OBJ holds triangles, so the exact surfaces and edges are not in the file; each face is a group named by its id.',
    },
    'ledger.write.obj-materials': {
        message: 'Written as materials in the companion MTL file, one for each color.',
    },
    'ledger.write.faces-no-triangles': {
        message: 'Gave no triangles, so they are not in the file.',
    },
    'ledger.write.units': {
        message: 'Lengths are written in {$unit :term}.',
        note: 'unit: term.unit-mm, term.unit-cm, term.unit-m, term.unit-in or term.unit-ft.',
        params: { unit: 'term' },
    },
    'ledger.write.no-unit': {
        message: 'Lengths are written with no unit; the program that reads the file chooses one.',
    },
    'ledger.write.nearest-line-weight': {
        message: 'Written as the nearest of the standard line weights DXF allows.',
    },
    'ledger.write.dxf-characters': {
        message: 'Characters beyond the ones an AutoCAD 2000 file can hold (most emoji, some rare scripts) are written as a question mark.',
    },
    'unwritable#not-a-number': {
        message: 'The drawing has a value of {$value} where a number belongs; a DXF file holds only finite numbers.',
        note: 'value: NaN, Infinity or -Infinity, as JavaScript writes it, not translated.',
        params: { value: 'text' },
    },
    'unwritable#line-weight': {
        message: 'The layer {$layer} has a line weight of {$weight}; a line weight is millimeters, 0 or more.',
        params: { layer: 'text', weight: 'text' },
    },
    'unwritable#layer-name': {
        message: '"{$layer}" cannot name a DXF layer: a layer name is 1 to 255 characters, none of them < > / \\\\ " : ; ? * | = or `.',
        params: { layer: 'text' },
    },
    'ledger.write.gltf-holds-triangles': {
        message: 'glTF holds triangles, so the exact surfaces and edges are not in the file; each model is a node, and faces are drawn sharp at their edges and smooth across them.',
    },
    'ledger.write.gltf-materials': {
        message: 'Written as materials, one for each color.',
    },
    'ledger.write.gltf-y-up': {
        message: 'Turned from Z up to Y up, as glTF requires: the file\'s y is the model\'s z, and its z the model\'s -y.',
    },
    'term.unit-mm': { message: 'millimeters' },
    'term.unit-cm': { message: 'centimeters' },
    'term.unit-m': { message: 'meters' },
    'term.unit-in': { message: 'inches' },
    'term.unit-ft': { message: 'feet' },
} as const;
