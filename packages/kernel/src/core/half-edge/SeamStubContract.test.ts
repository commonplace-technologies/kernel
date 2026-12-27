/**
 * `SeamStubContract.ts`: one corner solved twice by the two operands of an
 * exact Boolean leaves a seam edge a band or two long on one, or on both
 * crossed, which is contracted; a real short seam both operands share is
 * kept.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { contractCrossedSeams, contractSeamStubs } from './SeamStubContract';

const TOL = 1e-8;
const P = new Vector3(0, 0, 0);
const Q = new Vector3(1, 0, 0);
const R = new Vector3(0, 1, 0);
const UP = new Vector3(0, 0, 1);

function cube(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    return m;
}

const at = (m: HalfEdgeMesh, p: Vector3): Vertex => [...m.vertices.values()].find((v) => v.position.distanceTo(p) < 1e-12)!;

/** The half-edge from the vertex at `p` to the vertex at `q`. */
function edge(m: HalfEdgeMesh, p: Vector3, q: Vector3): HalfEdge {
    const h = [...m.halfEdges.values()].find((x) => x.twin && x.twin.vertex.position.distanceTo(p) < 1e-12 && x.vertex.position.distanceTo(q) < 1e-12);
    if (!h) throw new Error(`no edge ${p.toArray()} → ${q.toArray()}`);
    return h;
}

/** Split the edge P→`to` a distance `d` from P; returns the split point. */
function splitNear(m: HalfEdgeMesh, to: Vector3, d: number): Vector3 {
    const p = P.clone().addScaledVector(to.clone().sub(P).normalize(), d);
    m.splitEdge(edge(m, P, to), p);
    return p;
}

const valid = (m: HalfEdgeMesh) => validateMesh(m, undefined, { expectClosed: true });

describe('contractSeamStubs', () => {
    it('contracts a stub the other operand has only a vertex for, keeping the end its neighbors pair at', () => {
        const a = cube(), b = cube();
        const p1 = splitNear(a, Q, 0.8 * TOL);
        const stub = edge(a, P, p1);
        const seamsA = [stub, edge(a, p1, Q), edge(a, P, R)];
        const seamsB = [edge(b, P, Q), edge(b, P, R)];
        expect(contractSeamStubs(a, [stub], seamsA, seamsB, TOL)).toBe(1);
        expect(a.vertices.size).toBe(8);
        expect(a.halfEdges.size).toBe(24);
        expect(at(a, P)).toBeDefined();
        expect(valid(a)).toEqual([]);
    });

    it('keeps the end the other operand has its vertex at, whichever way the stub runs', () => {
        for (const back of [false, true]) {
            const a = cube(), b = cube();
            const p1 = splitNear(a, Q, 0.8 * TOL);
            const stub = back ? edge(a, p1, P) : edge(a, P, p1);
            expect(contractSeamStubs(a, [stub], [stub, edge(a, p1, Q), edge(a, P, R)], [edge(b, P, Q), edge(b, P, R)], TOL)).toBe(1);
            expect(at(a, P)).toBeDefined();
            expect(valid(a)).toEqual([]);
        }
    });

    it('does not keep an end for the sake of an edge that has no partner either', () => {
        // B's corner is at A's p1; A's upright edge at P was read as a seam, and B has none there.
        const a = cube(), b = new HalfEdgeMesh();
        const p1 = splitNear(a, Q, 0.8 * TOL), r1 = new Vector3(p1.x, 1, 0);
        addCuboidShell(b, { min: p1, max: new Vector3(1, 1, 1) });
        const stub = edge(a, P, p1), upright = edge(a, P, UP);
        expect(contractSeamStubs(a, [stub, upright], [stub, upright, edge(a, p1, Q), edge(a, P, R)], [edge(b, p1, Q), edge(b, p1, r1)], TOL)).toBe(1);
        expect(at(a, p1)).toBeDefined();
        expect(at(a, P)).toBeUndefined();
        expect(valid(a)).toEqual([]);
    });

    it('leaves an edge longer than the band alone', () => {
        const a = cube(), b = cube();
        const p1 = splitNear(a, Q, 5 * TOL);
        const stub = edge(a, P, p1);
        expect(contractSeamStubs(a, [stub], [stub, edge(a, p1, Q)], [edge(b, P, Q)], TOL)).toBe(0);
        expect(a.vertices.size).toBe(9);
    });

    describe('beside a corner of tolerance 1e-6 on the other operand', () => {
        /** A cut of `a` that ends `d` short of its corner, and `b`'s, which ends at the corner. */
        const slanted = (d: number, paired: boolean) => {
            const a = cube(), b = cube(), p1 = splitNear(a, Q, d), stub = edge(a, P, p1);
            at(b, P).tol = 1e-6;
            const partners = [{ a: edge(a, p1, Q), b: edge(b, P, Q) }, { a: edge(a, P, R), b: edge(b, P, R) }];
            const n = contractSeamStubs(a, [stub], [stub, ...partners.map((p) => p.a)], partners.map((p) => p.b), TOL, paired ? partners : []);
            return { a, n };
        };

        it('contracts a stub up to twice that long where the partners meet at the corner', () => {
            const { a, n } = slanted(1.3e-6, true);
            expect(n).toBe(1);
            expect(a.vertices.size).toBe(8);
            expect(at(a, P).tol).toBeGreaterThanOrEqual(1.3e-6);
            expect(valid(a)).toEqual([]);
        });

        it('leaves it where the partners do not say so, or where it is longer', () => {
            expect(slanted(1.3e-6, false).n).toBe(0);
            expect(slanted(2.5e-6, true).n).toBe(0);
        });
    });
});

