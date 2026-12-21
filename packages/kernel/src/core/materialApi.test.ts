/**
 * The materials and sheet-stock names on the package's entry
 * (https://github.com/commonplace-technologies/kernel/issues/357): the
 * starter libraries read as data, a sheet stock round-tripped through
 * JSON, a bent face checked against a material, and `thickenPattern`
 * agreeing with `unfold(…, { material })`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
    Vector3,
    loadUnfolding,
    unfold,
} from '../kernel/core';
import { validateMaterialLibrary } from '../kernel/fabrication';
import { closeBottomFromNullFaceLoop, addPolygonPrismShell } from './half-edge/CuboidBuilder';
import { loadDevelopedArcEvaluator } from './half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from './half-edge/HostPatchCore';
import { bendMargin, bendRadiusAt, checkFaceBend, checkFaceTwist, checkMaterialBend, checkMaterialBuild, checkMaterialTwist, checkSheetBuild, materialFromSheetStock, requiredBendRadius, sheetStockFromMaterial, thickenPattern, validateMaterial, validateSheetStock, type MaterialSpec, type SheetBuildCheck } from '../kernel/fabrication';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';

beforeAll(async () => {
    await loadUnfolding();
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

const LIBRARIES = ['plywood', 'sheet-metal', 'fabric', 'membrane'];
const library = (name: string): unknown => JSON.parse(readFileSync(resolve(__dirname, `../../../../materials/${name}.json`), 'utf8'));

function ply6(): MaterialSpec {
    const m = validateMaterialLibrary(library('plywood')).materials.find((x) => x.id === 'ply-birch-6');
    if (!m) throw new Error('plywood.json has no ply-birch-6');
    return m;
}

/** A vertical cylinder wall of `radius`, its rulings along z. */
function cylinderWall(radius: number) {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(), radius, new Vector3(0, 0, 1));
    const rim = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 2 * radius);
    closeBottomFromNullFaceLoop(mesh, rim);
    return { mesh, face: [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled')! };
}

describe('starter material libraries, read as data', () => {
    it('every library the package ships reads with no errors, each entry citing its source', () => {
        const ids = new Set<string>();
        for (const name of LIBRARIES) {
            const { materials, errors } = validateMaterialLibrary(library(name));
            expect(errors, name).toEqual([]);
            expect(materials.length, name).toBeGreaterThan(0);
            for (const m of materials) {
                expect(typeof m.source, m.id).toBe('string');
                expect(ids.has(m.id), `${m.id} is in two libraries`).toBe(false);
                ids.add(m.id);
                expect(validateMaterial(JSON.parse(JSON.stringify(m)))).toEqual({ ok: true, material: m });
            }
        }
    });

    it('a sheet material reads as a sheet stock and back, through JSON', () => {
        const m = ply6();
        const made = sheetStockFromMaterial(m);
        if (!made.ok) throw new Error(made.error.message);
        const stock = made.stock;
        expect(validateSheetStock(JSON.parse(JSON.stringify(stock)))).toEqual({ ok: true, stock });
        expect(materialFromSheetStock(stock).bend).toEqual(m.bend);
        expect(validateSheetStock({ id: 'x' })).toMatchObject({ ok: false, error: { code: 'missing-field' } });
    });
});

describe('bend checks against a material', () => {
    it('reads the grain: a wall bent about an axis along the grain takes the smaller radius', () => {
        const m = ply6();
        const made = sheetStockFromMaterial(m);
        if (!made.ok) throw new Error(made.error.message);
        const stock = made.stock;
        const along = m.bend!.axisAlong;
        const across = m.bend!.axisAcross;
        expect(bendRadiusAt(m, 0)).toBeCloseTo(along, 12);
        expect(bendRadiusAt(m, Math.PI / 2)).toBeCloseTo(across, 12);
        expect(requiredBendRadius(stock, null)).toBe(Math.max(along, across));

        // Radius between the two: fits with the grain up the rulings, not across them.
        const r = (along + across) / 2;
        const { mesh, face } = cylinderWall(r);
        const withGrain = checkMaterialBend(mesh, face, m, { grain: { x: 0, y: 0, z: 1 } })!;
        expect(withGrain.radius).toBeCloseTo(r, 6);
        expect(withGrain.ok).toBe(true);
        const noGrain = checkMaterialBend(mesh, face, m)!;
        expect(noGrain.ok).toBe(false);
        expect(noGrain.margin).toBeCloseTo(bendMargin(stock, r, null).margin, 6);
        expect(checkFaceBend(mesh, face, stock, { grain: { x: 0, y: 0, z: 1 } })).toEqual(withGrain);

        const build: SheetBuildCheck | null = checkMaterialBuild(mesh, face, m, { grain: { x: 0, y: 0, z: 1 } });
        expect(build?.buildClass).toBe('developable');
        expect(build?.bend?.ok).toBe(true);
        expect(build?.twist).toBeNull();

        // The id forms read the same face; points come back as [x, y, z].
        const byId = checkMaterialBend(mesh, { faceId: face.id, material: m }, { grain: { x: 0, y: 0, z: 1 } });
        expect(byId).toEqual(withGrain);
        expect(checkFaceBend(mesh, { faceId: face.id, stock }, { grain: { x: 0, y: 0, z: 1 } })).toEqual(withGrain);
        expect(checkMaterialBuild(mesh, { faceId: face.id, material: m }, { grain: { x: 0, y: 0, z: 1 } })).toEqual(build);
        expect(checkSheetBuild(mesh, { faceId: face.id, stock }, { grain: { x: 0, y: 0, z: 1 } })).toEqual(checkSheetBuild(mesh, face, stock, { grain: { x: 0, y: 0, z: 1 } }));
        expect(checkFaceTwist(mesh, { faceId: face.id, stock })).toEqual(checkFaceTwist(face, stock));
        expect(checkMaterialTwist(mesh, { faceId: face.id, material: m })).toEqual(checkMaterialTwist(face, m));
        expect(Array.isArray(withGrain.at) && withGrain.at.length).toBe(3);
        expect(Math.abs(withGrain.bendAxis![2])).toBeCloseTo(1, 6);
        expect(checkMaterialBend(mesh, { faceId: 'no-such-face', material: m })).toBeNull();
        expect(checkFaceTwist(mesh, { faceId: 'no-such-face', stock })).toBeNull();
    });
});

describe('thickenPattern', () => {
    it('takes the same deductions off a pattern as unfold with a material', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, [new Vector3(0, 0, 0), new Vector3(10, 0, 0), new Vector3(10, 10, 0), new Vector3(0, 10, 0)], 10);
        const material = { thickness: 1, side: 'front' as const, radius: 0 };
        const thick = thickenPattern(unfold(mesh), material);
        const direct = unfold(mesh, undefined, { material });
        expect(thick.ok).toBe(true);
        if (!thick.ok || !direct.thickness || !direct.thickness.ok) throw new Error('no deductions');
        expect(thick.folds).toEqual(direct.thickness.deductions);
        expect(thick.pattern.islands).toEqual(direct.islands);
    });
});
