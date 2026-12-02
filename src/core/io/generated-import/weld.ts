/**
 * The weld of imported points, shared by the builder
 * (`buildFromImportIR.ts`) and the `.3dm` reader's snap (ADR-041
 * amendment 2026-10-20). It replaced rounding each coordinate to a grid
 * of the band, which is not transitive: two points a hair apart either
 * side of a cell boundary stayed apart, and two almost a band apart in
 * one cell were joined, so a crack could open at any band.
 * @internal
 */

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
