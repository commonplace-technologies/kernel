import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { faceOnWireLoop } from './WireLoopFace';

// ADR-080 Phase 3, W19a — the builders put their base faces on directly
// instead of reading the face `detectFace` made when the loop closed. The
// face must be the one detection made: same side, same loop, same kind.

/** The loop as `detectFace` closed it (the builders' route before W19a). */
function closedByDetection(points: readonly Vector3[]): { mesh: HalfEdgeMesh; face: Face | null } {
    const mesh = new HalfEdgeMesh();
    mesh.config.routeInscribedLoopsAsHoles = false;
    const verts: Vertex[] = [mesh.addVertex(points[0].clone())];
    for (let i = 1; i < points.length; i++) verts.push(mesh.makeEdgeVertex(verts[i - 1], points[i].clone()).vertex);
    const closing = mesh.makeFaceEdge(verts[verts.length - 1], verts[0]);
    return { mesh, face: closing.face };
}

function putOnDirectly(points: readonly Vector3[]): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const verts: Vertex[] = [mesh.addVertex(points[0].clone())];
    for (let i = 1; i < points.length; i++) verts.push(mesh.makeEdgeVertex(verts[i - 1], points[i].clone()).vertex);
    mesh.makeFaceEdge(verts[verts.length - 1], verts[0], true);
    return { mesh, face: faceOnWireLoop(mesh, verts, 'test') };
}

/** The face's corners in loop order, rotated to start at its lowest-index point. */
function loopKey(mesh: HalfEdgeMesh, face: Face, points: readonly Vector3[]): number[] {
    const idx = mesh.getFaceVertices(face).map((v) => points.findIndex((p) => p.distanceTo(v.position) < 1e-12));
    const start = idx.indexOf(Math.min(...idx));
    return [...idx.slice(start), ...idx.slice(0, start)];
}

/** A star-shaped polygon (convex or not) in a random plane, at a random scale. */
const polygon = fc.record({
    radii: fc.array(fc.double({ min: 0.2, max: 1, noNaN: true }), { minLength: 3, maxLength: 9 }),
    rx: fc.double({ min: 0, max: Math.PI, noNaN: true }),
    ry: fc.double({ min: 0, max: Math.PI, noNaN: true }),
    scale: fc.constantFrom(1e-3, 1, 1e3),
    clockwise: fc.boolean(),
}).map(({ radii, rx, ry, scale, clockwise }) => {
    const m = new Matrix4().makeRotationX(rx).multiply(new Matrix4().makeRotationY(ry));
    const n = radii.length;
    const pts = radii.map((r, i) => {
        const t = (clockwise ? -1 : 1) * (2 * Math.PI * i) / n;
        return new Vector3(r * Math.cos(t) * scale, r * Math.sin(t) * scale, 0).applyMatrix4(m);
    });
    return pts;
});

describe('faceOnWireLoop — the face detection made on a closed loop of wires', () => {
    it('matches detectFace: same side, same loop and start, same surface kind, and no face where it made none', () => {
        fc.assert(fc.property(polygon, (points) => {
            const old = closedByDetection(points);
            if (!old.face) {
                // Detection made no face (under its area floor): neither does this.
                expect(() => putOnDirectly(points)).toThrow(/base face was not created/);
                return;
            }
            const now = putOnDirectly(points);
            expect(now.mesh.faces.size).toBe(old.mesh.faces.size);
            expect(loopKey(now.mesh, now.face, points)).toEqual(loopKey(old.mesh, old.face!, points));
            // The loop starts where detection started it: the order the
            // builders' next steps mint ids in depends on it.
            const start = (f: Face) => points.findIndex((p) => p.distanceTo(f.outerLoop!.vertex.position) < 1e-12);
            expect(start(now.face)).toBe(start(old.face!));
            expect(now.face.surface?.kind ?? 'planar').toBe(old.face!.surface?.kind ?? 'planar');
            expect(validateMesh(now.mesh)).toEqual([]);
        }), { numRuns: 300 });
    });

    it('refuses a loop of straight edges with no area', () => {
        const pts = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 0, 0), new Vector3(1, 0, 0)];
        expect(() => putOnDirectly(pts)).toThrow(/base face was not created/);
    });

    it('refuses corners that are not joined by a wire', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.addVertex(new Vector3(1, 0, 0));
        const c = mesh.addVertex(new Vector3(0, 1, 0));
        mesh.makeFaceEdge(a, b, true);
        expect(() => faceOnWireLoop(mesh, [a, b, c], 'test')).toThrow(/not joined/);
    });
});
