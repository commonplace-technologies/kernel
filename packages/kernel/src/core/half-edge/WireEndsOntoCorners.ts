/**
 * A cut one operand of the exact Boolean carries to a corner and the other
 * stops short of. The two solids share an edge an import made tolerant, and
 * its copy on the wall a push builds carries a narrower tolerance than the
 * part's own (`SolidImprint.ts`, "the cutter keeps host edge tolerances"). A
 * cut ending near that edge's corner ends on it where the wider one reaches,
 * and a hair short of it on the other solid: a loose wire there, which
 * divides nothing, and the Boolean is refused (`classify:seams-do-not-divide`;
 * ABC 00065233: 1.04e-6 short of a corner of tolerance 9.1e-7, the other
 * solid's 1.0e-6).
 *
 * The seams say which corner it is: the wire's partner ends at a vertex
 * another pair of seams matches with a corner of this solid. The wire is
 * laid again, to that corner, which takes the miss as its tolerance.
 *
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { imprint, loopCurve } from './Imprint';
import { faceHoldingWire } from './FaceRegion';
import { vertexBand } from './TouchBand';
import { collectVertexRing, isDetachedWire } from './VertexRing';

const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;

type Pairs = ReadonlyArray<{ a: HalfEdge; b: HalfEdge }>;

/** The seams' vertices of the one operand, each with the vertices of the other its pairs match it with. */
function matches(partners: Pairs): Map<Vertex, Set<Vertex>> {
    const out = new Map<Vertex, Set<Vertex>>();
    for (const { a, b } of partners) {
        const [a0, a1, b0, b1] = [originOf(a), a.vertex, originOf(b), b.vertex];
        const d = (x: Vertex, y: Vertex) => x.position.distanceTo(y.position);
        const straight = d(a0, b0) + d(a1, b1) <= d(a0, b1) + d(a1, b0);
        for (const [x, y] of [[a0, straight ? b0 : b1], [a1, straight ? b1 : b0]]) out.set(x, (out.get(x) ?? new Set()).add(y));
    }
    return out;
}

/**
 * Lay each partnered wire of either operand that stops short of a corner its
 * partner reaches on to that corner. Returns how many were laid.
 * @internal
 */
export function wireEndsOntoCorners(a: HalfEdgeMesh, b: HalfEdgeMesh, partners: Pairs, tol: number): number {
    return onto(a, partners, tol) + onto(b, partners.map((p) => ({ a: p.b, b: p.a })), tol);
}

function onto(mesh: HalfEdgeMesh, partners: Pairs, tol: number): number {
    const wires = partners.filter((p) => isDetachedWire(p.a));
    if (wires.length === 0) return 0;
    const ofA = matches(partners), ofB = matches(partners.map((p) => ({ a: p.b, b: p.a })));
    let n = 0;
    for (const { a: wire } of wires) {
        for (const end of [wire.vertex, originOf(wire)]) {
            if (collectVertexRing(end, mesh.loopWalkBound(), 'wireEndsOntoCorners').length !== 1) continue;
            const others = [...ofA.get(end) ?? []];
            const reach = (c: Vertex) => 2 * (tol + Math.max(vertexBand(c), ...others.map((o) => vertexBand(o))));
            const corner = others.flatMap((o) => [...ofB.get(o) ?? []]).find((c) => c !== end
                && c.position.distanceTo(end.position) <= reach(c)
                && collectVertexRing(c, mesh.loopWalkBound(), 'wireEndsOntoCorners').some((h) => h.face !== null));
            const face: Face | null = corner ? faceHoldingWire(mesh, wire) : null;
            if (!corner || !face) continue;
            const ic = loopCurve(mesh, wire), miss = corner.position.distanceTo(end.position);
            const at = ic.start.distanceToSquared(end.position) <= ic.end.distanceToSquared(end.position) ? ic.start : ic.end;
            at.copy(corner.position);
            mesh.deleteEntities(new Set([wire.id, wire.twin!.id]));
            if (mesh.vertices.get(end.id) === end && !end.halfEdge) mesh.killVertex(end);
            imprint(mesh, [{ ...ic, tube: Math.max(ic.tube ?? 0, miss) }], [face]);
            n++;
            break;
        }
    }
    return n;
}
