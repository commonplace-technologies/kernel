/**
 * The cutter of a push stands on the pushed face's own outline. Where an
 * imported face stands off flat within its edges' tolerance, the cutter's
 * copy of it met the faces beside it along false curves close to the
 * outline, and the cut was refused as unfinished (ABC 00068761 push#0.1-).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadToleranceRule } from '../half-edge/EntityTolerance';
import { checkTolerances } from '../half-edge/ToleranceRule';
import { flatFacePrism } from '../half-edge/ExactCarve';
import { carryHostTolerances } from '../half-edge/CutterTolerances';
import { withoutTwins } from '../half-edge/ImprintTwinFaces';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { carveCutterExactly, loadExactCarve } from './TrimmedRailDrill';

beforeAll(async () => { await Promise.all([loadExactCarve(), loadToleranceRule()]); }, 120_000);

const SIDES = 12, DEEP = 0.3;
const areaOf = (r: number) => 0.5 * SIDES * r * r * Math.sin((2 * Math.PI) / SIDES);

/** A 12-sided frustum, 2 wide at the foot and 1 at the top, one corner of its top `sunk` and the edges there tolerant to `tol`. */
function frustum(sunk: number, tol?: number): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, Array.from({ length: SIDES }, (_, k) => {
        const t = (2 * Math.PI * k) / SIDES;
        return new Vector3(2 * Math.cos(t), 2 * Math.sin(t), 0);
    }), 1);
    for (const v of mesh.vertices.values()) if (v.position.z > 0.5) { v.position.x /= 2; v.position.y /= 2; }
    for (const f of mesh.faces.values()) f.surface = { kind: 'planar' };
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5))!;
    const corner = mesh.getFaceVertices(top)[0];
    corner.position.z -= sunk;
    if (tol !== undefined) for (const h of mesh.halfEdges.values()) if (h.vertex === corner || h.twin!.vertex === corner) h.tol = tol;
    if (tol !== undefined) for (const f of mesh.faces.values()) for (const v of mesh.getFaceVertices(f)) v.tol = tol;
    return { mesh, top };
}

describe('a cutter standing on the face it was made from', () => {
    for (const [name, sunk, tol] of [['flat', 0, undefined], ['a corner 5e-6 off flat', 5e-6, 1e-5]] as const) {
        it(`${name}: the pocket is cut`, () => {
            const { mesh, top } = frustum(sunk, tol);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const before = computeSignedVolume(mesh);
            expect(carveCutterExactly(mesh, flatFacePrism(mesh, top, -DEEP)!)).toBeNull();
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(before - computeSignedVolume(mesh)).toBeCloseTo(DEEP * areaOf(1), 5);
            expect(mesh.faces.size).toBe(2 * SIDES + 2);
        });
    }
});

describe('carryHostTolerances', () => {
    it('puts the part\'s edge tolerances on the edges copied from it, and on nothing else', () => {
        const { mesh, top } = frustum(5e-6, 1e-5), prism = flatFacePrism(mesh, top, -DEEP)!;
        carryHostTolerances(mesh, prism);
        const tolerant = [...prism.halfEdges.values()].filter((h) => h.tol !== undefined);
        expect(tolerant).toHaveLength(4);
        for (const h of tolerant) { expect(h.tol).toBe(1e-5); expect(h.vertex.position.z).toBeGreaterThan(0.99); expect(h.vertex.tol).toBeGreaterThanOrEqual(1e-5); }
        const exact = frustum(0), other = flatFacePrism(exact.mesh, exact.top, -DEEP)!;
        carryHostTolerances(exact.mesh, other);
        expect([...other.halfEdges.values()].every((h) => h.tol === undefined && h.vertex.tol === undefined)).toBe(true);
    });

    it('leaves an edge exact beside a curved wall that may not border a tolerant one', () => {
        const { mesh, top } = frustum(0, 1e-5), prism = flatFacePrism(mesh, top, -DEEP)!;
        for (const h of mesh.halfEdges.values()) if (h.face === top || h.twin!.face === top) h.tol = 1e-5;
        const wall = [...prism.faces.values()].find((f) => prism.getFaceVertices(f).length === 4)!;
        wall.surface = { kind: 'cylinder', axisOrigin: new Vector3(), axisDir: new Vector3(0, 0, 1), radius: 1 } as unknown as Face['surface'];
        carryHostTolerances(mesh, prism);
        expect(checkTolerances(prism)).toEqual([]);
        expect([...prism.halfEdges.values()].filter((h) => h.tol !== undefined)).toHaveLength(2 * (SIDES - 1));
        expect(prism.getFaceHalfEdges(wall).every((h) => h.tol === undefined)).toBe(true);
    });
});

describe('withoutTwins', () => {
    it('leaves out the pairs of the cap with the part and of the pushed face with the cutter', () => {
        const { mesh, top } = frustum(0), prism = flatFacePrism(mesh, top, -DEEP)!;
        const facesA = [...mesh.faces.values()], facesB = [...prism.faces.values()];
        const boxes = new Map([...facesA, ...facesB].map((f) => {
            const m = faceModel(f, {});
            if (typeof m === 'string') throw new Error(m);
            return [f, m.bounds] as const;
        }));
        const all = facesA.map(() => facesB.map((_, j) => j));
        const left = withoutTwins(all, facesA, facesB, boxes, 1e-6);
        const i = facesA.indexOf(top), cap = facesB.findIndex((f) => prism.getFaceVertices(f).every((v) => v.position.z > 0.99));
        expect(left[i]).toEqual([]);
        left.forEach((js, k) => { if (k !== i) expect(js).toEqual(all[k].filter((j) => j !== cap)); });
    });
});
