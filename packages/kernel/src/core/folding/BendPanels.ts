/**
 * ADR-123 phase 3 — bending panels. A panel with four or more corners is
 * rigid to the solver, so a pattern of quads (or the closed vertices a
 * quad mesh makes) often cannot move at all. Bending splits each such
 * panel into triangles along diagonals that are creases to the solver but
 * edges nowhere else (**virtual creases**, Tachi 2009 §4: "triangulated
 * panels"). Each starts flat; a fold may turn it. The Fold verb then
 * makes every virtual crease that turned a real edge, and leaves the
 * others out, so a panel that did not bend stays one face.
 *
 * Pure arithmetic on the arrays {@link readFoldSheet} reads: the vertices
 * are the sheet's own (a diagonal joins two corners), and only panels,
 * creases and the rings round interior vertices are rebuilt.
 *
 * @module
 */
import { earcut } from '../math/earcut';
import type { FoldCrease, FoldRingEntry, FoldSheet } from './FoldSheet';
import * as libm from '../math/fdlibm';

/**
 * Whether `sheet` has a panel that bending would split: four corners or
 * more, on a sheet with no holes.
 * @internal
 */
export function canBend(sheet: FoldSheet): boolean {
    // A sheet with holes folds rigid: splitting its
    // panels would have to carry the loops round its holes along.
    if (sheet.holeLoops?.length || sheet.panelHoles?.some((h) => h.length > 0)) return false;
    // Nor does one with a curved side: its panels' corners are not their shape.
    if (sheet.panelCurvedEdges?.some((e) => e.length > 0)) return false;
    return sheet.panelVertices.some((loop) => loop.length > 3);
}

/**
 * The id a virtual crease is known by: never an edge's.
 * @internal
 */
export function virtualCreaseId(faceId: string, a: string, b: string): string {
    return a < b ? `virtual:${faceId}:${a}:${b}` : `virtual:${faceId}:${b}:${a}`;
}

/**
 * `sheet` with every panel of four corners or more split into triangles,
 * their diagonals virtual creases (`FoldCrease.virtual`). A sub-panel keeps
 * its face's id in `panelIds`, so a face id names the first triangle of
 * its face. The sheet unchanged when nothing needs splitting.
 * @internal
 */
export function bendSheet(sheet: FoldSheet): FoldSheet {
    if (!canBend(sheet)) return sheet;
    const p = sheet.positions;
    const panelIds: string[] = [];
    const panelVertices: number[][] = [];
    const normals: number[] = [];
    /** For each source panel, its triangles' new indices (one for a triangle). */
    const parts: number[][] = [];
    const virtual: { a: number; b: number; panel: number }[] = [];

    sheet.panelVertices.forEach((loop, k) => {
        const n = [sheet.panelNormals[k * 3], sheet.panelNormals[k * 3 + 1], sheet.panelNormals[k * 3 + 2]];
        const push = (tri: readonly number[]) => {
            panelIds.push(sheet.panelIds[k]);
            panelVertices.push([...tri]);
            normals.push(n[0], n[1], n[2]);
            return panelIds.length - 1;
        };
        if (loop.length <= 3) { parts.push([push(loop)]); return; }
        const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
        const [u, v] = az >= ax && az >= ay ? [0, 1] : ax >= ay ? [1, 2] : [0, 2];
        const flat: number[] = [];
        for (const i of loop) flat.push(p[i * 3 + u], p[i * 3 + v]);
        const t = earcut(flat);
        const mine: number[] = [];
        const onOutline = new Set(loop.map((a, i) => pair(a, loop[(i + 1) % loop.length])));
        const diagonals = new Set<string>();
        for (let i = 0; i < t.length; i += 3) {
            // Each triangle wound as its panel is (counter-clockwise about the normal).
            const tri = windAs([loop[t[i]], loop[t[i + 1]], loop[t[i + 2]]], n, p);
            mine.push(push(tri));
            for (let e = 0; e < 3; e++) {
                const a = tri[e], b = tri[(e + 1) % 3];
                const key = pair(a, b);
                if (!onOutline.has(key) && !diagonals.has(key)) {
                    diagonals.add(key);
                    virtual.push({ a, b, panel: k });
                }
            }
        }
        parts.push(mine);
    });

    /** The new panel of source panel `k` that has the side `a`→`b` (as it winds). */
    const sideOf = (k: number, a: number, b: number): number => {
        for (const t of parts[k]) {
            const tri = panelVertices[t];
            for (let e = 0; e < 3; e++) if (tri[e] === a && tri[(e + 1) % 3] === b) return t;
        }
        return -1;
    };

    // Real creases: the same edges, between the triangles that hold them.
    // `out` has the edge start → end in its loop; `in` has it end → start.
    const creases: FoldCrease[] = sheet.creases.map((c) => ({
        ...c,
        out: sideOf(c.out, c.start, c.end),
        in: sideOf(c.in, c.end, c.start),
    }));
    const creaseByEdge = new Map(sheet.creaseByEdge);
    // Virtual creases: start → end as the triangle on its left winds it.
    const virtualAt = new Map<string, number>();
    for (const { a, b, panel } of virtual) {
        const out = sideOf(panel, a, b);
        const inn = sideOf(panel, b, a);
        const edgeId = virtualCreaseId(sheet.panelIds[panel], sheet.vertexIds[a], sheet.vertexIds[b]);
        virtualAt.set(pair(a, b), creases.length);
        creaseByEdge.set(edgeId, creases.length);
        creases.push({ edgeId, start: a, end: b, out, in: inn, angle0: 0, virtual: true });
    }

    // Rings: at an interior vertex, each panel's diagonals join the ring
    // between the two creases that bound the panel there.
    const rings: FoldRingEntry[][] = sheet.rings.map((ring, r) => {
        const v = sheet.interior[r];
        const out: FoldRingEntry[] = [];
        ring.forEach((entry, k) => {
            const next = ring[(k + 1) % ring.length];
            const from = far(sheet.creases[entry.crease], v);
            const to = far(sheet.creases[next.crease], v);
            const panel = entry.after;
            // The edges from v inside this panel, from `from` round to `to`.
            const fans = [...virtual.filter((d) => d.panel === panel && (d.a === v || d.b === v)).map((d) => (d.a === v ? d.b : d.a))];
            const order = sweep(sheet, panel, v, from, to, fans);
            const seq = [from, ...order, to];
            for (let i = 0; i < seq.length - 1; i++) {
                const crease = i === 0 ? creases[entry.crease] : creases[virtualAt.get(pair(v, seq[i]))!];
                const index = i === 0 ? entry.crease : virtualAt.get(pair(v, seq[i]))!;
                out.push({ crease: index, dir: crease.start === v ? 1 : -1, after: triangleWith(parts[panel], panelVertices, v, seq[i], seq[i + 1]) });
            }
        });
        return out;
    });

    return {
        ...sheet,
        panelIds,
        panelVertices,
        panelHoles: panelVertices.map(() => []),
        panelCurvedEdges: panelVertices.map(() => []),
        panelFill: panelVertices.map(() => null),
        panelNormals: Float64Array.from(normals),
        creases,
        creaseByEdge,
        rings,
    };
}

