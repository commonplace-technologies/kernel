/**
 * The sentinel fixes `DegeneracySentinels.test.ts` does not reach:
 * one case per changed site, each feeding the input the audit
 * names and asserting
 * the loud answer. Triage: plan 132.
 */
import { describe, it, expect } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { canFrameInset } from '../scene/OffsetOperands';
import { halfEdgeToMeshGL, splitAnnularFaces, type MeshGLGridReport } from './MeshGLConverter';
import { validateMesh } from './MeshValidator';
import { DegenerateFaceNormal, FaceLoopCorruption, SingularRationalEvaluation, lineFanNormal } from './DegeneracyErrors';
import { planSolidEdgeFilletFor } from './SolidEdgeFillet';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import { pointOnRationalBezierGeneral } from '../math/BezierGeneralMath';
import { collectVertexRing, VertexRingCorruption } from './VertexRing';
import { normalAt, raycastFace, tessellateRuledFace } from './RuledSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { measureSubRegionWallDepth } from './SubRegionExtrude';
import { onSurfaceUV } from './OnSurfaceUV';
import { computeIsometryScore } from '../analysis/GaussianCurvature';
import { pointInFaceTrimmedTriState } from './PointLocation';
import type { ArcCurve } from './EdgeCurve';
import { rewriteEdgeCurve } from './EdgeCurveCopy';

function cuboid(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
    return mesh;
}

function faceWhere(mesh: HalfEdgeMesh, test: (p: Vector3) => boolean): Face {
    const f = [...mesh.faces.values()].find((face) => mesh.getFaceVertices(face).every((v) => test(v.position)));
    if (!f) throw new Error('fixture: no such face');
    return f;
}

describe('a fan of edges on (nearly) one line is sorted in a plane through it', () => {
    it('lineFanNormal is perpendicular to the line, and +Z only when there is no direction at all', () => {
        for (const d of [new Vector3(0, 0, 1), new Vector3(1, 0, 0), new Vector3(1, 2, 3)]) {
            const n = lineFanNormal([new Vector3(), d, d.clone().negate()]);
            expect(n.length()).toBeCloseTo(1, 12);
            expect(n.dot(d)).toBeCloseTo(0, 12);
        }
        expect(lineFanNormal([new Vector3()]).toArray()).toEqual([0, 0, 1]);
    });

    it('four wires near the vertical keep their angular order (up sits between its two tilted neighbors)', () => {
        // Every direction within 2° of the vertical, so no pair crosses by
        // the 0.01 the sort needs to fit a plane. The sort then used +Z,
        // where "up", "down" and the +x-tilted wire all tie at angle 0.
        const mesh = new HalfEdgeMesh();
        const o = mesh.addVertex(new Vector3(0, 0, 0));
        const t = Math.tan((2 * Math.PI) / 180);
        const up = mesh.makeEdgeVertex(o, new Vector3(0, 0, 1)).edge;
        const down = mesh.makeEdgeVertex(o, new Vector3(0, 0, -1)).edge;
        const plus = mesh.makeEdgeVertex(o, new Vector3(t, 0, 1)).edge;
        const minus = mesh.makeEdgeVertex(o, new Vector3(-t, 0, 1)).edge;
        const outOf = (h: HalfEdge): HalfEdge => (h.twin!.vertex === o ? h : h.twin!);
        const ring = collectVertexRing(o, mesh.loopWalkBound(), 'test', outOf(up));
        expect(ring.length).toBe(4);
        const i = ring.indexOf(outOf(up));
        const neighbors = new Set([ring[(i + 1) % 4], ring[(i + 3) % 4]]);
        expect(neighbors).toEqual(new Set([outOf(plus), outOf(minus)]));
        expect(ring[(i + 2) % 4]).toBe(outOf(down));
    });
});

