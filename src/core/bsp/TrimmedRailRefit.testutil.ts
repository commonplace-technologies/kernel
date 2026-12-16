/**
 * Fixtures and INDEPENDENT measures for the ADR-026 §G re-fit tests.
 *
 * A host is a solid of revolution-like shape (cylinder, frustum, oblique
 * cylinder) with a known analytic wall, placed in an arbitrary frame; a
 * cutter is a cuboid given in the host's LOCAL frame (z along the axis,
 * x through the wall's seam). The measures never read a face descriptor:
 * the wall is the closed-form surface of the fixture.
 * @internal
 */
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { hasRails } from '../half-edge/FaceSurface';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { halfEdgeToMeshGL } from '../half-edge/MeshGLConverter';
import { faceFillTriangles } from '../half-edge/FaceFillTriangles';
import { hostPatchImplOrNull } from '../half-edge/HostPatchCore';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { buildMonogonSolid, shearTopRail } from '../half-edge/DevelopedArcTrim.testutil';
import { expect } from 'vitest';
import { validateMesh, computeEulerPoincareCounts, computeSignedVolume } from '../half-edge/MeshValidator';
import { renderDeviationFor } from '../half-edge/RenderDeviation';
import { surfaceOf } from '../half-edge/TorsalDecal.testutil';
import { railPairPoint } from '../math/RailPairSurface';
import { meshDifference } from './MeshBoolean';
import type { TrimmedRailRefitReport } from './TrimmedRailRefit';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../half-edge/CurvedSurfaceBuilders';

/** @internal */
export interface RefitHost {
    name: string;
    mesh: HalfEdgeMesh;
    /** Local → world. */
    frame: Matrix4;
    radius: number;
    height: number;
    /** Top radius / bottom radius. */
    taper: number;
    /** Top-circle shift, in the local frame (z = 0). */
    shear: Vector3;
    /** A length scale for tolerances. */
    scale: number;
    /** Signed distance of a WORLD point from the analytic wall, measured
     * in its section plane. */
    offWall(p: Vector3): number;
}

function frameOf(center: Vector3, axis: Vector3, through: Vector3): Matrix4 {
    const z = axis.clone().normalize();
    const x = through.clone().sub(center);
    x.addScaledVector(z, -x.dot(z)).normalize();
    const y = new Vector3().crossVectors(z, x);
    return new Matrix4().makeBasis(x, y, z).setPosition(center);
}

function analytic(
    name: string, mesh: HalfEdgeMesh, frame: Matrix4,
    radius: number, height: number, taper: number, shear: Vector3,
): RefitHost {
    const inv = frame.clone().invert();
    return {
        name, mesh, frame, radius, height, taper, shear,
        scale: Math.max(radius, height),
        offWall(p: Vector3): number {
            const q = p.clone().applyMatrix4(inv);
            const t = q.z / height;
            const r = Math.hypot(q.x - shear.x * t, q.y - shear.y * t);
            return r - radius * (1 + (taper - 1) * t);
        },
    };
}

/**
 * A monogon solid (one wall, two caps): a right cylinder, a frustum
 * (`taper`), or an oblique cylinder / cone (`shear`, world vector in the
 * top circle's plane).
 * @internal
 */
export function monogonHost(name: string, opts: {
    radius: number; height: number; taper?: number;
    center?: Vector3; axis?: Vector3; shear?: Vector3;
}): RefitHost {
    const center = opts.center ?? new Vector3();
    const axis = (opts.axis ?? new Vector3(0, 0, 1)).clone().normalize();
    const { mesh, wall } = buildMonogonSolid({
        radius: opts.radius, height: opts.height, scale: opts.taper, center, axis,
    });
    if (!hasRails(wall.surface)) throw new Error('no wall');
    // Local x runs through the seam (the bottom rail's one vertex).
    let seam: Vector3 | null = null;
    for (const rail of [wall.surface.railA, wall.surface.railB]) {
        if ((rail.curve as ArcCurve).center.distanceTo(center) < 1e-9) seam = rail.vertex.position.clone();
    }
    if (!seam) throw new Error('no seam');
    const frame = frameOf(center, axis, seam);
    let shearLocal = new Vector3();
    if (opts.shear) {
        shearTopRail(wall, center, opts.shear);
        shearLocal = opts.shear.clone().transformDirection(frame.clone().invert());
        shearLocal.multiplyScalar(opts.shear.length());
    }
    return analytic(name, mesh, frame, opts.radius, opts.height, opts.taper ?? 1, shearLocal);
}