const pair = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);

const far = (c: FoldCrease, v: number) => (c.start === v ? c.end : c.start);

/** `tri` wound counter-clockwise about `n`. */
function windAs(tri: number[], n: readonly number[], p: Float64Array): number[] {
    const [a, b, c] = tri;
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const along = (uy * vz - uz * vy) * n[0] + (uz * vx - ux * vz) * n[1] + (ux * vy - uy * vx) * n[2];
    return along >= 0 ? tri : [a, c, b];
}

/**
 * The corners `fans` (each joined to `v` by a diagonal of `panel`) in the
 * order a turn about `v` from `from` to `to` through the panel meets them.
 */
function sweep(sheet: FoldSheet, panel: number, v: number, from: number, to: number, fans: number[]): number[] {
    if (fans.length < 2) return fans;
    const p = sheet.positions;
    const n = [sheet.panelNormals[panel * 3], sheet.panelNormals[panel * 3 + 1], sheet.panelNormals[panel * 3 + 2]];
    const dir = (w: number) => [p[w * 3] - p[v * 3], p[w * 3 + 1] - p[v * 3 + 1], p[w * 3 + 2] - p[v * 3 + 2]];
    const x = dir(from);
    const y = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
    /** Angle from `from`, counter-clockwise about the normal, in [0, 2π). */
    const angle = (w: number) => {
        const d = dir(w);
        const a = libm.atan2(d[0] * y[0] + d[1] * y[1] + d[2] * y[2], d[0] * x[0] + d[1] * x[1] + d[2] * x[2]);
        return a < 0 ? a + 2 * Math.PI : a;
    };
    // The panel lies counter-clockwise of `from` when `to` is the last met
    // going that way; otherwise the turn runs clockwise.
    const ccw = fans.every((w) => angle(w) < angle(to));
    return [...fans].sort((a, b) => (ccw ? angle(a) - angle(b) : angle(b) - angle(a)));
}

/** The triangle among `tris` with corners `v`, `a` and `b`. */
function triangleWith(tris: readonly number[], panelVertices: readonly (readonly number[])[], v: number, a: number, b: number): number {
    for (const t of tris) {
        const tri = panelVertices[t];
        if (tri.includes(v) && tri.includes(a) && tri.includes(b)) return t;
    }
    return tris[0];
}