describe('validator rule 33: rational edge weights', () => {
    it('a rational edge with a zero weight is reported; positive weights are clean', () => {
        const mesh = cuboid();
        const h = mesh.getFaceHalfEdges(faceWhere(mesh, (p) => p.z === 1))[0];
        const a = h.twin!.vertex.position, b = h.vertex.position;
        const curve = (w: [number, number, number, number]) => ({
            type: 'rational-bezier-cubic' as const,
            controls: [a.clone(), a.clone().lerp(b, 1 / 3), a.clone().lerp(b, 2 / 3), b.clone()] as [Vector3, Vector3, Vector3, Vector3],
            weights: w,
        });
        const rule33 = (m: HalfEdgeMesh) => validateMesh(m).filter((e) => /weight \d is/.test(e));
        h.curve = h.twin!.curve = curve([1, 1, 1, 1]);
        expect(rule33(mesh)).toEqual([]);
        h.curve = h.twin!.curve = curve([1, 0, 1, 1]);
        expect(rule33(mesh)).toHaveLength(1);
        h.curve = h.twin!.curve = curve([1, Number.NaN, 1, 1]);
        expect(rule33(mesh)).toHaveLength(1);
    });
});

describe('an arc frame whose normal is not unit length', () => {
    it('is reported by validator rule 19, and containment never answers inside for it', () => {
        // Moot on main: rule 19 checks every arc frame, and the disk's
        // containment fails closed. The dot product against the scaled
        // normal the audit names is never reached with a non-unit normal.
        const disk = (s: number): { mesh: HalfEdgeMesh; face: Face } => {
            const mesh = new HalfEdgeMesh();
            const { face } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
            rewriteEdgeCurve<ArcCurve>(face.outerLoop!, (c) => { c.normal = new Vector3(0, 0, s); });
            return { mesh, face };
        };
        const rule19 = (m: HalfEdgeMesh) => validateMesh(m).filter((e) => e.includes('not orthonormal'));
        expect(rule19(disk(1).mesh)).toEqual([]);
        for (const s of [1e-3, 1e3]) {
            const { mesh, face } = disk(s);
            expect(rule19(mesh)).toHaveLength(1);
            expect(pointInFaceTrimmedTriState(mesh, new Vector3(0.2, 0.1, 1e-3), face)).not.toBe('inside');
        }
    });
});

describe('the non-planar digon raycast walks the whole loop or refuses', () => {
    /** A lens bounded by two half-circles in perpendicular planes (not planar). */
    function saddleDigon(): { face: Face; vertices: Vertex[] } {
        const a = { position: new Vector3(1, 0, 0) } as Vertex;
        const b = { position: new Vector3(-1, 0, 0) } as Vertex;
        const arc = (normal: Vector3): ArcCurve => ({
            type: 'arc', center: new Vector3(), radius: 1, normal, refAxis: new Vector3(1, 0, 0),
            startAngle: 0, sweepAngle: Math.PI,
        });
        const face = { id: 'lens', surface: { kind: 'planar' }, innerLoops: [] } as unknown as Face;
        const h0 = { id: 'h0', vertex: b, face, curve: arc(new Vector3(0, 0, 1)) } as unknown as HalfEdge;
        const h1 = { id: 'h1', vertex: a, face, curve: arc(new Vector3(0, -1, 0)) } as unknown as HalfEdge;
        h0.next = h1; h1.next = h0; h0.prev = h1; h1.prev = h0;
        h0.twin = { vertex: a } as HalfEdge; h1.twin = { vertex: b } as HalfEdge;
        face.outerLoop = h0;
        return { face, vertices: [a, b] };
    }

    it('a closed lens is hit, and a lens whose loop is cut throws FaceLoopCorruption', () => {
        const { face, vertices } = saddleDigon();
        // Well inside the lens on any plane it is read on: the flat reading's plane passes through a corner
        // (y + z = 0), where `y = 0.5` lands on the outline's projection.
        const ray = new Ray(new Vector3(0, 0.2, 5), new Vector3(0, 0, -1));
        expect(raycastFace(face, vertices, ray, new Vector3())).toBe(true);
        face.outerLoop!.next!.next = null;
        expect(() => raycastFace(face, vertices, ray, new Vector3())).toThrow(FaceLoopCorruption);
    });
});

