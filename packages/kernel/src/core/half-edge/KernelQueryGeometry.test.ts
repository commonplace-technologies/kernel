/**
 * The exact-geometry reads of `kernelQuery`: `edgeCurve`, `faceSurface`, `intersectEdges`,
 * `intersectEdgeFace` and `tangentPlane`. Each definition is checked
 * against the kernel's own evaluation of the same entity (`edgePointAt`,
 * `facePointAt`), so a definition that runs the wrong way, or a surface
 * whose parameters are not the face's, fails here.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { buildMonogonSolid, shearTopRail } from './DevelopedArcTrim.testutil';
import { kernelQuery, type CurveDef, type Point3, type SurfaceDef } from './KernelQuery';
import { curveDefOf } from './KernelQueryGeometry';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import type { EdgeCurve } from './EdgeCurve';
import { loadKernel } from '../kernelLoad';

beforeAll(async () => { await loadKernel(); });

const TS = [0, 0.13, 0.5, 0.77, 1];

function expectPlain(value: unknown): void {
    expect(JSON.parse(JSON.stringify(value))).toEqual(value);
}

function close(a: Point3 | null | undefined, b: Point3, digits = 9): void {
    expect(a).toBeTruthy();
    a!.forEach((c, i) => expect(c).toBeCloseTo(b[i], digits));
}

const add = (a: Point3, b: Point3, s = 1): Point3 => [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]];
const cross = (a: Point3, b: Point3): Point3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const binom = (n: number, k: number): number => { let r = 1; for (let i = 1; i <= k; i++) r = r * (n - k + i) / i; return r; };

/** A curve definition evaluated from its documented formula. */
function evalCurve(d: CurveDef, t: number): Point3 {
    switch (d.kind) {
        case 'line': return add(d.start, add(d.end, d.start, -1), t);
        case 'arc': {
            const th = (d.startDegrees + t * d.sweepDegrees) * Math.PI / 180;
            expect(d.startAngle + t * d.sweepAngle).toBeCloseTo(th, 12);
            const f = cross(d.normal, d.refAxis);
            return add(add(d.center, d.refAxis, d.radius * Math.cos(th)), f, d.radius * Math.sin(th));
        }
        case 'ellipse': {
            const th = (d.startDegrees + t * d.sweepDegrees) * Math.PI / 180;
            expect(d.startAngle + t * d.sweepAngle).toBeCloseTo(th, 12);
            const p = add(add(d.center, d.axisU, Math.cos(th)), d.axisV, Math.sin(th));
            // The principal form names the same point.
            const q = add(add(d.center, d.major, Math.cos(th - d.phase)), d.minor, Math.sin(th - d.phase));
            close(q, p, 9);
            return p;
        }
        case 'bezier': {
            const n = d.controls.length - 1;
            let x = 0, y = 0, z = 0, w = 0;
            d.controls.forEach((c, i) => {
                const b = binom(n, i) * (1 - t) ** (n - i) * t ** i * (d.weights?.[i] ?? 1);
                x += b * c[0]; y += b * c[1]; z += b * c[2]; w += b;
            });
            return [x / w, y / w, z / w];
        }
        default: throw new Error(`no formula for ${d.kind}`);
    }
}

/** A wire `v1 → v2` carrying `curve`. */
function wire(mesh: HalfEdgeMesh, a: Vector3, b: Vector3, curve?: EdgeCurve): HalfEdge {
    return mesh.createHalfEdgePair(mesh.addVertex(a), mesh.addVertex(b), curve).h1;
}

/** Both halves' definitions agree with the kernel's sampling of that half. */
function expectDefFollowsHalves(h: HalfEdge): void {
    for (const half of [h, h.twin!]) {
        const d = curveDefOf(half)!;
        const pts = sampleHalfEdgeAtParameters(half, TS);
        TS.forEach((t, i) => close(evalCurve(d, t), [pts[i].x, pts[i].y, pts[i].z], 9));
    }
}

