/**
 * English sentences for work on sheets and the pieces cut from them:
 * folding the layers of a flat-folded sheet, crease guides, the fold
 * planner's own refusals, rounding a solid's edge, and the fabrication
 * reports (relief slits, roll-width membrane panels, woven nets, cut
 * reports and seams).
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * The sheet and fabrication entries.
 * @internal
 */
export const SHEETS_EN = {
    // Fold Layers: folding part of a sheet that is already folded flat.
    'foldLayers/has-holes': { message: 'Fold Layers folds a sheet with no holes in it.' },
    'foldLayers/curved-sides': { message: 'Fold Layers folds a sheet whose panels have straight sides.' },
    'foldLayers/unknown-face#ground': { message: 'The face to hold still is not a face of the sheet.' },
    'foldLayers/unknown-face#layer': { message: 'One of the layers picked is not a face of the sheet.' },
    'foldLayers/not-folded-flat': { message: 'The sheet is not folded flat.', detail: 'Every crease must be flat or folded shut.' },
    'foldLayers/not-folded-flat#no-order': { message: 'The layers of the sheet, as it is folded, cannot be put in an order.' },
    'foldLayers/layers-unknown': {
        message: 'A crease of the sheet is folded shut, and nothing records which way it was folded.',
        detail: 'Fold it with Fold, or mark it as a mountain or valley.',
    },
    'foldLayers/degenerate-line': { message: 'The two points of the fold line are the same point on the stack.' },
    'foldLayers/degenerate-line#moving-point': { message: 'The point that says which side moves lies on the fold line.' },
    'foldLayers/nothing-to-fold': { message: 'None of the layers picked has a part on the side of the line that moves.' },
    'foldLayers/layers-joined': { message: 'A layer that stays is joined, past the line, to a layer that moves, so folding them apart would tear the sheet.' },
    'foldLayers/line-crosses-twice': { message: 'The fold line crosses a layer more than once, which happens where a panel is not convex.' },
    'foldLayers/not-a-reverse': { message: 'A reverse fold turns a flap over between the layers at the line, and here the flap is a single layer.' },
    'foldLayers/not-flat-foldable': { message: 'Folded this way, the layers would have to pass through one another.' },
    'foldLayers/not-flat-foldable#crease': { message: 'A crease is folded shut, but the panels on either side of it do not lie on one another.' },
    'foldLayers/not-flat-foldable#undecided': { message: 'The order of the layers after this fold could not be worked out.' },

    // Crease guides: lines drawn to help place creases.
    'creaseGuides/no-guides': { message: 'There is nothing to guide here.' },
    'creaseGuides/no-guides#kawasaki': { message: 'Only a vertex inside the sheet with an odd number of creases needs one more.' },
    'creaseGuides/not-a-flat-face#grid': { message: 'A crease grid is laid on a flat face.' },
    'creaseGuides/not-a-flat-face#divisions': { message: 'Divisions are drawn across a flat face beside the edge.' },
    'creaseGuides/not-a-vertex#bisectors': { message: 'Bisectors are drawn at a vertex of a flat face.' },
    'creaseGuides/not-a-vertex#kawasaki': { message: "Kawasaki's completions are drawn at a vertex of a flat face." },
    'creaseGuides/not-an-edge': { message: 'Divisions are drawn along a straight edge.' },

    // Fold, planned before it changes the model.
    'fold/nothing-to-fold#already': { message: 'The sheet is already folded this way.' },
    'fold/nothing-to-fold#layers': { message: 'Layers choose which faces end on top in a whole state: give whole: true with the angles, or a step.' },
    'fold/not-in-operand#layers': { message: 'Every face named in layers is one of the folded faces.' },
    'fold/not-flexible#no-strain': { message: 'A fold that lets the panels flex needs an allowed strain above zero.' },
    'fold/not-flexible#no-grain': { message: 'Strain limits that differ along and across the grain need the direction of the grain.' },

    // Fillet, rounding an edge of a solid.
    'fillet-edge#not-straight': { message: 'Fillet rounds a straight edge between two faces.' },
    'fillet-edge#curved-face': { message: 'A face beside this edge is curved, and Fillet rounds an edge between two flat faces.' },
    'fillet-edge#no-length': { message: 'This edge has no length, so there is nothing to round.' },
    'fillet-edge#inside-corner': { message: 'Fillet cannot round an inside edge where it meets another round, or where more than two edges meet at its corner.' },
    'fillet-edge#flat': { message: 'The two faces at this edge are in one plane, so there is no edge to round.' },
    'fillet-edge#radius-too-large': { message: 'This radius would run past a face beside the edge.' },
    'fillet-edge#radius-past-end': { message: 'This radius is too large: the rounded face would run past the end of a face beside the edge.' },
    'fillet-edge#radius-too-small': { message: 'This radius is too small to round the edge.' },
    'fillet-edge#invalid-radius': { message: 'The radius of a fillet must be a positive length.' },
    'fillet-edge#one-face': { message: 'This edge has a face on one side only, and Fillet rounds an edge between two faces.' },
    'fillet-edge#curved-edge': { message: 'This edge is curved, and Fillet rounds a straight edge of a solid.' },
    'fillet-edge#face-stands-on': { message: 'Fillet cannot round an edge that another face stands on, or whose corner another face meets.' },
    'fillet-edge#end-along': { message: 'A face at an end of this edge runs along it, so there is no corner there to round.' },
    'fillet-edge#end-no-length': { message: 'An edge at one end of this edge has no length.' },
    'fillet-edge#end-not-square': { message: 'A face at an end of this edge is not square to it, and Fillet rounds an edge only where the faces at its ends are square to it.' },
    'fillet-edge#cuts-nothing': { message: 'This round would cut nothing away.' },
    'fillet-edge#solid-goes-on': {
        message: 'Rounding this edge would cut into the solid past its corner, where the solid goes on along the edge.',
        detail: 'Fillet rounds an edge only where the solid ends at its corner.',
    },
    'fillet-edge#not-exact': {
        message: 'Fillet could not cut this round exactly where it meets the rounds at its corner.',
        detail: 'Rounding the edges at this corner in another order may work.',
    },
    'fillet-edge#not-exact-touch': { message: 'Fillet could not cut this round where it meets the rounds at its corner, because the result would touch itself at a point.' },

    // Relief slits: a cut that lets a piece bend further than its material allows whole.
    'reliefSlit/not-ruled-or-patch': { message: 'This face has no straight lines or curves across it to cut a slit along.' },
    'reliefSlit/span-out-of-range': { message: 'The piece must cover part of the face, between 0 and 1 of the way across.' },
    'reliefSlit/cannot-lay-flat': { message: 'The piece cannot be laid flat, because a line across it has no length.' },
    'reliefSlit/within-limits': {
        message: 'The piece bends within the limits of {$material} as one piece, so it needs no slit.',
        note: 'material: the material id the host gave, as written.',
        params: { material: 'text' },
    },
    'reliefSlit/slit-off-piece': { message: 'The slit must lie inside the piece.' },
    'reliefSlit/slit-off-piece#too-near': { message: 'The slit is too near the side of the piece to cut.' },

    // Membrane panels cut from a roll.
    'membrane/not-on-roll': {
        message: 'The material {$material} is not cut from a roll.',
        note: 'material: the material id the host gave, as written.',
        params: { material: 'text' },
    },
    'membrane/roll-too-narrow#seams': {
        message: 'The seams of {$material} take up the whole width of the roll.',
        note: 'material: the material id the host gave, as written.',
        params: { material: 'text' },
    },
    'membrane/roll-too-narrow': {
        message: 'No panel of this face fits the width of the roll of {$material}.',
        note: 'material: the material id the host gave, as written.',
        params: { material: 'text' },
    },
    'membrane/cannot-lay-flat': {
        message: 'Panel {$panel :integer} of face {$face} cannot be laid flat.',
        note: 'panel: counted from 1 across the face.',
        params: { face: 'id', panel: 'number' },
    },
    'membrane/cannot-cover': {
        message: 'Face {$face} cannot be cut into panels the width of the roll: it is not a ruled surface or a patch, or it would need more than {$panels :integer} panels.',
        params: { face: 'id', panels: 'number' },
    },

    // Woven nets.
    'fabric-net/no-bias-limit': {
        message: 'The material {$material} has no bias limit, so it cannot be cut as a woven net.',
        note: 'material: the material id the host gave, as written. The bias limit is how far the weave can shear.',
        params: { material: 'text' },
    },
    'fabric-net/cannot-cover': {
        message: 'Face {$face} cannot be covered by a woven net of {$panels :integer} panels or fewer: it is not a ruled surface or a patch, or it curves past the bias limit of the material.',
        params: { face: 'id', panels: 'number' },
    },

    // Cut reports.
    'cut-report/not-ruled-or-patch': {
        message: 'Face {$face} is not a ruled surface or a patch, so it has no strips or gores to cut.',
        params: { face: 'id' },
    },
    'cut-report/cannot-lay-flat#strips': { message: 'The strips of face {$face} cannot be laid on its surface.', params: { face: 'id' } },
    'cut-report/cannot-lay-flat#gores': { message: 'The gores of face {$face} cannot be laid on its surface.', params: { face: 'id' } },
    'cut-report/cannot-lay-flat#seams': { message: 'The seams of face {$face} cannot be matched to its pieces.', params: { face: 'id' } },

    // Seams.
    'piece-seams/no-such-seam': {
        message: 'The material {$material} has no {$seam} seam.',
        note: 'material: the material id the host gave. seam: the seam type the host asked for, as written (for example flat-felled).',
        params: { material: 'text', seam: 'text' },
    },
    'piece-seams/no-such-seam#none': {
        message: 'The material {$material} has no seams.',
        note: 'material: the material id the host gave, as written.',
        params: { material: 'text' },
    },
} as const satisfies MessageCatalog;
