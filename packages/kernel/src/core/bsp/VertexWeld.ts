/**
 * ADR-036 — the Boolean assembly's notion of "one vertex".
 *
 * The recombined fragments share vertices only by coordinate, and the
 * two operands compute one point along different chains of plane cuts,
 * so the copies differ at the floating-point tail, or by a fraction of
 * the on-plane band. The weld gives every copy one index.
 *
 * A bare grid hash (round each coordinate to the weld tolerance) is not
 * enough: two copies a hundredth of the tolerance apart land in
 * different cells whenever a cell boundary runs between them, and the
 * assembly is then left with an edge that has no twin. So a vertex joins
 * the vertex already in its own cell (the grid rule, unchanged), or else
 * the nearest vertex of a neighboring cell lying within the tolerance.
 * Only when neither exists does it start a new one.
 *
 * A cell's index is the coordinate over the tolerance, rounded, and is
 * exact only below 2⁵³: at 1e7 with a tolerance of 1e-9 it is 1e16,
 * where doubles are 2 apart, so a neighbor's index rounds onto the
 * cell's own and two points two tolerances apart shared a cell. The grid is therefore laid from an origin near the
 * soup: the world origin when the first vertex's indices are exact there
 * (every weld before this, unchanged), else that vertex. A vertex whose
 * index is still not exact from there joins only a vertex within the
 * tolerance.
 *
 * The answer is remembered per coordinate, so a vertex asked about twice
 * gets the same index whatever was added in between;
 * {@link ./ResolveTJunctions.ts} and {@link ./AssembleBrep.ts} share one
 * weld for that reason.
 *
 * @see ./AssembleBrep.ts
 * @see ./ResolveTJunctions.ts
 */

import type { Vector3 } from '../math/linear';

/** @internal */
export interface VertexWeld {
    /** The welded index of `v`, created on first sight. */
    indexOf(v: Vector3): number;
    /** Flat `[x, y, z, …]` of the welded vertices: each is the first copy seen. */
    readonly positions: number[];
}

/**
 * A map from three numbers to a non-negative integer, by open addressing.
 *
 * Its keys compare as `Map`'s do (SameValueZero: `-0` is `0`, `NaN` is
 * `NaN`), which is also what the decimal strings the weld used to key by
 * compared as: a number's shortest round-trip string names it alone,
 * except that `-0` prints as `0`. Building those strings was most of a
 * curved Boolean's weld (the profile's `VertexWeld.indexOf`), and their
 * garbage much of its collection time.
 */
class TripleMap {
    private keys: Float64Array;
    private values: Int32Array;
    private mask: number;
    private count = 0;
    private static readonly bits = new Float64Array(1);
    private static readonly words = new Uint32Array(TripleMap.bits.buffer);

    constructor(capacity = 1024) {
        this.keys = new Float64Array(3 * capacity);
        this.values = new Int32Array(capacity).fill(-1);
        this.mask = capacity - 1;
    }

    /** SameValueZero's representative: `-0` → `0`, every `NaN` → one `NaN`. */
    private static canon(x: number): number {
        return x === x ? x + 0 : NaN;
    }

    private static mix(h: number, x: number): number {
        TripleMap.bits[0] = x;
        h = Math.imul(h ^ TripleMap.words[0], 0x9e3779b1);
        h = Math.imul((h << 13) | (h >>> 19), 0x85ebca6b);
        h = Math.imul(h ^ TripleMap.words[1], 0xc2b2ae35);
        return (h << 15) | (h >>> 17);
    }

    private slot(a: number, b: number, c: number): number {
        let h = TripleMap.mix(TripleMap.mix(TripleMap.mix(0x2545f491, a), b), c);
        h ^= h >>> 16;
        h = Math.imul(h, 0x7feb352d);
        h ^= h >>> 15;
        let i = h & this.mask;
        const keys = this.keys, values = this.values;
        while (values[i] !== -1) {
            const k = 3 * i;
            if (TripleMap.same(keys[k], a) && TripleMap.same(keys[k + 1], b) && TripleMap.same(keys[k + 2], c)) return i;
            i = (i + 1) & this.mask;
        }
        return i;
    }

    private static same(x: number, y: number): boolean {
        return x === y || (x !== x && y !== y);
    }

