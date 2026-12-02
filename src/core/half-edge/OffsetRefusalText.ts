/**
 * What a person reads when Offset moves faces in place and is refused:
 * a wall (`offsetFaceSet`) or a move (`planPlaneMove`, a slide). Moved
 * out of `OffsetCore.ts` (file-size ratchet).
 */

import { isPlaneResolveRejection } from './PlaneResolve';
import { DevelopableWallRefusal } from './OffsetWallDevelopable';

/**
 * What a person reads when a wall is refused: a short sentence that fits
 * the footer's slot, and the full one (what happened and what to try,
 * without kernel vocabulary) for its tooltip and the history.
 * @internal
 */
export function wallRefusal(
    err: unknown,
    format: (distance: number) => string,
    limit: number | null = null,
): { message: string; detail: string } {
    if (err instanceof DevelopableWallRefusal) return { message: err.short, detail: `Offset: ${err.message}` };
    if (!isPlaneResolveRejection(err)) {
        const text = err instanceof Error ? err.message : String(err);
        return { message: 'The wall could not be built.', detail: `Offset: ${text}` };
    }
    switch (err.reason) {
        case 'edge-collapses':
        case 'face-inverts':
        case 'walls-meet':
            return limit !== null
                ? {
                    message: `Too thick: under ${format(Math.abs(limit))}.`,
                    detail: `Offset: that wall is too thick for these faces — it must be under ${format(Math.abs(limit))} on this side.`,
                }
                : { message: 'Too thick.', detail: 'Offset: that wall is too thick for these faces.' };
        case 'unsupported-face':
        case 'curved-neighbor':
            return {
                message: 'A curved face cannot follow.',
                detail: 'Offset: a wall can be made from flat faces, cylinders, cones, spheres and tori, from a whole sheet of twisted faces that faces one way, and from a curved paper sheet, in one piece or several joined smoothly (selected whole, without other faces). Another kind of curved face is selected or touches the selection, or a curved face would have to change shape to keep one thickness (a sphere or torus keeps it only where it meets its neighbors smoothly).',
            };
        case 'full-circle':
            return {
                message: 'A full circle is in the way.',
                detail: 'Offset: this selection would leave a wall ending on a full circle in a way that cannot be built yet. Select the whole solid, or leave out the face beyond that circle.',
            };
        case 'open-neighbor':
            return {
                message: 'Select the whole surface.',
                detail: 'Offset: part of an open surface cannot be given a wall on its own — select the whole surface.',
            };
        case 'pinched-boundary':
            return {
                message: 'Faces meet only at a corner.',
                detail: 'Offset: the selected faces touch only at a corner; a wall would pinch there. Select faces that share an edge.',
            };
        case 'attached-geometry':
            return {
                message: 'A loose edge is attached.',
                detail: 'Offset: a loose edge is attached to a corner of the selection. Remove it, or leave that face out.',
            };
        case 'needs-new-edge':
            return {
                message: 'Too many faces at a corner.',
                detail: 'Offset: more than three faces meet at a corner of the selection and cannot keep one corner at this thickness.',
            };
        case 'nothing-to-move':
            return {
                message: 'The wall needs a thickness.',
                detail: 'Offset: the wall needs a thickness other than zero.',
            };
        default:
            return { message: 'These faces cannot take a wall.', detail: 'Offset: these faces cannot be given a wall.' };
    }
}

/**
 * What a person reads when moving a face set in place is refused: the
 * short sentence for the footer and the full one behind it.
 * @internal
 */
export function moveRefusal(
    err: unknown,
    format: (distance: number) => string,
    limit: number | null = null,
): { message: string; detail: string } {
    if (!isPlaneResolveRejection(err)) {
        const text = err instanceof Error ? err.message : String(err);
        return { message: 'The faces could not be moved.', detail: `Offset: ${text}` };
    }
    switch (err.reason) {
        case 'walls-meet':
            return limit !== null
                ? {
                    message: `Too far: under ${format(Math.abs(limit))}.`,
                    detail: `Offset: at that distance the faces would run into another part of the solid — it must be under ${format(Math.abs(limit))} this way.`,
                }
                : { message: 'Too far.', detail: 'Offset: at that distance the faces would run into another part of the solid.' };
        case 'edge-collapses':
        case 'face-inverts':
            return limit !== null
                ? {
                    message: `Too far: under ${format(Math.abs(limit))}.`,
                    detail: `Offset: at that distance an edge beside the faces would shrink to nothing — it must be under ${format(Math.abs(limit))} this way.`,
                }
                : { message: 'Too far.', detail: 'Offset: at that distance an edge beside the faces would shrink to nothing.' };
        case 'unsupported-face':
        case 'curved-neighbor':
            return {
                message: 'A curved face cannot follow.',
                detail: 'Offset: faces can be moved together when they and their neighbors are flat, cylinders, cones, spheres or tori. Another kind of curved face is involved, or a curved face beside the move would have to change shape (a sphere or torus follows only where it meets its neighbors smoothly).',
            };
        case 'coplanar-neighbor':
            return {
                message: 'A neighbor lies in the same plane.',
                detail: 'Offset: a face beside the selection lies in the plane of a selected face, so moving one would need a new face between them. Select it too, or keep the wall Offset makes by default.',
            };
        case 'needs-new-edge':
            return {
                message: 'Too many faces at a corner.',
                detail: 'Offset: more than three faces meet at a corner of the selection and cannot keep one corner when these move.',
            };
        default:
            return { message: 'These faces cannot be moved together.', detail: 'Offset: these faces cannot be moved together.' };
    }
}
