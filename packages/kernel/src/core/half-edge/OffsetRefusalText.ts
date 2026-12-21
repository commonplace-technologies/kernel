/**
 * What a person reads when Offset moves faces in place and is refused:
 * a wall (`offsetFaceSet`) or a move (`planPlaneMove`, a slide). Moved
 * out of `OffsetCore.ts` (file-size ratchet).
 */

import { isPlaneResolveRejection } from './PlaneResolve';
import { DevelopableWallRefusal } from './OffsetWallDevelopable';
import type { MessageKey } from '../messages/say';
import { offsetSaid } from './OffsetSaid';

function pair(key: MessageKey, limit: number | null, format: (distance: number) => string, shortKey?: MessageKey): { message: string; detail: string } {
    return offsetSaid(key, { limit: limit === null ? 0 : Math.abs(limit) }, format, shortKey);
}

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
    if (err instanceof DevelopableWallRefusal) return { message: err.short, detail: err.message };
    if (!isPlaneResolveRejection(err)) return pair('wall.failed', null, format);
    switch (err.reason) {
        case 'edge-collapses':
        case 'face-inverts':
        case 'walls-meet':
            return pair('wall.too-thick', limit, format);
        case 'unsupported-face':
        case 'curved-neighbor':
            return pair('wall.curved', null, format);
        case 'full-circle':
            return pair('wall.full-circle', null, format);
        case 'open-neighbor':
            return pair('wall.open-neighbor', null, format);
        case 'neighbor-overlap':
            return pair('wall.neighbor-overlap', null, format);
        case 'pinched-boundary':
            return pair('wall.pinched', null, format);
        case 'attached-geometry':
            return pair('wall.loose-edge', null, format);
        case 'needs-new-edge':
            return pair('wall.crowded-corner', null, format);
        case 'nothing-to-move':
            return pair('wall.no-thickness', null, format);
        default:
            return pair('wall.refused', null, format);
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
    if (!isPlaneResolveRejection(err)) return pair('move.failed', null, format);
    switch (err.reason) {
        case 'walls-meet':
            return pair('move.runs-into', limit, format, 'move.too-far#short');
        case 'edge-collapses':
        case 'face-inverts':
            return pair('move.edge-collapses', limit, format, 'move.too-far#short');
        case 'unsupported-face':
        case 'curved-neighbor':
            return pair('move.curved', null, format, 'wall.curved#short');
        case 'coplanar-neighbor':
            return pair('move.coplanar', null, format);
        case 'needs-new-edge':
            return pair('move.crowded-corner', null, format, 'wall.crowded-corner#short');
        default:
            return pair('move.refused', null, format, 'move.refused');
    }
}