describe('sub-region wall depth and apex collapse refuse a face with no plane', () => {
    it('measureSubRegionWallDepth throws instead of answering an unbounded depth', () => {
        const mesh = cuboid();
        const top = faceWhere(mesh, (p) => p.z === 1);
        const side = faceWhere(mesh, (p) => p.y === 0);
        const shared = mesh.getFaceHalfEdges(top).find((h) => h.twin?.face === side)!;
        expect(Number.isFinite(measureSubRegionWallDepth(mesh, top, shared).depth)).toBe(true);
        for (const v of mesh.getFaceVertices(side)) if (v.position.z === 0) v.position.set(v.position.x, 0, 1);
        expect(() => measureSubRegionWallDepth(mesh, top, shared)).toThrow(DegenerateFaceNormal);
    });

    it('extrudeFace to an apex (scale 0) throws before adding the apex', () => {
        const mesh = cuboid();
        const top = faceWhere(mesh, (p) => p.z === 1);
        for (const v of mesh.getFaceVertices(top)) v.position.y = 0;
        const sizes = [mesh.vertices.size, mesh.halfEdges.size, mesh.faces.size];
        expect(() => mesh.extrudeFace(top, 1, {}, 0)).toThrow(/extrudeFaceApexCollapse/);
        expect([mesh.vertices.size, mesh.halfEdges.size, mesh.faces.size]).toEqual(sizes);
    });
});

describe('ruled-face normals and strip winding', () => {
    /** Newell normal of a face's corners (outward for a shell face). */
    function newell(mesh: HalfEdgeMesh, face: Face): Vector3 {
        const vs = mesh.getFaceVertices(face).map((v) => v.position);
        const n = new Vector3();
        for (let i = 0; i < vs.length; i++) {
            const a = vs[i], b = vs[(i + 1) % vs.length];
            n.x += (a.y - b.y) * (a.z + b.z);
            n.y += (a.z - b.z) * (a.x + b.x);
            n.z += (a.x - b.x) * (a.y + b.y);
        }
        return n;
    }

    it('a box 1e-7 to 1e-12 across tessellates every face wound outward, not by a fabricated +Z', () => {
        // Every cell of such a face is under the absolute shading band, so
        // no cell normal was recorded and +Z stood in for the strip's; the
        // bottom face of the 1e-7 box came out wound inward.
        for (const s of [1, 1e-7, 1e-12]) {
            const mesh = new HalfEdgeMesh();
            addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2 * s, 2 * s, s) });
            for (const face of mesh.faces.values()) {
                const t = tessellateRuledFace(face);
                expect(t).not.toBeNull();
                const p = t!.positions;
                const a = new Vector3(p[0], p[1], p[2]);
                const tri = new Vector3(p[3], p[4], p[5]).sub(a).cross(new Vector3(p[6], p[7], p[8]).sub(a));
                expect(Math.sign(tri.dot(newell(mesh, face)))).toBe(1);
            }
        }
    });

    it('not a defect: at a cusp of rail A the surviving term is the true ∂S/∂u, and normalAt agrees with a finite difference', () => {
        // A twisted side wall whose rail A is a cubic with P0 = P1 = P2:
        // A′(0) = 0 while the curve keeps moving. The audit read the zero
        // tangent as "half the partial"; it is the partial, and the normal
        // of the surface as parameterized is what normalAt returns.
        const mesh = cuboid();
        const side = faceWhere(mesh, (p) => p.y === 0);
        const e = mesh.getFaceHalfEdges(side);
        mesh.getFaceVertices(side).find((v) => v.position.z === 1 && v.position.x === 2)!.position.y = -0.7;
        side.surface = { kind: 'ruled', railA: e[0], railB: e[2] };
        const a = e[0].twin!.vertex.position.clone(), b = e[0].vertex.position.clone();
        e[0].curve = { type: 'bezier-cubic', controls: [a.clone(), a.clone(), a.clone(), b] };
        const S = (u: number, v: number): Vector3 => sampleHalfEdgeAtParameters(e[0], [u])[0]
            .clone().lerp(sampleHalfEdgeAtParameters(e[2], [1 - u])[0], v);
        const h = 1e-5;
        for (const v of [0.25, 0.5, 0.75]) {
            const fd = S(h, v).sub(S(0, v)).cross(S(0, v + h).sub(S(0, v - h))).normalize();
            const n = normalAt(mesh, side, 0, v);
            expect(n.length()).toBeCloseTo(1, 9);
            expect(n.dot(fd)).toBeGreaterThan(1 - 1e-6);
        }
    });
});

