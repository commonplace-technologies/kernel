/**
 * ADR-107 slice 3 — a taper and an apex collapse over an ellipse.
 *
 * Every fixture is a circle of radius `r` drawn about `C` in a plane
 * (a one-edge disc, a circle of three unequal arcs, or a half-disc), then
 * stretched in that plane by a map `S` (the ellipse edges come from the
 * carry). Ground truth never comes from the code under test: a point `q`
 * of the base plane is on the ellipse exactly when `S⁻¹·q` is at distance
 * `r` from `C`; the semi-axes are `r` times the singular values of `S`'s
 * in-plane part; an elliptic frustum's volume is
 * `π·a·b·h·(1 + s + s²)/3`.
 *
 * Three frames: axis-aligned at the origin (a stretch along x); tilted,
 * off the origin, under a SHEAR (the stored `U`, `V` are conjugate, not
 * principal); building scale, tilted, off the origin.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';

import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve, EllipseCurve } from './EdgeCurve';
import { carryGeometryWithVertices } from './CarryTransform';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { hasRails } from './FaceSurface';
import { computeFaceFlux } from './FaceArea';
import { sampleHalfEdgeAtParameters, tessellateHalfEdge } from './EdgeTessellation';
import { loopAreaCentroid, sharedArcCenter, taperPivot } from './TaperPivot';
import { perpendicular } from './DevelopedArcTrim.testutil';
import { pointOnEllipse } from '../math/EllipseMath';

interface Frame {
    name: string;
    C: Vector3;
    n: Vector3;
    e1: Vector3;
    e2: Vector3;
    r: number;
    /** The in-plane map, row-major `[a, b; c, d]` in `(e1, e2)`. */
    S2: [number, number, number, number];
}

function makeFrame(name: string, C: Vector3, axis: Vector3, r: number, S2: Frame['S2']): Frame {
    const n = axis.clone().normalize();
    const e1 = perpendicular(n);
    const e2 = new Vector3().crossVectors(n, e1).normalize();
    return { name, C, n, e1, e2, r, S2 };
}

const FRAMES: Frame[] = [
    makeFrame('axis-aligned, at the origin', new Vector3(), new Vector3(0, 0, 1), 2, [1.8, 0, 0, 1]),
    makeFrame('tilted, off-origin, sheared', new Vector3(13.7, -4.2, 6.9), new Vector3(0.31, -0.52, 0.79), 3, [1.6, 0.45, 0, 0.8]),
    makeFrame('building scale, tilted, off-origin', new Vector3(250, -130, 12), new Vector3(-0.4, 0.3, 0.86), 40, [0.62, -0.21, 0.13, 1.35]),
];