describe('kernelQuery.edgeCurve', () => {
    it('reads a cube edge as the line from its start to its end', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 2, 3) });
        const q = kernelQuery(mesh)!;
        for (const id of q.edgeIds()) {
            const e = q.edge(id)!;
            const d = q.edgeCurve(id)!;
            expectPlain(d);
            expect(d).toEqual({ kind: 'line', start: q.position(e.start!), end: q.position(e.end) });
        }
    });

    it('reads a circle rim as its arc, turned to run the way the edge does', () => {
        const { mesh } = buildMonogonSolid({ radius: 2, height: 3 });
        const q = kernelQuery(mesh)!;
        const arcs = q.edgeIds().filter((id) => q.edge(id)!.curve === 'arc');
        expect(arcs).toHaveLength(2);
        for (const id of arcs) {
            const d = q.edgeCurve(id)!;
            expectPlain(d);
            expect(d.kind).toBe('arc');
            if (d.kind !== 'arc') continue;
            expect(d.radius).toBeCloseTo(2, 12);
            expect(Math.abs(d.sweepDegrees)).toBeCloseTo(360, 10);
            for (const t of TS) close(evalCurve(d, t), q.edgePointAt(id, t)!, 9);
            expectDefFollowsHalves(mesh.halfEdges.get(id)!);
        }
    });

    it('reads open arcs, ellipses and Béziers both ways along their edge', () => {
        const mesh = new HalfEdgeMesh();
        const z = new Vector3(0, 0, 1);
        // A quarter arc stored from (1,0) to (0,1); the wire runs the other way.
        const arc = wire(mesh, new Vector3(0, 1, 0), new Vector3(1, 0, 0), {
            type: 'arc', center: new Vector3(), normal: z, radius: 1, startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(1, 0, 0),
        });
        // An ellipse arc on conjugate (not perpendicular) semi-diameters.
        const U = new Vector3(3, 0, 0), V = new Vector3(1, 1.5, 0.5);
        const ell = wire(mesh, U.clone().add(new Vector3(0, 0, 5)), new Vector3(-3, 0, 5), {
            type: 'ellipse', center: new Vector3(0, 0, 5), axisU: U, axisV: V, startAngle: 0, sweepAngle: Math.PI,
        });
        const c = [new Vector3(0, 0, 9), new Vector3(1, 2, 9), new Vector3(3, 2, 10), new Vector3(4, 0, 9)] as [Vector3, Vector3, Vector3, Vector3];
        const bez = wire(mesh, c[3], c[0], { type: 'bezier-cubic', controls: c });
        const rat = wire(mesh, c[0].clone().setZ(12), c[3].clone().setZ(12), {
            type: 'rational-bezier-cubic', controls: c.map((p) => p.clone().setZ(12)) as typeof c, weights: [1, 2, 0.5, 1],
        });
        const q = kernelQuery(mesh)!;
        for (const h of [arc, ell, bez, rat]) {
            expectDefFollowsHalves(h);
            const d = q.edgeCurve(h.id)!;
            expectPlain(d);
            for (const t of TS) close(evalCurve(d, t), q.edgePointAt(h.id, t)!, 9);
        }
        const e = q.edgeCurve(ell.id)!;
        if (e.kind !== 'ellipse') throw new Error('not an ellipse');
        const a = Math.hypot(...e.major), b = Math.hypot(...e.minor);
        expect(a).toBeGreaterThanOrEqual(b);
        // The principal axes are square to each other, in the plane.
        expect(e.major[0] * e.minor[0] + e.major[1] * e.minor[1] + e.major[2] * e.minor[2]).toBeCloseTo(0, 9);
        close(e.normal, cross(e.axisU, e.axisV).map((x) => x / Math.hypot(...cross(e.axisU, e.axisV))) as unknown as Point3);
        expect(q.edgeCurve(rat.id)).toMatchObject({ kind: 'bezier' });
        expect((q.edgeCurve(rat.id) as { weights?: number[] }).weights).toHaveLength(4);
    });

    it('answers null for an unknown id', () => {
        const q = kernelQuery(new HalfEdgeMesh())!;
        expect(q.edgeCurve('nope')).toBeNull();
        expect(q.faceSurface('nope')).toBeNull();
        expect(q.intersectEdges('a', 'b')).toBeNull();
        expect(q.intersectEdgeFace('a', 'b')).toBeNull();
        expect(q.tangentPlane('nope', [0, 0, 0])).toBeNull();
    });
});

