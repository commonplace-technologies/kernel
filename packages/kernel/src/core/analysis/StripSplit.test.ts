/**
 * ADR-098 P1 + P2 — the rigid route: a face that cannot be developed is
 * split into strips between rulings, each flat within the tolerance.
 *
 * Every claim is re-checked here from the 3D surface: for each strip the
 * test rebuilds its four corners from `S(a, b)` itself and compares every
 * flat distance between them with the 3D chord — the measure the ADR
 * promises, computed independently of the splitter's own bookkeeping.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector2, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { hasRails } from '../half-edge/FaceSurface';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { splitToTolerance, type FlatTolerance, type StripSplit } from './StripSplit';
import { flatPieceOfFace, unwrapNet } from './FlatPattern';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { setEdgeCurve } from '../half-edge/RadialRingCore';

beforeAll(async () => { await loadHostPatchImpl(); });

const FRAMES: [string, Matrix4][] = [
    ['XY plane', new Matrix4()],
    ['tilted, off-origin, building scale', new Matrix4()
        .makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.9)
        .scale(new Vector3(10, 10, 10))
        .setPosition(250, -130, 12)],
];

/** A hyperbolic paraboloid: a quad with one corner lifted by `h`. */
function hypar(M: Matrix4, L: number, h: number): { mesh: HalfEdgeMesh; face: Face; scale: number } {
    const mesh = new HalfEdgeMesh();
    const pts = [new Vector3(0, 0, 0), new Vector3(L, 0, 0), new Vector3(L, L, h), new Vector3(0, L, 0)].map((p) => p.applyMatrix4(M));
    const vs = pts.map((p) => mesh.addVertex(p));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
    const face = [...mesh.faces.values()].at(-1)!;
    return { mesh, face, scale: M.getMaxScaleOnAxis() * L };
}

/** `S(a, b)` for the family the split used, from the rails themselves. */
function surfaceFor(face: Face, ruling: 'u' | 'v'): (a: number, b: number) => Vector3 {
    if (!hasRails(face.surface)) throw new Error('no rails');
    const { railA, railB } = face.surface;
    const S = (u: number, v: number) => {
        const [a] = sampleHalfEdgeAtParameters(railA, [u]);
        const [b] = sampleHalfEdgeAtParameters(railB, [1 - u]);
        return a.multiplyScalar(1 - v).addScaledVector(b, v);
    };
    return ruling === 'u' ? S : (a, b) => S(b, a);
}

/**
 * Every strip of a straight-railed split: its four flat corners read off
 * the outline, its four 3D corners from S, and the worst mismatch over all
 * six pairs.
 */
function independentStrain(face: Face, split: StripSplit): { relative: number; absolute: number } {
    const S = surfaceFor(face, split.ruling);
    const n = split.strips;
    const ring = split.loops[0];
    // Straight rails: one cell per strip, so the outline is the n + 1
    // b = 0 points then the n + 1 b = 1 points reversed.
    expect(ring.length).toBe(2 * (n + 1));
    const p = ring.slice(0, n + 1);
    const q = ring.slice(n + 1).reverse();
    let relative = 0, absolute = 0;
    for (let k = 0; k < n; k++) {
        const flat: Vector2[] = [p[k], p[k + 1], q[k], q[k + 1]];
        const space = [S(k / n, 0), S((k + 1) / n, 0), S(k / n, 1), S((k + 1) / n, 1)];
        for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
            const d3 = space[i].distanceTo(space[j]);
            const diff = Math.abs(flat[i].distanceTo(flat[j]) - d3);
            absolute = Math.max(absolute, diff);
            relative = Math.max(relative, diff / d3);
        }
    }
    return { relative, absolute };
}