describe('callers of the new throws', () => {
    it('the solid-edge fillet refuses a radius too small to give its section arc a frame', () => {
        // 1e-300: the section arc's start lands on its center in floating
        // point. The arc used to keep its broken frame and the plan went on.
        for (const [r, ok] of [[0.1, true], [1e-300, false], [Number.MIN_VALUE, false]] as const) {
            const mesh = cuboid();
            const h = [...mesh.halfEdges.values()].find((e) =>
                e.twin && e.vertex.position.z === 1 && e.twin.vertex.position.z === 1)!;
            const plan = planSolidEdgeFilletFor(mesh, h, r);
            if (ok) expect('reason' in plan).toBe(false);
            else expect(plan).toMatchObject({ ok: false, reason: 'invalid-radius' });
        }
    });

    it('a rational patch whose weights vanish throws; a rational curve of any degree refuses a zero weight', () => {
        const controls = Array.from({ length: 16 }, (_, k) => new Vector3(k % 4, Math.floor(k / 4), 1));
        expect(pointOnRationalBezierBicubic({ type: 'rational-bezier-bicubic', controls, weights: Array(16).fill(1) }, 0.5, 0.5).z)
            .toBeCloseTo(1, 12);
        expect(() => pointOnRationalBezierBicubic({ type: 'rational-bezier-bicubic', controls, weights: Array(16).fill(0) }, 0.5, 0.5))
            .toThrow(SingularRationalEvaluation);
        const c = { type: 'rational-bezier-general' as const, controls: [new Vector3(), new Vector3(1, 1, 0), new Vector3(2, 0, 0)], weights: [1, 0, 1] };
        expect(() => pointOnRationalBezierGeneral(c, 0.5)).toThrow();
    });
});