describe('contractCrossedSeams', () => {
    it('contracts the short edges of a corner the partners map one vertex to two', () => {
        // A has the corner at P and P' (along PQ), B at P and P'' (along PR):
        // A's P'→Q pairs with B's P→Q, A's P→R with B's P''→R.
        const a = cube(), b = cube();
        const pa = splitNear(a, Q, 1.2 * TOL);
        const pb = splitNear(b, R, 1.2 * TOL);
        const partners = [
            { a: edge(a, pa, Q), b: edge(b, P, Q) },
            { a: edge(a, P, R), b: edge(b, pb, R) },
            { a: edge(a, P, pa), b: edge(b, P, pb) },
        ];
        expect(contractCrossedSeams(a, b, partners, { a: [], b: [] }, TOL)).toBe(2);
        for (const m of [a, b]) {
            expect(m.vertices.size).toBe(8);
            expect(m.halfEdges.size).toBe(24);
            expect(valid(m)).toEqual([]);
        }
    });

    it('keeps a short seam both operands share (the partners map one to one)', () => {
        const a = cube(), b = cube();
        const pa = splitNear(a, Q, 1.2 * TOL);
        splitNear(b, Q, 1.2 * TOL);
        const partners = [
            { a: edge(a, pa, Q), b: edge(b, pa, Q) },
            { a: edge(a, P, pa), b: edge(b, P, pa) },
            { a: edge(a, P, R), b: edge(b, P, R) },
        ];
        expect(contractCrossedSeams(a, b, partners, { a: [], b: [] }, TOL)).toBe(0);
        expect(a.vertices.size).toBe(9);
        expect(b.vertices.size).toBe(9);
    });

    it('contracts lonely short edges to a corner whose end has no partnered seam (a third solution)', () => {
        // A has the corner at P, P' (along PQ) and P'' (along PR); its
        // long seams end at P' and P''. B has one corner, P.
        const a = cube(), b = cube();
        const pq = splitNear(a, Q, 1.2 * TOL);
        const pr = splitNear(a, R, 1.2 * TOL);
        const partners = [
            { a: edge(a, pq, Q), b: edge(b, P, Q) },
            { a: edge(a, pr, R), b: edge(b, P, R) },
        ];
        const lonely = { a: [edge(a, P, pq), edge(a, P, pr)], b: [] };
        expect(contractCrossedSeams(a, b, partners, lonely, TOL)).toBe(2);
        expect(a.vertices.size).toBe(8);
        expect(valid(a)).toEqual([]);
    });
});
