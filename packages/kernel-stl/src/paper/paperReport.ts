/**
 * What a paper fit reports: how far the sheet stands from the mesh,
 * measured at every point rather than at the mesh's corners (by the
 * branch and bound in `paperMeasure`), and, apart from that, how far its
 * outline moved and how wide its glued seams open; and the pieces left
 * off, with the geometry to draw them and what leaving them off did to the
 * sheet.
 *
 * The sheet is read as the kernel draws it: each face filled, and each
 * edge drawn, at a chord deviation of `margin`, which every distance adds,
 * so a value is never under what it measures as drawn and at most twice
 * `margin` over it.
 * @internal
 */
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import type { HalfEdge, HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { faceFillTriangles } from '@commonplace-technologies/kernel/step-support';
import { tessellateHalfEdge } from '@commonplace-technologies/kernel/step-support';
import { developedArcImplOrNull, registerDevelopedArcImpl } from '@commonplace-technologies/kernel/step-support';
import { DEVELOPED_ARC_IMPL } from '@commonplace-technologies/kernel/step-support';
import { vtx, type MeshTopology } from './paperMesh';
import type { PaperPiece } from './paperParts';
import { largestOver, NearestTree, type LargestOptions, shadowOn, shadowStretch, surfaceCellBound } from './paperMeasure';
import { distanceTo, type Developable } from './paperSurface';
import type { V3 } from '../stlMath';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/**
 * How far one piece stands from the mesh: `fromMesh`, the largest distance
 * from a point of its triangles to the sheet; `fromSheet`, from a point of
 * its faces to the mesh.
 * @internal
 */
export interface PieceDistances { fromMesh: number; fromSheet: number }

/**
 * How far the whole sheet stands from the mesh. `fromMesh` and
 * `fromSheet` as for a piece, over all of them; `outline`, the largest
 * distance between the sheet's open edges and the open edges of the part
 * of the mesh the pieces stand for, either way; `seam`, the largest
 * distance between the two sides of a glued seam. `margin`: each value is
 * never under what it measures, and at most this much over it.
 * @internal
 */
export interface SheetDistances extends PieceDistances { outline: number; seam: number; margin: number }

/**
 * How many cells a measure may split, per cell it starts with, and at least.
 * 128 since the sheet is measured as the tessellation core draws it: its
 * trimmed-rail diagonals run otherwise than the earlier fill's, and at 64
 * a wide cone piece's bound settled at 4.6 times its measure's margin.
 */
const SPLITS_PER_CELL = 128;
const MIN_SPLITS = 20_000;

const corners = (m: MeshTopology['mesh'], t: number, out: number[]): void => {
    for (let k = 0; k < 3; k++) out.push(...vtx(m, m.tri[3 * t + k]));
};
const polylineCells = (pts: { x: number; y: number; z: number }[], out: number[]): void => {
    for (let i = 0; i + 1 < pts.length; i++) out.push(pts[i].x, pts[i].y, pts[i].z, pts[i + 1].x, pts[i + 1].y, pts[i + 1].z);
};
/** Segments (six numbers each) as the tree's triangles a, b, b. */
const asTriangles = (seg: number[]): number[] => {
    const out: number[] = [];
    for (let i = 0; i < seg.length; i += 6) pushAll(out, [...seg.slice(i, i + 6), seg[i + 3], seg[i + 4], seg[i + 5]]);
    return out;
};

/**
 * The branch and bound as the report runs it: with a budget of splits
 * (`SPLITS_PER_CELL` a cell, at least `MIN_SPLITS`), noting in `slack` how
 * far over the largest value seen a bound came out.
 */
function measured(cells: number[], f: (p: V3) => number, margin: number, slack: { most: number }, opts: LargestOptions): number {
    const n = cells.length / (opts.segments ? 6 : 9);
    const r = largestOver(cells, f, margin, { ...opts, bisect: true, splits: Math.max(MIN_SPLITS, SPLITS_PER_CELL * n) });
    slack.most = Math.max(slack.most, r.bound - r.seen);
    return r.bound;
}

/** The largest distance from a point of segments `a` to segments `b`; 0 when `a` is empty, `Infinity` when only `b` is. */
function from(a: number[], b: number[], margin: number, slack: { most: number }): number {
    if (!a.length) return 0;
    if (!b.length) return Infinity;
    const tb = new NearestTree(asTriangles(b), true);
    return measured(a, (p) => tb.distance(p), margin, slack, { segments: true, bound: (c, k, settled) => tb.cellBound(c, k, settled) });
}

/** The two-sided largest distance between two sets of segments. */
function between(a: number[], b: number[], margin: number, slack: { most: number }): number {
    return Math.max(from(a, b, margin, slack), from(b, a, margin, slack));
}

/**
 * A piece's face as drawn: its outline (the sides of its fill triangles
 * that only one of them has) and how far the fill stands off the piece's
 * surface, its corners' largest distance plus the fill's chord deviation.
 */
function region(s: Developable, fill: number[], margin: number): { outline: NearestTree; off: number } | null {
    if (!fill.length) return null;
    const key = (o: number): string => `${fill[o]},${fill[o + 1]},${fill[o + 2]}`;
    const sides = new Map<string, number[]>();
    let off = 0;
    for (let o = 0; o < fill.length; o += 9) for (let c = 0; c < 3; c++) {
        const a = o + 3 * c, b = o + 3 * ((c + 1) % 3);
        off = Math.max(off, distanceTo(s, [fill[a], fill[a + 1], fill[a + 2]]));
        const ka = key(a), kb = key(b), k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        const had = sides.get(k);
        if (had) had.length = 0; else sides.set(k, [...fill.slice(a, a + 3), ...fill.slice(b, b + 3), ...fill.slice(b, b + 3)]);
    }
    const outline = [...sides.values()].filter((x) => x.length).flat();
    return { outline: new NearestTree(outline, true), off: off + margin };
}

/**
 * Measure the sheet `mesh` (welded from `pieces`, its face ids mapped to
 * pieces by `partOf`) against the triangles of `top` the pieces stand for.
 * @internal
 */
export function measureSheet(top: MeshTopology, pieces: readonly PaperPiece[], mesh: HalfEdgeMesh, partOf: ReadonlyMap<string, number>, drawnFlat: ReadonlySet<number>, margin: number): { pieces: PieceDistances[]; sheet: SheetDistances; openEdgeDistance: (p: V3) => number } {
    // Trimmed-rail faces fill, and their sides draw, on their own surfaces only once the developed-arc
    // evaluator is in; paperFit is synchronous, so it is put in here rather than loaded on demand.
    if (!developedArcImplOrNull()) registerDevelopedArcImpl(DEVELOPED_ARC_IMPL);
    const m = top.mesh;
    const held = new Set<number>();
    const meshCells = pieces.map((p) => { const out: number[] = []; for (const t of p.tris) { held.add(t); corners(m, t, out); } return out; });
    const sheetCells: number[][] = pieces.map(() => []);
    for (const face of mesh.faces.values()) {
        const part = partOf.get(face.id);
        if (part === undefined) continue;
        const fill = faceFillTriangles(mesh, face, margin);
        if (!fill) continue;
        // A face lies on its piece's surface; its corners may stand off it, within a glued seam's gap (ADR-308), and
        // the fill through them with them, so the fill is laid back on the surface. A piece drawn as triangles is its triangles.
        const lay = drawnFlat.has(part) ? null : pieces[part].surface;
        for (let o = 0; o < fill.length; o += 3) {
            const q: V3 = lay ? shadowOn(lay, [fill[o], fill[o + 1], fill[o + 2]]) : [fill[o], fill[o + 1], fill[o + 2]];
            sheetCells[part].push(q[0], q[1], q[2]);
        }
    }
    const sheetTree = new NearestTree(sheetCells.flat(), false, margin / 4), meshTree = new NearestTree(meshCells.flat(), false, margin / 4);
    const partOfFill = new Int32Array(sheetTree.size);
    { let o = 0; sheetCells.forEach((c, i) => { partOfFill.fill(i, o, o + c.length / 9); o += c.length / 9; }); }
    const regions = pieces.map((p, i) => region(p.surface, sheetCells[i], margin));
    // Where a cell of a piece's triangles lies over the piece's own face, away from its outline, the sheet is no
    // farther than the piece's surface (a closed form), plus how far the face as drawn stands off that surface.
    const overFace = (i: number) => (cell: Float64Array, k: number): number => {
        const reg = regions[i], s = pieces[i].surface;
        if (!reg || (s.kind !== 'plane' && s.kind !== 'cylinder')) return Infinity;
        let cx = 0, cy = 0, cz = 0, r = 0;
        for (let c = 0; c < k; c++) { cx += cell[3 * c]; cy += cell[3 * c + 1]; cz += cell[3 * c + 2]; }
        cx /= k; cy /= k; cz /= k;
        for (let c = 0; c < k; c++) r = Math.max(r, hypot3(cell[3 * c] - cx, cell[3 * c + 1] - cy, cell[3 * c + 2] - cz));
        const sc = shadowOn(s, [cx, cy, cz]), near = sheetTree.nearest(sc);
        if (near.index < 0 || partOfFill[near.index] !== i || near.distance > reg.off) return Infinity;
        if (reg.outline.distance(sc) <= shadowStretch(s, cell, k) * r + reg.off) return Infinity;
        return surfaceCellBound(s, cell, k) + reg.off;
    };
    const slack = { most: 0 };
    const out = pieces.map((_, i): PieceDistances => ({
        fromMesh: meshCells[i].length ? measured(meshCells[i], (p) => sheetTree.distance(p), margin, slack, { bound: (c, k, settled) => { const face = overFace(i)(c, k); return face <= settled ? face : Math.min(face, sheetTree.cellBound(c, k, settled)); } }) + margin : 0,
        fromSheet: sheetCells[i].length ? measured(sheetCells[i], (p) => meshTree.distance(p), margin, slack, { bound: (c, k, settled) => meshTree.cellBound(c, k, settled) }) + margin : 0,
    }));
    // The outline: the mesh's own open sides, of the held triangles; the sides beside a piece left off; and the sheet's open edges.
    const meshOpen: number[] = [], besideOff: number[] = [], sheetOpen: number[] = [];
    for (const t of held) for (let k = 0; k < 3; k++) {
        const h = 3 * t + k, tw = top.twin[h];
        if (tw >= 0 && held.has(Math.floor(tw / 3))) continue;
        (tw < 0 ? meshOpen : besideOff).push(...vtx(m, m.tri[h]), ...vtx(m, m.tri[3 * t + (k + 1) % 3]));
    }
    // Each side as its own face's edge: drawn, and laid on that face's surface.
    const drawn = (he: HalfEdge): { x: number; y: number; z: number }[] => {
        const pts = tessellateHalfEdge(he, margin, mesh), part = he.face ? partOf.get(he.face.id) : undefined;
        if (part === undefined || drawnFlat.has(part)) return pts;
        return pts.map((p) => { const [x, y, z] = shadowOn(pieces[part].surface, [p.x, p.y, p.z]); return { x, y, z }; });
    };
    let seam = 0;
    const seen = new Set<string>();
    for (const he of mesh.halfEdges.values()) {
        if (!he.face) continue;
        if (!he.twin?.face) { polylineCells(drawn(he), sheetOpen); continue; }
        if (he.glued === undefined || seen.has(he.twin.id)) continue;
        seen.add(he.id);
        const a: number[] = [], b: number[] = [];
        polylineCells(drawn(he), a); polylineCells(drawn(he.twin), b);
        // A side drawn as one point (both ends at one corner) has nothing between its ends to stand apart.
        if (a.length && b.length) seam = Math.max(seam, between(a, b, margin, slack) + margin);
    }
    // Every open side of the mesh has an open edge of the sheet near it; every open edge of the sheet is near an open
    // side of the mesh or a piece left off (where the pieces beside a narrow one meet across it, the sheet has no hole).
    const outline = Math.max(from(meshOpen, sheetOpen, margin, slack), from(sheetOpen, meshOpen.concat(besideOff), margin, slack));
    const openTree = new NearestTree(asTriangles(sheetOpen), true);
    return {
        pieces: out,
        openEdgeDistance: (p) => openTree.distance(p),
        sheet: {
            fromMesh: out.reduce((d, p) => Math.max(d, p.fromMesh), 0),
            fromSheet: out.reduce((d, p) => Math.max(d, p.fromSheet), 0),
            outline: outline + margin,
            seam,
            margin: margin + Math.max(margin, slack.most),
        },
    };
}

/**
 * One piece left off, as the fit reports it: the input triangles it holds,
 * its outline loops on the mesh, and whether leaving it off opens a hole
 * the mesh does not have: its run of left-off pieces touches none of the
 * mesh's open edges, and the sheet has an open edge beside it (where the
 * pieces on either side of a narrow one meet across it, it has none).
 * @internal
 */
export interface LeftOffPiece { triangles: number[]; outline: V3[][]; opensHole: boolean }

/**
 * The pieces left off, and whether leaving them off splits the sheet: the
 * kept triangles fall into more parts, joined along sides, than the whole
 * mesh does.
 * @internal
 */
export function leftOffReport(top: MeshTopology, parent: Int32Array, kept: readonly PaperPiece[], off: readonly PaperPiece[], openEdgeDistance: (p: V3) => number, near: number): { pieces: LeftOffPiece[]; splitsSheet: boolean } {
    const m = top.mesh;
    const offOf = new Int32Array(top.nT).fill(-1);
    off.forEach((p, i) => { for (const t of p.tris) offOf[t] = i; });
    // Runs of left-off pieces joined along sides; a run that reaches the mesh's open edges notches the outline, one that does not opens a hole.
    const run = Int32Array.from({ length: off.length }, (_, i) => i);
    const find = (i: number): number => { while (run[i] !== i) i = run[i] = run[run[i]]; return i; };
    const open = new Set<number>();
    off.forEach((p, i) => {
        for (const t of p.tris) for (let k = 0; k < 3; k++) {
            const tw = top.twin[3 * t + k];
            if (tw < 0) { open.add(i); continue; }
            const j = offOf[Math.floor(tw / 3)];
            if (j >= 0 && j !== i) run[find(i)] = find(j);
        }
    });
    const reaches = new Set([...open].map(find));
    const pieces = off.map((p, i): LeftOffPiece => ({
        triangles: [...new Set(p.tris.map((t) => parent[t]))].sort((a, b) => a - b),
        outline: p.loops.map((l) => l.map((v) => vtx(m, v))),
        opensHole: !reaches.has(find(i)) && p.loops.some((l) => l.some((v) => openEdgeDistance(vtx(m, v)) <= near)),
    }));
    const parts = (has: (t: number) => boolean): number => {
        const seen = new Uint8Array(top.nT);
        let n = 0;
        for (let s = 0; s < top.nT; s++) {
            if (seen[s] || !has(s)) continue;
            n++;
            const stack = [s];
            seen[s] = 1;
            while (stack.length) {
                const t = stack.pop()!;
                for (let k = 0; k < 3; k++) {
                    const tw = top.twin[3 * t + k];
                    if (tw < 0) continue;
                    const u = Math.floor(tw / 3);
                    if (!seen[u] && has(u)) { seen[u] = 1; stack.push(u); }
                }
            }
        }
        return n;
    };
    const held = new Set(kept.flatMap((p) => p.tris));
    return { pieces, splitsSheet: parts((t) => held.has(t)) > parts(() => true) };
}
