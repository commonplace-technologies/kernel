/**
 * Which pieces of a face a curve can reach while the solid imprint cuts
 * the face by its curves one at a time (ADR-118 step 3): a box about the
 * curve against a box about each piece. Split out of `SolidImprint.ts`.
 *
 * @module
 */
import type { Face, HalfEdge } from './HalfEdgeMesh';
import type { ImprintCurve } from './Imprint';
import type { Box3 } from '../math/CurveSurfaceSolve';
import { MAX_BOUNDARY_WALK_STEPS, paddedCurveBox } from './FaceBounds';
import { edgeTube, vertexTolerance } from './TouchBand';

/**
 * How far, in imprint tolerances, a curve's box and a piece's box are each
 * grown before a piece is passed over: a face's own cut band is a few of
 * them (its surface's scale may exceed the imprint's), so a piece a curve
 * cannot reach stands well clear.
 */
const REACH_BAND = 16;

/**
 * A box holding every point of `ic`, grown by {@link REACH_BAND} and its tube; `null`
 * when its curve has no cheap bound ({@link paddedCurveBox}).
 * @internal
 */
export function reachOf(ic: ImprintCurve, tol: number): Float64Array | null {
    const ends = { vertex: { position: ic.end }, twin: { vertex: { position: ic.start } }, curve: ic.curve } as unknown as HalfEdge;
    return paddedCurveBox(ends, REACH_BAND * tol + (ic.tube ?? 0));
}

/** Union of {@link paddedCurveBox} over every edge of `f`'s loops; `null` when one has no bound. */
function loopBox(f: Face, tol: number): Float64Array | null {
    const box = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    for (const root of [f.outerLoop, ...f.innerLoops]) {
        let h: HalfEdge | null = root;
        for (let n = 0; h; n++) {
            if (n > MAX_BOUNDARY_WALK_STEPS) return null;
            const b = paddedCurveBox(h, REACH_BAND * tol + edgeTube(h) + vertexTolerance(h.vertex));
            if (!b) return null;
            for (let k = 0; k < 3; k++) { if (b[k] < box[k]) box[k] = b[k]; if (b[k + 3] > box[k + 3]) box[k + 3] = b[k + 3]; }
            h = h.next;
            if (h === root) break;
        }
    }
    return box;
}

/**
 * The pieces of one face as it is cut, each with a box holding it: its
 * loops' box, and on a side where the face's surface passes its loops'
 * box, the surface's bound there. A curved face's surface can pass its
 * edges anywhere inside them (ABC 00065233: a cup-shaped patch 0.9 mm
 * below its rim, where the push's walls meet it, so every piece read
 * apart from the walls' rims and they were never cut), and the same
 * surface may pass any piece's edges on that side; a flat face's loops
 * hold it.
 * @internal
 */
export class PieceReach {
    private readonly boxes = new Map<Face, Float64Array | null>();
    /** Per side (`lo` x, y, z, then `hi`): the face's surface bound where it passes its loops' box, else `null`. */
    private readonly past: Array<number | null>;
    private readonly tol: number;

    constructor(face: Face, surface: Box3 | undefined, tol: number) {
        this.tol = tol;
        const loops = face.surface.kind === 'planar' || !surface ? null : loopBox(face, tol);
        this.past = [0, 1, 2, 3, 4, 5].map((k) => {
            if (!loops || !surface) return null;
            return k < 3 ? (surface.lo[k] < loops[k] ? surface.lo[k] : null) : (surface.hi[k - 3] > loops[k] ? surface.hi[k - 3] : null);
        });
    }

    /** Can a curve inside `reach` touch piece `f`? `false` only when `f`'s box misses `reach`. */
    mayReach(f: Face, reach: Float64Array): boolean {
        let box = this.boxes.get(f);
        if (box === undefined) {
            box = loopBox(f, this.tol);
            if (box) for (let k = 0; k < 6; k++) { const s = this.past[k]; if (s !== null) box[k] = k < 3 ? Math.min(box[k], s) : Math.max(box[k], s); }
            this.boxes.set(f, box);
        }
        if (!box) return true;
        for (let k = 0; k < 3; k++) if (box[k] > reach[k + 3] || reach[k] > box[k + 3]) return false;
        return true;
    }

    /** Forget `f`'s box: a cut changed its loops. */
    changed(f: Face): void {
        this.boxes.delete(f);
    }
}
