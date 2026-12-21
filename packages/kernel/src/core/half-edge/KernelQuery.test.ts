import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { kernelQuery, type KernelQuery, type Point3 } from './KernelQuery';

/** Every value a record holds is plain data: no class instance survives a JSON round trip unchanged. */
function expectPlain(value: unknown): void {
    expect(JSON.parse(JSON.stringify(value))).toEqual(value);
}

function unitCube(): { mesh: HalfEdgeMesh; q: KernelQuery } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    return { mesh, q: kernelQuery(mesh)! };
}

const close = (a: Point3 | null, b: Point3, digits = 6) => {
    expect(a).not.toBeNull();
    a!.forEach((c, i) => expect(c).toBeCloseTo(b[i], digits));
};

describe('KernelQuery', () => {
    it('reads nothing but a kernel instance', () => {
        expect(kernelQuery(null)).toBeNull();
        expect(kernelQuery({})).toBeNull();
        expect(kernelQuery(new HalfEdgeMesh())?.counts()).toEqual({ faceCount: 0, edgeCount: 0, vertexCount: 0 });
    });

    it('lists a cube by id: 6 faces, 12 edges, 8 vertices', () => {
        const { mesh, q } = unitCube();
        expect(q.counts()).toEqual({ faceCount: 6, edgeCount: 12, vertexCount: 8 });
        expect(q.counts().faces).toBe(6);
        expect(new Set(q.faceIds())).toEqual(new Set(mesh.faces.keys()));
        expect(q.edgeIds()).toHaveLength(12);
        for (const id of q.faceIds()) expect(q.kindOf(id)).toBe('face');
        for (const id of q.vertexIds()) expect(q.kindOf(id)).toBe('vertex');
        expect(q.kindOf('nope')).toBeNull();
    });

    it('bounds a cube as [x, y, z] points, and nothing for an empty model', () => {
        const { mesh, q } = unitCube();
        const box = mesh.getBoundingBox()!;
        expect(q.bounds()).toEqual({ min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] });
        expect(kernelQuery(new HalfEdgeMesh())!.bounds()).toBeNull();
    });

    it('boundingBox() answers center and size, and the earlier names still answer', () => {
        const { mesh } = unitCube();
        const box = mesh.boundingBox()!;
        const at = () => ({ x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { Object.assign(this, { x, y, z }); } });
        const center = box.center(at()), size = box.size(at());
        expect(box.getCenter(at())).toMatchObject({ x: center.x, y: center.y, z: center.z });
        expect(box.getSize(at())).toMatchObject({ x: size.x, y: size.y, z: size.z });
        expect(mesh.getBoundingBox()).toMatchObject({ min: box.min, max: box.max });
        expect(new HalfEdgeMesh().boundingBox()).toBeNull();
    });

    it('names an edge by either half', () => {
        const { mesh, q } = unitCube();
        for (const h of mesh.halfEdges.values()) {
            expect(q.kindOf(h.id)).toBe('edge');
            expect(q.edgeIdOf(h.id)).toBe(q.edgeIdOf(h.twin!.id));
            expect(q.edge(h.id)).toEqual(q.edge(h.twin!.id));
        }
    });

    it('describes faces, edges and vertices with plain values and consistent adjacency', () => {
        const { q } = unitCube();
        for (const id of q.faceIds()) {
            const f = q.face(id)!;
            expectPlain(f);
            expect(f.flat).toBe(true);
            expect(f.area).toBeCloseTo(1, 9);
            expect(f.outline).toHaveLength(4);
            expect(f.holes).toEqual([]);
            expect(f.edgeIds).toHaveLength(4);
            for (const e of f.edgeIds) expect(q.edge(e)!.faceIds).toContain(id);
            expect(q.neighborsOfFace(id)).toHaveLength(4);
        }
        for (const id of q.edgeIds()) {
            const e = q.edge(id)!;
            expectPlain(e);
            expect(e.faceIds).toHaveLength(2);
            expect(e.wire).toBe(false);
            expect(e.curve).toBe('line');
            expect(q.edgeLength(id)).toBeCloseTo(1, 9);
        }
        for (const id of q.vertexIds()) {
            const v = q.vertex(id)!;
            expectPlain(v);
            expect(v.edgeIds).toHaveLength(3);
            expect(v.faceIds).toHaveLength(3);
            expect(q.position(id)).toEqual(v.position);
        }
    });

    it('evaluates an edge from its start to its end', () => {
        const { q } = unitCube();
        const id = q.edgeIds()[0];
        const e = q.edge(id)!;
        const a = q.position(e.start!)!;
        const b = q.position(e.end)!;
        close(q.edgePointAt(id, 0), a);
        close(q.edgePointAt(id, 1), b);
        close(q.edgePointAt(id, 0.5), [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
        const line = q.edgePolyline(id)!;
        close(line[0], a);
        close(line[line.length - 1], b);
    });

    it('evaluates, projects onto and classifies against a flat face', () => {
        const { q } = unitCube();
        const top = q.faceIds().find((id) => q.face(id)!.normal![2] > 0.5)!;
        close(q.face(top)!.normal, [0, 0, 1]);
        const pr = q.projectToFace(top, [0.25, 0.75, 3])!;
        close(pr.point, [0.25, 0.75, 1]);
        expect(pr.distance).toBeCloseTo(2, 9);
        close(q.facePointAt(top, pr.u, pr.v), [0.25, 0.75, 1]);
        close(q.faceNormalAt(top, pr.u, pr.v), [0, 0, 1]);
        expect(q.faceDomain(top)!.space).toBe('plane');
        expect(q.classifyPointOnFace(top, [0.5, 0.5, 1])).toBe('inside');
        expect(q.classifyPointOnFace(top, [2, 0.5, 1])).toBe('outside');
    });

    it('classifies points against the solid', () => {
        const { q } = unitCube();
        expect(q.classifyPointInBody([0.5, 0.5, 0.5])).toBe('in');
        expect(q.classifyPointInBody([2, 0.5, 0.5])).toBe('out');
        expect(q.classifyPointInBody([1, 0.5, 0.5])).toBe('on');
        expect(q.classifyPointInBody([0.5, 0.5, 0.5], ['missing'])).toBe('unknown');
    });

    it('finds each separate piece as a body, closed when every edge has two faces', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        addCuboidShell(mesh, { min: new Vector3(3, 0, 0), max: new Vector3(4, 1, 1) });
        const a = mesh.addVertex(new Vector3(10, 0, 0));
        const b = mesh.addVertex(new Vector3(11, 0, 0));
        const { h1 } = mesh.createHalfEdgePair(a, b);
        const q = kernelQuery(mesh)!;
        const bodies = q.bodies();
        expect(bodies).toHaveLength(3);
        expect(bodies.filter((b) => b.closed).map((b) => b.faceIds.length)).toEqual([6, 6]);
        const wire = q.bodyOf(h1.id)!;
        expect(wire.closed).toBe(false);
        expect(wire.edgeIds).toEqual([q.edgeIdOf(h1.id)]);
        expect(new Set(wire.vertexIds)).toEqual(new Set([a.id, b.id]));
        expect(q.bodyOf('missing')).toBeNull();
        expectPlain(bodies);
    });

    it('evaluates a curved face and its normal on the front side', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 2, height: 3 });
        const q = kernelQuery(mesh)!;
        const d = q.faceDomain(wall.id)!;
        expect(d.space).toBe('uv');
        const u = (d.u[0] + d.u[1]) / 2;
        const v = (d.v[0] + d.v[1]) / 2;
        const p = q.facePointAt(wall.id, u, v)!;
        expect(Math.hypot(p[0], p[1])).toBeCloseTo(2, 6);
        const n = q.faceNormalAt(wall.id, u, v)!;
        // Outward on a solid cylinder: along the radius.
        expect((n[0] * p[0] + n[1] * p[1]) / 2).toBeCloseTo(1, 6);
        const pr = q.projectToFace(wall.id, [p[0] * 2, p[1] * 2, p[2]])!;
        expect(pr.distance).toBeCloseTo(2, 4);
        expect(q.face(wall.id)!.flat).toBe(false);
    });

    it('answers null or unknown for an id it does not know', () => {
        const { q } = unitCube();
        expect(q.face('x')).toBeNull();
        expect(q.edge('x')).toBeNull();
        expect(q.vertex('x')).toBeNull();
        expect(q.neighborsOfFace('x')).toBeNull();
        expect(q.edgePointAt('x', 0)).toBeNull();
        expect(q.facePointAt('x', 0, 0)).toBeNull();
        expect(q.classifyPointOnFace('x', [0, 0, 0])).toBe('unknown');
    });

    it('reads a flat triangle as flat, whatever its surface kind', () => {
        const mesh = new HalfEdgeMesh();
        const [a, b, c] = [[0, 0], [2, 0], [0, 1]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        mesh.makeFaceEdge(a, b);
        mesh.makeFaceEdge(b, c);
        mesh.makeFaceEdge(c, a);
        const q = kernelQuery(mesh)!;
        const [face] = q.faceIds();
        expect(q.face(face)!.surface).toBe('planar');
        expect(q.face(face)!.flat).toBe(true);
        expect(q.face(face)!.area).toBeCloseTo(1, 9);
    });

    it('reads the edges at a vertex in ring order, with the faces between them', () => {
        const { mesh, q } = unitCube();
        for (const v of q.vertexIds()) {
            const ring = q.vertexRing(v)!;
            expect(ring).toHaveLength(3);
            expectPlain(ring);
            for (let k = 0; k < ring.length; k++) {
                const next = ring[(k + 1) % ring.length];
                // The face after one member is the face before the next.
                expect(ring[k].twinFace).not.toBeNull();
                expect(ring[k].twinFace).toBe(next.face);
                expect(q.edge(ring[k].edgeId)!.faceIds).toContain(ring[k].face);
                expect(ring[k].wire).toBe(false);
            }
            const scanned = new Set(q.vertex(v)!.edgeIds);
            expect(new Set(ring.map((m) => m.edgeId))).toEqual(scanned);
        }
        expect(q.vertexRing('x')).toBeNull();
        expect(mesh.vertices.size).toBe(8);
    });

    it('reports a crease mark on an edge, from either half (ADR-123)', () => {
        const { mesh, q } = unitCube();
        const h = [...mesh.halfEdges.values()][0];
        expect(q.edge(h.id)!.crease).toBeUndefined();
        h.crease = { kind: 'valley', angle: 90 };
        h.twin!.crease = { kind: 'valley', angle: 90 };
        expect(q.edge(h.id)!.crease).toEqual({ kind: 'valley', degrees: 90 });
        expect(q.edge(h.twin!.id)!.crease).toEqual({ kind: 'valley', degrees: 90 });
        expect(q.edge(h.id)!.crease!.angle).toBe(90);
        // Saved and loaded with the edge.
        const copy = new HalfEdgeMesh();
        copy.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect(copy.halfEdges.get(h.id)!.crease).toEqual({ kind: 'valley', angle: 90 });
    });
});
