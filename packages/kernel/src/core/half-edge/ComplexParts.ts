/**
 * Validator rule 30 (ADR-110 D5), the counts of the complex, read one
 * connected part at a time: which parts of a mesh, or of what an edit
 * touched on a large one (`ScopedValidation.ts`), need the full count.
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { effectiveHoleCount } from './FaceRegion';
import { partView } from './PartView';
import { joinSidesAt } from './RadialAngles';
import { collectRadialRing } from './RadialRingCore';
import { isDetachedWire } from './VertexRing';

/** A connected part of a mesh: each face with its place in the part. */
interface Part {
    readonly halfEdges: HalfEdge[];
    readonly vertices: Set<Vertex>;
    readonly faces: Map<Face, number>;
    /** Whether an edge of it has more than one use. */
    stores: boolean;
}

/**
 * Each connected part of `mesh` that `seeds` reach, that has an edge of
 * more than one use (elsewhere the complex is the cover), and whose b₁
 * the quick count ({@link quickB1}) leaves negative: a view of the mesh as
 * that part, for the full count to decide on.
 * @internal
 */
export function partsToCount(mesh: HalfEdgeMesh, seeds: Iterable<HalfEdge>): HalfEdgeMesh[] {
    const seen = new Set<HalfEdge>();
    const out: HalfEdgeMesh[] = [];
    for (const seed of seeds) {
        if (seen.has(seed)) continue;
        const part = partOf(seed, seen);
        if (!part.stores || quickB1(mesh, part) >= 0) continue;
        out.push(partView(mesh, { vertices: part.vertices, halfEdges: part.halfEdges, faces: part.faces.keys() }));
    }
    return out;
}

/**
 * The part `seed` is in: across twins and the other uses of an edge, along
 * loops and vertex rings, and from a face to each of its loops. (Two fans
 * that meet only at a vertex are two parts: b₁ of the two together is the
 * sum of theirs.)
 */
function partOf(seed: HalfEdge, seen: Set<HalfEdge>): Part {
    const part: Part = { halfEdges: [], vertices: new Set(), faces: new Map(), stores: false };
    const stack: HalfEdge[] = [seed];
    seen.add(seed);
    const reach = (h: HalfEdge | null | undefined): void => {
        if (!h || seen.has(h)) return;
        seen.add(h);
        stack.push(h);
    };
    while (stack.length > 0) {
        const h = stack.pop()!;
        part.halfEdges.push(h);
        part.vertices.add(h.vertex);
        if (h.radialNext) { part.stores = true; reach(h.radialNext); }
        reach(h.twin);
        reach(h.next);
        reach(h.prev);
        reach(h.rotationNext);
        const f = h.face;
        if (f && !part.faces.has(f)) {
            part.faces.set(f, part.faces.size);
            reach(f.outerLoop);
            for (const l of f.innerLoops) reach(l);
        }
    }
    return part;
}

/**
 * b₁ = 1 + b₂ − χ of one part, by the same joins of face sides as
 * `radialCounts`, on whole numbers. It reads each stored line alone,
 * so it is never above the full count's, which reads a line kept as two
 * copies as one when b₁ is negative without. When χ is 1 or less, b₁ is
 * not negative whatever b₂ is, and no side is joined.
 */
function quickB1(mesh: HalfEdgeMesh, part: Part): number {
    const bound = mesh.loopWalkBound();
    const rings: HalfEdge[][] = [];
    const inRing = new Set<HalfEdge>();
    let halves = 0; // of the edges with one use
    for (const h of part.halfEdges) {
        if (!h.radialNext && !h.twin?.radialNext) { halves++; continue; }
        if (inRing.has(h)) continue;
        inRing.add(h);
        let members: HalfEdge[];
        try {
            members = collectRadialRing(h, bound, 'partsToCount');
        } catch {
            members = []; // rule 29 reports the ring
        }
        for (const m of members) { inRing.add(m); if (m.twin) inRing.add(m.twin); }
        rings.push(members);
    }
    let holes = 0;
    let wires: boolean | null = null;
    for (const f of part.faces.keys()) {
        if (f.innerLoops.length === 0) continue;
        wires ??= part.halfEdges.some(isDetachedWire);
        holes += wires ? effectiveHoleCount(mesh, f) : f.innerLoops.length;
    }
    const chi = part.vertices.size - (halves / 2 + rings.length) + part.faces.size - holes;
    if (chi <= 1) return 1 - chi;

    // The sides of face i: 2i its front, 2i + 1 its back.
    const parent = new Int32Array(2 * part.faces.size);
    for (let i = 0; i < parent.length; i++) parent[i] = i;
    let classes = parent.length;
    const find = (x: number): number => {
        while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
        return x;
    };
    const join = (a: number, b: number): void => {
        const ra = find(a), rb = find(b);
        if (ra !== rb) { parent[ra] = rb; classes--; }
    };
    const joinFaces = (f: Face, front: boolean, g: Face, gFront: boolean): void =>
        join(2 * part.faces.get(f)! + (front ? 0 : 1), 2 * part.faces.get(g)! + (gFront ? 0 : 1));
    for (const h of part.halfEdges) {
        const f = h.face;
        if (!f || inRing.has(h)) continue;
        const g = h.twin?.face ?? null;
        if (!g) joinFaces(f, true, f, false);
        else if (f !== g && f.id < g.id) { joinFaces(f, true, g, true); joinFaces(f, false, g, false); }
    }
    for (const ring of rings) {
        const members = ring.filter((m) => m.face);
        if (members.length === 1) joinFaces(members[0].face!, true, members[0].face!, false);
        else if (members.length > 1) joinSidesAt(mesh, members, joinFaces);
    }
    const b2 = part.faces.size === 0 ? 0 : classes - 1;
    return 1 + b2 - chi;
}
