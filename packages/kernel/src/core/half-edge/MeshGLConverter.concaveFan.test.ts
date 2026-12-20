/**
 * `halfEdgeToMeshGL` triangulates a single-loop planar face by a corner
 * fan only when the loop is convex; a concave loop goes through earcut.
 *
 * The composer's coplanar merge produces concave faces routinely: a floor
 * cut by a notch is U-shaped, and a tunnel wall between chorded cylinder
 * facets is an 8-gon with reflex corners. A fan over such a face emits
 * reverse-wound triangles across area the face does not have. The soup's
 * signed volume still nets out, so nothing looked wrong until a composite
 * was composed AGAIN (a D6 fold, a hosted cut): manifold then
 * returned a different solid (a notched box 3.39 → 2.19 in two pieces; a
 * box-drilled cylinder +0.6% under a tilt).
 *
 * The fixtures come from the kernel's Boolean, whose cuts leave the same
 * concave faces, and manifold-3d reads the soup directly as the oracle.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from './CuboidBuilder';
import { computeSignedVolume } from './MeshValidator';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { loadExactBooleanEngine } from '../bsp/MeshBoolean';
import { differenceOf, loadManifoldOracle, readMesh } from './ManifoldOracle.testutil';

beforeAll(async () => {
    await Promise.all([loadManifoldOracle(), loadExactBooleanEngine()]);
}, 30_000);

type V3 = [number, number, number];
function box(min: V3, max: V3): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

/** Planar faces whose loop has a reflex corner (what a fan would get wrong). */
function concaveFaces(mesh: HalfEdgeMesh): number {
    let n = 0;
    for (const f of mesh.faces.values()) {
        if (f.surface.kind !== 'planar' || f.innerLoops.length > 0) continue;
        const vs = mesh.getFaceVertices(f).map((v) => v.position);
        const nf = newell(vs);
        for (let i = 0; i < vs.length; i++) {
            const a = vs[(i + vs.length - 1) % vs.length], b = vs[i], c = vs[(i + 1) % vs.length];
            if (b.clone().sub(a).cross(c.clone().sub(b)).dot(nf) < -1e-12) { n++; break; }
        }
    }
    return n;
}

function newell(vs: readonly Vector3[]): Vector3 {
    const nf = new Vector3();
    for (let i = 0; i < vs.length; i++) {
        const p = vs[i], q = vs[(i + 1) % vs.length];
        nf.x += (p.y - q.y) * (p.z + q.z);
        nf.y += (p.z - q.z) * (p.x + q.x);
        nf.z += (p.x - q.x) * (p.y + q.y);
    }
    return nf;
}

/** Reverse-wound triangles (against the face's Newell normal) over every planar face's own soup. */
function reverseWound(mesh: HalfEdgeMesh): number {
    let n = 0;
    for (const f of mesh.faces.values()) {
        if (f.surface.kind !== 'planar') continue;
        const nf = newell(mesh.getFaceVertices(f).map((v) => v.position));
        const { vertProperties: P, triVerts: T } = halfEdgeToMeshGL(mesh, 0, new Set([f.id]));
        const at = (i: number) => new Vector3(P[3 * i], P[3 * i + 1], P[3 * i + 2]);
        for (let k = 0; k < T.length; k += 3) {
            const a = at(T[k]), b = at(T[k + 1]), c = at(T[k + 2]);
            if (b.sub(a).cross(c.sub(a)).dot(nf) < 0) n++;
        }
    }
    return n;
}

function placed(mesh: HalfEdgeMesh, m: Matrix4): HalfEdgeMesh {
    const out = new HalfEdgeMesh();
    out.fromJSON(mesh.toJSON());
    for (const v of out.vertices.values()) v.position.applyMatrix4(m);
    return out;
}

describe('halfEdgeToMeshGL — concave planar faces are earcut, not fanned', () => {
    it('a notched box: its U-shaped faces are earcut and manifold-3d reads the solid', () => {
        const notched = differenceOf(box([0, 0, 0], [4, 0.3, 3]), [box([1.5, -0.1, -0.1], [2.5, 0.1, 2.1])]);
        expect(computeSignedVolume(notched)).toBeCloseTo(3.39, 6);
        expect(concaveFaces(notched)).toBeGreaterThan(0);
        expect(reverseWound(notched)).toBe(0);
        const read = readMesh(notched);
        expect(read.status).toBe('NoError');
        expect(read.components).toBe(1);
        expect(read.volume).toBeCloseTo(3.39, 5);
    });

    it('a chorded cylinder drilled at an angle reads as the same solid, tilted and off-origin', () => {
        // Sixteen flat facets, as the composer chorded a cylinder: the drill's
        // tunnel walls between facets are polygons with reflex corners.
        const cyl = new HalfEdgeMesh();
        const ring = Array.from({ length: 16 }, (_, i) => new Vector3(3 * Math.cos(i * Math.PI / 8), 3 * Math.sin(i * Math.PI / 8), 0));
        addPolygonPrismShell(cyl, ring, 4);
        expect(computeSignedVolume(cyl)).toBeGreaterThan(0);
        const drill = placed(box([-4, -0.5, 0.8], [4, 0.5, 2.9]), new Matrix4().makeRotationZ(0.7));
        const drilled = differenceOf(cyl, [drill]);
        expect(concaveFaces(drilled)).toBeGreaterThan(0);
        expect(reverseWound(drilled)).toBe(0);
        const v0 = readMesh(drilled);
        expect(v0.status).toBe('NoError');
        expect(v0.components).toBe(1);
        const pose = new Matrix4().compose(
            new Vector3(7, -3, 2), new Quaternion().setFromAxisAngle(new Vector3(1, 1, 0.4).normalize(), 0.45), new Vector3(1, 1, 1));
        const moved = placed(drilled, pose);
        expect(reverseWound(moved)).toBe(0);
        const read = readMesh(moved);
        expect(read.status).toBe('NoError');
        expect(read.components).toBe(1);
        expect(Math.abs(read.volume - v0.volume)).toBeLessThan(1e-4 * v0.volume);
    });

    it('control: a convex quad is still a two-triangle fan', () => {
        const m = box([0, 0, 0], [1, 1, 1]);
        const face = [...m.faces.values()][0];
        expect(halfEdgeToMeshGL(m, 0, new Set([face.id])).triVerts.length).toBe(6);
    });
});
