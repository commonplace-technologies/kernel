/**
 * A `trimmed-patch` face's cells at building scale: they are cut for the
 * face's own render deviation, 1e-3 of its extent
 * (`trimmedPatchCellDeviation` under a rule; decision 2026-10-21).
 * Under the old absolute budget a dome 25 times larger was cut into some
 * 20 times the triangles, and a scale-relative floor (2e-4 of the extent,
 * retired with the absolute budget) capped that.
 *
 * What must hold:
 *  - a given length is used as it is; under a rule the budget is the
 *    face's own, proportional to its size;
 *  - at building scale the soup of the whole solid is still closed: the
 *    patch's rim samples are the ones the faces across it read (a flat
 *    wall with a curved top edge, a flat pocket wall; four patches of
 *    one sphere meeting each other and a box's faces);
 *  - the triangles stay on the surface within the budget, and the
 *    solid's volume is right;
 *  - the count does not grow with scale.
 *
 * Truth: the fixtures' own evaluators and volumes (`GridSolids.testutil`),
 * the sphere's radius.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { halfEdgeToMeshGL } from '../half-edge/MeshGLConverter';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { OWN_SIZE_DEVIATION, renderDeviationFor } from '../half-edge/RenderDeviation';
import { trimmedPatchCellDeviation } from '../half-edge/TrimmedPatch';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { sphere } from '../half-edge/RevolvedSolids.testutil';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { meshDifference } from './MeshBoolean';
import { emptyRefitReport } from './TrimmedRailRefit';
import { exactBoolean } from './ExactBoolean';
import {
    FRAMES, bicubicDomeBox, frameBox, nurbsDomeBox, offTop, volumeUnderTop, type Frame, type GridSolid,
} from './GridSolids.testutil';

beforeAll(async () => {
    await Promise.all([
        loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(),
    ]);
});

const T = 300_000;

/** A frame 100 times the unit one, rotated and off the origin. */
const HUNDRED: Frame = (() => {
    const q = new Quaternion().setFromAxisAngle(new Vector3(1, -1, 2).normalize(), 0.4);
    const m = new Matrix4().compose(new Vector3(), q, new Vector3(1, 1, 1));
    const t = new Vector3(-1200, 800, 300);
    return {
        name: '100×', k: 100,
        map: (p) => p.clone().multiplyScalar(100).applyMatrix4(m).add(t),
        dir: (d) => d.clone().applyQuaternion(q),
    };
})();

const [UNIT, SKEW, BUILDING] = FRAMES;

/** The soup of the whole solid: its open half-edges, its volume, and the
 * triangles of `face`. */
function soup(mesh: HalfEdgeMesh, face: Face): { open: number; volume: number; faceTris: Vector3[][] } {
    const ids = new Map([[face.id, 1]]);
    const s = halfEdgeToMeshGL(mesh, 1, undefined, ids);
    const p = s.vertProperties, t = s.triVerts;
    const half = new Map<string, number>();
    let v6 = 0;
    const faceTris: Vector3[][] = [];
    for (let i = 0; i < t.length; i += 3) {
        const a = new Vector3().fromArray(p, 3 * t[i]), b = new Vector3().fromArray(p, 3 * t[i + 1]), c = new Vector3().fromArray(p, 3 * t[i + 2]);
        v6 += a.dot(b.clone().cross(c));
        if (s.faceID?.[i / 3] === 1) faceTris.push([a, b, c]);
        for (const [x, y] of [[t[i], t[i + 1]], [t[i + 1], t[i + 2]], [t[i + 2], t[i]]]) {
            const rev = `${y}>${x}`;
            if (half.has(rev)) { const n = half.get(rev)! - 1; if (n) half.set(rev, n); else half.delete(rev); }
            else half.set(`${x}>${y}`, (half.get(`${x}>${y}`) ?? 0) + 1);
        }
    }
    return { open: half.size, volume: v6 / 6, faceTris };
}