/** The world map: `S` about `C` in the frame's plane, the normal kept. */
function worldMap(f: Frame): Matrix4 {
    const B = new Matrix4().makeBasis(f.e1, f.e2, f.n);
    const [a, b, c, d] = f.S2;
    const S = new Matrix4().set(a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
    return new Matrix4().makeTranslation(f.C.x, f.C.y, f.C.z)
        .multiply(B).multiply(S).multiply(B.clone().invert())
        .multiply(new Matrix4().makeTranslation(-f.C.x, -f.C.y, -f.C.z));
}

/** Semi-axes `a ≥ b` of the stretched circle: `r` times `S`'s singular values. */
function semiAxes(f: Frame): { a: number; b: number; det: number } {
    const [p, q, s, t] = f.S2;
    const det = Math.abs(p * t - q * s);
    const fro = p * p + q * q + s * s + t * t;
    const disc = Math.sqrt(Math.max(0, fro * fro - 4 * det * det));
    return { a: f.r * Math.sqrt((fro + disc) / 2), b: f.r * Math.sqrt((fro - disc) / 2), det };
}

function at(f: Frame, x: number, y: number, z = 0): Vector3 {
    return f.C.clone().addScaledVector(f.e1, x).addScaledVector(f.e2, y).addScaledVector(f.n, z);
}

function arcIn(f: Frame, from: number, sweep: number): ArcCurve {
    return { type: 'arc', center: f.C.clone(), normal: f.n.clone(), radius: f.r, startAngle: from, sweepAngle: sweep, refAxis: f.e1.clone() };
}

type Shape = 'disc' | 'three-arcs' | 'half-disc';

/** The circle (or half-disc) of `f`, stretched by `S`: its face and the map. */
function ellipticFace(f: Frame, shape: Shape): { mesh: HalfEdgeMesh; face: Face; M: Matrix4 } {
    const mesh = new HalfEdgeMesh();
    let face: Face;
    if (shape === 'disc') {
        face = mesh.makeCircleEdge(f.C, f.r, f.n).face;
    } else if (shape === 'three-arcs') {
        // Unequal arcs, each under a half-turn (a wall over an arc of more
        // than a half-turn is emitted inside-out by the compose converter
        // whatever the arc's kind; reported separately).
        const angles = [0, 100, 220].map((d) => (d * Math.PI) / 180);
        const verts = angles.map((a) => mesh.addVertex(at(f, f.r * Math.cos(a), f.r * Math.sin(a))));
        for (let i = 0; i < 3; i++) {
            const j = (i + 1) % 3;
            const sweep = (j === 0 ? angles[0] + 2 * Math.PI : angles[j]) - angles[i];
            mesh.makeArcEdge(verts[i], verts[j], arcIn(f, angles[i], sweep), false, false);
        }
        face = [...mesh.faces.values()].find((x) => mesh.getFaceHalfEdges(x).length === 3)!;
    } else {
        const v1 = mesh.addVertex(at(f, -f.r, 0));
        const v2 = mesh.addVertex(at(f, f.r, 0));
        mesh.makeFaceEdge(v1, v2);
        mesh.makeArcEdge(v1, v2, arcIn(f, Math.PI, -Math.PI), false, true);
        face = [...mesh.faces.values()].find((x) => mesh.getFaceHalfEdges(x).length === 2)!;
    }
    expect(face).toBeTruthy();
    // Wind every fixture counter-clockwise about `n`, so it is extruded
    // along `+n` (the digon comes out the other way round).
    const ring = mesh.getFaceEdges(face, 'outer').flatMap((he) => tessellateHalfEdge(he, 1e-3 * f.r));
    const newell = new Vector3();
    for (let i = 0; i < ring.length; i++) newell.add(new Vector3().crossVectors(ring[i], ring[(i + 1) % ring.length]));
    if (newell.dot(f.n) < 0) mesh.reverseFaceWinding(face);
    const M = worldMap(f);
    const ids = new Set([...mesh.vertices.keys()]);
    for (const v of mesh.vertices.values()) v.position.applyMatrix4(M);
    const report = carryGeometryWithVertices(mesh, ids, M);
    expect(report.stretched).toBe(0);
    for (const he of mesh.getFaceEdges(face, 'outer')) {
        if (he.curve.type !== 'line') expect(he.curve.type).toBe('ellipse');
    }
    return { mesh, face, M };
}

/** Distance of `q` (in the plane `z` along `n`, scaled by `s` about the axis) from the stretched circle, in world units. */
function offEllipse(f: Frame, M: Matrix4, q: Vector3, z: number, s: number): number {
    const flat = q.clone().addScaledVector(f.n, -z);
    // Undo the taper about C, then the stretch.
    const unscaled = f.C.clone().addScaledVector(flat.sub(f.C), 1 / s);
    const p = unscaled.applyMatrix4(M.clone().invert()).sub(f.C);
    const { a } = semiAxes(f);
    return Math.abs(Math.hypot(p.dot(f.e1), p.dot(f.e2)) - f.r) * a / f.r * s + Math.abs(p.dot(f.n));
}

/**
 * The largest distance of a ruling of `wall` from the line through its
 * rail A end and `apex`. A ruling joins rail A at `t` to rail B at the
 * parameter the surface pairs with it: `t`, or `1 − t` where the two rails
 * are walked opposite ways round (a monogon band). The smaller of the two
 * readings is the wall's.
 */
function rulingOffApex(wall: Face, apex: Vector3): number {
    if (!hasRails(wall.surface)) throw new Error('not a wall');
    const ts = [0, 0.13, 0.31, 0.5, 0.77, 0.9, 1];
    const A = sampleHalfEdgeAtParameters(wall.surface.railA, ts);
    const B = sampleHalfEdgeAtParameters(wall.surface.railB, ts);
    const Br = sampleHalfEdgeAtParameters(wall.surface.railB, ts.map((t) => 1 - t));
    const offLine = (p: Vector3, q: Vector3) => q.clone().sub(p).cross(apex.clone().sub(p).normalize()).length();
    const same = ts.reduce((m, _, i) => Math.max(m, offLine(A[i], B[i])), 0);
    const rev = ts.reduce((m, _, i) => Math.max(m, offLine(A[i], Br[i])), 0);
    return Math.min(same, rev);
}

function scaleOf(f: Frame): number {
    return f.C.length() + 4 * f.r;
}

describe('ADR-107 slice 3 — the taper pivot over an ellipse', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            for (const shape of ['disc', 'three-arcs'] as Shape[]) {
                it(`a stretched ${shape}: the pivot is the ellipse's center, and the area centroid is too`, () => {
                    const { mesh, face } = ellipticFace(f, shape);
                    const edges = mesh.getFaceEdges(face, 'outer');
                    const verts = mesh.getFaceVertices(face, 'outer');
                    const tol = 1e-12 * scaleOf(f);
                    expect(sharedArcCenter(edges, f.n)!.distanceTo(f.C)).toBeLessThan(tol);
                    expect(taperPivot(verts, edges, f.n).distanceTo(f.C)).toBeLessThan(tol);
                    // Closed form, not a sampled one: the elliptic sectors.
                    expect(loopAreaCentroid(edges, f.n)!.distanceTo(f.C)).toBeLessThan(1e-9 * scaleOf(f));
                });
            }

            it('a stretched half-disc: the pivot is the ellipse\'s center; the area centroid is the image of the half-disc\'s', () => {
                const { mesh, face, M } = ellipticFace(f, 'half-disc');
                const edges = mesh.getFaceEdges(face, 'outer');
                expect(sharedArcCenter(edges, f.n)!.distanceTo(f.C)).toBeLessThan(1e-12 * scaleOf(f));
                // The half-disc's centroid is 4r/3π off the chord; an affine map keeps it.
                const want = at(f, 0, (4 * f.r) / (3 * Math.PI)).applyMatrix4(M);
                expect(loopAreaCentroid(edges, f.n)!.distanceTo(want)).toBeLessThan(1e-9 * scaleOf(f));
                // Either way round the normal.
                expect(loopAreaCentroid(edges, f.n.clone().negate())!.distanceTo(want)).toBeLessThan(1e-9 * scaleOf(f));
            });
        });
    }
});