describe.each(FRAMES)('ADR-098 rigid route — hypar, %s', (_n, M) => {
    const strain: FlatTolerance = { mode: 'strain', value: 0.001 };

    it.each([0.3, 1, 3])('twist %s: every strip within 0.1 % strain, measured independently', (h) => {
        const { face } = hypar(M, 4, h);
        const split = splitToTolerance(face, strain)!;
        expect(split.withinTolerance).toBe(true);
        const ind = independentStrain(face, split);
        expect(ind.relative).toBeLessThanOrEqual(0.001 + 1e-12);
        // The reported measure is the truth, not an under-estimate.
        expect(split.strain.relative).toBeGreaterThanOrEqual(ind.relative - 1e-12);
        // The folds are the rulings between strips.
        expect(split.folds).toHaveLength(split.strips - 1);
    });

    it('more twist needs more strips; a tighter tolerance needs more strips', () => {
        const n = (h: number, t = 0.001) => splitToTolerance(hypar(M, 4, h).face, { mode: 'strain', value: t })!.strips;
        expect(n(0.3)).toBeLessThanOrEqual(n(1));
        expect(n(1)).toBeLessThanOrEqual(n(3));
        expect(n(1, 0.0001)).toBeGreaterThan(n(1, 0.001));
    });

    it('gap mode: the largest length mismatch is within the gap, in world units', () => {
        const { face, scale } = hypar(M, 4, 1);
        const gap = scale * 1e-4;
        const split = splitToTolerance(face, { mode: 'gap', value: gap })!;
        expect(split.withinTolerance).toBe(true);
        expect(independentStrain(face, split).absolute).toBeLessThanOrEqual(gap * (1 + 1e-9));
    });

    it('the flat pattern carries the split: approximate, strain reported, folds drawn', () => {
        const { mesh, face } = hypar(M, 4, 1);
        const p = flatPieceOfFace(mesh, face);
        if (typeof p === 'string') throw new Error(p);
        expect(p.exact).toBe(false);
        expect(p.strain!.relative).toBeLessThanOrEqual(0.001);
        expect(p.strips!).toBeGreaterThan(1);
        expect(p.folds!.length).toBe(p.strips! - 1);
    });
});

describe('ADR-098 rigid route — boundaries', () => {
    it('a twisted face with a hole is refused, not drawn without it', () => {
        const { mesh, face } = hypar(new Matrix4(), 4, 1);
        const inner = [new Vector3(1.5, 1.5), new Vector3(2.5, 1.5), new Vector3(2.5, 2.5), new Vector3(1.5, 2.5)]
            .map((p) => {
                // Place the window corners ON the hypar: z = h·x·y/L².
                p.z = (1 * p.x * p.y) / 16;
                return mesh.addVertex(p);
            });
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, inner[i], inner[(i + 1) % 4]);
        expect(face.innerLoops.length).toBe(1);
        expect(flatPieceOfFace(mesh, face)).toBe('failed');
    });

    it('a developable face is untouched: still exact, no strips', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 5, height: 8 });
        const p = flatPieceOfFace(mesh, wall);
        if (typeof p === 'string') throw new Error(p);
        expect(p.exact).toBe(true);
        expect(p.strips).toBeUndefined();
    });

    it('a flat quad is untouched: planar', () => {
        const { mesh, face } = hypar(new Matrix4(), 4, 0);
        const p = flatPieceOfFace(mesh, face);
        if (typeof p === 'string') throw new Error(p);
        expect(p.kind).toBe('planar');
    });

    it('a ruled surface between tilted circles (curved rails) splits within tolerance', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 5, height: 8 });
        // Tilt the top circle 20° about x: the wall is no longer torsal.
        if (!hasRails(wall.surface)) throw new Error('no rails');
        const q = new Matrix4().makeRotationX((20 * Math.PI) / 180);
        for (const rail of [wall.surface.railA, wall.surface.railB]) {
            const c = rail.curve;
            if (c.type !== 'arc' || c.center.z < 1) continue;
            const pivot = c.center.clone();
            const rot = (v: Vector3) => v.applyMatrix4(q);
            setEdgeCurve(rail, { ...c, normal: rot(c.normal.clone()), refAxis: rot(c.refAxis.clone()) });
            const off = rail.vertex.position.clone().sub(pivot);
            rail.vertex.position.copy(pivot.add(rot(off)));
        }
        const p = flatPieceOfFace(mesh, wall);
        if (typeof p === 'string') throw new Error(p);
        expect(p.exact).toBe(false);
        expect(p.withinTolerance).toBe(true);
        expect(p.strain!.relative).toBeLessThanOrEqual(0.001);
    });

    it('in a net, the split face still hinges to its neighbor on a shared straight edge', () => {
        const { mesh, face } = hypar(new Matrix4(), 4, 1);
        // A flat triangle hanging off the hypar's bottom edge (y = 0).
        const a = [...mesh.vertices.values()].find((v) => v.position.distanceTo(new Vector3(0, 0, 0)) < 1e-9)!;
        const b = [...mesh.vertices.values()].find((v) => v.position.distanceTo(new Vector3(4, 0, 0)) < 1e-9)!;
        const c = mesh.addVertex(new Vector3(2, -2, 0));
        mesh.makeFaceEdge(b, c);
        mesh.makeFaceEdge(c, a);
        const faces = [...mesh.faces.values()];
        expect(faces).toHaveLength(2);
        const net = unwrapNet(mesh, faces);
        expect(net.islands).toHaveLength(1);
        expect(net.islands[0].folds.length).toBe(1);
        expect(net.islands[0].pieces.find((q) => q.faceId === face.id)!.strips).toBeGreaterThan(1);
    });
});
