/**
 * One face no longer sends the shell it is in to facets (ABC STEP parts that
 * read exactly but built as facets):
 * - a curved face's facets that bend off their own plane are split into
 *   triangles before the oracle, not counted bent flat faces that refuse the
 *   whole model (ABC 0007 72680);
 * - a trim control a rounding outside a thin surface's domain is pulled onto
 *   its edge (ABC 0007 72779);
 * - an assembled loop that does not close is caught where the face is read,
 *   so the reader leaves that face out (ABC 0007 76043).
 */
import { describe, expect, it } from 'vitest';
import { checkThreeDm } from './checkedImport';
import { kernelTrim } from './kernelTrim';
import { loopCloses } from './readers/shellSeams';
import type { ImportIR, ImportShell, ImportSurfaceFace, Vec3 } from './ImportIR';

describe('a curved face\'s bent facets', () => {
    // A band round a cylinder of radius 10, laid as one polygon of 12 points along it: far from flat.
    const band: Vec3[] = [];
    for (let i = 0; i <= 5; i++) { const t = (i / 5) * 0.5; band.push([10 * Math.cos(t), 10 * Math.sin(t), 0]); }
    for (let i = 5; i >= 0; i--) { const t = (i / 5) * 0.5; band.push([10 * Math.cos(t), 10 * Math.sin(t), 4]); }
    const ir = (sampled: boolean): ImportIR => ({
        irVersion: 1, units: { unit: 'mm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
        definitions: [{ id: 'part', faces: [{ outer: band, shellFace: 3, ...(sampled ? { sampled: true as const } : {}) }] }],
    });

    it('come in as triangles, each still a facet of that face', () => {
        const checked = checkThreeDm(ir(true), 0);
        expect(checked.oracle.checks.filter((c) => c.status === 'fail')).toEqual([]);
        const faces = checked.kept!.definitions[0].faces;
        expect(faces.length).toBe(10);
        expect(faces.every((f) => f.outer.length === 3 && f.sampled === true && f.shellFace === 3)).toBe(true);
    });

    it('but a bent face the file says is flat still fails the check', () => {
        expect(checkThreeDm(ir(false), 0).oracle.checks.find((c) => c.id === 'planar')!.status).toBe('fail');
    });
});

describe('a trim along the edge of a thin domain', () => {
    // A bilinear surface whose v runs over a domain 1e-4 wide.
    const nurbs: ImportSurfaceFace['nurbs'] = {
        degreeU: 1, degreeV: 1, countU: 2, countV: 2,
        controls: [[0, 0, 0], [0, 1, 0], [1, 0, 0], [1, 1, 0]], weights: [1, 1, 1, 1],
        knotsU: [0, 0, 1, 1], knotsV: [0.0514, 0.0514, 0.0515, 0.0515],
    };
    const along = (off: number) => ({
        tolerance: 1e-7,
        pieces: [{ controls: [[0.9, 0.0515], [0.8, 0.0515 + off], [0.7, 0.0515 + off], [0.6, 0.0515]] as [Vec3, Vec3, Vec3, Vec3], weights: [1, 1, 1, 1] as [number, number, number, number] }],
    });

    it('has a control a rounding outside pulled onto the edge', () => {
        const t = kernelTrim(along(4e-10) as never, 1, nurbs);
        expect(t.pieces[0].controls.map((q) => q[1])).toEqual([0.0515, 0.0515, 0.0515, 0.0515]);
    });

    it('leaves a control well outside where it is, for the validator to judge', () => {
        const t = kernelTrim(along(1e-3) as never, 1, nurbs);
        expect(t.pieces[0].controls[1][1]).toBeCloseTo(0.0525, 12);
    });
});

describe('an assembled loop', () => {
    const shell: Pick<ImportShell, 'edges'> = { edges: [{ from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 0 }, { from: 3, to: 0 }] };

    it('closes when each use ends where the next starts, either way round', () => {
        expect(loopCloses(shell, [0, 1, 2])).toBe(true);
        expect(loopCloses(shell, [-3, -2, -1])).toBe(true);
    });

    it('does not when one use starts elsewhere', () => {
        expect(loopCloses(shell, [0, 1, -4])).toBe(false);
    });
});
