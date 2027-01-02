/**
 * Plan 041 P3 (absolute-length class): the kernel's zero sentinels are
 * relative to their operands' size, so the same model at 1e-3×, 1× and
 * 1e3× the size answers the same way.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { sampleLoftLoopAtFraction } from './LoftTargets';
import { planRevolve } from './RevolveCompose';
import { handFace } from '../math/CurveSurfaceIntersection.testutil';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { projectPointToRuledUV } from './PointLocation';
import { validateMesh } from './MeshValidator';
import { addPolygonPrismShell } from './CuboidBuilder';

/** A square of side `side` with its first corner at `(k, k, 0)`. */
function squareAt(k: number, side: number): Vector3[] {
    return [
        new Vector3(k, k, 0),
        new Vector3(k + side, k, 0),
        new Vector3(k + side, k + side, 0),
        new Vector3(k, k + side, 0),
    ];
}

describe('ZERO_LENGTH_REL: a length is zero relative to its points', () => {
    it.each([1e-3, 1, 1e3])('a circle at %s× the size has a radius when it clears its center', (k) => {
        const center = new Vector3(k, k, 0);
        const mesh = new HalfEdgeMesh();
        const { vertex } = mesh.makeCircleEdge(center, 1e-7 * k, new Vector3(0, 0, 1));
        expect(vertex.position.distanceTo(center) / (1e-7 * k)).toBeCloseTo(1, 3);
        // Within the rounding of its center, the circle is refused; past it,
        // however small beside the center's distance from the origin, drawn.
        expect(() => new HalfEdgeMesh().makeCircleEdge(center, 1e-16 * k, new Vector3(0, 0, 1))).toThrow(/radius/);
        expect(() => new HalfEdgeMesh().makeCircleEdge(center, 1e-10 * k, new Vector3(0, 0, 1))).not.toThrow();
    });

    it.each([1e-3, 1, 1e3])('a loop at %s× the size is sampled unless its perimeter is within the rounding of its coordinates', (k) => {
        const p = sampleLoftLoopAtFraction(squareAt(k, 1e-6 * k), 0.375);
        expect(p).not.toBeNull();
        expect((p!.x - k) / (1e-6 * k)).toBeCloseTo(1, 6);
        expect((p!.y - k) / (1e-6 * k)).toBeCloseTo(0.5, 6);
        expect(sampleLoftLoopAtFraction(squareAt(k, 1e-16 * k), 0.375)).toBeNull();
    });
});

describe('ZERO_LENGTH_REL squared: a revolve axis is degenerate relative to its ends', () => {
    it.each([1e-3, 1, 1e3])('a short axis at %s× the size is an axis; one within the rounding of its ends is refused', (k) => {
        const mesh = new HalfEdgeMesh();
        const face = handFace(mesh, [
            new Vector3(k, 0, 0), new Vector3(2 * k, 0, 0), new Vector3(2 * k, 0, k), new Vector3(k, 0, k),
        ], () => ({ kind: 'planar' }));
        const origin = new Vector3(0, 0, 0);
        const short = planRevolve(mesh, { kind: 'face', face }, { origin, direction: new Vector3(0, 0, 1e-4 * k) });
        expect(short.ok ? 'ok' : short.reason).toBe('ok');
        const none = planRevolve(mesh, { kind: 'face', face }, { origin: new Vector3(0, 0, k), direction: new Vector3(0, 0, 1e-16 * k) });
        expect(none.ok ? 'ok' : none.reason).toBe('degenerate-axis');
    });
});

describe('ZERO_LENGTH_REL squared: a ruling is of no length relative to its rails', () => {
    it.each([1e-3, 1, 1e3])('a point on a cylinder wall at %s× the size projects to the same (u, v)', (k) => {
        const center = new Vector3(k, k, 0);
        const { wall } = buildMonogonSolid({ center, radius: k, height: 2 * k });
        const phi = 1.1;
        const point = center.clone().add(new Vector3(k * Math.cos(phi), k * Math.sin(phi), 0.8 * k));
        const uv = projectPointToRuledUV(point, wall);
        expect(uv).not.toBeNull();
        expect(Math.min(uv!.v, 1 - uv!.v)).toBeCloseTo(0.4, 6);
        expect(uv!.distSq / (k * k)).toBeLessThan(1e-12);
    });
});

describe('ZERO_LENGTH_REL squared: a dart is of no length relative to its ends', () => {
    it.each([1e-3, 1, 1e3])('a post and a slit at an open corner at %s× the size sort into a valid mesh', (k) => {
        const mesh = new HalfEdgeMesh();
        const o = new Vector3(k, k, 0);
        addPolygonPrismShell(mesh, [
            o.clone(), new Vector3(5 * k, k, 0), new Vector3(5 * k, 4 * k, 0), new Vector3(k, 4 * k, 0),
        ], 2 * k);
        const top = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - 2 * k) < 1e-6 * k));
        expect(top).toHaveLength(1);
        mesh.deleteEntities(new Set([top[0].id]));
        const corner = mesh.findVertexAt(new Vector3(k, k, 2 * k), 1e-6 * k)!;
        const post = mesh.addVertex(new Vector3(k, k, 3 * k));
        mesh.makeFaceEdge(corner, post);
        const before = mesh.faces.size;
        const inside = mesh.addVertex(new Vector3(3 * k, k, k));
        mesh.makeFaceEdge(corner, inside);
        expect(mesh.faces.size).toBe(before);
        expect(validateMesh(mesh, undefined, { checkLoopMembership: true, checkRotationClosure: true })).toEqual([]);
    });
});
