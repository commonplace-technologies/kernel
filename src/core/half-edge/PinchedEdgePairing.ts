/**
 * Solids that touch along an edge each keep their own copy of it
 * (ADR-110 as amended 2026-12-19). A Boolean can sew such an edge as two twin pairs between the
 * same two vertices with the faces paired across the solids: a box's side
 * with the side of the piece next to it, and the two pieces' cylinder
 * walls with each other (OCCT `boptuc_simple` R1, a box minus the
 * cylinder inscribed in it; an L cut through its reflex corner). Each
 * pair then runs through the edge from one solid into the other, and the
 * pieces read as one body pinched there (a review, 2026-11-24: 52 OCCT
 * Boolean cases and DeepCAD 0098-00981087 one shell where OpenCASCADE has
 * several).
 *
 * {@link pairUsesBySide} pairs each face on such an edge with the face
 * next to it on the side the solid lies (the side its front normal points
 * away from), and stores no ring: solids that only touch along an edge
 * share nothing there (decided 2026-12-19, amending ADR-110). Each solid's
 * twin pair then still runs between the same two vertices, the solids
 * pinched at them, until `splitPinchBetweenShells` gives each its own.
 *
 * @module
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { memberAngles } from './RadialAngles';
import { writeRingFromThreading } from './VertexRing';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * Pair the faces on each straight edge that two or more twin pairs span
 * (and no stored ring orders) by the side the solid lies. No ring is
 * stored. A half that runs the way `members[0]` runs has the solid on its
 * clockwise side about that direction (its tangent `n × e` turned towards
 * `−n`), so its partner is the face before it in angular order; a half
 * that runs the other way pairs with the face after it. An edge left as
 * it was: faces at one angle, or a pairing that is not mutual. Returns how
 * many edges were paired again.
 *
 * @internal
 */
export function pairUsesBySide(mesh: HalfEdgeMesh): number {
    const groups = new Map<string, HalfEdge[]>();
    for (const h of mesh.halfEdges.values()) {
        const t = h.twin;
        if (!t || !h.face || !t.face || h.id > t.id || h.curve.type !== 'line') continue;
        const a = t.vertex, b = h.vertex;
        if (a === b) continue;
        const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        const list = groups.get(key);
        if (list) list.push(h);
        else groups.set(key, [h]);
    }
    const paired: Array<{ members: HalfEdge[]; curve: HalfEdge['curve']; before: (HalfEdge | null)[] }> = [];
    for (const pairs of groups.values()) {
        if (pairs.length < 2 || pairs.some((h) => h.radialNext || h.twin!.radialNext)) continue;
        const members = pairs.flatMap((h) => [h, h.twin!]);
        const angles = memberAngles(mesh, members);
        if (!angles) continue;
        const order = members.map((_, i) => i).sort((i, j) => angles[i] - angles[j]);
        const n = order.length;
        const tie = TOLERANCES.radialAngleTie;
        if (order.some((i, k) => {
            const next = angles[order[(k + 1) % n]] + (k + 1 === n ? 2 * Math.PI : 0);
            return next - angles[i] <= tie;
        })) continue;
        const at = new Map(order.map((i, k) => [i, k] as const));
        const head = members[0].vertex;
        const partner = members.map((m, i) => order[(at.get(i)! + (m.vertex === head ? n - 1 : 1)) % n]);
        if (!partner.every((p, i) => partner[p] === i && members[p].vertex !== members[i].vertex)) continue;
        const before = members.map((m) => m.twin);
        for (let i = 0; i < n; i++) members[i].twin = members[partner[i]];
        paired.push({ members, curve: pairs[0].curve, before });
    }
    // An edge whose uses are faces of one shell: the result touches itself
    // along it (ADR-034, the sew's `touches-itself`), which no pairing
    // makes a solid. It is left as the sew made it, for the checks after
    // to refuse; leaving it may join two shells, so again until none is.
    let kept = paired;
    for (;;) {
        const shellOf = shells(mesh);
        const touching = kept.filter((e) => new Set(e.members.map((m) => shellOf.get(m.face!))).size < e.members.length / 2);
        if (touching.length === 0) break;
        for (const e of touching) e.members.forEach((m, i) => { m.twin = e.before[i]; });
        kept = kept.filter((e) => !touching.includes(e));
    }
    for (const e of kept) {
        for (const m of e.members) { m.curve = e.curve; m.radialNext = null; }
        writeRingFromThreading(e.members);
    }
    return kept.length;
}

/** Each face's shell: faces joined across twins. */
function shells(mesh: HalfEdgeMesh): Map<Face, number> {
    const shellOf = new Map<Face, number>();
    let next = 0;
    for (const seed of mesh.faces.values()) {
        if (shellOf.has(seed)) continue;
        const id = next++;
        const stack = [seed];
        shellOf.set(seed, id);
        while (stack.length > 0) {
            const f = stack.pop()!;
            for (const h of mesh.walkFaceLoop(f, { loop: 'all', site: 'PinchedEdgePairing.shells' })) {
                const g = h.twin?.face;
                if (g && !shellOf.has(g)) { shellOf.set(g, id); stack.push(g); }
            }
        }
    }
    return shellOf;
}

/**
 * A half-edge of an edge two of whose uses bound one shell (the result
 * touches itself along the edge, ADR-034), or `null`. A use is a twin
 * pair, so the uses of a stored ring are its members' pairs.
 *
 * @internal
 */
export function edgeTouchingItself(mesh: HalfEdgeMesh): HalfEdge | null {
    let shellOf: Map<Face, number> | null = null;
    const seen = new Set<HalfEdge>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.radialNext || seen.has(h)) continue;
        const members: HalfEdge[] = [];
        for (let m: HalfEdge | null = h; m && !seen.has(m); m = m.radialNext) { seen.add(m); members.push(m); }
        shellOf ??= shells(mesh);
        const uses = new Map<number, number>();
        for (const m of members) {
            if (!m.face || !m.twin || members.indexOf(m.twin) < members.indexOf(m)) continue;
            const s = shellOf.get(m.face)!;
            uses.set(s, (uses.get(s) ?? 0) + 1);
            if (uses.get(s)! > 1) return h;
        }
    }
    return null;
}