describe('the MeshGL boundary', () => {
    /**
     * A face whose one loop goes round `outer`, over a bridge to `inner`,
     * round it, and back: the figure-8 a coplanar merge leaves around a
     * hole, which `splitAnnularFaces` cuts into an outline and a hole.
     */
    function figure8(outer: Vector3[], inner: Vector3[]): { mesh: HalfEdgeMesh; face: Face } {
        const mesh = new HalfEdgeMesh();
        const O = outer.map((p) => mesh.addVertex(p));
        const I = inner.map((p) => mesh.addVertex(p));
        const face = { id: 'f8', outerLoop: null, innerLoops: [], surface: { kind: 'planar' } } as unknown as Face;
        let k = 0;
        const pair = (a: Vertex, b: Vertex): HalfEdge => {
            const h = { id: `h${k}`, vertex: b, face, curve: { type: 'line' }, rotationNext: null } as unknown as HalfEdge;
            const t = { id: `t${k++}`, vertex: a, face: null, curve: h.curve, rotationNext: null, next: null, prev: null } as unknown as HalfEdge;
            h.twin = t; t.twin = h;
            mesh.halfEdges.set(h.id, h); mesh.halfEdges.set(t.id, t);
            return h;
        };
        const bridge = pair(O[0], I[0]);
        const loop: HalfEdge[] = [bridge];
        for (let i = 0; i < I.length; i++) loop.push(pair(I[i], I[(i + 1) % I.length]));
        bridge.twin!.face = face;
        loop.push(bridge.twin!);
        for (let i = 0; i < O.length; i++) loop.push(pair(O[i], O[(i + 1) % O.length]));
        loop.forEach((h, i) => { h.next = loop[(i + 1) % loop.length]; loop[(i + 1) % loop.length].prev = h; });
        face.outerLoop = loop[0];
        mesh.faces.set(face.id, face);
        return { mesh, face };
    }
    const P = (x: number, y: number): Vector3 => new Vector3(x, y, 0);

    it('a square round a square hole splits; two cycles with no normal throw instead of dropping the hole', () => {
        const ok = figure8([P(0, 0), P(4, 0), P(4, 4), P(0, 4)], [P(1, 1), P(1, 2), P(2, 2), P(2, 1)]);
        splitAnnularFaces(ok.mesh);
        expect(ok.face.innerLoops).toHaveLength(1);
        // Both cycles on a line: no plane to tell outline from hole. The
        // face used to keep one cycle and lose the other.
        const flat = figure8([P(0, 0), P(1, 0), P(2, 0)], [P(0, 1), P(0, 2), P(0, 3)]);
        expect(() => splitAnnularFaces(flat.mesh)).toThrow(FaceLoopCorruption);
    });

    it('a curved ruled face with no area is not reported as a grid face with no triangles', () => {
        // A cylinder squashed to zero height: every grid cell is empty. The
        // grid answered [] as success, so the face left the soup silently.
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
        const baseOuterTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, 1);
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
        const side = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled')!;
        const gridded = (): boolean => {
            const report: MeshGLGridReport = { gridFaceIds: new Set() };
            halfEdgeToMeshGL(mesh, 1, undefined, undefined, report);
            return report.gridFaceIds.has(side.id);
        };
        expect(gridded()).toBe(true);
        for (const v of mesh.vertices.values()) v.position.z = 0;
        for (const h of mesh.halfEdges.values()) if (h.curve.type === 'arc' && h.curve.center.z !== 0) rewriteEdgeCurve<ArcCurve>(h, (c) => { c.center.z = 0; });
        expect(gridded()).toBe(false);
    });
});

describe('a corner the ruled inversion puts off the surface is not used', () => {
    it('onSurfaceUV answers (u, v) on the face, and null for a point a unit off it', () => {
        const mesh = cuboid();
        const side = faceWhere(mesh, (p) => p.y === 0);
        const e = mesh.getFaceHalfEdges(side);
        side.surface = { kind: 'ruled', railA: e[0], railB: e[2] };
        expect(onSurfaceUV(mesh, side, new Vector3(1, 0, 0.5))).not.toBeNull();
        expect(onSurfaceUV(mesh, side, new Vector3(1, -1, 0.5))).toBeNull();
    });
});

describe('an unsampled general ruled face has no isometry score, not 0', () => {
    it('a twisted wall scores > 0; with a rail the sampler cannot read it scores null', () => {
        const mesh = cuboid();
        const side = faceWhere(mesh, (p) => p.y === 0);
        const e = mesh.getFaceHalfEdges(side);
        mesh.getFaceVertices(side).find((v) => v.position.z === 1 && v.position.x === 2)!.position.y = -0.7;
        side.surface = { kind: 'ruled', railA: e[0], railB: e[2] };
        expect(computeIsometryScore(side, mesh)).toBeGreaterThan(0);
        // Rail B on another face: `sampleRuledFace` declines.
        const other = faceWhere(mesh, (p) => p.z === 0);
        side.surface = { kind: 'ruled', railA: e[0], railB: mesh.getFaceHalfEdges(other)[0] };
        expect(computeIsometryScore(side, mesh)).toBeNull();
    });
});

