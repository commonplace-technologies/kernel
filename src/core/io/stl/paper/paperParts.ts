/**
 * The paper fit's pieces: a triangle mesh split into charts that each lie
 * within the gap of one plane, cylinder or cone (`paperCharts`), their
 * borders shortened by graph cut (`paperBorders`), seams cut straight
 * through the triangles they cross (`paperStraighten`), a chart that wraps
 * its axis slit along one generator (`paperSlit`), and each chart laid flat
 * on its surface (`paperDevelop`), split where it would overlap itself.
 * A piece is one connected set of triangles on one surface; its outline is
 * traced as loops of mesh vertices, which `paperWeld` turns into faces.
 * @internal
 */
import { chartFitter, chartSteps, runChartSteps, type ChartAnswer, type ChartJob } from './paperCharts';
import { developChart, type FlatPiece } from './paperDevelop';
import { fitBorders } from './paperBorders';
import { slitStraight } from './paperSlit';
import { straightenSeams } from './paperStraighten';
import type { Developable } from './paperSurface';
import type { MeshTopology, Regions, V2 } from './paperMesh';

/**
 * One piece: its surface and how far the mesh lies from it, and its
 * outline as loops of mesh vertices, the largest first. A loop that turns
 * the way the largest does is an outline (counterclockwise seen from the
 * side the triangles face; a piece whose triangles meet at a corner alone
 * has one outline per side of it), and one that turns the other way is a
 * hole in the smallest outline round it: `groups` lists each outline's
 * loop index, then its holes'.
 * @internal
 */
export interface PaperPiece {
    surface: Developable;
    gap: number;
    tris: number[];
    loops: number[][];
    /** Each loop's corners laid flat on the surface, in the piece's one flat frame. */
    flat: V2[][];
    groups: number[][];
}

/** @internal */
export interface PaperPieces {
    /** The mesh the pieces are made of: the input, with triangles split where seams were cut straight or slit. */
    top: MeshTopology;
    pieces: PaperPiece[];
    /** Each triangle of `top`'s triangle in the input mesh. */
    parent: Int32Array;
}

/** @internal */
export interface PaperPieceOptions {
    gap: number;
    /** The kinds of surface a piece may be. */
    kinds?: readonly Developable['kind'][];
    /** Per half-edge (three per triangle) of the input mesh, a factor on the cost of a seam there; 1 by default. */
    seamCost?: Float64Array;
}

const area2 = (l: V2[]): number => {
    let a = 0;
    for (let i = 0; i < l.length; i++) { const p = l[i], q = l[(i + 1) % l.length]; a += p[0] * q[1] - q[0] * p[1]; }
    return a / 2;
};

/** A piece's outline loops: flat corners and mesh vertices in order. */
function traceLoops(top: MeshTopology, piece: FlatPiece): { flat: V2[]; verts: number[] }[] {
    const m = top.mesh, index = new Map<number, number>();
    piece.tris.forEach((t, i) => index.set(t, i));
    const isOut = (i: number, k: number): boolean => piece.outline[3 * i + k];
    const used = new Set<number>(), loops: { flat: V2[]; verts: number[] }[] = [];
    for (let i0 = 0; i0 < piece.tris.length; i0++) for (let k0 = 0; k0 < 3; k0++) {
        if (!isOut(i0, k0) || used.has(3 * i0 + k0)) continue;
        const loop = { flat: [] as V2[], verts: [] as number[] };
        let i = i0, k = k0;
        for (let guard = 0; guard < 6 * piece.tris.length + 6; guard++) {
            used.add(3 * i + k);
            loop.flat.push(piece.corners[3 * i + k]);
            loop.verts.push(m.tri[3 * piece.tris[i] + k]);
            // Next outline side: from this side's end corner, turn through the piece's triangles.
            let ni = i, nk = (k + 1) % 3;
            for (let spin = 0; !isOut(ni, nk) && spin < 256; spin++) {
                const tw = top.twin[3 * piece.tris[ni] + nk];
                ni = index.get(Math.floor(tw / 3))!; nk = ((tw % 3) + 1) % 3;
            }
            i = ni; k = nk;
            if (i === i0 && k === k0) break;
        }
        loops.push(loop);
    }
    return loops;
}

