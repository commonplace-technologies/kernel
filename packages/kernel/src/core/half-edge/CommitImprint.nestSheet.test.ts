/**
 * The imprint on commit (ADR-108 D8) and a sheet lying inside a flat face
 * of its plane: a circle drawn round a rectangle, in the rectangle's plane.
 *
 * The rectangle becomes the disc's hole with its own edges: each of its
 * outline edges has the rectangle on one side and the disc on the other.
 * Before 2026-10-17 the imprint cut the disc along a copy of the outline,
 * so the plane held two coincident rectangles (found by the tool fuzz:
 * `line-across-hole-crossing`, `rectangle-outer-crosses-inner`).
 *
 * The validator half: a disc split once (two arcs) with a hole was read
 * by its chord, which runs across the hole (rule 8e).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { commitCircle, resolveDrawVertex } from '../controller/DrawCommit';
import { commitImprintImplOrNull, loadCommitImprint } from './CommitImprintCore';
import { flatFaceNormal } from './FaceRegion';

interface Frame { o: Vector3; u: Vector3; v: Vector3; n: Vector3; s: number }

function tilted(o: Vector3, uDir: Vector3, w: Vector3, s: number): Frame {
    const u = uDir.clone().normalize();
    const n = u.clone().cross(w).normalize();
    const v = n.clone().cross(u).normalize();
    return { o, u, v, n, s };
}

const FRAMES: Record<string, Frame> = {
    'axis-aligned': { o: new Vector3(), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0), n: new Vector3(0, 0, 1), s: 1 },
    'rotated, tilted, off-origin': tilted(new Vector3(7, -3, 2), new Vector3(0.62, 0.71, 0.33), new Vector3(-0.4, 0.2, 0.9), 1),
    'building scale, tilted, off-origin': tilted(new Vector3(1375, -622.5, 417.5), new Vector3(0.3, -0.8, 0.2), new Vector3(0.5, 0.3, 0.8), 30),
};

const at = (f: Frame, x: number, y: number): Vector3 =>
    f.o.clone().addScaledVector(f.u, x * f.s).addScaledVector(f.v, y * f.s);

beforeAll(async () => { await loadCommitImprint(); }, 60_000);

/** A rectangle [x0, x1] × [y0, y1] in `f`'s plane, drawn edge by edge as the Line tool draws it. */
function rectangle(mesh: HalfEdgeMesh, f: Frame, x0: number, y0: number, x1: number, y1: number): Face {
    const before = new Set(mesh.faces.keys());
    const c = [at(f, x0, y0), at(f, x1, y0), at(f, x1, y1), at(f, x0, y1)];
    for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, resolveDrawVertex(mesh, c[i]), resolveDrawVertex(mesh, c[(i + 1) % 4]));
    const made = [...mesh.faces.values()].filter((x) => !before.has(x.id));
    expect(made).toHaveLength(1);
    return made[0];
}

/** A loose circle in `f`'s plane (the Circle tool off any face), imprinted as on commit. */
function circle(mesh: HalfEdgeMesh, f: Frame, x: number, y: number, r: number, normal: Vector3): Face {
    const { edge, face } = mesh.makeCircleEdge(at(f, x, y), r * f.s, normal);
    const impl = commitImprintImplOrNull();
    expect(impl).not.toBeNull();
    impl!.imprintCommitted(mesh, { faceIds: [face.id], halfEdgeIds: [edge.id, edge.twin!.id] });
    return mesh.faces.get(face.id)!;
}

const edgeCount = (mesh: HalfEdgeMesh): number => mesh.halfEdges.size / 2;

describe('a circle drawn round a sheet in its plane holes it with the sheet\'s own edges', () => {
    for (const [name, f] of Object.entries(FRAMES)) {
        for (const wound of ['with', 'against'] as const) {
            it(`${name}, the circle wound ${wound} the rectangle`, () => {
                const mesh = new HalfEdgeMesh();
                const rect = rectangle(mesh, f, -1, -0.5, 1, 0.5);
                const rn = flatFaceNormal(mesh, rect)!;
                const disc = circle(mesh, f, 0.2, 0, 3, wound === 'with' ? rn.clone() : rn.clone().negate());
                expect(mesh.faces.size).toBe(2);
                expect(edgeCount(mesh)).toBe(5);
                expect(mesh.vertices.size).toBe(5);
                expect(disc.innerLoops).toHaveLength(1);
                const hole = mesh.getFaceHalfEdges(disc, 0);
                expect(hole).toHaveLength(4);
                const live = mesh.faces.get(rect.id)!;
                for (const h of hole) expect(h.twin!.face).toBe(live);
                expect(flatFaceNormal(mesh, live)!.dot(flatFaceNormal(mesh, disc)!)).toBeGreaterThan(0.999);
                expect(validateMesh(mesh)).toEqual([]);
            });
        }

        it(`${name}: a circle crossing the rectangle is cut as before, not nested`, () => {
            const mesh = new HalfEdgeMesh();
            const rect = rectangle(mesh, f, -1, -0.5, 1, 0.5);
            const disc = circle(mesh, f, 1, 0, 0.75, flatFaceNormal(mesh, rect)!);
            expect(mesh.faces.get(disc.id)?.innerLoops ?? []).toHaveLength(0);
        });

        it(`${name}: the disc split once still has its hole inside it (rule 8e reads the arcs, not their chord)`, () => {
            const mesh = new HalfEdgeMesh();
            const rect = rectangle(mesh, f, -1, -0.5, 1, 0.5);
            const disc = circle(mesh, f, 0, 0, 3, flatFaceNormal(mesh, rect)!);
            const rim = mesh.getFaceHalfEdges(disc, 'outer');
            expect(rim).toHaveLength(1);
            const seam = rim[0].vertex.position;
            const opposite = at(f, 0, 0).multiplyScalar(2).sub(seam);
            mesh.splitEdge(rim[0], opposite);
            expect(mesh.getFaceHalfEdges(disc, 'outer')).toHaveLength(2);
            expect(validateMesh(mesh)).toEqual([]);
        });
    }
});

