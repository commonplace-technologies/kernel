import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal } from './BrepShellBuilder';
import { seamedFace, seamedSweep } from './SeamedSweep';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { FRAMES, P, X, Z, round, type Frame } from './PlaneResolve.testutil';

/** A cone of radius 1 and height 1 on the local z axis: its tip a seamed face, its base a disc. */
function cone(f: Frame): HalfEdgeMesh {
    const dir = (v: Vector3) => v.clone().transformDirection(f.m);
    const circle = { type: 'arc' as const, center: P(f, 0, 0, 0), normal: dir(Z), radius: f.s, startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: dir(X) };
    for (const flip of [false, true]) {
        const m = new HalfEdgeMesh();
        const r = buildBrepShell(m, {
            vertices: [P(f, 1, 0, 0), P(f, 0, 0, 1)],
            edges: [{ from: 0, to: 0, curve: circle }, { from: 0, to: 1 }],
            faces: [
                { surface: { kind: 'planar' }, tip: true, loops: [[{ edge: 0, reversed: flip }, { edge: 1, reversed: false }, { edge: 1, reversed: true }]] },
                { surface: { kind: 'planar' }, loops: [[{ edge: 0, reversed: !flip }]] },
            ],
        });
        if (!isBrepShellRefusal(r) && computeSignedVolume(m) > 0) return m;
    }
    throw new Error('no cone');
}

const curved = (m: HalfEdgeMesh): Face => [...m.faces.values()].find((x) => x.surface.kind !== 'planar')!;

describe.each(FRAMES)('seamedSweep — $name', (f) => {
    const axis = Z.clone().transformDirection(f.m);
    const s3 = f.s ** 3;

    it("sweeps a cone's tip along its axis as a closed solid: the disc it covers times the shift", () => {
        const m = cone(f);
        const tip = curved(m);
        expect(seamedFace(m, tip)?.rims).toHaveLength(1);
        for (const t of [0.3, -0.3]) {
            const s = seamedSweep(m, tip, axis.clone().multiplyScalar(t * f.s));
            expect(s).not.toBeNull();
            expect(validateMesh(s!, undefined, { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(s!)).toBeCloseTo(Math.PI * 0.3 * s3, 6);
            expect(s!.faces.size).toBe(3);
        }
    });

    it('sweeps a whole-turn frustum wall: the annulus it covers times the shift', () => {
        const m = round(f, true, 0.5);
        const wall = curved(m);
        expect(seamedFace(m, wall)?.rims).toHaveLength(2);
        const s = seamedSweep(m, wall, axis.clone().multiplyScalar(0.3 * f.s));
        expect(s).not.toBeNull();
        expect(validateMesh(s!, undefined, { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(s!)).toBeCloseTo(Math.PI * 0.75 * 0.3 * s3, 6);
        expect(s!.faces.size).toBe(4);
    });

    it('declines a face with no seam', () => {
        const m = round(f, true, 0.5);
        const disc = [...m.faces.values()].find((x) => x.surface.kind === 'planar')!;
        expect(seamedFace(m, disc)).toBeNull();
        expect(seamedSweep(m, disc, axis)).toBeNull();
    });
});
