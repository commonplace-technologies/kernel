/**
 * English sentences for reading files: the import ledger (what an import
 * kept, changed, lost, assumed or gained), why a FOLD, DXF or STL file
 * was not read, why a component of an STL file was not fitted, and why a
 * sheet was not written as a FOLD file. A ledger sentence follows a count
 * and a subject ("12 faces: …"), so it does not repeat them.
 * @internal
 */
import type { MessageCatalog } from '../say';

const UNIT_NOTE = 'unit: term.unit-mm, term.unit-cm, term.unit-m, term.unit-in or term.unit-ft.';
const BASIS_NOTE = 'basis: where the unit came from, as the reader states it (in English until readers say it in words of the catalog).';

/**
 * The file readers' English entries.
 * @internal
 */
export const IMPORT_EN = {
    // The import ledger: every reader that builds through the import pipeline.
    'ledger.read.planes-checked': { message: 'Read exactly: every corner was checked against the plane the file itself stores for its face.' },
    'ledger.read.closure-checked': { message: 'Checked for closure and flatness only; the file stores nothing to check the corner positions against.' },
    'ledger.read.units-meters': { message: 'Meters, as the file states ({$basis}).', note: BASIS_NOTE, params: { basis: 'text' } },
    'ledger.read.units-converted': {
        message: 'Read as {$unit :term} ({$basis}) and stored in meters.',
        note: `${UNIT_NOTE} ${BASIS_NOTE}`,
        params: { unit: 'term', basis: 'text' },
    },
    'ledger.read.sheet': {
        message: '.input {$bends :integer} .match $bends 0 {{{$name}: read as a flat sheet {$thickness :distance} thick, as well as a solid. The sheet\'s plate lies within {$deviation :distance} of the solid.}} one {{{$name}: read as a sheet {$thickness :distance} thick with 1 bend, as well as a solid. The sheet\'s plate lies within {$deviation :distance} of the solid.}} * {{{$name}: read as a sheet {$thickness :distance} thick with {$bends :integer} bends, as well as a solid. The sheet\'s plate lies within {$deviation :distance} of the solid.}}',
        note: 'name: the body\'s name, from the file. A sheet-metal part, read as the sheet it was folded from (ADR-135).',
        params: { name: 'text', thickness: 'number', bends: 'number', deviation: 'number' },
    },
    'ledger.read.nearly-sheet': {
        message: '{$name}: kept as a solid only. It is {$thickness :distance} thick throughout, but no sheet folds to exactly this shape.',
        note: 'name: the body\'s name, from the file.',
        params: { name: 'text', thickness: 'number' },
    },
    'ledger.read.faces-joined': {
        message: '{$from :integer} faces in the file became {$to :integer} faces: neighbors lying in one plane were joined.',
        params: { from: 'number', to: 'number' },
    },
    'ledger.read.faces-divided': {
        message: '{$from :integer} faces in the file became {$to :integer} faces: faces the file holds as one were divided.',
        params: { from: 'number', to: 'number' },
    },
    'ledger.read.rhino-faces-joined': {
        message: '.input {$parts :string} .match $parts nurbs-mesh {{{$from :integer} Rhino faces ({$flat :integer} flat, {$exact :integer} exact NURBS, {$curved :integer} curved, as {$facets :integer} facets in all with the meshes) and {$meshFaces :integer} mesh faces became {$to :integer} faces: facets lying in one plane were joined.}} nurbs {{{$from :integer} Rhino faces ({$flat :integer} flat, {$exact :integer} exact NURBS, {$curved :integer} curved, as {$facets :integer} facets in all with the meshes) became {$to :integer} faces: facets lying in one plane were joined.}} plain-mesh {{{$from :integer} Rhino faces ({$flat :integer} flat, {$curved :integer} curved, as {$facets :integer} facets in all with the meshes) and {$meshFaces :integer} mesh faces became {$to :integer} faces: facets lying in one plane were joined.}} * {{{$from :integer} Rhino faces ({$flat :integer} flat, {$curved :integer} curved, as {$facets :integer} facets in all with the meshes) became {$to :integer} faces: facets lying in one plane were joined.}}',
        note: 'parts: nurbs when some faces are exact NURBS, -mesh when the file has meshes too.',
        params: { parts: 'text', from: 'number', flat: 'number', exact: 'number', curved: 'number', facets: 'number', meshFaces: 'number', to: 'number' },
    },
    'ledger.read.corners-welded': {
        message: '.input {$range :string} .match $range one {{Lay within the weld band of another corner and were joined to it. The band is the larger of the source\'s tolerance and a billionth of the part\'s size: {$low}.}} * {{Lay within the weld band of another corner and were joined to it. The band is the larger of the source\'s tolerance and a billionth of the part\'s size: {$low} to {$high} ({$parts}).}}',
        note: 'range: one when every part has the same band. low, high: the smallest and largest band, in meters. parts: each part\'s name and its band, then "…" when there are more than three.',
        params: { range: 'text', low: 'text', high: 'text', parts: 'list' },
    },
    'ledger.read.corners-kept': {
        message: '.input {$range :string} .match $range one {{No corner was moved: no two distinct corners lay within the weld band. The band is the larger of the source\'s tolerance and a billionth of the part\'s size: {$low}.}} * {{No corner was moved: no two distinct corners lay within the weld band. The band is the larger of the source\'s tolerance and a billionth of the part\'s size: {$low} to {$high} ({$parts}).}}',
        note: 'range: one when every part has the same band. low, high: the smallest and largest band, in meters. parts: each part\'s name and its band, then "…" when there are more than three.',
        params: { range: 'text', low: 'text', high: 'text', parts: 'list' },
    },
    'ledger.read.faces-turned': { message: 'Turned over so each part faces one way.' },
    'ledger.read.parts-turned': { message: 'Were inside out and were turned right side out.' },
    'ledger.read.parts-not-built': {
        message: 'Not built ({$parts}): {$why :term}.',
        note: 'parts: the names of up to three parts, then "…" when there are more. why: a term.import-refused-* phrase.',
        params: { parts: 'list', why: 'term' },
    },
    'ledger.read.faces-left-out': {
        message: 'Left out of parts that were otherwise built: {$why :term}.',
        note: 'why: a term.import-refused-* phrase.',
        params: { why: 'term' },
    },
    'term.import-refused-open-shell': { message: 'they are open surfaces, and this importer builds closed solids only' },
    'term.import-refused-non-manifold-edge': { message: 'an edge is shared by more than two faces' },
    'term.import-refused-non-orientable': { message: 'their faces cannot all be made to face one way' },
    'term.import-refused-pinched-opening': { message: 'an opening in them passes through one corner twice' },
    'term.import-refused-triangulation-failed': { message: 'their faces could not be filled' },
    'term.import-refused-validator': { message: 'the result did not pass the model checker' },
    'term.import-refused-encloses-nothing': { message: 'their faces lie on each other in pairs and enclose nothing' },
    'term.import-refused-empty': { message: 'they have no faces' },
    'ledger.read.nurbs-exact': { message: "Built exactly, each from its surface's own control points, weights and knots, and checked." },
    'ledger.read.shells-exact': { message: 'Built from their own topology: their faces share their edges, flat faces stay flat, NURBS faces stay exact, and each closes where it closed in the file.' },
    'ledger.read.shells-faceted': { message: 'Were refused by the shell builder or the model checker, and came in whole as flat faces and facets instead.' },
    'ledger.read.shell-faces-faceted': { message: 'Were refused by the model checker, and came in as facets instead; the rest of their shells are exact.' },
    'ledger.read.shell-faces-lost': { message: 'Were faces of shells that came in as flat faces and facets, but could not be cut into facets, and were left out.' },
    'ledger.read.nurbs-lost': { message: 'Were refused by the NURBS face builder or the model checker, and were left out.' },
    'ledger.read.edges-cut': { message: 'Were shared by more than two faces; the faces were separated there, each with its own edge.' },
    'ledger.read.soft-edges': { message: 'Built as soft edges, so the faces either side read as one curved surface.' },
    'ledger.read.creases': { message: 'Kept their mountain or valley assignment and fold angle as crease marks.' },
    'ledger.read.corners-split': { message: 'Were points where separate pieces touched; each piece got its own corner.' },
    'ledger.read.parts-built': {
        message: '.input {$parts :number} .match $parts 1 {{Is now a closed solid the kernel has checked.}} * {{Are now closed solids the kernel has checked.}}',
        params: { parts: 'number' },
    },
    'ledger.read.parts-built#open': {
        message: '.input {$parts :number} .match $parts 1 {{Is now geometry the kernel has checked ({$solids :integer} closed solids, {$sheets :integer} with open surfaces).}} * {{Are now geometry the kernel has checked ({$solids :integer} closed solids, {$sheets :integer} with open surfaces).}}',
        note: 'parts: how many parts were built in all; solids + sheets = parts.',
        params: { parts: 'number', solids: 'number', sheets: 'number' },
    },
    'ledger.read.placed-at-origin': { message: 'No placements were read, so each part is placed once, at the origin.' },
    'ledger.read.empty-face-pairs': { message: 'Lay on each other in pairs, each pair enclosing nothing, and were left out.' },
    'ledger.read.bad-faces': { message: 'Were bent, crossed themselves or repeated a corner, and were left out.' },
    'ledger.read.shells-faceted#checks': { message: 'Read as one exact shell each, but the shell did not pass its checks, so they came in as flat faces and facets instead.' },
    'ledger.read.nothing-imported': {
        message: 'Nothing was imported: what was read did not pass its checks ({$checks :term}), so it was not trusted.',
        note: 'checks: term.import-check-* phrases.',
        params: { checks: 'term' },
    },

    // The import checks, named where an import fails them.
    'term.import-check-schema': { message: 'the shape of what was read' },
    'term.import-check-non-empty': { message: 'that there are faces' },
    'term.import-check-unresolved': { message: 'that everything was decoded' },
    'term.import-check-loops': { message: 'that each loop has three or more distinct points' },
    'term.import-check-planar': { message: 'flatness' },
    'term.import-check-declared-plane': { message: 'the planes the file stores' },
    'term.import-check-orientation': { message: 'which way each face winds' },
    'term.import-check-simple-loops': { message: 'that no loop crosses itself' },
    'term.import-check-holes-inside': { message: 'that each hole lies inside its face' },
    'term.import-check-surfaces': { message: "the NURBS faces against the source's own points" },
    'term.import-check-shells': { message: 'the shells' },
    'term.import-check-extent': { message: 'the size in the stated unit' },

    // FOLD files.
    'ledger.read.fold-key-frame-folded': {
        message: '.input {$from :string} .match $from frame {{The file\'s key frame is a folded state: the sheet comes in laid flat, from the crease pattern its frame {$frame :integer} gives, and the folded state is the first step of its fold sequence.}} * {{The file\'s key frame is a folded state: the sheet comes in laid flat, from its faces developed into the plane, and the folded state is the first step of its fold sequence.}}',
        note: 'from: frame (a frame of the file holds the crease pattern) or developed (it was found by laying the faces flat).',
        params: { from: 'text', frame: 'number' },
    },
    'ledger.read.fold-key-frame-kept': { message: "The file's key frame is a folded state whose faces do not develop into one flat sheet (they are cut apart, or lie in more than one piece), so it comes in as it is folded." },
    'ledger.read.fold-no-unit': {
        message: '.input {$unit :string} .match $unit unit {{The file gives no length unit ("unit"), so the sheet was scaled to {$side :integer} mm across its longer side.}} * {{The file gives no length unit, so the sheet was scaled to {$side :integer} mm across its longer side.}}',
        note: 'unit: what the file\'s frame_unit says; "unit" is FOLD\'s word for no unit.',
        params: { unit: 'text', side: 'number' },
    },
    'ledger.read.fold-edges-split': {
        message: 'Crossed one another or ended on one another; they were split where they meet, into {$edges :integer} edges.',
        params: { edges: 'number' },
    },
    'ledger.read.fold-edges-dangling': { message: 'Ended inside a face rather than at another edge, so they divide nothing and were left out.' },
    'ledger.read.fold-faces-traced': { message: 'The file lists edges only; its faces were traced from them.' },
    'ledger.read.fold-edges-spike': { message: 'End inside a face rather than at another edge (the loop runs out along them and back), so they divide nothing and were left out.' },
    'ledger.read.fold-cuts': { message: 'The file cuts the sheet along these edges, and the sheet comes in cut there.' },
    'ledger.read.fold-steps-unsigned': { message: 'Fold a crease shut that the file marks neither mountain nor valley, so which way it folds is not known.' },
    'ledger.read.fold-steps-stretched': { message: "Change the shape of the sheet's faces (a frame drawn between two states, or another sheet), so they are not folded states of it." },
    'ledger.read.fold-steps': { message: 'The file folds the sheet through these states; each is a step Fold can take the sheet to.' },
    'ledger.read.fold-steps-moved': {
        message: "Were moved by up to {$degrees :number maximumSignificantDigits=2}° to the nearest state the sheet can take: the file's folded faces are not quite rigid.",
        params: { degrees: 'number' },
    },
    'ledger.read.fold-steps-dropped': { message: 'Are not states the sheet can take: their faces would have to stretch or tear.' },
    'unreadable#not-json': { message: 'The file is not JSON, so it is not a FOLD file.' },
    'unreadable#not-an-object': { message: 'The file is not a FOLD object.' },
    'unreadable#no-vertices': { message: 'The file has no vertices_coords, so there is nothing to build.' },
    'unreadable#bad-vertices': { message: 'Some vertices_coords are not 2D or 3D points.' },
    'unreadable#bad-edges': { message: 'Some edges_vertices do not name two different vertices of the file.' },
    'unreadable#bad-faces': { message: 'Some faces_vertices do not list three or more vertices of the file.' },
    'unreadable#not-flat': { message: 'The file has no faces_vertices, and its points are not flat, so its faces cannot be traced from its edges.' },
    'unreadable#no-faces': { message: "No faces could be traced from the file's edges." },
    'rejected#checks': {
        message: 'What was read did not pass its checks ({$checks :term}).',
        note: 'checks: term.import-check-* phrases.',
        params: { checks: 'term' },
    },
    'rejected#not-built': {
        message: 'Nothing could be built: {$why :term}.',
        note: 'why: a term.import-refused-* phrase.',
        params: { why: 'term' },
    },
    'rejected#nothing-built': { message: 'Nothing could be built from the file.' },
    'writeFold/unwritable#curved-crease': {
        message: 'A FOLD file has straight edges only: the curved crease is written as {$pieces :integer} straight pieces, with a flat crease along each ruling between them.',
        params: { pieces: 'number' },
    },
    'writeFold/unwritable#curved-side': { message: 'A FOLD file has straight edges only; this sheet has a curved side.' },
    'writeFold/unwritable#not-flat': {
        message: ".input {$corners :number} .match $corners 1 {{A FOLD file's crease pattern is the sheet laid flat, and this sheet does not lie flat: the faces around one corner add to other than 360° (by up to {$degrees :number maximumSignificantDigits=3}°).}} * {{A FOLD file's crease pattern is the sheet laid flat, and this sheet does not lie flat: the faces around {$corners} corners add to other than 360° (by up to {$degrees :number maximumSignificantDigits=3}°).}}",
        params: { corners: 'number', degrees: 'number' },
    },
    'writeFold/unwritable#turned-over': {
        message: ".input {$faces :number} .match $faces 1 {{A FOLD file's crease pattern is the sheet laid flat, and this sheet closes on itself: laid flat, one face comes out turned over.}} * {{A FOLD file's crease pattern is the sheet laid flat, and this sheet closes on itself: laid flat, {$faces} faces come out turned over.}}",
        detail: 'Cut it open first.',
        params: { faces: 'number' },
    },

    // DXF files.
    'unreadable#not-binary-dxf': { message: 'The file is not a binary DXF file.' },
    'unreadable#binary-dxf-truncated': { message: 'The binary DXF file ends inside a value.' },
    'unreadable#no-entities': { message: 'The file has no ENTITIES section, so it is not a DXF drawing.' },
    'unreadable#too-many-placed': {
        message: "The drawing's blocks place more than {$count :integer} copies and entities, repeated or nested.",
        params: { count: 'number' },
    },

    // Mesh files that contradict themselves.
    'damaged#mesh': { message: 'The file contradicts itself.' },
    'damaged#mesh-folds': {
        message: '.input {$places :integer} .match $places one {{In 1 place, triangles fold back flat onto their neighbors.}} * {{In {$places :integer} places, triangles fold back flat onto their neighbors.}}',
        params: { places: 'number' },
    },
    'damaged#mesh-cracks': {
        message: '.input {$cracks :integer} .match $cracks one {{It has 1 crack, {$width :distance} wide.}} * {{It has {$cracks :integer} cracks, up to {$width :distance} wide.}}',
        params: { cracks: 'number', width: 'distance' },
    },
    'damaged#mesh-repair': { message: 'A repair would move corners at most {$move :distance}.', params: { move: 'distance' } },
    'damaged#mesh-too-far': {
        message: "A repair would move corners up to {$move :distance}, which changes the part's shape: fix it in the program that made the file, and export it again.",
        params: { move: 'distance' },
    },
    'ledger.read.mesh-repaired': {
        message: 'Repaired where the file contradicts itself ({$places :integer} places), moving corners at most {$move :distance}.',
        params: { places: 'number', move: 'distance' },
    },

    // STL files: why a component was not fitted with surfaces.
    'stl-fit.off': { message: 'Fitting was turned off.' },
    'stl-fit.not-read-back': { message: 'The STEP reader did not read the fitted shell back.' },
    'stl-fit.checker-refused': { message: 'The model checker refused the fitted body.' },
    'stl-fit.shell-checks': { message: 'The fitted shell did not pass its checks.' },
    'stl-fit.shell-refused': { message: 'The shell builder refused the fitted shell.' },
    'stl-fit.boundary-open': { message: "A region's boundary does not close." },
    'stl-fit.corner-off': {
        message: 'A corner where {$surfaces :term} meet does not lie on all of them: it is up to {$off :distance} off.',
        note: 'surfaces: term.surface-* phrases, as "a plane".',
        params: { surfaces: 'term', off: 'distance' },
    },
    'stl-fit.edge-off': {
        message: 'An edge between {$surfaces :term} does not lie on both: it is up to {$off :distance} off.',
        note: 'surfaces: term.surface-* phrases, as "a plane".',
        params: { surfaces: 'term', off: 'distance' },
    },
    'stl-fit.edge-off#between': { message: 'An edge does not lie on both its surfaces.' },
    'term.surface-plane': { message: 'a plane' },
    'term.surface-cylinder': { message: 'a cylinder' },
    'term.surface-cone': { message: 'a cone' },
    'term.surface-sphere': { message: 'a sphere' },
    'term.surface-torus': { message: 'a torus' },

    // STEP files.
    'ledger.read.step-colors': {
        message: '.input {$which :string} .match $which bodies {{The file colors {$bodies :integer} bodies; the kernel colors by tag, so they come in uncolored.}} faces {{The file colors {$faces :integer} faces; the kernel colors by tag, so they come in uncolored.}} * {{The file colors {$bodies :integer} bodies and {$faces :integer} faces; the kernel colors by tag, so they come in uncolored.}}',
        note: 'which: bodies, faces or both.',
        params: { which: 'text', bodies: 'number', faces: 'number' },
    },
    'ledger.read.step-stand-ins': {
        message: ".input {$count :number} .match $count 1 {{The file's triangles stand in for one B-rep the reader refused: faceted, not exact.}} * {{The file's triangles stand in for {$count} B-reps the reader refused: faceted, not exact.}}",
        params: { count: 'number' },
    },
    'ledger.read.step-faceted': {
        message: '.input {$count :number} .match $count 1 {{One body the reader could not read exactly came in as facets ({$why}): faceted, not exact.}} * {{{$count} bodies the reader could not read exactly came in as facets ({$why}): faceted, not exact.}}',
        note: "why: the reader's reasons, in English (internal text).",
        params: { count: 'number', why: 'text' },
    },
    'ledger.read.step-faces-faceted': {
        message: '.input {$count :number} .match $count 1 {{One face the reader could not read exactly came in as facets ({$why}); the rest of its body is exact.}} * {{{$count} faces the reader could not read exactly came in as facets ({$why}); the rest of their bodies are exact.}}',
        note: "why: the reader's reasons, in English (internal text).",
        params: { count: 'number', why: 'text' },
    },
    'ledger.read.step-triangulations': {
        message: '.input {$count :number} .match $count 1 {{One triangulation written beside the B-rep it was made from was left out: the B-rep was read.}} * {{{$count} triangulations written beside the B-reps they were made from were left out: the B-reps were read.}}',
        params: { count: 'number' },
    },

    // IFC files.
    'ledger.read.ifc-not-elements': {
        message: 'Left out as not building elements: {$classes}.',
        note: 'classes: each IFC class with its count, as "3 IfcSpace".',
        params: { classes: 'list' },
    },
    'ledger.read.ifc-missing-points': { message: 'Triangles of face sets and terrains whose index names a point past the end of the point list: left out, and the rest of the surface kept.' },
    'ledger.read.ifc-terrain-holes': { message: 'Left out of the surface, as the file marks them.' },
    'ledger.read.ifc-segment-starts': { message: "Curve segments that leave out their start (IFC requires one), where the segment before declares the same curvature on: each starts where its parent curve's curvature is the one the segment before ends with." },
    'ledger.read.ifc-curves-fitted': {
        message: "Spirals, graded runs and the edges of sectioned solids and area sweeps along them, fitted as cubic pieces within {$precision} {$unit :term} (the file's precision): the kernel holds no exact form for them.",
        note: UNIT_NOTE,
        params: { precision: 'number', unit: 'term' },
    },
    'ledger.read.ifc-failed-checks': { message: "Left out because their faces did not pass the import checks at the file's precision; each element says which check." },
    'ledger.read.ifc-cuts': { message: "Cut with the kernel's Boolean." },
    'ledger.read.ifc-cuts-refused': {
        message: 'Not cut, their elements kept whole there: {$why}.',
        note: 'why: each reason with its count, as "2 no-overlap" (reasons are codes).',
        params: { why: 'list' },
    },

    // Paper fit.
    'paper-fit.no-triangles': { message: 'The mesh has no triangles.' },
    'paper-fit.non-manifold': {
        message: '.input {$edges :number} .match $edges 1 {{The mesh has an edge shared by more than two triangles.}} * {{The mesh has {$edges} edges shared by more than two triangles.}}',
        params: { edges: 'number' },
    },
    'paper-fit.no-area': { message: 'The mesh has no area.' },
    'paper-fit.too-narrow': { message: 'Every piece is narrower than the gap.' },
    'paper-fit.no-load': {
        message: 'The sheet made from the pieces did not load: {$why}',
        note: "why: the loader's sentence.",
        params: { why: 'text' },
    },
    'paper-fit.no-validate': {
        message: 'The sheet made from the pieces did not pass the model checker: {$problem}',
        note: "problem: the model checker's first finding, in English (internal text).",
        params: { problem: 'text' },
    },
    // The .3dm reader (kernel-3dm).
    'ledger.read.3dm-units-assumed': { message: 'The file states no unit, so millimeters were assumed, the unit most Rhino files use.' },
    'ledger.read.3dm-units-scaled': {
        message: 'The file is in {$named}; it was read as {$unit :term}, scaled by {$factor :number}.',
        note: `named: the file's own unit, in English (until readers say it in words of the catalog). ${UNIT_NOTE}`,
        params: { named: 'text', unit: 'term', factor: 'number' },
    },
    'ledger.read.3dm-flat-exact': { message: "Held exactly, with their holes, from the faces' own edges." },
    'ledger.read.3dm-flat-curved-edges': { message: 'Arcs and curves bounding flat faces came in as runs of straight segments.' },
    'ledger.read.3dm-nurbs-free': { message: 'Held exactly, as NURBS faces: each an untrimmed surface that is a Rhino object of its own, standing free.' },
    'ledger.read.3dm-nurbs-joined': {
        message: ".input {$objects :integer} .match $objects one {{Held exactly, as NURBS faces joined to their neighbors: 1 Rhino object whose every face is flat or a NURBS surface, trimmed or not, came in as one shell, sharing its edges, closed where Rhino's was.}} * {{Held exactly, as NURBS faces joined to their neighbors: {$objects :integer} Rhino objects whose every face is flat or a NURBS surface, trimmed or not, came in as one shell each, sharing their edges, closed where Rhino's were.}}",
        params: { objects: 'number' },
    },
    'ledger.read.3dm-nurbs-trimmed': { message: "Trimmed, and held exactly as trimmed NURBS faces: each bounded by its trim curves, read from the file as rational cubic pieces in the surface's parameters, its edges Rhino's own curves; each trim keeps the distance it strays from its edge as its tolerance." },
    'ledger.read.3dm-closed-cut': { message: 'Close on themselves (a tube, a ring), and were each cut along the middle into two faces (four for a ring closed both ways), joined along the cut: a NURBS face in the kernel does not meet itself along a seam.' },
    'ledger.read.3dm-render-mesh': { message: 'Came in as facets, from the render mesh Rhino saved with the file.' },
    'ledger.read.3dm-sampled': { message: 'Came in as facets sampled from the surface over its trim; the file holds no render mesh for them.' },
    'ledger.read.3dm-facets#degree': { message: 'Came in as facets, not as their exact surface: their surfaces are of degree above 11, or have no NURBS form (the kernel holds NURBS surfaces up to degree 11, each at its own degree).' },
    'ledger.read.3dm-facets#trimmed': { message: 'Came in as facets, not as their exact surface: they are trimmed, on a surface closed in both directions (a torus), and the kernel cuts a trimmed face across one closed direction only.' },
    'ledger.read.3dm-facets#pole': { message: 'Came in as facets, not as their exact surface: a side of their surface across its first direction is a single point, and a NURBS face holds a pole only on the other two sides.' },
    'ledger.read.3dm-facets#periodic': { message: 'Came in as facets, not as their exact surface: their surfaces could not be clamped to the knots the kernel holds.' },
    'ledger.read.3dm-facets#inexact': { message: "Came in as facets, not as their exact surface: their NURBS form strays from the surface Rhino stored by more than the file's tolerance." },
    'ledger.read.3dm-facets#trim-curve': { message: 'Came in as facets, not as their exact surface: they are trimmed, and a trim curve could not be read exactly (a curve or loop of a kind not read, or a trim off the parameter lines of a surface whose NURBS form reparameterizes it unevenly).' },
    'ledger.read.3dm-facets#neighbor': { message: 'Came in as facets, not as their exact surface: another face of their Rhino object cannot be held exactly, and a Rhino object comes in whole, exact or as facets, never half-joined.' },
    'ledger.read.3dm-facets#unjoined': { message: "Came in as facets, not as their exact surface: their Rhino object did not read as one shell of its faces (a vertex off a surface's boundary, faces not facing one way, or a trim curve that strays from its edge by more than ten times the file's tolerance)." },
    'ledger.read.3dm-mesh-quads': { message: 'Came in as triangles, each quad split in two; flat neighbors are joined again on the way in.' },
    'ledger.read.3dm-collapsed': { message: "Were narrower than the file's tolerance and were collapsed into their neighbors." },
    'ledger.read.3dm-objects': { message: 'Each Rhino object became a component placed once; each block became a component, every placement of it, nested or not, placed directly in the model.' },
    'ledger.read.3dm-hidden': { message: 'Hidden in Rhino; imported shown.' },
} as const satisfies MessageCatalog;
