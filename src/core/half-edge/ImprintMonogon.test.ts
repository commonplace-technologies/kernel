/**
 * ADR-026 Phase 4c, slice 4c-0 — short curved inner loops + `imprintMonogon`.
 *
 * Covers the plan's 4c-0 acceptance:
 *  - a monogon arc hole on a planar face passes V (validator) and E (Euler);
 *  - a 1-edge LINE self-loop and a 2-edge LINE digon are still rejected
 *    (by `punchHole` and by validator rule 8a);
 *  - rule 8c reads a monogon hole's winding off its densified ring;
 *  - `imprintMonogon`'s typed refusals leave the mesh untouched.
 *
 * Downstream consumers (render boundary, raycast, BSP, MeshGL, save/load,
 * Offset) are in `ImprintMonogon.downstream.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { newEntityId } from './EntityId';

import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import type { ArcCurve } from './EdgeCurve';
import { LINE_CURVE } from './EdgeCurve';
import { ImprintMonogonRejection, monogonOrNull } from './ImprintMonogon';
import { densifyLoop, newellNormal } from './ShortCurvedLoop';
import { tessellateHalfEdge } from './EdgeTessellation';
import { cuboid, circle, startOf, eulerCounts } from './ImprintMonogon.testutil';
import { writeRingFromThreading } from './VertexRing';

// ── helpers ────────────────────────────────────────────────────────

function freeSelfLoop(mesh: HalfEdgeMesh, pos: Vector3, curve: HalfEdge['curve']): { a: HalfEdge; b: HalfEdge } {
    const v = mesh.addVertex(pos);
    const a: HalfEdge = { id: newEntityId(), vertex: v, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve };
    const b: HalfEdge = { id: newEntityId(), vertex: v, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve };
    a.twin = b; b.twin = a;
    a.next = a; a.prev = a; b.next = b; b.prev = b;
    mesh.halfEdges.set(a.id, a);
    mesh.halfEdges.set(b.id, b);
    v.halfEdge = a;
    return { a, b };
}

// ── tests ──────────────────────────────────────────────────────────

describe('ADR-026 4c-0 — imprintMonogon on a planar host', () => {
    it('indexes the hole half along its circle, read once the hole is punched', () => {
        // The index reads each half's shape through its sense, which the
        // hole fixes; indexed before the hole was punched, the hole half's
        // read threw under the curve-sense check (swallowed) and it sat at
        // its one vertex only.
        const { mesh, top } = cuboid();
        const arc = circle(new Vector3(0.3, -0.2, 0), 1, new Vector3(0, 0, 1));
        const r = mesh.imprintMonogon(top, startOf(arc), arc, { kind: 'planar' });
        const across = arc.center.clone().multiplyScalar(2).sub(startOf(arc)); // the rim point opposite the vertex
        const ids = new Set(mesh.spatialIndex.query(across, 0.05).map((i) => i.id));
        expect(ids.has(r.discEdge.id)).toBe(true);
        expect(ids.has(r.holeEdge.id)).toBe(true);
    });

    it('imprints a circle on a cuboid top: V clean, closed +1, Euler unchanged (ΔV=ΔE=ΔF=ΔH=+1)', () => {
        const { mesh, top } = cuboid();
        const before = eulerCounts(mesh);
        const arc = circle(new Vector3(0.3, -0.2, 0), 1, new Vector3(0, 0, 1));
        const r = mesh.imprintMonogon(top, startOf(arc), arc, { kind: 'planar' });

        const after = eulerCounts(mesh);
        expect(after.V - before.V).toBe(1);
        expect(after.E - before.E).toBe(1);
        expect(after.F - before.F).toBe(1);
        expect(after.H - before.H).toBe(1);
        expect(after.chi).toBe(before.chi); // V − E + F − H = 2(C − G) = 2

        expect(top.innerLoops).toEqual([r.holeEdge]);
        expect(r.innerLoopIndex).toBe(0);
        expect(r.disc.outerLoop).toBe(r.discEdge);
        expect(r.holeEdge.twin).toBe(r.discEdge);
        expect(r.holeEdge.face).toBe(top);
        expect(r.discEdge.face).toBe(r.disc);
        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('winds the disc with the host (CCW about +z) and the hole against it (ADR-006)', () => {
        const { mesh, top } = cuboid();
        const arc = circle(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
        const r = mesh.imprintMonogon(top, startOf(arc), arc, { kind: 'planar' });
        const discN = newellNormal(densifyLoop([r.discEdge])).normalize();
        const holeN = newellNormal(densifyLoop([r.holeEdge])).normalize();
        expect(discN.z).toBeGreaterThan(0.999);
        expect(holeN.z).toBeLessThan(-0.999);
    });

    it('canonicalizes an arc authored with the OPPOSITE normal and a negative sweep — same circle, same t=0 point', () => {
        const { mesh, top } = cuboid();
        const arc = circle(new Vector3(0.5, 0.5, 0), 0.75, new Vector3(0, 0, -1), -2 * Math.PI);
        const start = startOf(arc);
        const r = mesh.imprintMonogon(top, start, arc, { kind: 'planar' });
        const stored = r.discEdge.curve as ArcCurve;
        expect(stored.normal.z).toBeCloseTo(1, 12);
        expect(stored.sweepAngle).toBeCloseTo(2 * Math.PI, 12);
        // Every ring sample is on the original circle.
        for (const p of tessellateHalfEdge(r.discEdge)) {
            expect(p.distanceTo(arc.center)).toBeCloseTo(arc.radius, 9);
            expect(p.z).toBeCloseTo(0, 12);
        }
        expect(r.vertex.position.distanceTo(start)).toBeLessThan(1e-12);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('works on a side wall (host normal −y) and on a plan-rotated, tilted slab', () => {
        const { mesh } = cuboid();
        const side = [...mesh.faces.values()].find((f) =>
            mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.y + 2) < 1e-9),
        )!;
        const arc = circle(new Vector3(0, -2, -1), 0.5, new Vector3(0, -1, 0));
        mesh.imprintMonogon(side, startOf(arc), arc, { kind: 'planar' });
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);

        // Plan-rotated fixture (axis-aligned-fixture blind spot): a slab
        // whose top plane is tilted about a skew axis, off the origin.
        const tilted = new HalfEdgeMesh();
        const q = new Vector3(0.3, 0.8, 0.52).normalize();
        const n = new Vector3(0, 0, 1).applyAxisAngle(q, 0.7);
        const u = new Vector3(1, 0, 0).applyAxisAngle(q, 0.7);
        const w = new Vector3().crossVectors(n, u);
        const o = new Vector3(13.7, -4.2, 6.1);
        const quad = [[-3, -3], [3, -3], [3, 3], [-3, 3]].map(([a, b]) =>
            o.clone().addScaledVector(u, a).addScaledVector(w, b));
        const v0 = tilted.addVertex(quad[0]);
        const v1 = tilted.makeEdgeVertex(v0, quad[1]).vertex;
        const v2 = tilted.makeEdgeVertex(v1, quad[2]).vertex;
        const v3 = tilted.makeEdgeVertex(v2, quad[3]).vertex;
        tilted.makeFaceEdge(v3, v0);
        const face = [...tilted.faces.values()][0];
        const faceN = tilted.computePathNormal(tilted.getFaceVertices(face, 'outer'));
        const c = o.clone().addScaledVector(u, 0.4).addScaledVector(w, -0.3);
        const tArc = circle(c, 1.2, faceN);
        const before = eulerCounts(tilted);
        const r = tilted.imprintMonogon(face, startOf(tArc), tArc, { kind: 'planar' });
        expect(validateMesh(tilted)).toEqual([]);
        expect(eulerCounts(tilted).chi).toBe(before.chi);
        const discN = newellNormal(densifyLoop([r.discEdge])).normalize();
        expect(discN.dot(faceN)).toBeGreaterThan(0.999);
    });

    it('two disjoint circles on one face: two inner loops, both clean', () => {
        const { mesh, top } = cuboid();
        const a = circle(new Vector3(-1, -1, 0), 0.6, new Vector3(0, 0, 1));
        const b = circle(new Vector3(1, 1, 0), 0.6, new Vector3(0, 0, 1));
        mesh.imprintMonogon(top, startOf(a), a, { kind: 'planar' });
        mesh.imprintMonogon(top, startOf(b), b, { kind: 'planar' });
        expect(top.innerLoops.length).toBe(2);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(eulerCounts(mesh).chi).toBe(2);
    });

    it('nests: a smaller circle imprinted on the DISC becomes the disc\'s inner loop', () => {
        const { mesh, top } = cuboid();
        const big = circle(new Vector3(0, 0, 0), 1.5, new Vector3(0, 0, 1));
        const { disc } = mesh.imprintMonogon(top, startOf(big), big, { kind: 'planar' });
        const small = circle(new Vector3(0.2, 0, 0), 0.5, new Vector3(0, 0, 1));
        mesh.imprintMonogon(disc, startOf(small), small, { kind: 'planar' });
        expect(disc.innerLoops.length).toBe(1);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(eulerCounts(mesh).chi).toBe(2);
    });

    describe('typed refusals leave the mesh untouched', () => {
        const cases: [string, (m: HalfEdgeMesh, top: Face) => void, string][] = [
            ['circle crosses the outer loop', (m, top) => {
                const a = circle(new Vector3(1.5, 0, 0), 1, new Vector3(0, 0, 1));
                m.imprintMonogon(top, startOf(a), a, { kind: 'planar' });
            }, 'ring-exits-face'],
            ['circle tangent to the outer loop', (m, top) => {
                const a = circle(new Vector3(1, 0, 0), 1, new Vector3(0, 0, 1));
                m.imprintMonogon(top, startOf(a), a, { kind: 'planar' });
            }, 'ring-meets-boundary'],
            ['circle off the host plane', (m, top) => {
                const a = circle(new Vector3(0, 0, 0.1), 1, new Vector3(0, 0, 1));
                m.imprintMonogon(top, startOf(a), a, { kind: 'planar' });
            }, 'curve-off-host-plane'],
            ['circle tilted against the host plane', (m, top) => {
                const a = circle(new Vector3(0, 0, 0), 1, new Vector3(0, 0.1, 1));
                m.imprintMonogon(top, startOf(a), a, { kind: 'planar' });
            }, 'curve-off-host-plane'],
            ['vertex not on the curve', (m, top) => {
                const a = circle(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
                m.imprintMonogon(top, new Vector3(0, 0, 0), a, { kind: 'planar' });
            }, 'vertex-off-curve'],
            ['partial arc', (m, top) => {
                const a = circle(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1), Math.PI);
                m.imprintMonogon(top, startOf(a), a, { kind: 'planar' });
            }, 'curve-unsupported'],
            ['straight curve', (m, top) => {
                m.imprintMonogon(top, new Vector3(0, 0, 0), LINE_CURVE, { kind: 'planar' });
            }, 'curve-unsupported'],
            ['non-planar disc descriptor', (m, top) => {
                const a = circle(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
                const surf = top.surface; // a (degenerate-planar) ruled descriptor
                m.imprintMonogon(top, startOf(a), a, surf.kind === 'planar' ? { kind: 'ruled' } as never : surf);
            }, 'disc-surface-unsupported'],
        ];
        for (const [name, run, reason] of cases) {
            it(`${name} → ${reason}`, () => {
                const { mesh, top } = cuboid();
                const snapshot = JSON.stringify(mesh.toJSON());
                let err: unknown = null;
                try { run(mesh, top); } catch (e) { err = e; }
                expect(err).toBeInstanceOf(ImprintMonogonRejection);
                expect((err as ImprintMonogonRejection).reason).toBe(reason);
                expect(JSON.stringify(mesh.toJSON())).toBe(snapshot);
            });
        }

        it('circle enclosing an existing hole → ring-meets-boundary', () => {
            const { mesh, top } = cuboid();
            const inner = circle(new Vector3(0, 0, 0), 0.3, new Vector3(0, 0, 1));
            mesh.imprintMonogon(top, startOf(inner), inner, { kind: 'planar' });
            const snapshot = JSON.stringify(mesh.toJSON());
            const a = circle(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
            let err: unknown = null;
            try { mesh.imprintMonogon(top, startOf(a), a, { kind: 'planar' }); } catch (e) { err = e; }
            expect((err as ImprintMonogonRejection).reason).toBe('ring-meets-boundary');
            expect(JSON.stringify(mesh.toJSON())).toBe(snapshot);
        });

        it('circle inside an existing hole → ring-exits-face', () => {
            const { mesh, top } = cuboid();
            const outer = circle(new Vector3(0, 0, 0), 1.5, new Vector3(0, 0, 1));
            mesh.imprintMonogon(top, startOf(outer), outer, { kind: 'planar' });
            const a = circle(new Vector3(0, 0, 0), 0.5, new Vector3(0, 0, 1));
            let err: unknown = null;
            try { mesh.imprintMonogon(top, startOf(a), a, { kind: 'planar' }); } catch (e) { err = e; }
            expect((err as ImprintMonogonRejection).reason).toBe('ring-exits-face');
        });
    });
});

describe('ADR-026 4c-0 — short inner loops: punchHole + validator rule 8a', () => {
    it('punchHole admits a monogon ARC loop (the makeCircleEdge outside half)', () => {
        const { mesh, top } = cuboid();
        const { edge, face: disc } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
        const hole = edge.twin!;
        expect(() => mesh.punchHole(top, hole)).not.toThrow();
        expect(top.innerLoops).toContain(hole);
        expect(disc.outerLoop).toBe(edge);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(eulerCounts(mesh).chi).toBe(2);
    });

    it('punchHole admits a two-arc lens (digon of semicircles)', () => {
        const { mesh, top } = cuboid();
        const c = new Vector3(0, 0, 0);
        const r = 1;
        const refAxis = new Vector3(1, 0, 0);
        // Two semicircles on the same circle between (1,0,0) and (−1,0,0),
        // assembled as a free two-edge loop. Walk: hole side runs CW about +z.
        const upper: ArcCurve = { type: 'arc', center: c, normal: new Vector3(0, 0, 1), radius: r, refAxis, startAngle: 0, sweepAngle: Math.PI };
        const lower: ArcCurve = { type: 'arc', center: c, normal: new Vector3(0, 0, 1), radius: r, refAxis, startAngle: Math.PI, sweepAngle: Math.PI };
        const pA = new Vector3(1, 0, 0), pB = new Vector3(-1, 0, 0);
        const A = mesh.addVertex(pA), B = mesh.addVertex(pB);
        const mk = (v: typeof A, curve: ArcCurve): HalfEdge => ({ id: newEntityId(), vertex: v, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve });
        // upper: A→B (CCW); its twin B→A. lower: B→A (CCW); its twin A→B.
        const uFwd = mk(B, upper), uRev = mk(A, upper);
        const lFwd = mk(A, lower), lRev = mk(B, lower);
        uFwd.twin = uRev; uRev.twin = uFwd; lFwd.twin = lRev; lRev.twin = lFwd;
        // Disc loop (CCW): uFwd (A→B) then lFwd (B→A).
        uFwd.next = lFwd; lFwd.prev = uFwd; lFwd.next = uFwd; uFwd.prev = lFwd;
        // Hole loop (CW): lRev (A→B along the lower arc) then uRev (B→A).
        lRev.next = uRev; uRev.prev = lRev; uRev.next = lRev; lRev.prev = uRev;
        for (const h of [uFwd, uRev, lFwd, lRev]) mesh.halfEdges.set(h.id, h);
        A.halfEdge = uFwd; B.halfEdge = lFwd;
        writeRingFromThreading([uFwd, lFwd]); // ADR-109 phase 1: the hand-built lens writes its ring
        const disc: Face = { id: newEntityId(), outerLoop: uFwd, innerLoops: [], surface: { kind: 'planar' } };
        uFwd.face = disc; lFwd.face = disc;
        mesh.faces.set(disc.id, disc);

        expect(() => mesh.punchHole(top, lRev)).not.toThrow();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(eulerCounts(mesh).chi).toBe(2); // ΔV=2 ΔE=2 ΔF=1 ΔH=1
    });

    it('punchHole still rejects a 1-edge LINE self-loop', () => {
        const { mesh, top } = cuboid();
        const { b } = freeSelfLoop(mesh, new Vector3(0, 0, 0), LINE_CURVE);
        expect(() => mesh.punchHole(top, b)).toThrow(/loop too short \(1 edges\)/);
        expect(top.innerLoops.length).toBe(0);
    });

    it('punchHole still rejects a 2-edge LINE digon', () => {
        const { mesh, top } = cuboid();
        const A = mesh.addVertex(new Vector3(0, 0, 0));
        const B = mesh.addVertex(new Vector3(1, 0, 0));
        const mk = (v: typeof A): HalfEdge => ({ id: newEntityId(), vertex: v, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: LINE_CURVE });
        const ab = mk(B), ba = mk(A);
        ab.twin = ba; ba.twin = ab; ab.next = ba; ba.next = ab; ab.prev = ba; ba.prev = ab;
        mesh.halfEdges.set(ab.id, ab); mesh.halfEdges.set(ba.id, ba);
        expect(() => mesh.punchHole(top, ab)).toThrow(/loop too short \(2 edges\)/);
    });

    it('punchHole admits a 2-edge digon with ONE straight edge: a half-disc (a line closed by an arc)', () => {
        const { mesh, top } = cuboid();
        const A = mesh.addVertex(new Vector3(1, 0, 0));
        const B = mesh.addVertex(new Vector3(-1, 0, 0));
        const arc: ArcCurve = { type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: 1, refAxis: new Vector3(1, 0, 0), startAngle: 0, sweepAngle: Math.PI };
        const ab: HalfEdge = { id: newEntityId(), vertex: B, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: arc };
        const ba: HalfEdge = { id: newEntityId(), vertex: A, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: LINE_CURVE };
        ab.next = ba; ba.next = ab; ab.prev = ba; ba.prev = ab;
        expect(mesh.punchHole(top, ab)).toBe(0);
        expect(top.innerLoops).toEqual([ab]);
        expect(ba.face).toBe(top);
    });

    it('fillHole reverses a monogon imprint hole (back to one boundary loop, mesh open)', () => {
        const { mesh, top } = cuboid();
        const arc = circle(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
        const r = mesh.imprintMonogon(top, startOf(arc), arc, { kind: 'planar' });
        mesh.fillHole(top, 0);
        expect(top.innerLoops.length).toBe(0);
        expect(r.holeEdge.face).toBeNull();
    });

    it('rule 8a still reports a LINE self-loop smuggled in as an inner loop', () => {
        const { mesh, top } = cuboid();
        const { b } = freeSelfLoop(mesh, new Vector3(0, 0, 0), LINE_CURVE);
        b.face = top;
        top.innerLoops.push(b);
        const errors = validateMesh(mesh);
        expect(errors.some((e) => /innerLoops\[0\] has only 1 edges/.test(e))).toBe(true);
    });

    it('rule 8c catches a monogon hole wound the SAME way as the outer loop (densified ring)', () => {
        const { mesh, top } = cuboid();
        // A circle whose normal is -z: if attached raw, the hole half
        // (reverse by the inner-loop rule) winds CCW about +z — same as
        // the outer loop — which ADR-006 forbids.
        const arc = circle(new Vector3(0, 0, 0), 1, new Vector3(0, 0, -1));
        const { a, b } = freeSelfLoop(mesh, startOf(arc), arc);
        const disc: Face = { id: newEntityId(), outerLoop: a, innerLoops: [], surface: { kind: 'planar' } };
        a.face = disc;
        mesh.faces.set(disc.id, disc);
        mesh.punchHole(top, b);
        const errors = validateMesh(mesh);
        expect(errors.some((e) => /innerLoops\[0\] winding is same-direction as outer/.test(e))).toBe(true);
    });

    it('rule 8d catches a monogon hole whose ring leaves the outer loop (its one vertex inside)', () => {
        const { mesh, top } = cuboid();
        const arc = circle(new Vector3(1.8, 0, 0), 1, new Vector3(0, 0, 1));
        // Start the ring on the inside, at (0.8, 0, 0): refAxis = −x.
        arc.refAxis = new Vector3(-1, 0, 0);
        const { a, b } = freeSelfLoop(mesh, new Vector3(0.8, 0, 0), arc);
        const disc: Face = { id: newEntityId(), outerLoop: a, innerLoops: [], surface: { kind: 'planar' } };
        a.face = disc;
        mesh.faces.set(disc.id, disc);
        mesh.punchHole(top, b);
        const errors = validateMesh(mesh);
        expect(errors.some((e) => /short curved loop\) leaves the outer loop/.test(e))).toBe(true);
    });

    it('rule 8f catches two overlapping monogon holes', () => {
        const { mesh, top } = cuboid();
        const attach = (arc: ArcCurve) => {
            const { a, b } = freeSelfLoop(mesh, startOf(arc), arc);
            const disc: Face = { id: newEntityId(), outerLoop: a, innerLoops: [], surface: { kind: 'planar' } };
            a.face = disc;
            mesh.faces.set(disc.id, disc);
            mesh.punchHole(top, b);
        };
        attach(circle(new Vector3(-0.4, 0, 0), 0.8, new Vector3(0, 0, 1)));
        attach(circle(new Vector3(0.4, 0, 0), 0.8, new Vector3(0, 0, 1)));
        const errors = validateMesh(mesh);
        expect(errors.filter((e) => /overlaps innerLoops/.test(e))).toHaveLength(1);
    });
});

describe('imprintMonogon — the host normal comes from the densified boundary (found by the tool fuzzer)', () => {
    it('winds the hole against a face whose corner polygon winds the other way (an arc bulges the region)', () => {
        // A dome: a half-circle arc A → B over the top, closed by B → C → A
        // with C a little above the chord. The corners A, B, C wind CW
        // about +z; the region, the dome less a sliver, winds CCW.
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(1, 0, 0));
        const b = mesh.addVertex(new Vector3(-1, 0, 0));
        const c = mesh.addVertex(new Vector3(0, 0.2, 0));
        const dome: ArcCurve = {
            type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: 1,
            refAxis: new Vector3(1, 0, 0), startAngle: 0, sweepAngle: Math.PI,
        };
        mesh.makeFaceEdge(b, c);
        mesh.makeFaceEdge(c, a);
        mesh.makeArcEdge(a, b, dome);
        expect(validateMesh(mesh)).toEqual([]);
        const face = [...mesh.faces.values()].find((f) =>
            newellNormal(densifyLoop(mesh.getFaceHalfEdges(f, 'outer'))).z > 0,
        );
        if (!face) throw new Error('no dome face wound about +z');
        const corners = mesh.getFaceVertices(face, 'outer').map((v) => v.position);
        expect(newellNormal(corners).z).toBeLessThan(0); // the corners wind against the face

        const arc = circle(new Vector3(0, 0.6, 0), 0.1, new Vector3(0, 0, 1));
        const r = mesh.imprintMonogon(face, startOf(arc), arc, { kind: 'planar' });
        expect(newellNormal(densifyLoop([r.discEdge])).z).toBeGreaterThan(0);
        expect(newellNormal(densifyLoop([r.holeEdge])).z).toBeLessThan(0);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('monogonOrNull', () => {
    it('a circle the one-edge build turns down is null; anything else thrown is thrown on', () => {
        expect(monogonOrNull(() => { throw new ImprintMonogonRejection('ring-meets-boundary', 'x'); })).toBeNull();
        expect(() => monogonOrNull(() => { throw new Error('boom'); })).toThrow('boom');
    });
});
