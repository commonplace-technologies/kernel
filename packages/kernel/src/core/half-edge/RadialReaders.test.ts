/**
 * ADR-110 phase 2 — the edge and fan readers every edge-level and
 * fan-level question now goes through (`RadialRingCore.ts`):
 *
 * - `edgeOf(h)`: one canonical half for every half of every use;
 * - `facesAroundEdge(h)`: every face on the edge, in radial order;
 * - `halfEdgesOfEdge(h)`: both halves of every use;
 * - `collectVertexFans(v)`: every fan at the vertex, joined through the
 *   radial rings of the fans' edges (ADR-110 D4).
 *
 * On a one-use edge each gives exactly what the `twin` / vertex-ring code
 * it replaced gave (phase 2 checked that on every read of every suite;
 * phase 5 removed the check). Here they are checked on a box whose
 * upright carries a fin with its radial ring stored (the phase 1
 * fixture), where the answers differ. Three frames: axis-aligned; skew-rotated off the
 * origin; building scale, tilted and off the origin.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { addOrientedCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import {
    collectVertexFans, edgeOf, facesAroundEdge, halfEdgesOfEdge, isRingCorruption, publishToOtherHalves,
    RadialRingCorruption, runsSameWay,
} from './RadialRingCore';
import { collectVertexRing, VertexRingCorruption } from './VertexRing';
import { isFirstHalfOfPair } from './CanonicalHalfEdge';
import { calculateNewellVector } from './MeshNormals';

interface Frame { o: Vector3; u: Vector3; v: Vector3; n: Vector3; s: number }

function tilted(o: Vector3, uDir: Vector3, w: Vector3, s: number): Frame {
    const u = uDir.clone().normalize();
    const n = u.clone().cross(w).normalize();
    const v = n.clone().cross(u).normalize();
    return { o, u, v, n, s };
}

const FRAMES: Record<string, Frame> = {
    'axis-aligned': { o: new Vector3(), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0), n: new Vector3(0, 0, 1), s: 1 },
    'skew-rotated, off the origin': tilted(new Vector3(-6, 3.5, 2.25), new Vector3(0.8, 0.5, -0.3), new Vector3(-0.2, 0.7, 0.6), 1),
    'building scale, tilted, off the origin': tilted(new Vector3(1375, -622.5, 417.5), new Vector3(0.3, -0.8, 0.2), new Vector3(0.5, 0.3, 0.8), 30),
};

const at = (f: Frame, x: number, y: number, z: number): Vector3 =>
    f.o.clone().addScaledVector(f.u, x * f.s).addScaledVector(f.v, y * f.s).addScaledVector(f.n, z * f.s);

const vertexAt = (mesh: HalfEdgeMesh, p: Vector3): Vertex => {
    const tol = 1e-9 * Math.max(1, p.length());
    const v = [...mesh.vertices.values()].find((x) => x.position.distanceTo(p) <= tol);
    if (!v) throw new Error('no vertex at the point');
    return v;
};

interface Fixture {
    mesh: HalfEdgeMesh;
    /** The box's use of the upright x = y = 2: `a` in the face y = 2, `b = a.twin`. */
    a: HalfEdge;
    b: HalfEdge;
    /** The fin's use: `c` has the fin's face, `c.twin` is free. */
    c: HalfEdge;
    /** The upright's ends. */
    lo: Vertex;
    hi: Vertex;
    /** The fin's corner beside `lo`, off the box. */
    finFoot: Vertex;
}

/**
 * A box [0, 2]³ whose upright x = y = 2 carries a fin (a one-face sheet)
 * joined onto the upright's two vertices with its own twin pair: a second
 * use of the edge, and a second fan at each end. `stored` writes the
 * radial ring (box face y = 2, box face x = 2, fin), as phase 1's fixture.
 */
