/**
 * ADR-026 §4c.4.1 — the self-loop side rule: which half of a SELF-LOOP
 * `surface-trim` walks the trim forward. Moved off the first-paint path
 * in slice 4c-7 (it grew the host-patch and bump-wall rules); the eager
 * `DevelopedArcCore.selfLoopTrimForward` delegates here through the
 * registry.
 * @internal
 */
import type { Face, HalfEdge } from './HalfEdgeMesh';

/**
 * True iff `he` lies on one of its face's INNER loops. Bounded walk.
 * @internal
 */
export function isInnerLoopMember(he: HalfEdge): boolean {
    const face = he.face;
    if (!face || face.innerLoops.length === 0) return false;
    for (const start of face.innerLoops) {
        let h: HalfEdge | null = start;
        let steps = 0;
        do {
            if (h === he) return true;
            h = h.next;
        } while (h && h !== start && ++steps < 4096);
    }
    return false;
}

/**
 * ADR-026 §4c.4.1 — which half of a SELF-LOOP `surface-trim` walks the
 * trim forward (in the direction of the sweep). The endpoint comparison
 * every other curve uses ties on a self-loop (origin = destination) and
 * used to resolve `forward` for BOTH halves.
 *
 * Rule: a half-edge walks forward iff its face is the INSIDE of the ring.
 *
 *  1. Exactly one side's face is the rail host (`hostFaceId`): that side
 *     is the outside (the ring is a hole in it) and walks in reverse;
 *     unless the ring is that face's outline (a decal copied without its
 *     wall, `DuplicateEntities.ts`), when it is the inside.
 *  2. Otherwise (neither or both sides are the rail host — a nested
 *     decal on a `host-patch` disc, 4c-3+), exactly one side holds the
 *     ring as an INNER loop: that side is the outside.
 *  2b. ADR-026 4c-X — otherwise exactly one side holds the ring alone as
 *     its outline (the other passes it in a longer loop: a ring touched
 *     at its corner by another circle): that side is the inside.
 *  3. ADR-026 4c-7 — otherwise exactly one side is a `host-patch` face
 *     (the cap of an Offset bump): that side is the inside.
 *  4. ADR-026 4c-7 — otherwise the sense PROPAGATES through the bump's
 *     side wall: a `ruled` face whose two rails are trims (the wall of a
 *     bump) pairs `railA(u)` with `railB(1 − u)`, so its two rails walk
 *     the ring in opposite senses. Crossing the wall to its other rail and
 *     then to that rail's twin (the next face up or down a stack of bumps)
 *     reaches a pair rules 1–3 decide. Bounded by
 *     {@link SIDE_RULE_MAX_HOPS}.
 *
 * Each test differs between the two halves whenever it decides, and the
 * answer is computed once for the half with the smaller id and negated
 * for its twin, so the rule is antisymmetric by construction. Returns
 * `null` when nothing decides — validator rule 15(g) reports that state.
 * @internal
 */
export function trimSideForward(he: HalfEdge): boolean | null {
    const twin = he.twin;
    if (he.curve.type !== 'surface-trim' || !twin) return null;
    if (twin.id < he.id) {
        const t = trimSense(twin);
        return t === null ? null : !t;
    }
    return trimSense(he);
}

/** Hop cap for the side rule's wall propagation (rule 4) — a bump stack
 * this deep is not authorable; the cap only bounds a corrupt cycle. */
const SIDE_RULE_MAX_HOPS = 64;

/** Rules 1–3 on one self-loop pair. */
function pairSense(he: HalfEdge, twin: HalfEdge, hostFaceId: string): boolean | null {
    const thisHost = he.face?.id === hostFaceId;
    const twinHost = twin.face?.id === hostFaceId;
    if (thisHost !== twinHost) {
        // The host holds the ring as its outline (a decal copied without
        // its wall is the piece of the wall it covers): that side is the inside.
        const hostHalf = thisHost ? he : twin;
        return hostHalf.face?.outerLoop === hostHalf ? thisHost : !thisHost;
    }
    const thisInner = isInnerLoopMember(he);
    const twinInner = isInnerLoopMember(twin);
    if (thisInner !== twinInner) return !thisInner;
    // A ring that is one side's whole outline, and on the other side part
    // of a longer loop (a ring touched at its corner by another, ADR-026
    // 4c-X: the crescent's outline passes the corner twice): the side it
    // bounds alone is the inside.
    const thisAlone = he.face?.outerLoop === he && he.next === he;
    const twinAlone = twin.face?.outerLoop === twin && twin.next === twin;
    if (thisAlone !== twinAlone) return thisAlone;
    const thisPatch = he.face?.surface.kind === 'host-patch';
    const twinPatch = twin.face?.surface.kind === 'host-patch';
    if (thisPatch !== twinPatch) return thisPatch;
    return null;
}