/**
 * Split `top` into paper pieces within `opts.gap`. `sharp` holds the
 * regions charts never cross (split at sharp and open edges).
 * @internal
 */
export function paperPieces(top0: MeshTopology, sharp: Regions, opts: PaperPieceOptions): PaperPieces {
    return runChartSteps(paperPieceSteps(top0, sharp, opts), chartFitter(top0, { gap: opts.gap, kinds: opts.kinds }));
}

/**
 * {@link paperPieces} as steps: the chart fits it needs are yielded (see
 * `chartSteps`, `speculate` included), the rest runs in place.
 * @internal
 */
export function* paperPieceSteps(top0: MeshTopology, sharp: Regions, opts: PaperPieceOptions & { speculate?: number }): Generator<ChartJob[], PaperPieces, ChartAnswer[]> {
    const charts = yield* chartSteps(top0, sharp, { gap: opts.gap, kinds: opts.kinds, speculate: opts.speculate });
    const region = new Int32Array(charts.count);
    for (let t = 0; t < top0.nT; t++) region[charts.of[t]] = sharp.of[t];
    const surface = (c: number): Developable => charts.fits[c].surface;
    charts.of = fitBorders(top0, charts.of, charts.count, surface, { gap: opts.gap, chartRegion: region, triRegion: sharp.of, seamCost: opts.seamCost });
    const st = straightenSeams(top0, charts.of, surface, opts.gap, (a, b) => region[a] === region[b]);
    const sl = slitStraight(st.top, st.of, charts.count, surface);
    const top = sl.top, of = sl.of, parent = sl.parent.map((t) => st.parent[t]);
    const byChart: number[][] = Array.from({ length: charts.count }, () => []);
    for (let t = 0; t < top.nT; t++) byChart[of[t]].push(t);
    const pieces: PaperPiece[] = [];
    for (let c = 0; c < charts.count; c++) for (const piece of developChart(top, byChart[c], surface(c))) {
        const loops = traceLoops(top, piece).sort((a, b) => Math.abs(area2(b.flat)) - Math.abs(area2(a.flat)));
        pieces.push({ surface: surface(c), gap: charts.fits[c].gap, tris: piece.tris, loops: loops.map((l) => l.verts), flat: loops.map((l) => l.flat), groups: groupLoops(loops.map((l) => l.flat)) });
    }
    return { top, pieces, parent };
}

/** Each outline (a loop turning as the first, the largest, does) with the holes it is the smallest outline round. */
function groupLoops(flat: V2[][]): number[][] {
    if (!flat.length) return [];
    const sign = Math.sign(area2(flat[0])) || 1;
    const outlines = flat.map((_, i) => i).filter((i) => i === 0 || Math.sign(area2(flat[i])) === sign);
    const groups = outlines.map((i) => [i]);
    const inside = ([x, y]: V2, poly: V2[]): boolean => {
        let r = false;
        for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
            const [xa, ya] = poly[a], [xb, yb] = poly[b];
            if ((ya > y) !== (yb > y) && x < xa + ((y - ya) * (xb - xa)) / (yb - ya)) r = !r;
        }
        return r;
    };
    flat.forEach((l, i) => {
        if (outlines.includes(i)) return;
        // The hole's middle corner by place (its first may be one it shares with the outline).
        const p = l[Math.floor(l.length / 2)];
        let best = 0, size = Infinity;
        outlines.forEach((o, g) => { const a = Math.abs(area2(flat[o])); if (a < size && inside(p, flat[o])) { size = a; best = g; } });
        groups[best].push(i);
    });
    return groups;
}
