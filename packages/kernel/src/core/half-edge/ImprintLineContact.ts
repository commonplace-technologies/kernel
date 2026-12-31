/**
 * Lines where one solid touches the inside of a face of the other from one
 * side only (`SolidImprint` step 4e): the imprint leaves the line on that
 * face as a loose wire, both ends free, which divides nothing and which no
 * closed shell can hold (it is a component of its own, and the operand
 * fails the Euler–Poincaré check, `imprint:invalid`). A quarter cylinder
 * lying in a box with its flat wall up to the box's top meets the top
 * along the wall's top edge: a line across the top face's middle (fuzz
 * hunt fb9ff3ce53, 4293349a53). The engine then handed every such
 * Boolean to the BSP fallback, whose answer changed when the operands
 * were moved or swapped.
 *
 * The wire is taken out and its seam pairing with it. What the line was
 * for is kept as a contact: the face it lies in, on that side, and the
 * other side's edge (or face, where the line is loose on both), which the
 * classification reads as a seam. The result keeps the touch and never
 * shares it, as at a point (decided 2026-12-09): each solid keeps its own
 * surface along the line, with no edge added to the face it lies in.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { isDetachedWire } from './VertexRing';
import { collectVertexRing } from './VertexRingWalk';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { shellBoundaryTest } from './ExactSolidClassify';
import { frontNormalNear } from './RadialAngles';
import { TOLERANCES } from '../math/KernelTolerances';
import type { Vector3 } from '../math/linear';
import { gridNormal, gridSurfaceEval, isGridSurface } from '../math/GridSurface';
import { projectNearPole } from './TrimmedPatchProjection';

/**
 * One side of a line contact: an edge of that operand, or the face the line lies inside.
 * @internal
 */
export type LineContactSide = { edge: HalfEdge } | { face: Face };

/**
 * A line along which the two operands touch, loose inside a face on at
 * least one side.
 * @internal
 */
export interface LineContact {
    a: LineContactSide;
    b: LineContactSide;
}

/** The pieces of `mesh` that are wires only, touching no face's loop at any vertex: their edges, one half each. */
function floatingWires(mesh: HalfEdgeMesh): Set<HalfEdge> {
    const out = new Set<HalfEdge>();
    const seen = new Set<Vertex>();
    const bound = mesh.loopWalkBound();
    for (const start of mesh.vertices.values()) {
        if (seen.has(start) || !start.halfEdge) continue;
        const piece: HalfEdge[] = [];
        const stack = [start];
        seen.add(start);
        let free = true;
        while (stack.length > 0) {
            const v = stack.pop()!;
            let ring: HalfEdge[];
            try { ring = collectVertexRing(v, bound, 'imprint/line-contact'); } catch { free = false; continue; }
            for (const e of ring) {
                if (!isDetachedWire(e)) { free = false; continue; }
                piece.push(e);
                if (!seen.has(e.vertex)) { seen.add(e.vertex); stack.push(e.vertex); }
            }
        }
        if (free) for (const e of piece) if (!out.has(e.twin!)) out.add(e);
    }
    return out;
}

/** The one face of `mesh` the wire `w` lies inside (its interior samples on it), or `null`. */
function faceUnder(mesh: HalfEdgeMesh, w: HalfEdge, tol: number): Face | null {
    const samples = sampleHalfEdgeUniform(w, 4, mesh).slice(1, -1);
    let found: Face | null = null;
    for (const f of mesh.faces.values()) {
        const test = shellBoundaryTest(mesh, { faces: [f], tol }, true);
        if (typeof test === 'string') return null;
        if (!samples.every((p) => test.on(p))) continue;
        if (found) return null;
        found = f;
    }
    return found;
}

/** Take the wires out of `mesh`, and an end either leaves with no edge. */
function removeWires(mesh: HalfEdgeMesh, wires: Iterable<HalfEdge>): void {
    for (const h of wires) {
        const ends = [h.vertex, h.twin!.vertex];
        mesh.deleteEntities(new Set([h.id, h.twin!.id]));
        for (const v of ends) if (mesh.vertices.get(v.id) === v && !v.halfEdge) mesh.killVertex(v);
    }
}