/** The other rail of a bump wall `he` is a rail of, or `null`. */
function otherWallRail(he: HalfEdge): HalfEdge | null {
    const s = he.face?.surface;
    if (!s || s.kind !== 'ruled') return null;
    const o = s.railA === he ? s.railB : s.railB === he ? s.railA : null;
    return o && o.curve.type === 'surface-trim' && o.twin ? o : null;
}

/** Rules 1–4 for `he` (see {@link selfLoopTrimForward}). */
function trimSense(he: HalfEdge): boolean | null {
    const trim = he.curve;
    if (trim.type !== 'surface-trim') return null;
    // Rule 4 walks both ways: through `he`'s own face, and through its
    // twin's (whose sense is the opposite of `he`'s).
    for (const [start, negate] of [[he, false], [he.twin, true]] as const) {
        let x: HalfEdge | null = start;
        for (let hop = 0; x && x.twin && hop < SIDE_RULE_MAX_HOPS; hop++) {
            if (x.curve.type !== 'surface-trim') break;
            const s = pairSense(x, x.twin, x.curve.hostFaceId);
            if (s !== null) return negate ? !s : s;
            // sense(x) = −sense(o) = sense(o.twin), `o` the wall's other rail.
            const o = otherWallRail(x);
            x = o ? o.twin : null;
        }
    }
    return null;
}

/**
 * Validator rule 15(g) for a self-loop ring trim (a developed arc or a
 * geodesic circle): the side rule must decide the ring's inside, the half
 * holding it as an inner loop must walk it backward, and a ring bounding
 * a hole in its host must wind counter-clockwise about the host's front
 * (positive sweep), so the hole winds against the host's outer loop
 * (ADR-006). Pushes into `errors`.
 * @internal
 */
export function checkRingOrientation(h: HalfEdge, sweepAngle: number, hostFace: Face, tag: string, errors: string[]): void {
    if (!h.twin) return;
    const side = trimSideForward(h);
    if (side === null) {
        errors.push(
            `${tag} 15(g): the self-loop's inside cannot be decided (neither or both ` +
            `sides are the rail host, and neither or both hold it as an inner loop)`,
        );
        return;
    }
    for (const half of [h, h.twin]) {
        const walksForward = half === h ? side : !side;
        if (walksForward && isInnerLoopMember(half)) {
            errors.push(
                `${tag} 15(g): half-edge ${half.id} holds the ring as an inner loop ` +
                `but walks it forward (the side rule makes it the inside)`,
            );
        }
    }
    const hostSide = h.face === hostFace || h.twin.face === hostFace;
    if (hostSide && !(sweepAngle > 0)) {
        const id = h.curve.type === 'surface-trim' ? h.curve.hostFaceId : hostFace.id;
        errors.push(
            `${tag} 15(g): the ring winds clockwise about the host's front ` +
            `(sweep ${sweepAngle.toFixed(6)}), so the hole in host ` +
            `${id} would wind WITH its outer loop`,
        );
    }
}

/**
 * Validator rule 15(i) (ADR-026 4c-7; geodesic circles, ADR-108 D7) — a
 * LIFTED ring (`offset ≠ 0`) is the rim of an Offset bump: each of its
 * faces is a `host-patch` cap at the same offset on the same host, or a
 * bump wall (a `ruled` face whose two rails are trims) carrying it as a
 * rail. Anywhere else it is off its host's surface with nothing that knows
 * it (a wall demoted to `planar` by a later edit would read as a flat
 * pane, and pass every other rule). Pushes into `errors`.
 * @internal
 */
export function checkLiftedRingFaces(
    h: HalfEdge,
    trim: { hostFaceId: string; offset?: number },
    tag: string,
    errors: string[],
): void {
    const lift = trim.offset ?? 0;
    if (lift === 0) return;
    for (const half of h.twin ? [h, h.twin] : [h]) {
        const f = half.face;
        const s = f?.surface;
        const ok = !!s && (
            (s.kind === 'host-patch' && s.offset === lift && s.hostFaceId === trim.hostFaceId)
            || (s.kind === 'ruled' && s.railA.curve.type === 'surface-trim' && s.railB.curve.type === 'surface-trim'
                && (s.railA === half || s.railB === half))
        );
        if (!ok) {
            errors.push(
                `${tag} 15(i): a ring lifted off its host (offset ${lift}) bounds face ` +
                `${f?.id ?? 'null'} (${s?.kind ?? 'none'}), which is neither a host-patch at ` +
                `that offset nor a bump wall with it as a rail`,
            );
        }
    }
}
