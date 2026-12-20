/**
 * ADR-310: alias classes that stick. Two live plane carriers within the
 * weld of one another join one class; once joined they stay together until
 * they part by more than the release band (the weld times a ratio the host
 * can set), the way a Schmitt trigger holds its state between two
 * thresholds. The eldest carrier of a class is its root: its plane is the
 * one the others are held to.
 *
 * Three rules:
 * - **Join at the weld.** Two carriers whose planes lie within the weld of
 *   one another (facing either way) join, with their classes.
 * - **Release past the band.** A member farther than the release band from
 *   its root's plane leaves its class, alone.
 * - **No creep.** A class's spread (its members' farthest offsets from its
 *   root's plane, on both sides) never exceeds the release band: a member
 *   that would widen it past that leaves, and two classes that would join
 *   past it do not. Chained aliases cannot walk a plane away by small steps.
 *
 * Ghosts and carriers merged `into` another belong to no class.
 * @internal
 */
import { toleranceContext } from '../ToleranceContext';
import { TINY, UNIT_ZERO } from '../math/tolerances/basis';
import type { Carrier, PlaneCarrier } from './CarrierTable';

/** ADR-310 D2's starting point: release at twice the join band. */
const DEFAULT_RELEASE_RATIO = 2;
let releaseRatio = DEFAULT_RELEASE_RATIO;

/**
 * How long a class holds: the ratio of the release band to the join band
 * (ADR-310 D2). Not public yet; tests set it here.
 * @internal
 */
export function aliasHoldRatio(): number { return releaseRatio; }

/**
 * Set {@link aliasHoldRatio}; `undefined` restores the default. A ratio
 * below 1 is read as 1 (release can never come before join).
 * @internal
 */
export function setAliasHoldRatio(ratio: number | undefined): void {
    releaseRatio = ratio === undefined || !Number.isFinite(ratio) ? DEFAULT_RELEASE_RATIO : Math.max(1, ratio);
}

/** `+1` when `b` faces `a`'s way, `-1` when it faces the other, `0` when the two are not parallel. */
function way(a: PlaneCarrier, b: PlaneCarrier, cos: number): 1 | -1 | 0 {
    const dot = a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2];
    return dot >= cos ? 1 : dot <= -cos ? -1 : 0;
}

/** `b`'s offset from `a`'s plane, along `a`'s normal; `null` when the two are not parallel. */
function offsetFrom(a: PlaneCarrier, b: PlaneCarrier, cos: number): number | null {
    const w = way(a, b, cos);
    return w === 0 ? null : w * b.offset - a.offset;
}

/**
 * A grid of live planes by normal and offset, each entered both ways
 * round, so two planes within `band` of one another, facing either way,
 * meet in neighboring cells.
 */
class PlaneGrid {
    private readonly cells = new Map<string, PlaneCarrier[]>();
    private readonly normalCell: number;
    private readonly offsetCell: number;
    constructor(normalCell: number, offsetCell: number) { this.normalCell = normalCell; this.offsetCell = offsetCell; }

    private key(n: readonly number[], d: number, dx = 0, dy = 0, dz = 0, dd = 0): string {
        return `${Math.floor(n[0] / this.normalCell) + dx},${Math.floor(n[1] / this.normalCell) + dy},${Math.floor(n[2] / this.normalCell) + dz},${Math.floor(d / this.offsetCell) + dd}`;
    }

    add(c: PlaneCarrier): void {
        for (const s of [1, -1]) {
            const k = this.key([s * c.normal[0], s * c.normal[1], s * c.normal[2]], s * c.offset);
            const l = this.cells.get(k);
            if (l) l.push(c); else this.cells.set(k, [c]);
        }
    }

    *near(c: PlaneCarrier): Iterable<PlaneCarrier> {
        const seen = new Set<PlaneCarrier>([c]);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dd = -1; dd <= 1; dd++) {
            for (const o of this.cells.get(this.key(c.normal, c.offset, dx, dy, dz, dd)) ?? []) {
                if (seen.has(o)) continue;
                seen.add(o);
                yield o;
            }
        }
    }
}