// A circle round the rectangle touching it, in its plane: drawn loose (the
// Circle tool off any face, `commitCircle` with no host), then imprinted.
// Before 2026-10-18 a monogon touching the rectangle at a corner was cut
// along a copy of the rectangle's outline: two coincident rectangles, the
// plane's arrangement unable to take it, and one crossing it left the
// piece they share twice (found by the tool census).
describe('a circle drawn round a sheet, touching or crossing it, meets it once', () => {
    function touching(mesh: HalfEdgeMesh, f: Frame, x: number, y: number, through: [number, number]): Face[] {
        const rect = rectangle(mesh, f, -1, -0.5, 1, 0.5);
        const n = flatFaceNormal(mesh, rect)!;
        const c = at(f, x, y);
        const before = new Set(mesh.faces.keys());
        const made = commitCircle(mesh, null, c, c.distanceTo(at(f, ...through)), n);
        const faceIds = [...mesh.faces.keys()].filter((id) => !before.has(id));
        commitImprintImplOrNull()!.imprintCommitted(mesh, { faceIds, halfEdgeIds: made.flatMap((h) => [h.id, h.twin!.id]) });
        return [...mesh.faces.values()];
    }
    const coincident = (mesh: HalfEdgeMesh): number => {
        const vs = [...mesh.vertices.values()];
        let k = 0;
        for (let i = 0; i < vs.length; i++) for (let j = i + 1; j < vs.length; j++) if (vs[i].position.distanceTo(vs[j].position) < 1e-6 * Math.max(1, vs[i].position.length())) k++;
        return k;
    };
    for (const [name, f] of Object.entries(FRAMES)) {
        it(`${name}: through a corner`, () => {
            const mesh = new HalfEdgeMesh();
            const faces = touching(mesh, f, 0.4, -0.2, [-1, 0.5]);
            expect(faces).toHaveLength(2);
            expect(coincident(mesh)).toBe(0);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it(`${name}: across it, through two edges`, () => {
            const mesh = new HalfEdgeMesh();
            const faces = touching(mesh, f, 1, 0, [1.75, 0]);
            expect(faces).toHaveLength(3);
            expect(coincident(mesh)).toBe(0);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it(`${name}: outside it, tangent to an edge`, () => {
            const mesh = new HalfEdgeMesh();
            const faces = touching(mesh, f, 0.3, 2.5, [0.3, 0.5]);
            expect(faces).toHaveLength(2);
            expect(coincident(mesh)).toBe(0);
            expect(validateMesh(mesh)).toEqual([]);
        });
    }
});

describe('a circle drawn round the foot of a sloped sheet leaves the foot as it is', () => {
    for (const [name, f] of Object.entries(FRAMES)) {
        it(`${name}: no copy of the foot is laid in the disc`, () => {
            const mesh = new HalfEdgeMesh();
            const lift = (p: Vector3) => p.clone().addScaledVector(f.n, f.s);
            const c = [at(f, -1, 0), at(f, 1, 0), lift(at(f, 1, 1)), lift(at(f, -1, 1))];
            const before = new Set(mesh.faces.keys());
            for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, resolveDrawVertex(mesh, c[i]), resolveDrawVertex(mesh, c[(i + 1) % 4]));
            expect([...mesh.faces.keys()].filter((id) => !before.has(id))).toHaveLength(1);
            const disc = circle(mesh, f, 0, 0.5, 3, f.n);
            expect(mesh.faces.size).toBe(2);
            expect(mesh.vertices.size).toBe(5);
            expect(edgeCount(mesh)).toBe(5);
            expect(disc.innerLoops).toHaveLength(0);
            expect(validateMesh(mesh)).toEqual([]);
        });
    }
});
