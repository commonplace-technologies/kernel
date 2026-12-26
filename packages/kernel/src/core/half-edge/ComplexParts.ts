/**
 * Validator rule 30 (ADR-110 D5), the counts of the complex, and the same
 * rule read one connected part at a time: what the write-time gate reads
 * of a large model after an edit (`ScopedValidation.ts`).
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { effectiveHoleCount, meshEffectiveHoleCount } from './FaceRegion';
import { partView } from './PartView';
import { joinSidesAt, radialCounts } from './RadialEdgeOps';
import { collectRadialRing } from './RadialRingCore';
import { isDetachedWire } from './VertexRing';

/**
 * Validator rule 30 (ADR-110 D5): the complex's counts are consistent.
 * Reports a negative `b₁`, a cover that does not relate to the complex as
 * `χ(complex) = χ(cover) − Σ(fans − 1) + Σ(uses − 1)`, and, unless
 * `opts.fans` is `false`, a half-edge in no fan reached from its vertex's
 * anchor (a fan cut off, D4: two fans meeting only at a vertex).
 * `validateMesh` asks for the D4 half only with `checkVertexFans`.
 *
 * b₁ of the mesh is the sum of its parts', so one closed loop of loose
 * lines would hide another part's −1: when the whole count passes, each
 * connected part with a stored ring is read too ({@link partCountViolations}).
 *
 * @internal
 */
export function checkRadialCounts(mesh: HalfEdgeMesh, effectiveHoles?: number, opts?: { fans?: boolean }): string[] {
    if (mesh.halfEdges.size === 0) return [];
    let c: ReturnType<typeof radialCounts>;
    try {
        c = radialCounts(mesh, effectiveHoles);
    } catch (err) {
        // A validator reports; it never throws (the tool soak, 2026-11-25).
        return [`Complex: the counts could not be read (${err instanceof Error ? err.message : String(err)})`];
    }
    const errors: string[] = [];
    const tag = `Complex (V=${c.V}, E=${c.E}, F=${c.F}, H=${c.H}, χ=${c.chi}, b0=${c.b0}, b1=${c.b1}, b2=${c.b2})`;
    if ((opts?.fans ?? true) && c.orphanHalfEdges !== 0) {
        errors.push(`${tag}: ${c.orphanHalfEdges} half-edge(s) are in no fan reached from their vertex`);
    }
    if (c.b1 < 0) errors.push(`${tag}: b1 is negative`);
    const coverChi = c.coverV - c.coverE + c.F - c.H;
    if (c.chi !== coverChi - c.extraFans + c.extraUses) {
        errors.push(`${tag}: the cover's χ=${coverChi} does not relate to the complex's (fans ${c.extraFans}, uses ${c.extraUses})`);
    }
    return errors.length > 0 ? errors : partCountViolations(mesh, mesh.halfEdges.values());
}

/** A connected part of a mesh: each face with its place in the part. */
interface Part {
    readonly halfEdges: HalfEdge[];
    readonly vertices: Set<Vertex>;
    readonly faces: Map<Face, number>;
    /** Whether an edge of it has more than one use. */
    stores: boolean;
}

/**
 * Rule 30 on each connected part of `mesh` that `seeds` reach and that has
 * an edge of more than one use (elsewhere the complex is the cover). A part
 * is counted in full, as {@link radialCounts} does, only when the quick
 * count leaves its b₁ negative ({@link quickB1}).
 *
 * @internal
 */
export function partCountViolations(mesh: HalfEdgeMesh, seeds: Iterable<HalfEdge>): string[] {
    const seen = new Set<HalfEdge>();
    const out: string[] = [];
    for (const seed of seeds) {
        if (seen.has(seed)) continue;
        const part = partOf(seed, seen);
        if (!part.stores || quickB1(mesh, part) >= 0) continue;
        const view = partView(mesh, { vertices: part.vertices, halfEdges: part.halfEdges, faces: part.faces.keys() });
        const c = radialCounts(view, meshEffectiveHoleCount(view));
        if (c.b1 < 0) out.push(`Complex (V=${c.V}, E=${c.E}, F=${c.F}, H=${c.H}, χ=${c.chi}, b0=${c.b0}, b1=${c.b1}, b2=${c.b2}): b1 is negative`);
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
 * {@link radialCounts}, on whole numbers. It reads each stored line alone,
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
            members = collectRadialRing(h, bound, 'partCountViolations');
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
