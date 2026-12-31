/**
 * English names of the undo steps the verbs commit: what a host lists
 * under Undo and Redo, and what a refusal names as the step that did not
 * run. Each is a command in Title Case; every drawing tool's name starts
 * with Draw.
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * The undo steps' English names.
 * @internal
 */
export const STEPS_EN = {
    // Drawing.
    'step.draw-line': { message: 'Draw Line' },
    'step.draw-arc': { message: 'Draw Arc' },
    'step.draw-two-point-arc': { message: 'Draw 2-Point Arc' },
    'step.draw-center-radius-arc': { message: 'Draw Center-Radius Arc' },
    'step.draw-curve': { message: 'Draw Curve' },
    'step.draw-rectangle': { message: 'Draw Rectangle' },
    'step.draw-circle': { message: 'Draw Circle' },
    'step.draw-ellipse': { message: 'Draw Ellipse' },
    'step.draw-points': { message: 'Draw Points' },

    // Solids and surfaces.
    'step.draw-cuboid': { message: 'Draw Cuboid' },
    'step.draw-cylinder': { message: 'Draw Cylinder' },
    'step.revolve': { message: 'Revolve' },
    'step.loft': { message: 'Loft' },
    'step.skin': { message: 'Skin' },
    'step.patch': { message: 'Patch' },
    'step.bicubic-patch': { message: 'Bicubic Patch' },
    'step.sweep-along-path': { message: 'Sweep Along Path' },
    'step.make-developable': { message: 'Make Developable' },
    'step.developable-brush': { message: 'Developable Brush' },
    'step.tangent-developable': { message: 'Tangent Developable' },
    'step.fillet': { message: 'Fillet' },

    // Editing.
    'step.erase': { message: 'Erase' },
    'step.annotate': { message: 'Annotate' },
    'step.move': { message: 'Move' },
    'step.mirror': { message: 'Mirror' },
    'step.insert': { message: 'Insert' },
    'step.rotate': { message: 'Rotate' },
    'step.scale': { message: 'Scale' },
    'step.imprint-intersections': { message: 'Imprint Intersections' },
    'step.merge-triangles': { message: 'Merge Triangles' },
    'step.merge-triangle-pair': { message: 'Merge Triangle Pair' },

    // Offset.
    'step.offset': { message: 'Offset' },
    'step.offset-selection': { message: 'Offset Selection' },
    'step.offset-point-to-edge': { message: 'Offset Point to Edge' },
    'step.offset-edge-to-face': { message: 'Offset Edge to Face' },
    'step.offset-faces': { message: 'Offset Faces' },
    'step.offset-wall': { message: 'Offset Wall' },
    'step.offset-edges': { message: 'Offset Edges' },
    'step.frame-inset': { message: 'Frame Inset' },

    // Sheets: folds, grain, nets, courses.
    'step.mark-crease': { message: 'Mark Crease' },
    'step.fold': { message: 'Fold' },
    'step.reshape-fold': { message: 'Reshape Fold' },
    'step.fold-layers': { message: 'Fold Layers' },
    'step.fold-curved-crease': { message: 'Fold Curved Crease' },
    'step.flip-grain': { message: 'Flip Grain' },
    'step.propagate-grain': { message: 'Propagate Grain' },
    'step.rationalize-grain': { message: 'Rationalize Grain' },
    'step.lay-out-net': { message: 'Lay Out Net' },
    'step.fold-up-net': { message: 'Fold Up Net' },
    'step.fit-courses': { message: 'Fit Courses' },
} as const satisfies MessageCatalog;