/** Above this many plane pairs, the joins look candidates up in a {@link PlaneGrid} instead of reading every plane. */
const SCAN_PAIRS = 1 << 22;

/** The farthest apart two of `ds` are. */
function spreadOf(ds: readonly number[]): number {
    let lo = Infinity, hi = -Infinity;
    for (const d of ds) { lo = Math.min(lo, d); hi = Math.max(hi, d); }
    return hi - lo;
}

/** A class: its root, its members, and their farthest offsets from the root's plane on either side. */
interface AliasClass { root: PlaneCarrier; members: PlaneCarrier[]; lo: number; hi: number }

/**
 * Settle the alias classes of `out` (the carriers after an edit), from the
 * classes `prior` gives each carrier before it. `age` orders carriers
 * eldest first. A carrier `settled` says is as it was when its class was
 * last settled (same plane) is not tried for a join again: only the
 * carriers an edit changed, and those that left a class, are, so an edit
 * costs what it changed, not the model. Writes `alias` on every member of
 * a class of two or more, and clears it on every other, into `into`
 * (a copy of `out` unless given), and returns it.
 * @internal
 */
export function stickAliases(
    out: ReadonlyMap<string, Carrier>,
    prior: (id: string) => string | undefined,
    age: ReadonlyMap<string, number> | ((id: string) => number),
    band: number,
    settled: (c: PlaneCarrier) => boolean = () => false,
    into: Map<string, Carrier> = new Map(out),
): Map<string, Carrier> {
    const release = band * releaseRatio;
    const cos = Math.cos(toleranceContext.angular);
    const rank = typeof age === 'function' ? age : (id: string): number => age.get(id) ?? Number.MAX_SAFE_INTEGER;
    const elderFirst = (a: PlaneCarrier, b: PlaneCarrier): boolean => rank(a.id) < rank(b.id) || (rank(a.id) === rank(b.id) && a.id < b.id);
    const order = (a: PlaneCarrier, b: PlaneCarrier): number => (elderFirst(a, b) ? -1 : elderFirst(b, a) ? 1 : 0);
    const live: PlaneCarrier[] = [];
    const byId = new Map<string, PlaneCarrier>();
    for (const c of out.values()) {
        if (c.kind === 'plane' && !c.ghost && c.into === undefined) { live.push(c); byId.set(c.id, c); }
    }
    const classOf = new Map<PlaneCarrier, AliasClass>();
    const unsettled = new Set<PlaneCarrier>();
    for (const c of live) if (!settled(c)) unsettled.add(c);

    // 1. The classes as they were, less what parted from them.
    const priorClasses = new Map<string, PlaneCarrier[]>();
    for (const c of live) {
        const r = prior(c.id);
        if (r === undefined) continue;
        const l = priorClasses.get(r);
        if (l) l.push(c); else priorClasses.set(r, [c]);
    }
    for (const [r, members] of priorClasses) {
        const was = byId.get(r);
        // A class none of whose members the edit moved stands as it was:
        // its spread is read only if a join asks for it.
        if (was !== undefined && members.every(settled)) {
            const k: AliasClass = { root: was, members, lo: NaN, hi: NaN };
            if (members.length > 1) for (const m of members) classOf.set(m, k);
            continue;
        }
        // The root stays while it is live; else the eldest member left takes its place.
        members.sort(order);
        let root = was ?? members[0];
        // A root the edit moved off the class's plane leaves it alone: the
        // eldest member still where it was holds the class (else moving the
        // root of a class of thousands would break it into thousands, each
        // tried for a join again).
        if (!settled(root)) {
            const anchor = members.find((m) => m !== root && settled(m));
            const d = anchor ? offsetFrom(anchor, root, cos) : 0;
            if (anchor && (d === null || Math.abs(d) > release)) root = anchor;
        }
        const offsets = members.map((m) => ({ m, d: m === root ? 0 : offsetFrom(root, m, cos) }));
        const inBand = offsets.filter((x): x is { m: PlaneCarrier; d: number } => x.d !== null && Math.abs(x.d) <= release);
        let kept = inBand;
        if (kept.length > 1 && spreadOf(kept.map((x) => x.d)) > release) {
            // No creep: the farthest from the root leaves until the spread fits.
            kept = [...kept].sort((a, b) => Math.abs(a.d) - Math.abs(b.d));
            while (kept.length > 1 && spreadOf(kept.map((x) => x.d)) > release) kept = kept.slice(0, -1);
        }
        // A member that left is tried for a join again.
        if (kept.length < members.length) {
            const stays = new Set(kept.length < 2 ? [] : kept.map((x) => x.m));
            for (const m of members) if (!stays.has(m)) unsettled.add(m);
        }
        if (kept.length < 2) continue;
        let lo = Infinity, hi = -Infinity;
        for (const x of kept) { lo = Math.min(lo, x.d); hi = Math.max(hi, x.d); }
        const k: AliasClass = { root, members: kept.map((x) => x.m), lo, hi };
        for (const m of k.members) classOf.set(m, k);
    }
    /** A class's spread, read from its members' offsets the first time a join asks. */
    const bounds = (k: AliasClass): AliasClass => {
        if (!Number.isNaN(k.lo)) return k;
        let lo = 0, hi = 0;
        for (const m of k.members) {
            const d = m === k.root ? 0 : offsetFrom(k.root, m, cos) ?? 0;
            lo = Math.min(lo, d); hi = Math.max(hi, d);
        }
        k.lo = lo; k.hi = hi;
        return k;
    };

    // 2. Joins at the weld, eldest first, of the carriers not settled.
    const tried = [...unsettled].sort(order);
    let grid: PlaneGrid | null = null;
    const candidates = (c: PlaneCarrier): PlaneCarrier[] => {
        let pool: Iterable<PlaneCarrier> = live;
        if (tried.length * live.length > SCAN_PAIRS) {
            if (!grid) {
                grid = new PlaneGrid(Math.max(2 * Math.sin(toleranceContext.angular), UNIT_ZERO), Math.max(band, TINY));
                for (const p of live) grid.add(p);
            }
            pool = grid.near(c);
        }
        const near: PlaneCarrier[] = [];
        const kc = classOf.get(c);
        for (const o of pool) {
            if (o === c || (kc !== undefined && classOf.get(o) === kc)) continue;
            const d = offsetFrom(c, o, cos);
            if (d !== null && Math.abs(d) <= band) near.push(o);
        }
        return near.sort(order);
    };
    const single = (c: PlaneCarrier): AliasClass => {
        let k = classOf.get(c);
        if (!k) { k = { root: c, members: [c], lo: 0, hi: 0 }; classOf.set(c, k); }
        return k;
    };
    for (const c of tried) {
        for (const o of candidates(c)) {
            const kc = bounds(single(c)), ko = bounds(single(o));
            if (kc === ko) continue;
            const [elder, younger] = elderFirst(kc.root, ko.root) ? [kc, ko] : [ko, kc];
            const shift = offsetFrom(elder.root, younger.root, cos);
            if (shift === null) continue;
            const w = way(elder.root, younger.root, cos);
            const lo = Math.min(elder.lo, shift + (w > 0 ? younger.lo : -younger.hi));
            const hi = Math.max(elder.hi, shift + (w > 0 ? younger.hi : -younger.lo));
            if (hi - lo > release) continue;
            elder.members.push(...younger.members);
            elder.lo = lo;
            elder.hi = hi;
            for (const m of younger.members) classOf.set(m, elder);
        }
    }

    // 3. Write the classes.
    for (const c of out.values()) {
        if (c.kind !== 'plane') continue;
        const k = byId.has(c.id) ? classOf.get(c) : undefined;
        const alias = k && k.members.length > 1 ? k.root.id : undefined;
        if (alias === c.alias) continue;
        const { alias: _old, ...rest } = c;
        void _old;
        into.set(c.id, alias === undefined ? rest : { ...rest, alias });
    }
    return into;
}
