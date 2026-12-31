/**
 * The weld of imported points, shared by the builder
 * (`buildFromImportIR.ts`) and the `.3dm` reader's snap (ADR-041
 * amendment 2026-10-20). It replaced rounding each coordinate to a grid
 * of the band, which is not transitive: two points a hair apart either
 * side of a cell boundary stayed apart, and two almost a band apart in
 * one cell were joined, so a crack could open at any band.
 * @internal
 */

import { hypot3 } from '../../math/hypot';
import type { ImportDefinition, Vec3 } from './ImportIR';
import { pushAll } from '../../lists';

/**
 * For each of the points in `coords` (three numbers each), the index of
 * the point that stands for it. Points within `band` of each other are
 * one, transitively: union-find, each point tested against those of its
 * own cell and the 26 around it in a grid of cells `band` wide. A set is
 * stood for by its first point. `moved` counts the distinct positions
 * that were welded onto another.
 * @internal
 */
export function weldPoints(coords: ArrayLike<number>, band: number): { rep: Int32Array; moved: number } {
    const n = coords.length / 3;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (i: number): number => {
        while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
        return i;
    };
    // The lower root wins, so a set's root is its first point.
    const union = (a: number, b: number): void => {
        const ra = find(a), rb = find(b);
        if (ra < rb) parent[rb] = ra; else if (rb < ra) parent[ra] = rb;
    };
    const exact = new Map<string, number>();
    const cells = new Map<string, number[]>();
    const distinct = new Uint8Array(n);
    const b2 = band * band;
    for (let i = 0; i < n; i++) {
        const x = coords[i * 3], y = coords[i * 3 + 1], z = coords[i * 3 + 2];
        const key = `${x},${y},${z}`;
        const same = exact.get(key);
        if (same !== undefined) { union(same, i); continue; }
        exact.set(key, i);
        distinct[i] = 1;
        if (!(band > 0)) continue;
        const cx = Math.floor(x / band), cy = Math.floor(y / band), cz = Math.floor(z / band);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
            for (const j of cells.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
                const ex = coords[j * 3] - x, ey = coords[j * 3 + 1] - y, ez = coords[j * 3 + 2] - z;
                if (ex * ex + ey * ey + ez * ez <= b2) union(i, j);
            }
        }
        const own = `${cx},${cy},${cz}`;
        const list = cells.get(own);
        if (list) list.push(i); else cells.set(own, [i]);
    }
    const rep = new Int32Array(n);
    let moved = 0;
    for (let i = 0; i < n; i++) {
        rep[i] = find(i);
        if (distinct[i] && rep[i] !== i) moved++;
    }
    return { rep, moved };
}

/**
 * Each point's id, in the order `toSoup` lists the points, when every face
 * that has a normal gives its corners' ids (`ImportFace.ids`); else null,
 * and the points are joined by position.
 */
function pointIds(def: ImportDefinition, normals: readonly Vec3[]): Int32Array | null {
    const out: number[] = [];
    for (let fi = 0; fi < def.faces.length; fi++) {
        const n = normals[fi];
        if (hypot3(n[0], n[1], n[2]) === 0) continue;
        const f = def.faces[fi];
        const count = f.outer.length + (f.holes ?? []).reduce((k, h) => k + h.length, 0);
        if (!f.ids || f.ids.length !== count) return null;
        pushAll(out, f.ids);
    }
    return Int32Array.from(out);
}

/** Each point's first point with its id: {@link weldPoints}'s result, joined by id. */
function joinByIds(ids: Int32Array): { rep: Int32Array; moved: number } {
    const first = new Map<number, number>();
    const rep = new Int32Array(ids.length);
    for (let i = 0; i < ids.length; i++) {
        const f = first.get(ids[i]);
        if (f === undefined) first.set(ids[i], i);
        rep[i] = f ?? i;
    }
    return { rep, moved: 0 };
}

/**
 * The builder's join of a definition's points (`coords`, three numbers
 * each, in the order `toSoup` lists them; `normals` each face's): by the
 * ids its faces give (`ImportFace.ids`) when every face with a normal
 * gives them, so two corners at one point with different ids stay apart;
 * else by position, within `band` ({@link weldPoints}).
 * @internal
 */
export function joinSourcePoints(def: ImportDefinition, normals: readonly Vec3[], coords: ArrayLike<number>, band: number): { rep: Int32Array; moved: number } {
    const ids = pointIds(def, normals);
    return ids ? joinByIds(ids) : weldPoints(coords, band);
}
