/**
 * English sentences for Fold, Fold Layers, Fold Curved Crease, the
 * sheet's plate, reshaping a folded sheet and unfolding a face.
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * The folding verbs' English entries.
 * @internal
 */
export const FOLD_EN = {
    // Fold (planFold's FOLD_REFUSALS).
    'fold/empty': { message: 'Fold needs the faces of a sheet.' },
    'fold/unknown-face': { message: 'Some of these faces are not in the model.' },
    'fold/not-flat': { message: 'Every panel of a sheet must be flat.' },
    'fold/not-connected': { message: 'The faces do not make one sheet.', detail: 'They must join across edges.' },
    'fold/not-a-disk': { message: 'The faces do not make an open sheet: a closed solid does not fold.' },
    'fold/branching-edge': { message: 'An edge of the sheet meets more than two faces.' },
    'fold/curved-edge': { message: 'This crease is curved, and Fold folds along straight creases.', detail: 'Use Fold Curved Crease for a curved one.' },
    'fold/corrupt-ring': { message: 'The edges around a vertex of this sheet do not read as a ring.' },
    'fold/unknown-crease': { message: 'That edge is not a crease of this sheet.' },
    'fold/nothing-to-fold': { message: 'Fold needs crease angles or a progress to fold to.' },
    'fold/locked': { message: 'The sheet cannot fold that way: its creases lock.' },
    'fold/contact': { message: 'The sheet cannot fold that way without passing through itself or the model.' },
    'fold/no-rigid-path': {
        message: 'Fold found no way to this state with stiff panels.',
        detail: 'Folding it by hand bends or slides the paper on the way, and Fold keeps every panel flat.',
    },
    'fold/steps-lost': { message: "This sheet's fold steps were dropped: an edit to its creases means it no longer folds from its sheet." },
    'fold/no-such-step': { message: 'The sheet has no fold step of that number.' },
    'fold/plate': { message: "The sheet's material cannot be made into a plate here." },
    'fold/not-flexible': { message: 'A sheet folds with flex (allowedStrain) only when its panels are straight-sided, without bend or a material plate.' },
    'fold/unknown-face#ground': { message: 'No face in the model has the id given for the ground face.' },
    'fold/not-in-operand#ground': { message: 'The ground face is not one of the faces being folded.', detail: 'Choose one of them to hold still.' },
    // Reshaping a folded sheet (RESHAPE_REFUSALS).
    'has-holes': { message: 'A folded sheet with a hole cannot be reshaped.' },
    'curved-sides': { message: 'A folded sheet with a curved side cannot be reshaped.' },
    'fixed-vertex': { message: 'That vertex is on the panel holding still.', detail: 'Move a vertex of another panel.' },
    'odd-vertex': { message: 'A vertex where an odd number of creases meet never folds flat, so the sheet cannot be kept flat-foldable.' },
    'not-closed#reshape': { message: 'The sheet does not unfold flat as it is (or does not fold flat, when asked), so it cannot be reshaped.' },
    'nothing-to-fold#reshape': { message: 'The sheet cannot move that vertex that way: its panels and vertices hold it.' },
    // Fold Layers (LayerFold's sheet refusals).
    'foldLayers/empty': { message: 'No faces were given.' },
    'foldLayers/unknown-face': { message: 'A face given is not in the model.' },
    'foldLayers/not-flat': { message: 'A face of the sheet is not flat.' },
    'foldLayers/not-connected': { message: 'The faces given are not one connected sheet.' },
    'foldLayers/not-a-disk': { message: 'The faces given are not one sheet.' },
    'foldLayers/branching-edge': { message: 'An edge of the sheet has more than two faces.' },
    'foldLayers/curved-edge': { message: 'The sheet has a curved crease.' },
    'foldLayers/corrupt-ring': { message: "The sheet's edges around a corner do not close." },
    // Fold Curved Crease.
    'foldCurvedCrease/unknown-crease': { message: 'That edge is not in this model.' },
    'crease-not-curved': { message: 'Fold Curved Crease folds along an arc or a cubic curve with a face on each side.' },
    'not-two-panels': { message: 'The curved crease must join two faces with no holes, and the crease must be their only edge in common.' },
    'foldCurvedCrease/not-flat': { message: 'The two faces must be flat and lie in one plane.' },
    'sheet-edited': { message: 'The sheet has changed since it was folded, so its flat state no longer fits it.' },
    'panel-shape': {
        message: 'Each side of the crease must be a band across it.',
        detail: 'For now that means straight sides along one direction and a straight edge across them, or, for an arc, a ring sector about its center.',
    },
    'fold-out-of-range': { message: 'The fold must be more than 0° and less than 180°.' },
    'foldCurvedCrease/degenerate-face': { message: 'The crease or the sheet has no extent.' },
    'crease-not-graph': { message: "A line along the sheet's sides meets the crease twice.", detail: 'The crease must run across the sheet.' },
    'crease-corner': { message: 'The crease has a corner.' },
    'too-steep': { message: "The crease is too steep against the sheet's sides to fold this far." },
    'arc-wraps': { message: 'Folded this far, the arc would go around more than once.' },
    'no-fit': { message: "The fold could not be made within the model's tolerance." },
    // The sheet's plate (SheetPlate).
    'bend-at-vertex': { message: 'A bent plate needs a relief here.', detail: 'Make this crease a hinge.' },
    'bend-round-hole': { message: 'A bent plate cannot close around a hole.', detail: 'Make one crease around it a hinge.' },
    'curved-panel': { message: 'A plate cannot be built yet for a panel with a curved side.' },
    'bad-material': { message: 'The thickness must be more than 0, each bend radius 0 or more, each K-factor between 0 and ½, and the largest fold between 0° and 180°.' },
    // Unfolding a face onto the page (Unfolding).
    'unfold/unknown-face': { message: 'No face has this id.' },
    'unfold/not-developable': { message: 'This face is doubly curved, and no approximate pattern was asked for it.' },
    'unfold/not-exact': { message: 'This face has no exact pattern, and only exact pieces were asked for.' },
    'unfold/failed': { message: 'This face could not be laid out on the page: its outline could not be followed.' },
    // How each kind of face is built, as the Flat Pattern panel lists it.
    'term.build-planar': { message: 'a flat sheet', note: 'A phrase: how a flat face is built.' },
    'term.build-developable': { message: 'one bent sheet', note: 'A phrase: how a face that bends without stretching is built.' },
    'term.build-twisted-ruled': { message: 'strips, with members along the rulings', note: 'A phrase: how a twisted face of straight lines is built.' },
    'term.build-doubly-curved': { message: 'gores or strips, framed by ribs', note: 'A phrase: how a face curved in two directions is built.' },
} as const satisfies MessageCatalog;