const trimmed = (mesh: HalfEdgeMesh): Face[] => [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-patch');

const TOWER: [number, number, number, number] = [1.4, 2.3, 0.9, 1.8];

/** The dome with a pocket cut through its top: the top is one holed
 * `trimmed-patch` face, its rim on four flat walls, its hole on four
 * flat pocket walls. */
function pocketed(make: (f: Frame) => GridSolid, f: Frame): { s: GridSolid; mesh: HalfEdgeMesh; top: Face; volume: number } {
    const s = make(f);
    const box = frameBox(f, new Vector3(TOWER[0], TOWER[2], 1), new Vector3(TOWER[1], TOWER[3], 12));
    const r = meshDifference(s.mesh, box, { refitCurvedFaces: true, refitReport: emptyRefitReport() });
    if (!r.ok) throw new Error(`Boolean failed: ${r.reason}`);
    const tops = trimmed(r.mesh);
    expect(tops.length).toBe(1);
    return { s, mesh: r.mesh, top: tops[0], volume: s.volume - volumeUnderTop(s, TOWER[0], TOWER[1], TOWER[2], TOWER[3], 1) };
}

const DOMES: Array<[string, (f: Frame) => GridSolid]> = [
    ['bicubic patch', (f) => bicubicDomeBox(f)],
    ['rational bicubic patch', (f) => bicubicDomeBox(f, true)],
    ['NURBS surface', nurbsDomeBox],
];

describe.each(DOMES)('trimmed-patch cells at building scale — %s', (_, make) => {
    it('a given length is used as it is; under a rule the cells scale with the face', () => {
        const own = [UNIT, SKEW, BUILDING].map((f) => {
            const { mesh, top } = pocketed(make, f);
            expect(trimmedPatchCellDeviation(mesh, top, 0.005)).toBe(0.005);
            return trimmedPatchCellDeviation(mesh, top, OWN_SIZE_DEVIATION) / f.k;
        });
        // The extent is a box diagonal, so a rotated frame reads it a
        // little larger; per unit of scale the budget is the same size.
        for (const o of own) {
            expect(o).toBeGreaterThan(renderDeviationFor(0.5));
            expect(o).toBeLessThan(renderDeviationFor(10));
            expect(o / own[0]).toBeGreaterThan(0.6);
            expect(o / own[0]).toBeLessThan(1.6);
        }
    }, T);

    it('at every scale the soup stays closed, on the surface, and of the right volume', () => {
        for (const f of [UNIT, BUILDING, HUNDRED]) {
            const { s, mesh, top, volume } = pocketed(make, f);
            const cells = trimmedPatchCellDeviation(mesh, top, OWN_SIZE_DEVIATION);
            const r = soup(mesh, top);
            // No crack: every rim sample of the patch is one the walls read.
            expect(r.open).toBe(0);
            expect(Math.abs(r.volume - volume) / volume).toBeLessThan(1e-3);
            // Each triangle of the top lies on it within the cells' budget
            // (its centroid is where a chord sags most), as at unit scale:
            // the cell count is estimated from sampled second differences
            // and the sag is read along the vertical, so the emitter may
            // pass its budget by a fraction. Float32 rounding aside.
            expect(r.faceTris.length).toBeGreaterThan(0);
            let worst = 0;
            for (const [a, b, c] of r.faceTris) {
                const g = a.clone().add(b).add(c).divideScalar(3);
                const round = 4e-7 * (Math.abs(g.x) + Math.abs(g.y) + Math.abs(g.z));
                worst = Math.max(worst, offTop(s, g, round / f.k + 1e-9) - round);
            }
            expect(worst).toBeLessThan(1.5 * cells);
        }
    }, T);

    it('the triangle count does not grow with scale', () => {
        const count = (f: Frame) => {
            const { mesh, top } = pocketed(make, f);
            return soup(mesh, top).faceTris.length;
        };
        const unit = count(UNIT), building = count(BUILDING), hundred = count(HUNDRED);
        // Under the old absolute budget: about 20× unit at 25×, and the
        // 128-a-side cap at 100×. Each curve and cell at its own size now:
        // the same cut at every scale, up to the frames' rotations (a
        // rotated face's box diagonal, its extent, reads larger).
        for (const n of [building, hundred]) {
            expect(n).toBeLessThan(1.25 * unit);
            expect(n).toBeGreaterThan(0.6 * unit);
        }
    }, T);
});

describe('trimmed-patch cells at building scale — four patches of one sphere', () => {
    it('a sphere of radius 40 cut by a box: patch meets patch and box face with no crack', () => {
        const k = 40;
        const b = new HalfEdgeMesh();
        addCuboidShell(b, { min: new Vector3(-0.45 * k, -0.4 * k, 0.1 * k), max: new Vector3(0.55 * k, 0.6 * k, 2 * k) });
        const r = exactBoolean(b, sphere(k), 'intersection');
        if (r.kind !== 'exact') throw new Error(r.message);
        const patches = trimmed(r.mesh);
        expect(patches.length).toBe(4);
        let open = 0, volume = 0;
        for (const p of patches) {
            const cells = trimmedPatchCellDeviation(r.mesh, p, OWN_SIZE_DEVIATION);
            const s = soup(r.mesh, p);
            open = s.open;
            volume = s.volume;
            // Every point of a patch's triangles within the budget of the sphere.
            for (const tri of s.faceTris) {
                const g = tri[0].clone().add(tri[1]).add(tri[2]).divideScalar(3);
                expect(k - g.length()).toBeLessThan(cells + 4e-7 * k);
                for (const q of tri) expect(Math.abs(q.length() - k)).toBeLessThan(4e-6 * k);
            }
        }
        expect(open).toBe(0);
        expect(Math.abs(volume - r.volume) / r.volume).toBeLessThan(1e-3);
    }, T);

    it('a face of another kind takes a given length as it is', () => {
        const s = bicubicDomeBox(BUILDING);
        expect(s.grid[0].surface.kind).toBe('rational-bezier-bicubic-patch');
        expect(trimmedPatchCellDeviation(s.mesh, s.grid[0], 0.005)).toBe(0.005);
    });
});
