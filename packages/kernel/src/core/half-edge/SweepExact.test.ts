/**
 * The exact sweep along lines and arcs.
 *
 * Ground truth is Pappus (measured on the tessellation, so to 1 %): a profile of area `A` whose area centroid stays
 * on the path sweeps `A · L` along a path of length `L`, miters included
 * (the miter's two wedges balance). Every face is checked on the surface
 * it names: a circle swept along a rounded rectangle is cylinders and
 * torus pieces and nothing flat.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import { sweepProfileAlongPath } from './Sweep';
import { planExactSweep } from './SweepExact';
import { meshFromJSON, meshToJSON } from './HalfEdgeMeshIO';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';

// The patch evaluators tessellate the curved faces; without them each patch is its corner quad.
beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

function soupVolume(mesh: HalfEdgeMesh): number {
    const g = halfEdgeToMeshGL(mesh, 0);
    const p = g.vertProperties, np = g.numProp, t = g.triVerts;
    let v = 0;
    for (let i = 0; i < t.length; i += 3) {
        const a = t[i] * np, b = t[i + 1] * np, c = t[i + 2] * np;
        v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
            - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
            + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
    }
    return v;
}

/** A closed path in z = 0 through `corners` (counter-clockwise), each corner rounded to `r` (0: sharp). */
function roundedPath(corners: [number, number][], r: number): HalfEdge[] {
    const mesh = new HalfEdgeMesh();
    const n = corners.length;
    const pts = corners.map(([x, y]) => new Vector3(x, y, 0));
    const verts: { in: Vector3; out: Vector3; arc: ArcCurve | null }[] = [];
    for (let i = 0; i < n; i++) {
        const p = pts[i];
        const a = pts[(i + n - 1) % n].clone().sub(p).normalize();
        const b = pts[(i + 1) % n].clone().sub(p).normalize();
        if (r === 0) { verts.push({ in: p.clone(), out: p.clone(), arc: null }); continue; }
        // A right-angled corner: the round's center is r along both legs' inward bisector.
        const cin = p.clone().addScaledVector(a, r);
        const cout = p.clone().addScaledVector(b, r);
        const center = p.clone().addScaledVector(a, r).addScaledVector(b, r);
        const ref = cin.clone().sub(center).normalize();
        verts.push({ in: cin, out: cout, arc: { type: 'arc', center, normal: new Vector3(0, 0, 1), radius: r, startAngle: 0, sweepAngle: Math.PI / 2, refAxis: ref } });
    }
    const path: HalfEdge[] = [];
    const vIn = verts.map((v) => mesh.addVertex(v.in));
    const vOut = verts.map((v, i) => (v.arc ? mesh.addVertex(v.out) : vIn[i]));
    const directed = (he: HalfEdge, to: Vector3) => (he.vertex.position.distanceTo(to) < 1e-12 ? he : he.twin!);
    for (let i = 0; i < n; i++) {
        const v = verts[i];
        if (v.arc) path.push(directed(mesh.makeArcEdge(vIn[i], vOut[i], v.arc), v.out));
        const j = (i + 1) % n;
        const res = mesh.makeFaceEdge(vOut[i], vIn[j], true);
        path.push(directed(res, verts[j].in));
    }
    return path;
}

/** A disc of radius `r` square to +x at `at`. */
function disc(mesh: HalfEdgeMesh, at: Vector3, r: number): Face {
    return mesh.makeCircleEdge(at, r, new Vector3(1, 0, 0)).face;
}

function pathLength(path: HalfEdge[]): number {
    let L = 0;
    for (const h of path) {
        if (h.curve.type === 'arc') L += Math.abs(h.curve.sweepAngle) * h.curve.radius;
        else L += h.twin!.vertex.position.distanceTo(h.vertex.position);
    }
    return L;
}

const RECT: [number, number][] = [[0, 0], [8, 0], [8, 5], [0, 5]];