/** The face's own evaluation agrees with its surface definition at interior `(u, v)`. */
function expectSurfaceIsFaces(q: ReturnType<typeof kernelQuery> & object, faceId: string, s: SurfaceDef): void {
    const d = q.faceDomain(faceId)!;
    for (const [fu, fv] of [[0.2, 0.3], [0.5, 0.5], [0.9, 0.7]]) {
        const u = d.u[0] + fu * (d.u[1] - d.u[0]), v = d.v[0] + fv * (d.v[1] - d.v[0]);
        const p = q.facePointAt(faceId, u, v)!;
        if (s.kind === 'plane') {
            close(add(add(s.origin, s.uAxis, u), s.vAxis, v), p, 9);
        } else if (s.kind === 'ruled') {
            close(add(evalCurve(s.railA, u), add(evalCurve(s.railB, u), evalCurve(s.railA, u), -1), v), p, 7);
        } else if (s.kind === 'cylinder') {
            const w = add(p, s.origin, -1);
            const along = w[0] * s.axis[0] + w[1] * s.axis[1] + w[2] * s.axis[2];
            expect(Math.hypot(...add(w, s.axis, -along))).toBeCloseTo(s.radius, 9);
        } else if (s.kind === 'cone') {
            const w = add(p, s.apex, -1);
            const along = w[0] * s.axis[0] + w[1] * s.axis[1] + w[2] * s.axis[2];
            expect(along).toBeGreaterThan(0);
            expect(Math.hypot(...add(w, s.axis, -along)) / along).toBeCloseTo(Math.tan(s.halfAngle), 9);
        } else {
            throw new Error(`no check for ${s.kind}`);
        }
    }
}

describe('kernelQuery.faceSurface', () => {
    it('reads a cube face as its plane, the normal on the front side', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const q = kernelQuery(mesh)!;
        for (const id of q.faceIds()) {
            const s = q.faceSurface(id)!;
            expectPlain(s);
            expect(s.kind).toBe('plane');
            if (s.kind !== 'plane') continue;
            close(s.normal, q.face(id)!.normal!);
            expectSurfaceIsFaces(q, id, s);
        }
    });

    it('reads a circular wall as a cylinder, and its caps as planes', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 2, height: 3 });
        const q = kernelQuery(mesh)!;
        const s = q.faceSurface(wall.id)!;
        expectPlain(s);
        expect(s.kind).toBe('cylinder');
        if (s.kind !== 'cylinder') return;
        expect(s.radius).toBeCloseTo(2, 12);
        expect(Math.abs(s.axis[2])).toBeCloseTo(1, 12);
        expect(Math.hypot(s.origin[0], s.origin[1])).toBeCloseTo(0, 12);
        expectSurfaceIsFaces(q, wall.id, s);
        for (const id of q.faceIds()) if (id !== wall.id) expect(q.faceSurface(id)!.kind).toBe('plane');
    });

    it('reads a tapered wall as a cone: its apex, axis and half-angle', () => {
        // Radius 2 at z = 0, 1 at z = 3: the apex at z = 6, tan(half-angle) = 1/3.
        const { mesh, wall } = buildMonogonSolid({ radius: 2, height: 3, scale: 0.5 });
        const q = kernelQuery(mesh)!;
        const s = q.faceSurface(wall.id)!;
        expect(s.kind).toBe('cone');
        if (s.kind !== 'cone') return;
        close(s.apex, [0, 0, 6], 9);
        close(s.axis, [0, 0, -1], 12);
        expect(Math.tan(s.halfAngleDegrees * Math.PI / 180)).toBeCloseTo(1 / 3, 12);
        expect(s.halfAngle).toBe(Math.atan(1 / 3));
        expectSurfaceIsFaces(q, wall.id, s);
    });

    it('reads an oblique wall as its rails, in the face’s own (u, v)', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 2, height: 3 });
        shearTopRail(wall, new Vector3(), new Vector3(0.7, 0.2, 0));
        const q = kernelQuery(mesh)!;
        const s = q.faceSurface(wall.id)!;
        expectPlain(s);
        expect(s.kind).toBe('ruled');
        if (s.kind !== 'ruled') return;
        expect(s.railA.kind).toBe('arc');
        expect(s.railB.kind).toBe('arc');
        expectSurfaceIsFaces(q, wall.id, s);
    });

    it('reads a rational Bézier patch as a NURBS net, in the face’s own (u, v)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(3, 3, 1) });
        const q = kernelQuery(mesh)!;
        const top = q.faceIds().find((id) => q.face(id)!.normal![2] > 0.5)!;
        const controls: Vector3[] = [];
        const weights: number[] = [];
        for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
            controls.push(new Vector3(i, j, 1 + 0.3 * Math.sin(i + 2 * j)));
            weights.push(1 + 0.25 * ((i + j) % 2));
        }
        mesh.faces.get(top)!.surface = { kind: 'rational-bezier-bicubic-patch', controls, weights };
        const s = q.faceSurface(top)!;
        expectPlain(s);
        expect(s).toMatchObject({ kind: 'nurbs', degreeU: 3, degreeV: 3, uCount: 4, vCount: 4 });
        expect(s).toMatchObject({ countU: 4, countV: 4 });
        if (s.kind !== 'nurbs') return;
        const at = (u: number, v: number): Point3 => {
            let x = 0, y = 0, zz = 0, w = 0;
            for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
                const b = binom(3, i) * (1 - u) ** (3 - i) * u ** i * binom(3, j) * (1 - v) ** (3 - j) * v ** j * s.weights[i * 4 + j];
                const c = s.controls[i * 4 + j];
                x += b * c[0]; y += b * c[1]; zz += b * c[2]; w += b;
            }
            return [x / w, y / w, zz / w];
        };
        for (const [u, v] of [[0.2, 0.3], [0.5, 0.5], [0.9, 0.7]]) close(at(u, v), q.facePointAt(top, u, v)!, 9);
    });
});