    get(a: number, b: number, c: number): number | undefined {
        const i = this.slot(TripleMap.canon(a), TripleMap.canon(b), TripleMap.canon(c));
        const v = this.values[i];
        return v === -1 ? undefined : v;
    }

    set(a: number, b: number, c: number, value: number): void {
        a = TripleMap.canon(a); b = TripleMap.canon(b); c = TripleMap.canon(c);
        let i = this.slot(a, b, c);
        if (this.values[i] === -1) {
            if (2 * (this.count + 1) > this.values.length) {
                this.grow();
                i = this.slot(a, b, c);
            }
            this.count++;
            this.keys[3 * i] = a; this.keys[3 * i + 1] = b; this.keys[3 * i + 2] = c;
        }
        this.values[i] = value;
    }

    private grow(): void {
        const keys = this.keys, values = this.values;
        const capacity = 2 * values.length;
        this.keys = new Float64Array(3 * capacity);
        this.values = new Int32Array(capacity).fill(-1);
        this.mask = capacity - 1;
        for (let j = 0; j < values.length; j++) {
            if (values[j] === -1) continue;
            const i = this.slot(keys[3 * j], keys[3 * j + 1], keys[3 * j + 2]);
            this.keys[3 * i] = keys[3 * j]; this.keys[3 * i + 1] = keys[3 * j + 1]; this.keys[3 * i + 2] = keys[3 * j + 2];
            this.values[i] = values[j];
        }
    }
}

/** A cell index below 2⁵², where it and its neighbors' are exact integers. */
const CELL_INDEX_EXACT = 2 ** 52;

function exactCell(c: number): boolean {
    return Math.abs(c) < CELL_INDEX_EXACT;
}

/**
 * @param epsilon Weld tolerance: the grid's cell size, and the distance
 *        within which a vertex joins one in a neighboring cell.
 * @internal
 */
export function createVertexWeld(epsilon: number): VertexWeld {
    const inv = 1 / epsilon;
    const eps2 = epsilon * epsilon;
    // The grid's origin, set from the first vertex (see the module header).
    let ox = 0, oy = 0, oz = 0;
    let originSet = false;
    const positions: number[] = [];
    // Keyed by number, not by decimal string: equal keys are the same
    // either way (see `TripleMap`), so every answer is the one the
    // string-keyed weld gave (`VertexWeld.reference.testutil.ts`).
    const byCell = new TripleMap();
    const byCoordinate = new TripleMap();

    const indexOf = (v: Vector3): number => {
        const known = byCoordinate.get(v.x, v.y, v.z);
        if (known !== undefined) return known;

        if (!originSet) {
            originSet = true;
            if (!exactCell(v.x * inv) || !exactCell(v.y * inv) || !exactCell(v.z * inv)) { ox = v.x; oy = v.y; oz = v.z; }
        }
        const ci = Math.round((v.x - ox) * inv);
        const cj = Math.round((v.y - oy) * inv);
        const ck = Math.round((v.z - oz) * inv);
        let index = byCell.get(ci, cj, ck);
        if (index !== undefined && !(exactCell(ci) && exactCell(cj) && exactCell(ck))) {
            // Not an exact cell: its index is shared by points farther apart than the tolerance.
            const dx = positions[index * 3] - v.x, dy = positions[index * 3 + 1] - v.y, dz = positions[index * 3 + 2] - v.z;
            if (dx * dx + dy * dy + dz * dz > eps2) index = undefined;
        }
        if (index === undefined) {
            let nearest = eps2;
            for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
                if (di === 0 && dj === 0 && dk === 0) continue;
                const other = byCell.get(ci + di, cj + dj, ck + dk);
                if (other === undefined) continue;
                const dx = positions[other * 3] - v.x;
                const dy = positions[other * 3 + 1] - v.y;
                const dz = positions[other * 3 + 2] - v.z;
                const d2 = dx * dx + dy * dy + dz * dz;
                if (d2 <= nearest) { nearest = d2; index = other; }
            }
        }
        if (index === undefined) {
            index = positions.length / 3;
            positions.push(v.x, v.y, v.z);
            if (byCell.get(ci, cj, ck) === undefined) byCell.set(ci, cj, ck, index);
        }
        byCoordinate.set(v.x, v.y, v.z, index);
        return index;
    };

    return { indexOf, positions };
}