/**
 * Take every loose wire out of both cut operands, with its seam pairing,
 * and return the line contacts they stood for and the partners left. A
 * message where a loose wire is no seam, or lies inside no one face: the
 * operand stays as it was, and the caller's validation refuses it.
 * @internal
 */
export function takeLineContacts<P extends { a: HalfEdge; b: HalfEdge }>(
    a: HalfEdgeMesh, b: HalfEdgeMesh, partners: readonly P[], tol: number,
): { contacts: LineContact[]; partners: P[] } | string {
    const loose = { a: floatingWires(a), b: floatingWires(b) };
    if (loose.a.size === 0 && loose.b.size === 0) return { contacts: [], partners: [...partners] };
    const isLoose = (s: Set<HalfEdge>, h: HalfEdge) => s.has(h) || (h.twin !== null && s.has(h.twin));
    const contacts: LineContact[] = [];
    const kept: P[] = [];
    const paired = { a: new Set<HalfEdge>(), b: new Set<HalfEdge>() };
    for (const p of partners) {
        const la = isLoose(loose.a, p.a), lb = isLoose(loose.b, p.b);
        if (!la && !lb) { kept.push(p); continue; }
        const fa = la ? faceUnder(a, p.a, tol) : null;
        const fb = lb ? faceUnder(b, p.b, tol) : null;
        if ((la && !fa) || (lb && !fb)) return `A loose seam wire lies inside no one face (${la ? 'A' : 'B'}).`;
        contacts.push({ a: fa ? { face: fa } : { edge: p.a }, b: fb ? { face: fb } : { edge: p.b } });
        if (la) paired.a.add(p.a);
        if (lb) paired.b.add(p.b);
    }
    for (const [name, set] of [['A', loose.a], ['B', loose.b]] as const) {
        const done = name === 'A' ? paired.a : paired.b;
        for (const h of set) if (!done.has(h) && !done.has(h.twin!)) return `A loose wire of ${name} is no seam.`;
    }
    removeWires(a, loose.a);
    removeWires(b, loose.b);
    return { contacts, partners: kept };
}

/** Whether `w` is a wire with an end no other edge meets: a line the imprint started inside a face and did not finish. */
function hasLooseEnd(w: HalfEdge): boolean {
    return isDetachedWire(w) && (w.rotationNext === w || w.twin!.rotationNext === w.twin);
}

/**
 * Whether the faces of `a` along its seam half `ha` (both its faces, or
 * the one it lies inside when it is a wire) are tangent to `fb` along
 * `hb`: each normal parallel, either way round, at the line's interior
 * samples. The solids only touch there.
 */
function tangentAlong(a: HalfEdgeMesh, ha: HalfEdge, b: HalfEdgeMesh, fb: Face, hb: HalfEdge, tol: number): boolean {
    const facesA = isDetachedWire(ha) ? [faceUnder(a, ha, tol)] : [ha.face, ha.twin?.face ?? null];
    if (facesA.some((f) => !f)) return false;
    return sampleHalfEdgeUniform(hb, 4, b).slice(1, -1).every((p) => facesTangentAt(a, facesA as Face[], b, fb, p));
}

/**
 * Whether both faces of `a` at its edge `ha` go off to one side of `fb`
 * along `hb`: a sharp edge of `a` that ends on that face and does not pass
 * through it, whether the result keeps the face or not (the tip of a thin
 * hollow up against a pocket's wall, ABC-0007 00077020).
 */
