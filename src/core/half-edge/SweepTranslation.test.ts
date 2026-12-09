import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { setEdgeCurve } from './RadialRingCore';
import { sweepProfileAlongPath } from './Sweep';
import { developabilityCertificate, isPaperCertificate } from '../analysis/DevelopabilityCertificate';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import type { EdgeCurve } from './EdgeCurve';

/** The middle of a half-edge's curve, walked from its origin. */
const midOf = (h: HalfEdge): Vector3 => sampleHalfEdgeUniform(h, 3)[1];

/** A path edge from `a` to `b` carrying `curve`, walked a → b. */
function pathEdge(a: Vector3, b: Vector3, curve: EdgeCurve): HalfEdge {
    const mesh = new HalfEdgeMesh();
    const va = mesh.addVertex(a);
    const vb = mesh.addVertex(b);
    const he = mesh.makeFaceEdge(va, vb, true);
    setEdgeCurve(he, curve);
    return he.vertex === vb ? he : he.twin!;
}

/** A square of half-side `r` in the plane z = 0, about the origin. */
function square(r: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex(new Vector3(-r, -r, 0));
    let prev = v0;
    for (const [x, y] of [[r, -r], [r, r], [-r, r]]) prev = mesh.makeEdgeVertex(prev, new Vector3(x, y, 0)).vertex;
    return { mesh, face: mesh.makeFaceEdge(prev, v0).face! };
}

/** A circle of radius `r` in z = 0 (one closed arc edge). */
function disc(r: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    return { mesh, face: mesh.makeCircleEdge(new Vector3(), r, new Vector3(0, 0, 1)).face };
}

const bezierUp = (): HalfEdge => pathEdge(new Vector3(0, 0, 0), new Vector3(3, 1, 4), {
    type: 'bezier-cubic',
    controls: [new Vector3(0, 0, 0), new Vector3(2, 0, 1), new Vector3(3, 2, 2), new Vector3(3, 1, 4)],
});

/** A sixth of an ellipse in the xz plane, rising from (0, 0, 0) (at the end of a quarter it would run level). */
const ellipseUp = (): HalfEdge => pathEdge(new Vector3(0, 0, 0), new Vector3(5 - 5 * Math.cos(Math.PI / 3), 0, 3 * Math.sin(Math.PI / 3)), {
    type: 'ellipse', center: new Vector3(5, 0, 0), axisU: new Vector3(-5, 0, 0), axisV: new Vector3(0, 0, 3),
    startAngle: 0, sweepAngle: Math.PI / 3,
});

describe('translation sweep', () => {
    for (const [name, path] of [['cubic Bézier', bezierUp], ['sixth of an ellipse', ellipseUp]] as const) {
        it(`a square along a ${name}: four exact walls, each paper, the path on every long edge`, () => {
            const { mesh, face } = square(0.25);
            const p = path();
            const res = sweepProfileAlongPath(mesh, face, [p], { frameMode: 'translation' });
            expect(res.sideFaces).toHaveLength(4);
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            for (const f of res.sideFaces) {
                expect(isPaperCertificate(developabilityCertificate(mesh, f))).toBe(true);
                const curved = mesh.getFaceHalfEdges(f, 'outer').filter((h) => h.curve.type !== 'line');
                expect(curved).toHaveLength(2);
            }
            // Each long edge is the path moved to its corner: its middle is the
            // path's middle plus the corner's offset from the path's start.
            const caps = [res.startCap!, res.finalCap!];
            const start = mesh.getFaceVertices(caps[0]).map((v) => v.position.clone());
            const mid = midOf(p);
            const startCentroid = start.reduce((a, b) => a.add(b), new Vector3()).divideScalar(4);
            expect(startCentroid.distanceTo(new Vector3())).toBeLessThan(1e-9);
            for (const h of mesh.halfEdges.values()) {
                if (h.curve.type === 'line' || !h.twin) continue;
                const from = h.twin.vertex.position;
                const isStart = start.some((q) => q.distanceTo(from) < 1e-9);
                if (!isStart) continue;
                expect(midOf(h).distanceTo(mid.clone().add(from))).toBeLessThan(1e-9);
            }
            // The end cap is the start cap moved by the path's chord, orientation kept.
            const end = mesh.getFaceVertices(caps[1]).map((v) => v.position);
            const chord = p.vertex.position.clone().sub(p.twin!.vertex.position);
            for (const q of end) expect(start.some((s0) => s0.clone().add(chord).distanceTo(q) < 1e-9)).toBe(true);
        });
    }

    it('a disc along a cubic Bézier: the round walls are translational patches through the swept circle', () => {
        const { mesh, face } = disc(0.25);
        const p = bezierUp();
        const res = sweepProfileAlongPath(mesh, face, [p], { frameMode: 'translation' });
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const patches = res.sideFaces.filter((f) => f.surface.kind === 'rational-bezier-bicubic-patch');
        expect(patches.length).toBe(res.sideFaces.length);
        expect(patches.length).toBeGreaterThanOrEqual(3);
        // Every patch point is a point of the circle plus a point of the path
        // less its start: its distance from the path point at the same `v`
        // is the radius, in a plane parallel to z = 0.
        const c = p.curve as Extract<EdgeCurve, { type: 'bezier-cubic' }>;
        const bez = (t: number) => {
            const [a, b, d, e] = c.controls;
            const s = 1 - t;
            return a.clone().multiplyScalar(s * s * s).addScaledVector(b, 3 * s * s * t).addScaledVector(d, 3 * s * t * t).addScaledVector(e, t * t * t);
        };
        for (const f of patches) {
            if (f.surface.kind !== 'rational-bezier-bicubic-patch') continue;
            const net = { type: 'rational-bezier-bicubic' as const, controls: f.surface.controls, weights: f.surface.weights };
            for (const [u, v] of [[0.3, 0.2], [0.5, 0.5], [0.8, 0.9]]) {
                const q = pointOnRationalBezierBicubic(net, u, v);
                // The path point at the same height (the path climbs in z strictly).
                let lo = 0, hi = 1;
                for (let k = 0; k < 80; k++) { const m = (lo + hi) / 2; if (bez(m).z < q.z) lo = m; else hi = m; }
                const at = bez((lo + hi) / 2);
                expect(Math.abs(q.distanceTo(at) - 0.25)).toBeLessThan(1e-9);
            }
            expect(isPaperCertificate(developabilityCertificate(mesh, f))).toBe(false);
        }
    });

    it('a path that runs along the profile\'s plane is refused before anything changes', () => {
        const { mesh, face } = square(0.25);
        const flat = pathEdge(new Vector3(0, 0, 0), new Vector3(0, 3, 0), {
            type: 'ellipse', center: new Vector3(), axisU: new Vector3(5, 0, 0), axisV: new Vector3(0, 3, 0),
            startAngle: 0, sweepAngle: Math.PI / 2,
        });
        const before = mesh.faces.size;
        expect(() => sweepProfileAlongPath(mesh, face, [flat], { frameMode: 'translation' })).toThrow(/keeps the profile/);
        expect(mesh.faces.size).toBe(before);
    });
});