function finFixture(f: Frame, stored: boolean): Fixture {
    const box = new HalfEdgeMesh();
    addOrientedCuboidShell(box, [at(f, 0, 0, 0), at(f, 2, 0, 0), at(f, 2, 2, 0), at(f, 0, 2, 0)], 2 * f.s);
    const lo = vertexAt(box, at(f, 2, 2, 0));
    const hi = vertexAt(box, at(f, 2, 2, 2));
    const data = box.toJSON();
    const t = (20 * Math.PI) / 180;
    const dx = 1.2 * Math.cos(t), dy = -1.2 * Math.sin(t);
    const corners = [at(f, 2, 2, 0), at(f, 2, 2, 2), at(f, 2 + dx, 2 + dy, 2), at(f, 2 + dx, 2 + dy, 0)];
    const sheet = new HalfEdgeMesh();
    const vs = corners.map((p) => sheet.addVertex(p));
    for (let i = 0; i < 4; i++) sheet.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
    if (sheet.faces.size !== 1) throw new Error(`the fin sheet has ${sheet.faces.size} faces`);
    const part = sheet.toJSON();
    const join = new Map([[vs[0].id, lo.id], [vs[1].id, hi.id]]);
    for (const v of part.vertices) if (!join.has(v.id)) data.vertices.push(v);
    for (const h of part.halfEdges) data.halfEdges.push({ ...h, vertex: join.get(h.vertex) ?? h.vertex });
    for (const face of part.faces) data.faces.push(face);
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(data);
    const lo2 = mesh.vertices.get(lo.id)!;
    const hi2 = mesh.vertices.get(hi.id)!;
    const spanning = [...mesh.halfEdges.values()].filter((h) =>
        (h.vertex === hi2 && h.twin?.vertex === lo2) || (h.vertex === lo2 && h.twin?.vertex === hi2));
    const boxFaceIds = new Set(box.faces.keys());
    const onBox = spanning.filter((h) => h.face && boxFaceIds.has(h.face.id));
    const yFace = (h: HalfEdge) =>
        Math.abs(calculateNewellVector(mesh, mesh.getFaceVertices(h.face!)).normalize().dot(f.v)) > 0.99;
    const a = onBox.find(yFace)!;
    const b = a.twin!;
    const c = spanning.find((h) => h.face && !boxFaceIds.has(h.face.id))!;
    if (stored) {
        a.radialNext = b;
        b.radialNext = c;
        c.radialNext = a;
    }
    const finFoot = mesh.vertices.get(vs[3].id)!;
    return { mesh, a, b, c, lo: lo2, hi: hi2, finFoot };
}