function standsOneSide(a: HalfEdgeMesh, ha: HalfEdge, b: HalfEdgeMesh, fb: Face, hb: HalfEdge): boolean {
    if (ha.curve.type !== 'line' || !ha.face || !ha.twin?.face) return false;
    const along = ha.vertex.position.clone().sub(ha.twin.vertex.position).normalize();
    return sampleHalfEdgeUniform(hb, 4, b).slice(1, -1).every((p) => {
        const nb = normalNear(b, fb, p);
        const sides = [ha, ha.twin!].map((h, i) => {
            const n = normalNear(a, h.face!, p);
            return n && nb ? n.cross(along).multiplyScalar(i === 0 ? 1 : -1).dot(nb) : 0;
        });
        return Math.min(...sides.map(Math.abs)) > TOLERANCES.ruledIntersectionNearTangentSin && sides[0] * sides[1] > 0;
    });
}

/**
 * Whether `fb` is flat and the two faces of `a` at its edge `ha` lie, each
 * whole, on one side of its plane, the same side: the edge rests on the
 * face, and neither face passes through it. Where a face of `a` is tangent
 * to `fb` along the edge, its normal there tells no side, and its outline
 * does: a pocket's round wall that touches a kept wall along its lip, the
 * pocket's mouth square to that wall (fuzz hunt fb9ff3ce53).
 */
function restsOnFlatFace(a: HalfEdgeMesh, ha: HalfEdge, b: HalfEdgeMesh, fb: Face, hb: HalfEdge, tol: number): boolean {
    if (!ha.face || !ha.twin?.face) return false;
    const p0 = sampleHalfEdgeUniform(hb, 2, b)[1], nb = normalNear(b, fb, p0);
    if (!nb) return false;
    const off = (q: Vector3) => q.clone().sub(p0).dot(nb);
    const outline = (m: HalfEdgeMesh, f: Face) => m.getFaceHalfEdges(f).flatMap((h) => sampleHalfEdgeUniform(h, 8, m));
    if (!outline(b, fb).every((q) => Math.abs(off(q)) <= tol)) return false;
    const sides = [ha.face, ha.twin.face].map((f) => {
        const ds = outline(a, f).map(off);
        if (ds.every((d) => d >= -tol) && ds.some((d) => d > tol)) return 1;
        if (ds.every((d) => d <= tol) && ds.some((d) => d < -tol)) return -1;
        return 0;
    });
    return sides[0] !== 0 && sides[0] === sides[1];
}

/** The normal of `face` at `p`, near it, either way round: a grid patch's own (its outline's Newell normal is not), else `frontNormalNear`. */
function normalNear(mesh: HalfEdgeMesh, face: Face, p: Vector3): Vector3 | null {
    if (!isGridSurface(face.surface)) return frontNormalNear(mesh, face, p);
    const q = projectNearPole(face.surface, p, 0, gridSurfaceEval(face.surface));
    const n = gridNormal(face.surface, q.u, q.v);
    return n.lengthSq() > 0 ? n.normalize() : null;
}

/** Whether each of `facesA` of `a` has its normal at `p` parallel, either way round, to `fb`'s of `b`. */
function facesTangentAt(a: HalfEdgeMesh, facesA: readonly Face[], b: HalfEdgeMesh, fb: Face, p: Vector3): boolean {
    const nb = normalNear(b, fb, p);
    return nb !== null && facesA.every((f) => {
        const na = normalNear(a, f, p);
        return na !== null && 1 - Math.abs(na.dot(nb)) <= TOLERANCES.tangentParallelism;
    });
}

/**
 * The line contacts for seams left on one operand only, where each is an
 * edge of that operand (no wire the imprint cut) lying inside one face of
 * the other, and both its faces are tangent to that face along it: the
 * solids touch along the edge and cross nowhere there, so the other
 * operand has no seam to partner it. A torus wedge revolved about a
 * cylinder's axis, its profile circle tangent to the wall, touches the
 * wall along its inner rim (fuzz hunt fb9ff3ce53): the rim's arcs were
 * seams with no partner, read in one order as a touch at a point and in
 * the other as a refusal, while other frames read no touch at all. The
 * touch is kept and not shared (decided 2026-12-19): each contact's other
 * side is the face the edge lies in. Likewise a wire of that operand
 * with a loose end, lying inside one of its faces where a face of the
 * other is tangent to it: an edge of the other's laid along the touch,
 * which the cuts then took out of the other (a closed band's seam, gone
 * once the band was cut open: a cylinder's wall touching a wedge's flat
 * side along the seam's ruling, fuzz hunt fb9ff3ce53). Its sides are the
 * two faces, and the wire is taken out. Returns `[]` where any seam is no
 * such touch.
 * @internal
 */
