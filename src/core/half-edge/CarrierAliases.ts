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
 * The ratio of the release band to the join band. Not yet a public setting
 * (its name waits on the owner); tests set it here.
 * @internal
 */
export function aliasReleaseRatio(): number { return releaseRatio; }

/**
 * Set {@link aliasReleaseRatio}; `undefined` restores the default. A ratio
 * below 1 is read as 1 (release can never come before join).
 * @internal
 */
export function setAliasReleaseRatio(ratio: number | undefined): void {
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

/**
 * Settle the alias classes of `out` (the carriers after an edit), from the
 * classes `prior` gives each carrier before it. `age` orders carriers
 * eldest first. Returns the carriers with `alias` set on every member of
 * a class of two or more, and cleared on every other.
 * @internal
 */
export function stickAliases(
    out: ReadonlyMap<string, Carrier>,
    prior: (id: string) => string | undefined,
    age: ReadonlyMap<string, number>,
    band: number,
): Map<string, Carrier> {
    const release = band * releaseRatio;
    const cos = Math.cos(toleranceContext.angular);
    const rank = (id: string): number => age.get(id) ?? Number.MAX_SAFE_INTEGER;
    const live: PlaneCarrier[] = [];
    for (const c of out.values()) if (c.kind === 'plane' && !c.ghost && c.into === undefined) live.push(c);
    const elderFirst = (a: PlaneCarrier, b: PlaneCarrier): boolean => rank(a.id) < rank(b.id) || (rank(a.id) === rank(b.id) && a.id < b.id);
    live.sort((a, b) => (elderFirst(a, b) ? -1 : elderFirst(b, a) ? 1 : 0));
    const byId = new Map(live.map((c) => [c.id, c]));

    // Each class: its root and the offsets of its members from the root's plane.
    interface Class { root: PlaneCarrier; members: PlaneCarrier[]; lo: number; hi: number }
    const classOf = new Map<PlaneCarrier, Class>();

    // 1. The classes as they were, less what parted from them.
    const priorClasses = new Map<string, PlaneCarrier[]>();
    for (const c of live) {
        const r = prior(c.id);
        if (r === undefined) continue;
        const l = priorClasses.get(r);
        if (l) l.push(c); else priorClasses.set(r, [c]);
    }
    for (const [r, members] of priorClasses) {
        // The root stays while it is live; else the eldest member left takes its place.
        const root = byId.get(r) ?? members[0];
        let kept = members
            .map((m) => ({ m, d: m === root ? 0 : offsetFrom(root, m, cos) }))
            .filter((x): x is { m: PlaneCarrier; d: number } => x.d !== null && Math.abs(x.d) <= release);
        // No creep: the farthest from the root leaves until the spread fits.
        kept.sort((a, b) => Math.abs(a.d) - Math.abs(b.d));
        while (kept.length > 1) {
            const ds = kept.map((x) => x.d);
            if (Math.max(...ds) - Math.min(...ds) <= release) break;
            kept = kept.slice(0, -1);
        }
        if (kept.length < 2) continue;
        const k: Class = { root, members: kept.map((x) => x.m), lo: Math.min(...kept.map((x) => x.d)), hi: Math.max(...kept.map((x) => x.d)) };
        for (const m of k.members) classOf.set(m, k);
    }

    // 2. Joins at the weld, eldest first.
    const grid = new PlaneGrid(Math.max(2 * Math.sin(toleranceContext.angular), UNIT_ZERO), Math.max(band, TINY));
    for (const c of live) grid.add(c);
    const single = (c: PlaneCarrier): Class => {
        let k = classOf.get(c);
        if (!k) { k = { root: c, members: [c], lo: 0, hi: 0 }; classOf.set(c, k); }
        return k;
    };
    for (const c of live) {
        for (const o of grid.near(c)) {
            const d = offsetFrom(c, o, cos);
            if (d === null || Math.abs(d) > band) continue;
            const kc = single(c), ko = single(o);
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
    const result = new Map(out);
    for (const c of out.values()) {
        if (c.kind !== 'plane') continue;
        const k = byId.has(c.id) ? classOf.get(c) : undefined;
        const alias = k && k.members.length > 1 ? k.root.id : undefined;
        if (alias === c.alias) continue;
        const { alias: _old, ...rest } = c;
        void _old;
        result.set(c.id, alias === undefined ? rest : { ...rest, alias });
    }
    return result;
}