for (const [name, f] of Object.entries(FRAMES)) {
    describe(`${name}: one use per edge — the readers give the twin answers`, () => {
        it('edgeOf, halfEdgesOfEdge and facesAroundEdge on the box upright', () => {
            const { a, b } = finFixture(f, false);
            const lower = a.id < b.id ? a : b;
            expect(edgeOf(a)).toBe(lower);
            expect(edgeOf(b)).toBe(lower);
            expect(halfEdgesOfEdge(a)).toEqual([a, b]);
            expect(halfEdgesOfEdge(b)).toEqual([b, a]);
            expect(facesAroundEdge(a)).toEqual([a.face, b.face]);
            expect(facesAroundEdge(b)).toEqual([b.face, a.face]);
        });

        it("a sheet's boundary edge: the face on one side, then nothing", () => {
            const { c } = finFixture(f, false);
            expect(facesAroundEdge(c)).toEqual([c.face]);
            expect(facesAroundEdge(c.twin!)).toEqual([c.face]);
            expect(halfEdgesOfEdge(c.twin!)).toEqual([c.twin, c]);
        });

        it('collectVertexFans is the one ring the anchor names (the fin fan is not reached)', () => {
            const { mesh, lo } = finFixture(f, false);
            const bound = mesh.loopWalkBound();
            const fans = collectVertexFans(lo, bound, 'test');
            expect(fans).toEqual([collectVertexRing(lo, bound, 'test')]);
        });
    });

    describe(`${name}: an edge with a stored radial ring (two uses)`, () => {
        it('edgeOf names the edge from every half of every use', () => {
            const { a, b, c } = finFixture(f, true);
            const all = [a, b, c, c.twin!];
            const lowest = all.reduce((m, x) => (x.id < m.id ? x : m));
            for (const h of all) expect(edgeOf(h)).toBe(lowest);
        });

        it('halfEdgesOfEdge gives both halves of each use, the asked pair first', () => {
            const { a, b, c } = finFixture(f, true);
            expect(halfEdgesOfEdge(a)).toEqual([a, b, c, c.twin]);
            expect(halfEdgesOfEdge(c.twin!)).toEqual([c.twin, c, a, b]);
        });

        it('facesAroundEdge gives the three faces in radial order, from the asked half', () => {
            const { a, b, c } = finFixture(f, true);
            expect(facesAroundEdge(a)).toEqual([a.face, b.face, c.face]);
            expect(facesAroundEdge(b)).toEqual([b.face, c.face, a.face]);
            // A free half starts at its partner's face.
            expect(facesAroundEdge(c.twin!)).toEqual([c.face, a.face, b.face]);
        });

        it('runsSameWay and publishToOtherHalves read every other half its own way', () => {
            const { a, b, c } = finFixture(f, true);
            const same = a.vertex === c.vertex ? c : c.twin!;
            expect(runsSameWay(a, a)).toBe(true);
            expect(runsSameWay(b, a)).toBe(false);
            expect(runsSameWay(same, a)).toBe(true);
            expect(runsSameWay(same.twin!, a)).toBe(false);
            const map = new Map<string, number[]>([[a.id, [1, 2, 3]]]);
            publishToOtherHalves(map, a, [1, 2, 3], false);
            expect(map.get(b.id)).toEqual([3, 2, 1]);
            expect(map.get(same.id)).toEqual([1, 2, 3]);
            expect(map.get(same.twin!.id)).toEqual([3, 2, 1]);
            // A half that has its own entry keeps it unless asked.
            map.set(b.id, [9]);
            publishToOtherHalves(map, a, [1, 2, 3], false);
            expect(map.get(b.id)).toEqual([9]);
            publishToOtherHalves(map, a, [1, 2, 3], true);
            expect(map.get(b.id)).toEqual([3, 2, 1]);
        });

        it('collectVertexFans joins the fin fan through the ring, at both ends', () => {
            const { mesh, lo, hi, c } = finFixture(f, true);
            const bound = mesh.loopWalkBound();
            for (const v of [lo, hi]) {
                const fans = collectVertexFans(v, bound, 'test');
                expect(fans.length).toBe(2);
                expect(fans[0]).toEqual(collectVertexRing(v, bound, 'test'));
                expect(fans[0].length).toBe(3);
                expect(fans[1].length).toBe(2);
                const finOut = c.vertex === v ? c.twin! : c;
                expect(fans[1]).toContain(finOut);
            }
        });

        it('the kernel walks that moved see the second fan', () => {
            const { mesh, lo, finFoot, c } = finFixture(f, true);
            // The fin's bottom edge leaves `lo` in the fin's fan, which the
            // anchor's ring does not reach.
            expect(collectVertexRing(lo, mesh.loopWalkBound(), 'test').some((h) => h.vertex === finFoot)).toBe(false);
            const found = mesh.findHalfEdge(lo, finFoot);
            expect(found?.vertex).toBe(finFoot);
            expect(found?.face ?? found?.twin?.face).toBe(c.face);
            // Select-connected from a box face reaches the fin.
            const boxFace = [...mesh.faces.values()].find((x) => x !== c.face)!;
            expect(mesh.getConnectedComponent(boxFace.id).has(c.face!.id)).toBe(true);
            // Without the ring the fin is a separate sheet sharing two
            // vertices, and the box's walk does not reach it (the walk
            // reads one fan, as it did before phase 2).
            const plain = finFixture(f, false);
            const plainBox = [...plain.mesh.faces.values()].find((x) => x !== plain.c.face)!;
            expect(plain.mesh.getConnectedComponent(plainBox.id).has(plain.c.face!.id)).toBe(false);
        });

        it('isFirstHalfOfPair keeps one half of the whole edge', () => {
            const { a, b, c } = finFixture(f, true);
            const seen = new Set<HalfEdge>();
            expect([c, a, b, c.twin!].map((h) => isFirstHalfOfPair(h, seen))).toEqual([true, false, false, false]);
        });

        it('the stored ring is valid (rule 29)', () => {
            const { mesh } = finFixture(f, true);
            expect(validateMesh(mesh, undefined, { checkRadialRing: true })).toEqual([]);
        });

        it('a stored ring that does not close is reported, typed', () => {
            const { mesh, a, c, lo } = finFixture(f, true);
            // a → b → c, and c's default successor is itself (its twin is
            // free): the walk never returns to a or b.
            c.radialNext = null;
            expect(() => facesAroundEdge(a)).toThrow(RadialRingCorruption);
            expect(() => collectVertexFans(lo, mesh.loopWalkBound(), 'test')).toThrow(RadialRingCorruption);
            let thrown: unknown = null;
            try { edgeOf(a); } catch (e) { thrown = e; }
            expect(isRingCorruption(thrown)).toBe(true);
        });
    });
}

describe('collectVertexFans on a corrupt vertex ring', () => {
    it("a circle whose two halves sit in different cycles of its vertex's ring: an implicit one-use ring leads to no other fan", () => {
        const mesh = new HalfEdgeMesh();
        const { vertex, edge } = mesh.makeCircleEdge(new Vector3(1, 2, 3), 2, new Vector3(0, 0, 1));
        const free = edge.twin!;
        expect(edge.face).not.toBeNull();
        expect(free.face).toBeNull();
        // Split the ring: each half its own cycle (corrupt on purpose).
        edge.rotationNext = edge;
        free.rotationNext = free;
        vertex.halfEdge = edge;
        const fans = collectVertexFans(vertex, mesh.loopWalkBound(), 'test');
        // Only stored rings are walked: one fan.
        expect(fans).toEqual([[edge]]);
    });

    it('a vertex ring that does not close is reported as ADR-109 reports it', () => {
        const mesh = new HalfEdgeMesh();
        const p = mesh.addVertex(new Vector3(0, 0, 0));
        const q = mesh.addVertex(new Vector3(1, 0, 0));
        const h = mesh.makeFaceEdge(p, q);
        const out = h.twin!.vertex === p ? h : h.twin!;
        out.rotationNext = null;
        p.halfEdge = out;
        expect(() => collectVertexFans(p, mesh.loopWalkBound(), 'test')).toThrow(VertexRingCorruption);
    });
});