describe('exact sweep along lines and arcs', () => {
    it('a circle along a rounded rectangle: four cylinders and four torus quarters, no facet, Pappus volume', () => {
        const path = roundedPath(RECT, 1.5);
        const mesh = new HalfEdgeMesh();
        const face = disc(mesh, new Vector3(5, -3, 2), 0.4);
        const res = sweepProfileAlongPath(mesh, face, path);
        expect(res.startCap).toBeNull();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect([...mesh.faces.values()].every((f) => f.surface.kind !== 'planar')).toBe(true);
        const want = Math.PI * 0.4 ** 2 * pathLength(path);
        // Every tessellated point sits 0.4 from the path's center line.
        const g = halfEdgeToMeshGL(mesh, 0);
        let worst = 0;
        for (let i = 0; i < g.vertProperties.length; i += g.numProp) {
            const [x, y, z] = [g.vertProperties[i], g.vertProperties[i + 1], g.vertProperties[i + 2]];
            const dx = Math.max(1.5 - x, 0, x - 6.5), dy = Math.max(1.5 - y, 0, y - 3.5);
            worst = Math.max(worst, Math.abs(Math.hypot(Math.hypot(dx, dy) - 1.5, z) - 0.4));
        }
        expect(worst).toBeLessThan(1e-6);
        expect(Math.abs(soupVolume(mesh) / want - 1)).toBeLessThan(1e-2);
        const back = new HalfEdgeMesh();
        meshFromJSON(back, JSON.parse(JSON.stringify(meshToJSON(mesh))));
        expect(back.faces.size).toBe(mesh.faces.size);
        expect(validateMesh(back, '+1', { expectClosed: true })).toEqual([]);
    });

    it('a circle along a sharp rectangle: mitered, each corner an ellipse, Pappus volume', () => {
        const path = roundedPath(RECT, 0);
        const mesh = new HalfEdgeMesh();
        const face = disc(mesh, new Vector3(5, -3, 2), 0.4);
        sweepProfileAlongPath(mesh, face, path);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const ellipses = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'ellipse');
        expect(ellipses.length).toBeGreaterThan(0);
        expect([...mesh.faces.values()].every((f) => f.surface.kind === 'ruled')).toBe(true);
        const want = Math.PI * 0.4 ** 2 * pathLength(path);
        expect(Math.abs(soupVolume(mesh) / want - 1)).toBeLessThan(1e-2);
    });

    it('a molding (a square with one corner rounded off) along the rounded rectangle: exact, and closed', () => {
        const path = roundedPath(RECT, 1.5);
        const mesh = new HalfEdgeMesh();
        // In the plane x = 0: a 0.6 square with its (+y, +z) corner a quarter round of 0.3.
        const p = (y: number, z: number) => new Vector3(0, y, z);
        const v0 = mesh.addVertex(p(0, 0));
        const v1 = mesh.makeEdgeVertex(v0, p(0.6, 0)).vertex;
        const v2 = mesh.makeEdgeVertex(v1, p(0.6, 0.3)).vertex;
        const v3 = mesh.addVertex(p(0.3, 0.6));
        mesh.makeArcEdge(v2, v3, {
            type: 'arc', center: p(0.3, 0.3), normal: new Vector3(1, 0, 0), radius: 0.3,
            startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(0, 1, 0),
        });
        const v4 = mesh.makeEdgeVertex(v3, p(0, 0.6)).vertex;
        const face = mesh.makeFaceEdge(v4, v0).face!;
        sweepProfileAlongPath(mesh, face, path);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const kinds = new Set([...mesh.faces.values()].map((f) => f.surface.kind));
        expect(kinds.has('rational-bezier-bicubic-patch')).toBe(true);
        expect(kinds.has('ruled')).toBe(true);
    });

    it('a tilted arc under the fixed-up frame is left to the faceted sweep', () => {
        const mesh = new HalfEdgeMesh();
        const path = new HalfEdgeMesh();
        const a = path.addVertex(new Vector3(5, 0, 0));
        // A quarter circle in a plane tilted off the horizontal.
        const b = path.addVertex(new Vector3(0, 4, 3));
        const he = path.makeArcEdge(a, b, {
            type: 'arc', center: new Vector3(), normal: new Vector3(0, -0.6, 0.8), radius: 5,
            startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(1, 0, 0),
        });
        const h = he.vertex === b ? he : he.twin!;
        const face = disc(mesh, new Vector3(), 0.3);
        expect(planExactSweep(mesh, face, [h], 'fixed-up')).toBeNull();
        expect(planExactSweep(mesh, face, [h], 'rotation-minimizing')).not.toBeNull();
    });
});
