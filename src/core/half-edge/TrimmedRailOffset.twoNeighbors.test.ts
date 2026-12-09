/**
 * ADR-106 — Offset of a curved wall at a corner where two curved
 * neighbors meet it (2026-10-05). Three cylinders on crossing axes are
 * united with every wall curved (ADR-108 K4); one piece of the big wall
 * meets the other two walls along four shared curves that meet at four
 * triple points. Offsetting that piece extends both neighbors (the
 * Phase 5 ruling): each triple point goes where the moved wall and both
 * neighbors meet, and the curve the two neighbors share follows it.
 *
 * Ground truth is the three cylinders' equations. Three frames (the
 * building-scale union came back faceted until 2026-10-14: Retired
 * Limitations, "Three crossing cylinders at building scale").
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { tessellateHalfEdge } from './EdgeTessellation';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { monogonHost, type RefitHost } from '../bsp/TrimmedRailRefit.testutil';
import { meshUnion } from '../bsp/MeshBoolean';
import { emptyRefitReport } from '../bsp/TrimmedRailRefit';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const T = 600_000;
const impl = () => trimmedRailImplOrNull()!.offset;

const FRAMES = [
    { name: 'axis-aligned', tilt: 0, origin: new Vector3(), k: 1 },
    { name: 'rotated, off-origin', tilt: 0.7, origin: new Vector3(40, -25, 12), k: 1 },
    { name: 'building scale, rotated, off-origin', tilt: 1.9, origin: new Vector3(300, -200, 40), k: 25 },
];

describe.each(FRAMES)('Offset at a corner of two curved neighbors — $name', (frame) => {
    const spin = new Vector3(1, 2, 3).normalize();
    const D = (x: number, y: number, z: number) => new Vector3(x, y, z).applyAxisAngle(spin, frame.tilt);
    const k = frame.k;
    const P = (x: number, y: number, z: number) => D(x, y, z).multiplyScalar(k).add(frame.origin);
    const exact = 1e-9 * (40 * k + frame.origin.length());

    function solid(): { mesh: HalfEdgeMesh; Z: RefitHost; X: RefitHost; Y: RefitHost; piece: Face } {
        const Z = monogonHost('z', { radius: 5 * k, height: 20 * k, center: P(0, 0, -10), axis: D(0, 0, 1) });
        const X = monogonHost('x', { radius: 4.5 * k, height: 20 * k, center: P(-10, 0, 0), axis: D(1, 0, 0) });
        const Y = monogonHost('y', { radius: 4 * k, height: 20 * k, center: P(0, -10, 0), axis: D(0, 1, 0) });
        const a = meshUnion(Z.mesh, X.mesh, { refitCurvedFaces: true, refitReport: emptyRefitReport() });
        if (!a.ok) throw new Error('union failed');
        const b = meshUnion(a.mesh, Y.mesh, { refitCurvedFaces: true, refitReport: emptyRefitReport() });
        if (!b.ok) throw new Error('union failed');
        const mesh = b.mesh;
        const up = D(0, 0, 1);
        // The big wall's upper piece: on Z, reaching the top cap.
        const piece = [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-rail'
            && mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(Z.offWall(v.position)) < exact)
            && mesh.getFaceVertices(f, 'outer').some((v) => v.position.clone().sub(P(0, 0, 0)).dot(up) > 9 * k))!;
        expect(piece).toBeDefined();
        return { mesh, Z, X, Y, piece };
    }

    function expectExtended(mesh: HalfEdgeMesh, Z: RefitHost, X: RefitHost, Y: RefitHost, piece: Face, d: number): void {
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The piece is on the moved wall.
        for (const h of mesh.getFaceHalfEdges(piece, 'outer')) {
            for (const p of tessellateHalfEdge(h, 1e-4 * k, mesh)) expect(Math.abs(Z.offWall(p) - d)).toBeLessThan(exact);
        }
        // Its four corners with two curved neighbors are on all three.
        const triple = mesh.getFaceVertices(piece, 'outer').filter((v) =>
            Math.abs(X.offWall(v.position)) < exact && Math.abs(Y.offWall(v.position)) < exact);
        expect(triple).toHaveLength(4);
        // Every shared curve lies on two of the walls (the moved one at R + d).
        for (const h of mesh.halfEdges.values()) {
            if (h.curve.type !== 'surface-intersection') continue;
            const moved = h.face === piece || h.twin?.face === piece;
            for (const p of tessellateHalfEdge(h, 1e-4 * k, mesh)) {
                const z = Math.abs(Z.offWall(p) - (moved ? d : 0)) < exact;
                const on = [z, Math.abs(X.offWall(p)) < exact, Math.abs(Y.offWall(p)) < exact].filter(Boolean).length;
                expect(on).toBeGreaterThanOrEqual(2);
            }
        }
    }

    it.each([0.3, -0.3])('a push of %f (times the frame scale) extends both neighbors, no face added', (d0) => {
        const d = d0 * k;
        const { mesh, Z, X, Y, piece } = solid();
        const faces = mesh.faces.size;
        const v0 = computeSignedVolume(mesh);
        expect(impl().plan(mesh, piece, d).kind).toBe('offset');
        impl().offset(mesh, piece, d);
        expect(mesh.faces.size).toBe(faces);
        expectExtended(mesh, Z, X, Y, piece, d);
        expect(Math.sign(computeSignedVolume(mesh) - v0)).toBe(Math.sign(d));
    }, T);

    it('the live drag lands where the direct op does', () => {
        const d = 0.25 * k;
        const direct = solid();
        impl().offset(direct.mesh, direct.piece, d);
        const live = solid();
        impl().offset(live.mesh, live.piece, 0, undefined, { check: false });
        expect(impl().setOffset(live.piece, -0.2 * k)).toBe(true);
        expect(impl().setOffset(live.piece, d)).toBe(true);
        expectExtended(live.mesh, live.Z, live.X, live.Y, live.piece, d);
        const a = direct.mesh.getFaceVertices(direct.piece, 'outer').map((v) => v.position);
        const b = live.mesh.getFaceVertices(live.piece, 'outer').map((v) => v.position);
        for (const p of a) expect(Math.min(...b.map((q) => q.distanceTo(p)))).toBeLessThan(exact);
    }, T);
});
