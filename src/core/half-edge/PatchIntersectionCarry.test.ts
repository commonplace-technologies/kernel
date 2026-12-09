/**
 * A flat face meeting a grid-kind surface along their exact intersection
 * (a `patch-intersection` edge), pulled out of its solid: the wall swept
 * from the edge is ruled on the edge and its translated copy, and the copy
 * is the intersection of the two translated surfaces (`PatchIntersectionCarry`).
 *
 * The solid is each grid fixture with a tower subtracted from its top: each
 * tower wall meets the curved top along a `patch-intersection` edge. A wall
 * pulled into the tower's hole adds the prism it sweeps, `area × d`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { computeMassProperties } from './MassProperties';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { computeFaceSurfaceArea } from './FaceArea';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import { raiseRefusal } from './PatchPush';
import { extrudeFaceNormal } from './CurvedSurfaceBuilders';
import { carriedCopy, carriedPositions, clonePatchIntersection, translationBetween } from './PatchIntersectionCarry';
import { meshDifference } from '../bsp/MeshBoolean';
import { FRAMES, bicubicDomeBox, frameBox, nurbsDomeBox, type Frame, type GridSolid } from '../bsp/GridSolids.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const T = 300_000;

const CASES: Array<[string, (f: Frame) => GridSolid]> = [
    ['bicubic patch', (f) => bicubicDomeBox(f)],
    ['NURBS surface', nurbsDomeBox],
];

function towerCut(s: GridSolid, f: Frame): HalfEdgeMesh {
    const box = frameBox(f, new Vector3(1.4, 0.9, 1), new Vector3(2.3, 1.8, 12));
    const r = meshDifference(s.mesh, box, { refitCurvedFaces: true });
    if (!r.ok) throw new Error(`Boolean failed: ${r.reason}`);
    return r.mesh;
}

/** A flat tower wall with a `patch-intersection` edge on its outline. */
function towerWall(mesh: HalfEdgeMesh): Face {
    for (const face of mesh.faces.values()) {
        if (face.surface.kind !== 'planar' || !face.outerLoop) continue;
        if (mesh.getFaceEdges(face, 'outer').some((h) => h.curve.type === 'patch-intersection')) return face;
    }
    throw new Error('no tower wall');
}

describe.each(FRAMES)('Pull a flat face bounded by a patch-intersection edge — $name', (f) => {
    describe.each(CASES)('%s', (_, make) => {
        it('is no longer refused, and sweeps an exact ruled wall to a translated copy of the edge', () => {
            const s = make(f);
            const mesh = towerCut(s, f);
            const wall = towerWall(mesh);
            const d = 0.2 * f.k;
            expect(raiseRefusal(wall, false)).toBeNull();
            const area = computeFaceSurfaceArea(mesh, wall);
            const n = extrudeFaceNormal(mesh, wall);
            const before = computeMassProperties(mesh).volume ?? NaN;
            const base = new Set<object>();
            for (const h of mesh.getFaceEdges(wall, 'outer')) if (h.curve.type === 'patch-intersection') base.add(h.curve);

            const out: { topFace?: Face } = {};
            mesh.extrudeFace(wall, d, out);
            // `extrudeFace` alone lays the side walls it sweeps on the walls
            // beside the face, wound against them: rule 20 reads that as a fold
            // (on by default since 2026-11-26). The push joins such walls
            // (`grownFaceLaidOnFace`); this test reads the primitive, so rule 20
            // is off here.
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkCoplanarFold: false })).toEqual([]);
            const added = (computeMassProperties(mesh).volume ?? NaN) - before;
            expect(Math.abs(added - area * d)).toBeLessThan(1e-7 * area * d);

            // The top loop's copy: a patch-intersection edge of its own, every
            // point the base curve's moved by the pull.
            const top = out.topFace!;
            const copies: Array<{ curve: object; points: Vector3[] }> = [];
            for (const t of mesh.getFaceEdges(top, 'outer')) {
                if (t.curve.type === 'patch-intersection') copies.push({ curve: t.curve, points: t.curve.points });
            }
            expect(copies.length).toBe(base.size);
            for (const c of copies) expect(base.has(c.curve)).toBe(false);
            const impl = patchIntersectionImplOrNull()!;
            const [baseCurve] = [...base] as Array<Parameters<typeof impl.pointsAt>[0]>;
            const copy = copies.find((c) => c.points[0].clone().sub(baseCurve.points[0]).length() <= 1.01 * d)!.curve as typeof baseCurve;
            const ts = [0.13, 0.5, 0.77];
            const moved = impl.pointsAt(baseCurve, ts);
            const got = impl.pointsAt(copy, ts);
            const shift = got[0].clone().sub(moved[0]);
            expect(shift.length()).toBeCloseTo(d, 9);
            expect(Math.abs(shift.clone().normalize().dot(n))).toBeCloseTo(1, 9);
            for (let i = 0; i < ts.length; i++) expect(got[i].distanceTo(moved[i].add(shift))).toBeLessThan(1e-9 * (s.scale + d));
        }, T);
    });
});

describe('translationBetween: a carried copy is its original moved', () => {
    const base = () => {
        const f = FRAMES[0];
        const mesh = towerCut(bicubicDomeBox(f), f);
        for (const h of mesh.getFaceEdges(towerWall(mesh), 'outer')) {
            if (h.curve.type === 'patch-intersection') return h.curve;
        }
        throw new Error('no patch-intersection edge');
    };

    it('reads the move off a carried copy, and the copy\'s points as the original\'s moved', () => {
        const c = base();
        const by = new Vector3(0.03, -0.2, 0.7);
        const moved: Vector3[] = [];
        const copy = carriedCopy(c, moved, []);
        for (const p of moved) p.add(by);
        const d = translationBetween(c, copy);
        expect(d).not.toBeNull();
        expect(d!.distanceTo(by)).toBeLessThan(1e-12);
        const impl = patchIntersectionImplOrNull()!;
        const ts = [0.1, 0.37, 0.5, 0.91];
        const a = impl.pointsAt(c, ts), b = impl.pointsAt(copy, ts);
        for (let i = 0; i < ts.length; i++) expect(b[i].distanceTo(a[i].add(d!))).toBeLessThan(1e-12);
    }, T);

    it('reads the tangent off the solve: a central difference of the points, to its own error', () => {
        const c = base();
        const impl = patchIntersectionImplOrNull()!;
        const h = 1e-5;
        // Within spans: at a chart node the curve's speed changes (each span is read square to its own chord).
        expect(c.nodes.length - 1).toBe(8);
        for (const t of [0.07, 0.31, 0.62, 0.83]) {
            const [lo, hi] = impl.pointsAt(c, [t - h, t + h]);
            const fd = hi.sub(lo).divideScalar(2 * h);
            const d = impl.tangentAt(c, t);
            expect(d.distanceTo(fd)).toBeLessThan(1e-6 * fd.length());
        }
    }, T);

    it('refuses a copy whose surface was changed beyond the move, or the curve itself', () => {
        const c = base();
        expect(translationBetween(c, c)).toBeNull();
        const copy = clonePatchIntersection(c);
        const positions = carriedPositions(copy);
        // The last position is a surface's (the chart's points come first): moved alone, the copy is no translate.
        positions[positions.length - 1].z += 1e-6;
        expect(translationBetween(c, copy)).toBeNull();
        const bent = clonePatchIntersection(c);
        bent.nodes[0] = [bent.nodes[0][0] + 1e-9, bent.nodes[0][1], bent.nodes[0][2], bent.nodes[0][3]];
        expect(translationBetween(c, bent)).toBeNull();
    }, T);
});