export function edgeLineContacts(
    a: HalfEdgeMesh, lonelyA: readonly HalfEdge[], b: HalfEdgeMesh, lonelyB: readonly HalfEdge[], tol: number,
): LineContact[] {
    if ((lonelyA.length > 0) === (lonelyB.length > 0)) return [];
    const [own, lonely, other] = lonelyA.length > 0 ? [a, lonelyA, b] : [b, lonelyB, a];
    const out: LineContact[] = [], stubs: HalfEdge[] = [];
    for (const h of lonely) {
        if (hasLooseEnd(h)) {
            const mine = faceUnder(own, h, tol), theirs = faceUnder(other, h, tol);
            if (!mine || !theirs || !sampleHalfEdgeUniform(h, 4, own).slice(1, -1).every((p) => facesTangentAt(other, [theirs], own, mine, p))) return [];
            out.push(own === a ? { a: { face: mine }, b: { face: theirs } } : { a: { face: theirs }, b: { face: mine } });
            stubs.push(h);
            continue;
        }
        if (isDetachedWire(h) || !h.face || !h.twin?.face) return [];
        const face = faceUnder(other, h, tol);
        if (!face || !sampleHalfEdgeUniform(h, 4, own).slice(1, -1).every((p) => facesTangentAt(own, [h.face!, h.twin!.face!], other, face, p))) return [];
        out.push(own === a ? { a: { edge: h }, b: { face } } : { a: { face }, b: { edge: h } });
    }
    removeWires(own, stubs);
    return out;
}

/**
 * The seam wires of `b` with a loose end that a difference can leave out
 * before it turns `b` inside out (`turnInsideOut` refuses a loose end):
 * each lies inside a face of `b` that the result does not keep, along a
 * line where that face is tangent to `a`'s, so the two solids only touch
 * there. A box standing against a cylinder's wall, up to half its height,
 * touches the wall along a line from its foot to halfway up: on the
 * wall, a wire from the rim to nowhere (OCCT boptuc_simple Z2). A loose
 * end where the faces cross is an outline the imprint left unfinished,
 * and is not taken (ABC 62345). A wire taken can leave the next along the
 * touch with a loose end, so they are taken until none is left (fuzz hunt
 * fb9ff3ce53: a ring's edge along a block's floor, in two wires end to
 * end). Returns the wires' ids, as `b`'s halves
 * in `partners`, and takes them out of `b`.
 * @internal
 */
export function takeTouchingStubs(
    a: HalfEdgeMesh, b: HalfEdgeMesh, partners: ReadonlyArray<{ a: string; b: string }>,
    keptB: (f: Face) => boolean, tol: number,
): Set<string> {
    const out = new Set<string>();
    // Until none is left: a wire taken can leave the next one along it with a loose end.
    let wires: HalfEdge[];
    do {
        wires = [];
        for (const pr of partners) {
            const hb = b.halfEdges.get(pr.b), ha = a.halfEdges.get(pr.a);
            if (out.has(pr.b) || !hb || !ha || !hasLooseEnd(hb)) continue;
            const fb = faceUnder(b, hb, tol);
            if (!fb || !((!keptB(fb) && tangentAlong(a, ha, b, fb, hb, tol)) || standsOneSide(a, ha, b, fb, hb) || restsOnFlatFace(a, ha, b, fb, hb, tol))) continue;
            out.add(pr.b);
            wires.push(hb);
        }
        removeWires(b, wires);
    } while (wires.length > 0);
    return out;
}