/** A right cylinder whose wall is TWO half-turn bands (no seam pillar).
 * @internal */
export function digonHost(radius: number, height: number): RefitHost {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(radius, 0, height));
    const v2 = mesh.addVertex(new Vector3(-radius, 0, height));
    const arc = (startAngle: number): ArcCurve => ({
        type: 'arc', center: new Vector3(0, 0, height), normal: new Vector3(0, 0, 1),
        radius, startAngle, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    mesh.makeArcEdge(v1, v2, arc(0));
    mesh.makeArcEdge(v1, v2, arc(Math.PI), false, true);
    const disk = [...mesh.faces.values()][0];
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, -height);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    return analytic('digon cylinder', mesh, new Matrix4(), radius, height, 1, new Vector3());
}

/** A cuboid given in the host's local frame, optionally turned about its
 * own center first (`tilt`, local).
 * @internal */
export function localBox(host: RefitHost, min: Vector3, max: Vector3, tilt?: Matrix4): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    let m = host.frame.clone();
    if (tilt) {
        const c = min.clone().add(max).multiplyScalar(0.5);
        const about = new Matrix4().makeTranslation(c.x, c.y, c.z)
            .multiply(tilt).multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
        m = m.multiply(about);
    }
    bakeRigidTransform(mesh, m);
    return mesh;
}

/** The result's curved faces (anything not flat).
 * @internal */
export function curvedFaces(mesh: HalfEdgeMesh): Face[] {
    return [...mesh.faces.values()].filter((f) =>
        f.surface.kind === 'trimmed-rail' || (hasRails(f.surface) && !isEffectivelyPlanar(mesh, f)));
}

/** Every point the kernel fills `face` with (triangle vertices).
 * @internal */
export function fillPoints(mesh: HalfEdgeMesh, face: Face): Vector3[] {
    const grid = hostPatchImplOrNull()?.viewportFill(mesh)?.faces.get(face.id)?.positions;
    const flat = grid ?? faceFillTriangles(mesh, face) ?? [];
    const out: Vector3[] = [];
    for (let i = 0; i + 2 < flat.length; i += 3) out.push(new Vector3(flat[i], flat[i + 1], flat[i + 2]));
    return out;
}

/** Directed edges of the composer soup with no reverse partner (0 = the
 * soup is watertight).
 * @internal */
