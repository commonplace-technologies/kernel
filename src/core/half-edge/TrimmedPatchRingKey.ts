/**
 * The key `TrimmedPatch.faceRings` keeps a face's rings by: the face's
 * content key, with each loop edge's trim and chord sag. A key past the
 * list writer's length cap is kept as its digest instead.
 * @internal
 * @module
 */
import type { Face, HalfEdge } from './HalfEdgeMesh';
import type { GridSurfaceValue } from '../math/GridSurface';
import { ContentDigest, KeyWriter } from '../math/FaceContentKey';

/**
 * What a face's rings read, written on `w`: its content key, each loop edge's trim and chord sag.
 * @internal
 */
export function writeRingKey<W extends KeyWriter>(w: W, face: Face, g: GridSurfaceValue, fine: number | undefined, deviation: (h: HalfEdge) => number): W {
    w.face(face, true);
    w.push(g);
    for (const head of [face.outerLoop, ...face.innerLoops]) {
        let h: HalfEdge | null = head;
        for (let i = 0; h && i < 100000; i++) {
            w.push(h.paramTrim ?? null);
            w.push(fine ?? deviation(h));
            h = h.next;
            if (h === head) break;
        }
    }
    return w;
}

/**
 * Two ring keys alike: lists value by value, digests by number.
 * @internal
 */
export function sameRingKey(a: unknown[] | number, b: unknown[] | number): boolean {
    if (typeof a === 'number' || typeof b === 'number') return a === b;
    return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}

/** The digest of a ring key past the list's cap: it keeps no values, so it writes every one. */
class RingKeyDigest extends ContentDigest {
    override push(x: unknown): void {
        this.count++;
        this.take(x);
    }
}
/**
 * The one digest writer `faceRings` reuses.
 * @internal
 */
export const RING_DIGEST = new RingKeyDigest();