describe('ADR-107 slice 3 — a tapered extrude over an ellipse is an elliptic frustum', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            for (const shape of ['disc', 'three-arcs', 'half-disc'] as Shape[]) {
                it(`${shape}: the top is the base scaled about the center, every ruling meets one apex on the axis`, () => {
                    const { mesh, face, M } = ellipticFace(f, shape);
                    const h = 1.7 * f.r;
                    const s = 0.55;
                    const baseTwin = face.outerLoop!.twin!;
                    const out: { topFace?: Face; topArcCurves?: Array<ArcCurve | EllipseCurve> } = {};
                    mesh.extrudeFace(face, h, out, s);
                    closeBottomFromNullFaceLoop(mesh, baseTwin);
                    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);

                    const tol = 1e-9 * scaleOf(f);
                    const tops = out.topArcCurves!.filter((c): c is EllipseCurve => c.type === 'ellipse');
                    expect(tops.length).toBe(out.topArcCurves!.length);
                    for (const e of tops) {
                        expect(e.center.distanceTo(at(f, 0, 0, h))).toBeLessThan(tol);
                        for (let k = 0; k <= 8; k++) expect(offEllipse(f, M, pointOnEllipse(e, k / 8), h, s)).toBeLessThan(tol);
                    }
                    for (const v of mesh.getFaceVertices(out.topFace!, 'outer')) {
                        expect(Math.abs(v.position.clone().sub(f.C).dot(f.n) - h)).toBeLessThan(tol);
                    }

                    // The walls on the ellipses: every ruling runs through
                    // C + n·h/(1 − s), so the wall is a cone over the
                    // ellipse with its apex on the axis.
                    const apex = at(f, 0, 0, h / (1 - s));
                    const walls = [...mesh.faces.values()].filter((x) => hasRails(x.surface)
                        && x.surface.railA.curve.type === 'ellipse' && x.surface.railB.curve.type === 'ellipse');
                    expect(walls.length).toBe(shape === 'disc' ? 1 : shape === 'three-arcs' ? 3 : 1);
                    for (const w of walls) expect(rulingOffApex(w, apex)).toBeLessThan(tol);

                    // The volume of the elliptic frustum, against the render soup.
                    const { a, b } = semiAxes(f);
                    const area = shape === 'half-disc' ? Math.PI * a * b / 2 : Math.PI * a * b;
                    const want = area * h * (1 + s + s * s) / 3;
                    // Exact in the kernel: each face's own flux.
                    let flux = 0;
                    for (const x of mesh.faces.values()) flux += computeFaceFlux(mesh, x, f.C) / 3;
                    expect(Math.abs(flux - want)).toBeLessThan(1e-9 * want);
                    // And the compose soup, which every Boolean reads, within its chords.
                    expect(Math.abs(computeSignedVolume(mesh) - want)).toBeLessThan(3e-3 * want);
                });
            }

            it('the wall\'s rulings pass through the apex on the axis (one ruling per parameter)', () => {
                const { mesh, face } = ellipticFace(f, 'disc');
                const h = 1.3 * f.r;
                const s = 0.4;
                mesh.extrudeFace(face, h, undefined, s);
                const apex = at(f, 0, 0, h / (1 - s));
                const wall = [...mesh.faces.values()].find((x) => hasRails(x.surface))!;
                expect(rulingOffApex(wall, apex)).toBeLessThan(1e-9 * scaleOf(f));
            });

            it('apex collapse of a stretched three-arc circle: the apex is over the ellipse\'s center', () => {
                const { mesh, face } = ellipticFace(f, 'three-arcs');
                const h = 2.1 * f.r;
                const [apex] = mesh.extrudeFace(face, h, undefined, 0);
                expect(apex.position.distanceTo(at(f, 0, 0, h))).toBeLessThan(1e-9 * scaleOf(f));
                expect(validateMesh(mesh)).toEqual([]);
            });

            it('apex collapse of a one-edge ellipse is an elliptic cone on its disc', () => {
                const { mesh, face } = ellipticFace(f, 'disc');
                mesh.extrudeFace(face, f.r, undefined, 0);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                expect([...mesh.faces.values()].map((x) => x.surface.kind).sort()).toEqual(['planar', 'trimmed-rail']);
            });
        });
    }
});
