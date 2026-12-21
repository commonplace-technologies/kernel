/**
 * A shell face left `planar` off flat is refused by the shell trial, and
 * the shell is built from its facets instead (NIST STC 07 e3: nine
 * half-cone drill points built "exact" as flat three-sided faces, each
 * apex 1.9 mm off its rim's plane, because the trial's validation did not
 * run rule 24).
 *
 * One such point, as the file has it (meters): a half-circle rim of
 * radius 3.175 mm in the plane y = −0.11176 and two straight edges to the
 * apex, the face given no surface (so `planar`) and no `tip`. With the
 * apex off the rim's plane the shell is faceted; with it in the plane the
 * shell is built exactly.
 */
import { describe, expect, it } from 'vitest';
import { buildDefinitions } from './buildFromImportIR';
import type { ImportIR, Vec3 } from './ImportIR';
import { validateMesh } from '../../half-edge/MeshValidator';

const R = 0.003175;
const A: Vec3 = [-0.111125, -0.11176, 0.08255];
const B: Vec3 = [-0.104775, -0.11176, 0.08255];

function ir(apex: Vec3): ImportIR {
    return {
        irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
        definitions: [{
            id: 'd', name: 'Drill point', faces: [],
            shells: [{
                vertices: [A, B, apex],
                edges: [
                    { from: 0, to: 1, arc: { center: [-0.10795, -0.11176, 0.08255], normal: [0, 1, 0], refAxis: [-1, 0, 0], radius: R, startAngle: 0, sweepAngle: Math.PI } },
                    { from: 1, to: 2 },
                    { from: 2, to: 0 },
                ],
                faces: [{ loops: [[0, 1, 2]] }],
                fallback: [{ outer: [A, [-0.10795, -0.11176, 0.08255 + R], B, apex], shellFace: 0 }],
            }],
        }],
    };
}

describe('buildDefinitions — a shell face left planar off flat', () => {
    it('is refused by the shell trial: the shell is built from its facets', () => {
        const [b] = buildDefinitions(ir([-0.10795, -0.113668, 0.08255]), { allowOpen: true });
        expect(b.facetedShells).toBe(1);
        expect(b.shells).toBeUndefined();
    });

    it('a flat one is built exactly', () => {
        const [b] = buildDefinitions(ir([-0.10795, -0.11176, 0.08255 + 0.5 * R]), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', shells: 1 });
        expect(b.facetedShells).toBeUndefined();
        expect(validateMesh(b.mesh!, '+1', { checkPlanarFlatness: true })).toEqual([]);
    });
});