describe('kernelQuery.intersectEdges', () => {
    it('finds where two lines cross, with each one’s parameter', () => {
        const mesh = new HalfEdgeMesh();
        const a = wire(mesh, new Vector3(0, 0, 0), new Vector3(4, 0, 0));
        const b = wire(mesh, new Vector3(1, -1, 0), new Vector3(1, 3, 0));
        const q = kernelQuery(mesh)!;
        const r = q.intersectEdges(a.id, b.id)!;
        expectPlain(r);
        expect(r.crossings).toHaveLength(1);
        const c = r.crossings[0];
        close(c.point, [1, 0, 0]);
        close(q.edgePointAt(a.id, c.firstParameter), c.point);
        close(q.edgePointAt(b.id, c.secondParameter), c.point);
        expect([c.tA, c.tB]).toEqual([c.firstParameter, c.secondParameter]);
        expect(Object.keys(c)).not.toContain('tA');
        expect(c.tangent).toBe(false);
        expect(r.overlaps).toEqual([]);
    });

    it('finds a line through a circle rim at both crossings, and a Bézier across an arc', () => {
        const { mesh } = buildMonogonSolid({ radius: 2, height: 3 });
        const line = wire(mesh, new Vector3(-5, 0.5, 0), new Vector3(5, 0.5, 0));
        const c = [new Vector3(-3, -3, 3), new Vector3(-1, 4, 3), new Vector3(1, -4, 3), new Vector3(3, 3, 3)] as [Vector3, Vector3, Vector3, Vector3];
        const bez = wire(mesh, c[3], c[0], { type: 'bezier-cubic', controls: c });
        const q = kernelQuery(mesh)!;
        const rims = q.edgeIds().filter((id) => q.edge(id)!.curve === 'arc');
        const base = rims.find((id) => Math.abs(q.edgePointAt(id, 0)![2]) < 1e-9)!;
        const top = rims.find((id) => id !== base)!;
        const r = q.intersectEdges(line.id, base)!;
        expect(r.crossings).toHaveLength(2);
        const x = Math.sqrt(4 - 0.25);
        close(r.crossings[0].point, [-x, 0.5, 0]);
        close(r.crossings[1].point, [x, 0.5, 0]);
        for (const k of r.crossings) {
            close(q.edgePointAt(line.id, k.firstParameter), k.point);
            close(q.edgePointAt(base, k.secondParameter), k.point);
        }
        const rb = q.intersectEdges(bez.id, top)!;
        expect(rb.crossings.length).toBeGreaterThan(0);
        for (const k of rb.crossings) {
            expect(Math.hypot(k.point[0], k.point[1])).toBeCloseTo(2, 9);
            close(q.edgePointAt(bez.id, k.tA), k.point, 9);
            close(q.edgePointAt(top, k.tB), k.point, 9);
        }
    });

    it('reports collinear lines as an overlap', () => {
        const mesh = new HalfEdgeMesh();
        const a = wire(mesh, new Vector3(0, 0, 0), new Vector3(4, 0, 0));
        const b = wire(mesh, new Vector3(3, 0, 0), new Vector3(1, 0, 0));
        const q = kernelQuery(mesh)!;
        const r = q.intersectEdges(a.id, b.id)!;
        expect(r.overlaps).toHaveLength(1);
        const o = r.overlaps[0];
        expect(o.firstParameter[0]).toBeLessThan(o.firstParameter[1]);
        for (let k = 0; k < 2; k++) close(q.edgePointAt(a.id, o.firstParameter[k]), q.edgePointAt(b.id, o.secondParameter[k])!);
        expect(o.tB).toEqual(o.secondParameter);
    });
});