export function openSoupEdges(mesh: HalfEdgeMesh): number {
    const soup = halfEdgeToMeshGL(mesh, 0);
    const seen = new Map<string, number>();
    for (let t = 0; t + 2 < soup.triVerts.length; t += 3) {
        for (let k = 0; k < 3; k++) {
            const a = soup.triVerts[t + k], b = soup.triVerts[t + (k + 1) % 3];
            seen.set(`${a}|${b}`, (seen.get(`${a}|${b}`) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const [key, n] of seen) {
        const [a, b] = key.split('|');
        if (n !== 1 || seen.get(`${b}|${a}`) !== 1) open++;
    }
    return open;
}

/** Wall area a local cuboid removes from a RIGHT cylinder, closed form
 * in `z`, the angular measure by dense sampling (error < 2e-6 rad).
 * @internal */
export function cylinderAreaInBox(host: RefitHost, min: Vector3, max: Vector3): number {
    const R = host.radius;
    const dz = Math.max(0, Math.min(max.z, host.height) - Math.max(min.z, 0));
    const N = 4_000_000;
    let inside = 0;
    for (let i = 0; i < N; i++) {
        const th = ((i + 0.5) / N) * 2 * Math.PI;
        const x = R * Math.cos(th), y = R * Math.sin(th);
        if (x > min.x && x < max.x && y > min.y && y < max.y) inside++;
    }
    return R * dz * (inside / N) * 2 * Math.PI;
}

/** `host − box`, re-fitted, with the faceted result of the same Boolean
 * beside it.
 * @internal */
export function refit(host: { mesh: HalfEdgeMesh }, box: HalfEdgeMesh) {
    const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
    const result = meshDifference(host.mesh, box, { refitCurvedFaces: true, refitReport: report });
    const faceted = meshDifference(host.mesh, box);
    if (!result.ok || !faceted.ok) throw new Error(`Boolean failed: ${JSON.stringify([result, faceted]).slice(0, 300)}`);
    return { mesh: result.mesh, faceted: faceted.mesh, report };
}

/** Everything the accuracy contract (ADR-026 §G.2) asks of a re-fitted
 * result.
 * @internal */
export function expectOnSurface(
    host: RefitHost, mesh: HalfEdgeMesh, faceted: HalfEdgeMesh, genus: number, report: TrimmedRailRefitReport,
): void {
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    const ep = computeEulerPoincareCounts(mesh);
    expect([ep.C, ep.G]).toEqual([1, genus]);
    const curved = report.refitted.map((r) => mesh.faces.get(r.faceId)!);
    for (const f of curved) expect(['ruled', 'developable-bezier', 'trimmed-rail']).toContain(f.surface.kind);
    expect(curved.length).toBeGreaterThan(0);
    const tol = 1e-9 * host.scale;
    let filled = 0;
    for (const face of curved) {
        // Boundary vertices ON the analytic wall …
        const heads = [face.outerLoop!, ...face.innerLoops];
        for (const head of heads) {
            let h = head;
            do {
                expect(Math.abs(host.offWall(h.vertex.position))).toBeLessThan(tol);
                h = h.next!;
            } while (h !== head);
        }
        // … every point of the surface the face CARRIES (its descriptor,
        // read independently of how it is drawn) …
        const S = face.surface.kind === 'trimmed-rail'
            ? ((rails) => (u: number, v: number) => railPairPoint(rails, u, v))(face.surface.rails)
            : surfaceOf(face);
        for (let i = 0; i <= 16; i++) {
            for (let j = 0; j <= 4; j++) {
                expect(Math.abs(host.offWall(S(i / 16, j / 4)))).toBeLessThan(tol);
            }
        }
        // … and what it is drawn with stays within the render budget.
        const pts = fillPoints(mesh, face);
        filled += pts.length;
        let worst = 0;
        for (const p of pts) worst = Math.max(worst, Math.abs(host.offWall(p)));
        // (The wall is chorded at its own deviation, 1e-3 of its radius.)
        expect(worst).toBeLessThan(1.5 * renderDeviationFor(host.radius));
    }
    expect(filled).toBeGreaterThan(0);
    // No faceted band left: nothing flat stands where the wall was.
    for (const face of mesh.faces.values()) {
        if (curved.includes(face)) continue;
        const verts = mesh.getFaceVertices(face, 'outer');
        if (verts.length < 3) continue;
        const c = new Vector3();
        for (const v of verts) c.add(v.position);
        c.divideScalar(verts.length);
        // A facet's centroid sits a sagitta inside the wall; a cap's or a
        // cutter face's does not come near it.
        expect(Math.abs(host.offWall(c))).toBeGreaterThan(1e-2 * host.radius);
    }
    // The composer's soup of it is watertight, and it encloses what the
    // faceted result encloses.
    expect(openSoupEdges(mesh)).toBe(0);
    const v = computeSignedVolume(mesh), vf = computeSignedVolume(faceted);
    expect(v).toBeGreaterThan(0);
    expect(Math.abs(v - vf) / vf).toBeLessThan(5e-3);
}