describe('rule 8 on a disk with a hole, at any scale (moot on main; pinned here)', () => {
    /** A circular disk of radius 2·s with a square hole of side s at its center. */
    function diskWithSquareHole(s: number): { mesh: HalfEdgeMesh; disk: Face; hole: Vertex[] } {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 2 * s, new Vector3(0, 0, 1));
        const sq = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => new Vector3(x * s, y * s, 0));
        const v0 = mesh.addVertex(sq[0]);
        const v1 = mesh.makeEdgeVertex(v0, sq[1]).vertex;
        const v2 = mesh.makeEdgeVertex(v1, sq[2]).vertex;
        const v3 = mesh.makeEdgeVertex(v2, sq[3]).vertex;
        mesh.makeFaceEdge(v3, v0);
        return { mesh, disk, hole: [v0, v1, v2, v3] };
    }

    for (const s of [1, 100]) {
        it(`scale ${s}: a monogon outline's hole is checked, and its winding is checked at scale`, () => {
            const ok = diskWithSquareHole(s);
            expect(ok.disk.innerLoops).toHaveLength(1);
            expect(validateMesh(ok.mesh)).toEqual([]);
            // The hole moved off the one-vertex outline is reported
            // (short loops are densified, ADR-026 4c-0).
            const out = diskWithSquareHole(s);
            for (const v of out.hole) v.position.x += 5 * s;
            expect(validateMesh(out.mesh).some((e) => e.includes('innerLoops[0]'))).toBe(true);
            // The hole mirrored (same winding as the outline) is
            // reported at scale 100 too (\`loopNormalUsable\`).
            const same = diskWithSquareHole(s);
            for (const v of same.hole) v.position.y = -v.position.y;
            expect(validateMesh(same.mesh).some((e) => e.includes('winding is same-direction'))).toBe(true);
        });
    }
});

describe('a ring that does not close stops the shell walk (moot on main, ADR-109 phase 3)', () => {
    it('getConnectedComponent throws VertexRingCorruption instead of returning part of a shell', () => {
        const mesh = cuboid();
        const top = faceWhere(mesh, (p) => p.z === 1);
        expect(mesh.getConnectedComponent(top.id).size).toBe(mesh.vertices.size + mesh.halfEdges.size + mesh.faces.size);
        const h = mesh.getFaceHalfEdges(top)[0];
        h.rotationNext = mesh.getFaceHalfEdges(faceWhere(mesh, (p) => p.z === 0))[0];
        expect(() => mesh.getConnectedComponent(top.id)).toThrow(VertexRingCorruption);
    });
});

describe('the frame inset (tool and verb) refuses a face with no plane', () => {
    it('canFrameInset is true for a box top and false once its corners lie on one line', () => {
        const mesh = cuboid();
        const top = faceWhere(mesh, (p) => p.z === 1);
        expect(canFrameInset(mesh, top)).toBe(true);
        for (const v of mesh.getFaceVertices(top)) v.position.y = 0;
        expect(canFrameInset(mesh, top)).toBe(false);
    });
});

describe('containment on a face with no area (assessed: the planar answer is right)', () => {
    it('a box top folded onto a line is "planar" to isFaceOuterLoopPlanar, and contains nothing', () => {
        // The check passes a loop with no plane to be out of; containment
        // then answers 'outside', which is the right answer for a face
        // with no interior. The frame inset, which needs the plane, now
        // checks for it itself.
        const mesh = cuboid();
        const top = faceWhere(mesh, (p) => p.z === 1);
        for (const v of mesh.getFaceVertices(top)) v.position.y = 0;
        expect(mesh.isFaceOuterLoopPlanar(top, 1e-6)).toBe(true);
        for (const p of [new Vector3(1, 0, 1), new Vector3(1, 0.5, 1)]) {
            expect(pointInFaceTrimmedTriState(mesh, p, top)).toBe('outside');
        }
    });
});
