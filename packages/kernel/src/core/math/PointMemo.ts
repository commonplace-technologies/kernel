/**
 * Points of a 2D function kept by parameter, packed in typed arrays: a
 * parameter `s` and its point `(x, y)` in one open-addressed table,
 * three numbers a slot, with no object per point. A loop piece read by
 * evaluation (`FaceModelCache.memoPiece`) keeps tens of thousands of
 * points, where a `Map` of tuples held some hundred bytes each.
 *
 * Keys compare as a `Map`'s do (SameValueZero: `-0` is `0`, `NaN` is
 * `NaN`). The table grows by doubling; {@link PointMemo.set} past `cap`
 * points keeps nothing.
 * @internal
 */
export class PointMemo {
    private keys = new Float64Array(INITIAL_SLOTS);
    private xy = new Float64Array(2 * INITIAL_SLOTS);
    private used = new Uint8Array(INITIAL_SLOTS);
    private n = 0;
    private readonly cap: number;

    constructor(cap: number) {
        this.cap = cap;
    }

    /** Points kept. */
    get size(): number {
        return this.n;
    }

    /** The point kept at `s` as a new tuple, or `undefined`. */
    get(s: number): [number, number] | undefined {
        const i = this.find(s);
        return this.used[i] ? [this.xy[2 * i], this.xy[2 * i + 1]] : undefined;
    }

    /** Keep `(x, y)` at `s` (a new key only while fewer than `cap` are kept); whether it was kept. */
    set(s: number, x: number, y: number): boolean {
        let i = this.find(s);
        if (!this.used[i]) {
            if (this.n >= this.cap) return false;
            if (2 * (this.n + 1) > this.keys.length) { this.grow(); i = this.find(s); }
            this.used[i] = 1;
            this.keys[i] = s;
            this.n++;
        }
        this.xy[2 * i] = x;
        this.xy[2 * i + 1] = y;
        return true;
    }

    /** The slot holding `s`, or the empty slot where it would go. */
    private find(s: number): number {
        const mask = this.keys.length - 1;
        let i = hashOf(s) & mask;
        while (this.used[i]) {
            const k = this.keys[i];
            if (k === s || (k !== k && s !== s)) return i;
            i = (i + 1) & mask;
        }
        return i;
    }

    private grow(): void {
        const { keys, xy, used } = this;
        this.keys = new Float64Array(2 * keys.length);
        this.xy = new Float64Array(2 * xy.length);
        this.used = new Uint8Array(2 * used.length);
        this.n = 0;
        for (let i = 0; i < keys.length; i++) if (used[i]) this.set(keys[i], xy[2 * i], xy[2 * i + 1]);
    }
}

/** Slots a new table starts with (a power of two). */
const INITIAL_SLOTS = 64;

const F64 = new Float64Array(1);
const U32 = new Uint32Array(F64.buffer);

/** A hash of `s`'s bits, `-0` as `0` (as a `Map` keys them). */
function hashOf(s: number): number {
    F64[0] = s === 0 ? 0 : s;
    let h = Math.imul(U32[0] ^ 0x811c9dc5, 0x01000193);
    h = Math.imul(h ^ U32[1], 0x01000193);
    return (h ^ (h >>> 15)) >>> 0;
}
