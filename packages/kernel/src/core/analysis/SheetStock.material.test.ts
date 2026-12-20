/**
 * The sheet checks against a material described by its properties
 * (`checkMaterialBuild`, `checkMaterialBend`, `checkMaterialTwist`): the
 * same checks as a `SheetStock`, read from a `MaterialSpec`.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { checkMaterialBend, checkMaterialBuild, checkMaterialTwist, checkSheetBuild } from './SheetStock';
import { presetStock } from './Material.presets.testutil';
import { materialFromSheetStock, type MaterialSpec } from './Material';

beforeAll(async () => { await loadDevelopedArcEvaluator(); await loadHostPatchImpl(); });

/** A hypar: the bilinear quad over an `L` square with one corner raised `h`. */
function hypar(L: number, h: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const c = [new Vector3(0, 0, 0), new Vector3(L, 0, 0), new Vector3(L, L, h), new Vector3(0, L, 0)];
    const v1 = mesh.addVertex(c[0]);
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, c[1]);
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, c[2]);
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, c[3]);
    mesh.makeFaceEdge(v4, v1);
    const face = [...mesh.faces.values()][0];
    face.surface = makeQuadRuledSurface(mesh.getFaceHalfEdges(face));
    return { mesh, face };
}

/** A vertical cylinder wall of `radius`, its rulings along z. */
function cylinderWall(radius: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(), radius, new Vector3(0, 0, 1));
    const rim = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 2 * radius);
    closeBottomFromNullFaceLoop(mesh, rim);
    return { mesh, face: [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled')! };
}

const ply6 = presetStock('ply-birch-6');
const ply18 = presetStock('ply-birch-18');

const cloth: MaterialSpec = {
    id: 'cloth', name: 'Cloth', direction: 'warp',
    stretch: { along: { tension: 0.002, compression: 0 }, across: { tension: 0.004, compression: 0 } },
    bias: { maxShear: Math.PI / 6 }, fiberStrain: 0,
    seams: [{ type: 'sewn', allowance: 0.015 }], stock: { form: 'roll', width: 1.5 }, thickness: 0.0005, kerf: 0,
};

describe('checkMaterialBuild', () => {
    it('reads a stock as a material exactly as checkSheetBuild reads the stock', () => {
        for (const stock of [ply6, ply18]) {
            const { mesh, face } = hypar(1, 0.5);
            expect(checkMaterialBuild(mesh, face, materialFromSheetStock(stock))).toEqual(checkSheetBuild(mesh, face, stock));
        }
    });

    it('a limp material passes any bend; its twist is read at the strain floor where it takes no compression', () => {
        const { mesh, face } = hypar(1, 0.5);
        const r = checkMaterialBuild(mesh, face, cloth)!;
        expect(r.buildClass).toBe('twisted-ruled');
        expect(r.bend).toMatchObject({ ok: true, required: 0 });
        expect(r.twist!.allowed).toBe(0);
    });
});

describe('checkMaterialBend', () => {
    it('reads the radius for the bend axis against the main direction', () => {
        // A 1 m radius wall: its bend axis is its ruling (z). Grain along z
        // asks for axisAlong; grain round the wall asks for axisAcross.
        const sheet: MaterialSpec = { ...materialFromSheetStock(ply6), bend: { axisAlong: 0.9, axisAcross: 1.1 } };
        const { mesh, face } = cylinderWall(1);
        const along = checkMaterialBend(mesh, face, sheet, { grain: { x: 0, y: 0, z: 1 } })!;
        expect(along.required).toBeCloseTo(0.9, 6);
        expect(along.ok).toBe(true);
        const noGrain = checkMaterialBend(mesh, face, sheet)!;
        expect(noGrain.required).toBeCloseTo(1.1, 6);
        expect(noGrain.ok).toBe(false);
    });
});

describe('checkMaterialTwist', () => {
    it('cuts strips to the stricter of tension and compression', () => {
        const base = materialFromSheetStock(ply6);
        const loose: MaterialSpec = { ...base, stretch: { along: { tension: 0.01, compression: 0.001 }, across: { tension: 0.01, compression: 0.001 } } };
        const { face } = hypar(1, 0.5);
        const a = checkMaterialTwist(face, loose)!;
        const b = checkMaterialTwist(face, base)!;
        expect(a.allowed).toBe(0.001);
        expect(a.pieces).toBe(b.pieces);
    });
});