describe('kernelQuery.intersectEdgeFace', () => {
    it('finds where a line pierces a cube face, inside it or not', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const inner = wire(mesh, new Vector3(0.5, 0.5, 3), new Vector3(0.5, 0.5, -2));
        const outer = wire(mesh, new Vector3(2, 0.5, 3), new Vector3(2, 0.5, -2));
        const q = kernelQuery(mesh)!;
        const top = q.faceIds().find((id) => q.face(id)!.normal![2] > 0.5)!;
        const r = q.intersectEdgeFace(inner.id, top)!;
        expectPlain(r);
        expect(r.points).toHaveLength(1);
        close(r.points[0].point, [0.5, 0.5, 1]);
        expect(r.points[0].inside).toBe(true);
        close(q.edgePointAt(inner.id, r.points[0].t), r.points[0].point);
        const off = q.intersectEdgeFace(outer.id, top)!;
        expect(off.points.every((p) => !p.inside)).toBe(true);
    });

    it('finds a line through a cylinder wall at both sides, and an arc through a plane', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 2, height: 3 });
        const line = wire(mesh, new Vector3(-5, 0, 1.5), new Vector3(5, 0, 1.5));
        // A half circle standing in the x–z plane, through the top cap (z = 3) and the wall.
        const arc = wire(mesh, new Vector3(1, 0, 2), new Vector3(-1, 0, 2), {
            type: 'arc', center: new Vector3(0, 0, 2), normal: new Vector3(0, -1, 0), radius: 1, startAngle: 0, sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        });
        const q = kernelQuery(mesh)!;
        const r = q.intersectEdgeFace(line.id, wall.id)!;
        expect(r.points.filter((p) => p.inside)).toHaveLength(2);
        close(r.points[0].point, [-2, 0, 1.5]);
        close(r.points[1].point, [2, 0, 1.5]);
        for (const p of r.points) close(q.edgePointAt(line.id, p.t), p.point);
        const cap = q.faceIds().find((id) => {
            const s = q.faceSurface(id);
            return s?.kind === 'plane' && s.normal[2] > 0.5;
        })!;
        const ra = q.intersectEdgeFace(arc.id, cap)!;
        expect(ra.points).toHaveLength(1);
        close(ra.points[0].point, [0, 0, 3]);
        expect(ra.points[0].tangent).toBe(true);
        close(q.edgePointAt(arc.id, ra.points[0].t), ra.points[0].point, 6);
    });
});

describe('kernelQuery.tangentPlane', () => {
    it('gives a cylinder’s tangent plane at the nearest point, on the front side', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 2, height: 3 });
        const q = kernelQuery(mesh)!;
        const t = q.tangentPlane(wall.id, [4, 0, 1.5])!;
        expectPlain(t);
        close(t.point, [2, 0, 1.5], 7);
        close(t.normal, [1, 0, 0], 7);
        expect(t.distance).toBeCloseTo(2, 7);
        close(q.facePointAt(wall.id, t.u, t.v), t.point, 7);
    });

    it('gives a flat face’s plane', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const q = kernelQuery(mesh)!;
        const top = q.faceIds().find((id) => q.face(id)!.normal![2] > 0.5)!;
        const t = q.tangentPlane(top, [0.25, 0.75, 5])!;
        close(t.point, [0.25, 0.75, 1]);
        close(t.normal, [0, 0, 1]);
        expect(t.distance).toBeCloseTo(4, 12);
    });
});
