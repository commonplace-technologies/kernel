/**
 * The box of a trimmed region of a surface, read off the surface's
 * subdivision (its nodes' boxes hold the surface over their part of the
 * domain: a Bézier net's control hull) over the part of the domain the
 * region's outline reaches.
 */
import type { Box3, SurfaceEval, SurfNode } from './CurveSurfaceSolve';
import { isKeptPiece, keepPieceTransitions, type Loop2, type Region, regionContains } from './FaceTrimRegion';
import { memo } from './paramMemo';

/**
 * The box of every node of `surf`'s subdivision.
 * @internal
 */
export function boundsOfNodes(surf: SurfaceEval): Box3 {
    const b: Box3 = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
    for (const nd of surf.nodes()) {
        for (let k = 0; k < 3; k++) {
            b.lo[k] = Math.min(b.lo[k], nd.box.lo[k]);
            b.hi[k] = Math.max(b.hi[k], nd.box.hi[k]);
        }
    }
    return b;
}

type Rect = { x0: number; x1: number; y0: number; y1: number };

/**
 * The `(u, v)` rectangle holding each piece of `loop`, or `null` where a
 * piece has no hull to read (a loop given as a function).
 */
function pieceRects(loop: Loop2): Rect[] | null {
    if (loop.kind !== 'path') return null;
    const out: Rect[] = [];
    for (const p of loop.pieces) {
        if (p.kind === 'fn') return null;
        const r = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
        const add = (x: number, y: number) => { r.x0 = Math.min(r.x0, x); r.x1 = Math.max(r.x1, x); r.y0 = Math.min(r.y0, y); r.y1 = Math.max(r.y1, y); };
        add(p.a[0], p.a[1]); add(p.b[0], p.b[1]);
        if (p.kind === 'arc') { add(p.c[0] - p.r, p.c[1] - p.r); add(p.c[0] + p.r, p.c[1] + p.r); }
        // A rational Bézier with positive weights lies in its controls' hull.
        else if (p.kind === 'bez') for (const [wx, wy, w] of p.h) { if (!(w > 0)) return null; add(wx / w, wy / w); }
        out.push(r);
    }
    return out;
}

/**
 * `region` with each piece read by evaluation (a hole's edge lying where
 * two patches cross, projected onto the surface at every read) keeping its
 * points and its crossings by row: the same answers, each point solved
 * once. A cached face model keeps them on its own region, but its bounds
 * are read off the region it was built with, and one hole of such edges
 * was solved again for every node boxed (ABC 00069286: over 6 minutes).
 */
function keepingPieces(region: Region): Region {
    const loop = (l: Loop2): Loop2 => l.kind !== 'path' ? l : {
        kind: 'path',
        pieces: l.pieces.map((p) => {
            if (p.kind !== 'fn' || isKeptPiece(p)) return p;
            const kept = { ...p, at: memo(p.at) };
            keepPieceTransitions(kept);
            return kept;
        }),
    };
    return { ...region, holes: region.holes.map(loop) };
}

const meets = (r: Rect, s: Rect): boolean => r.x0 <= s.x1 && s.x0 <= r.x1 && r.y0 <= s.y1 && s.y0 <= r.y1;

/**
 * Boxes covering the part of `surf` a trimmed region covers: the
 * subdivision's nodes the region reaches, split down
 * {@link REGION_BOX_DEPTH} levels where the outline crosses one. A node
 * no piece of the outline reaches lies wholly inside the region or wholly
 * outside it, read at its middle. A node is tested only against the pieces
 * its parent met: it lies inside its parent, so it meets no others. `null`
 * where the outline cannot be read piece by piece.
 */
function regionNodeBoxes(surf: SurfaceEval, region: Region): Box3[] | null {
    const rects = region.outer ? pieceRects(region.outer) : null;
    if (!rects) return null;
    const out: Box3[] = [], kept = keepingPieces(region);
    const visit = (nd: SurfNode, depth: number, near: Rect[]): void => {
        const r = { x0: nd.u0, x1: nd.u1, y0: nd.v0, y1: nd.v1 };
        const met = near.filter((p) => meets(p, r));
        if (met.length === 0) {
            if (regionContains(kept, (nd.u0 + nd.u1) / 2, (nd.v0 + nd.v1) / 2)) out.push(nd.box);
            return;
        }
        if (depth >= REGION_BOX_DEPTH) { out.push(nd.box); return; }
        for (const c of nd.split()) visit(c, depth + 1, met);
    };
    for (const nd of surf.nodes()) visit(nd, 0, rects);
    return out.length > 0 ? out : null;
}

/** How many times a node the outline crosses is split to box the region. */
const REGION_BOX_DEPTH = 6;

/**
 * The box of the part of a grid surface a trimmed region covers
 * ({@link regionNodeBoxes}), or `null` where the region's outline cannot
 * be read piece by piece. A piece cut from a long patch (a thread's flank)
 * is boxed by its own stretch, not the whole patch's, so the imprint's box
 * test leaves out the faces it is nowhere near (ABC 00069097: 466 thread
 * pieces × 902 swept wall strips were 336,069 pairs on the whole patch's
 * box, each solved; 31,842 on the pieces' own).
 * @internal
 */
export function regionBounds(surf: SurfaceEval, region: Region): Box3 | null {
    const boxes = regionNodeBoxes(surf, region);
    if (!boxes) return null;
    const b: Box3 = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
    for (const box of boxes) for (let k = 0; k < 3; k++) { b.lo[k] = Math.min(b.lo[k], box.lo[k]); b.hi[k] = Math.max(b.hi[k], box.hi[k]); }
    return b;
}

/** How many boxes a surface's {@link surfaceBoxesHold} test may split it into. */
const COVER_BOXES = 256;

/** Points asked of a surface before its boxes are built: a few projections cost less than the boxes do. */
const COVER_AFTER = 8;

/** Per surface: the points asked, and its boxes (`lo`, `hi` in turn) once built. */
const covers = new WeakMap<object, { asked: number; boxes: Float64Array | null }>();

function coverOf(surf: SurfaceEval): Float64Array {
    let level: readonly SurfNode[] = surf.nodes();
    while (level.length > 0 && level.length < COVER_BOXES) {
        const next = level.flatMap((n) => n.split());
        if (next.length <= level.length) break;
        level = next;
    }
    return Float64Array.from(level.flatMap((n) => [...n.box.lo, ...n.box.hi]));
}

/**
 * Could `p` lie within `pad` of `surf`? `false` where none of the boxes
 * of its subdivision, widened by `pad`, holds it: then it does not, and
 * its projection need not be solved. A thread's flank fills little of its
 * own box, and most points in that box lie between its turns (ABC 0007
 * 00071608: an edge of the part sampled against every flank, each sample
 * a global projection). The boxes are kept with `surf`, which the pieces
 * cut from one patch share.
 * @internal
 */
export function surfaceBoxesHold(surf: SurfaceEval, p: { x: number; y: number; z: number }, pad: number): boolean {
    let c = covers.get(surf);
    if (!c) covers.set(surf, c = { asked: 0, boxes: null });
    if (!c.boxes) {
        if (++c.asked <= COVER_AFTER) return true;
        c.boxes = coverOf(surf);
    }
    const b = c.boxes;
    for (let i = 0; i < b.length; i += 6) {
        if (p.x >= b[i] - pad && p.y >= b[i + 1] - pad && p.z >= b[i + 2] - pad
            && p.x <= b[i + 3] + pad && p.y <= b[i + 4] + pad && p.z <= b[i + 5] + pad) return true;
    }
    return b.length === 0;
}
