/**
 * Straight slits. A chart that wraps around its axis (a tube, a cone) has to
 * be cut open somewhere to lie flat. Cut along triangle edges, that slit
 * zigzags up the part. Here the slit is one generator of the surface (a
 * straight line on the surface and on the page): the triangles that straddle
 * it are split along it first, so `paperDevelop.ts` opens the chart there exactly.
 */
import type { Developable } from './paperSurface';
import { components, developChart, slitAlong, slitClear, wrapSlit } from './paperDevelop';
import { topology, type MeshTopology, type TriMesh } from './paperMesh';
import { dot, sub, type V3 } from '../stlMath';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/** @internal */
export interface Slit { top: MeshTopology; of: Int32Array; slits: number; /** Each triangle's triangle in the input `top`. */ parent: Int32Array }

/**
 * Split the triangles of each wrapping chart along its slit generator. `of`: each triangle's chart.
 * @internal
 */
export function slitStraight(top: MeshTopology, of: Int32Array, count: number, surface: (c: number) => Developable): Slit {
    const m = top.mesh, nV = top.nV, nT = top.nT;
    const byChart: number[][] = Array.from({ length: count }, () => []);
    for (let t = 0; t < nT; t++) byChart[of[t]].push(t);
    const key = (a: number, b: number): number => Math.min(a, b) * nV + Math.max(a, b);
    const cuts: { chart: number; tris: number[]; o: V3; d: V3; n: V3; before: number }[] = [];
    for (let c = 0; c < count; c++) {
        const s = surface(c);
        if (s.kind === 'plane' || !byChart[c].length) continue;
        // The largest piece of the chart that wraps.
        let best: { tris: number[]; o: V3; d: V3; n: V3; angle: number } | undefined;
        for (const comp of components(top, byChart[c])) {
            if (best && comp.length <= best.tris.length) continue;
            const w = wrapSlit(top, comp, s);
            if (w) best = { tris: comp, ...w };
        }
        if (!best) continue;
        const before = developChart(top, byChart[c], s).length;
        slitAlong(s, best.angle);
        cuts.push({ chart: c, before, ...best });
    }
    // A chart that slit straight develops into more pieces than before keeps its old slit.
    let live = cuts;
    for (let round = 0; round < 3 && live.length; round++) {
        const res = split(live);
        const byNew: number[][] = Array.from({ length: count }, () => []);
        for (let t = 0; t < res.top.nT; t++) byNew[res.of[t]].push(t);
        const worse = new Set(live.filter((q) => developChart(res.top, byNew[q.chart], surface(q.chart)).length > q.before).map((q) => q.chart));
        if (!worse.size) return { ...res, slits: live.length };
        for (const c of worse) slitClear(surface(c));
        live = live.filter((q) => !worse.has(q.chart));
    }
    for (const q of live) slitClear(surface(q.chart));
    return { top, of, slits: 0, parent: Int32Array.from({ length: nT }, (_, t) => t) };

    function split(cuts: { tris: number[]; o: V3; d: V3; n: V3 }[]): { top: MeshTopology; of: Int32Array; parent: Int32Array } {
        const pos = Array.from(m.pos);
        const P = (v: number): V3 => [pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]];
        // Where an edge crosses a slit: a corner close to it moves onto it, otherwise a new vertex.
        const at = new Map<number, number>();
        for (const { tris, o, d, n } of cuts) {
            const side = (v: number): number => dot(sub(P(v), o), n);
            const onHalf = (p: V3): boolean => dot(sub(p, o), d) > 0;
            for (let pass = 0; pass < 2; pass++) for (const t of tris) for (let k = 0; k < 3; k++) {
                const a = m.tri[3 * t + k], b = m.tri[3 * t + (k + 1) % 3];
                const sa = side(a), sb = side(b);
                if (!(sa * sb < 0)) continue;
                const f = sa / (sa - sb), pa = P(a), pb = P(b);
                const x: V3 = [0, 1, 2].map((i) => pa[i] + f * (pb[i] - pa[i])) as V3;
                if (!onHalf(x)) continue;
                if (pass === 0) {
                    // Snap: a corner within a tenth of the edge of the slit is moved onto it.
                    if (f < 0.1 || f > 0.9) {
                        const v = f < 0.1 ? a : b, sv = f < 0.1 ? sa : sb;
                        for (let i = 0; i < 3; i++) pos[3 * v + i] -= sv * n[i];
                    }
                    continue;
                }
                // A corner snapped in the first pass is on the slit already: no new vertex beside it.
                if (f < 0.1 || f > 0.9) continue;
                const e = key(a, b);
                if (at.has(e)) continue;
                at.set(e, pos.length / 3);
                pos.push(...x);
            }
        }

        // Every triangle with a split side is split there (neighbors in other charts too, to stay conforming).
        const tri: number[] = [], lab: number[] = [], par: number[] = [];
        for (let t = 0; t < nT; t++) {
            const v = [m.tri[3 * t], m.tri[3 * t + 1], m.tri[3 * t + 2]];
            const x = [0, 1, 2].map((k) => at.get(key(v[k], v[(k + 1) % 3])));
            const sides = [0, 1, 2].filter((k) => x[k] !== undefined);
            const push = (a: number, b: number, c: number): void => { tri.push(a, b, c); lab.push(of[t]); par.push(t); };
            if (sides.length === 0) push(v[0], v[1], v[2]);
            else if (sides.length === 1) {
                const k = sides[0], p = x[k]!;
                push(v[k], p, v[(k + 2) % 3]); push(p, v[(k + 1) % 3], v[(k + 2) % 3]);
            } else if (sides.length === 2) {
                // Two sides around one corner: that corner's triangle, and the rest in two.
                const i = sides[1] === (sides[0] + 1) % 3 ? sides[0] : sides[1];
                const p = x[i]!, q = x[(i + 1) % 3]!;
                push(p, v[(i + 1) % 3], q); push(v[i], p, q); push(v[i], q, v[(i + 2) % 3]);
            } else {
                // Three (two slits through one triangle): split about its center.
                const g = pos.length / 3;
                pushAll(pos, [0, 1, 2].map((i) => (P(v[0])[i] + P(v[1])[i] + P(v[2])[i]) / 3));
                for (let k = 0; k < 3; k++) { push(v[k], x[k]!, g); push(x[k]!, v[(k + 1) % 3], g); }
            }
        }
        const mesh: TriMesh = { pos: Float64Array.from(pos), tri: Uint32Array.from(tri) };
        return { top: topology(mesh), of: Int32Array.from(lab), parent: Int32Array.from(par) };
    }
}
