/**
 * A developable strip that folds over itself (a cone whose rail turns back
 * past a ray from its apex, or whose apex lies between the rails) is not
 * made a face: no operation on it could tell which of its two sheets a
 * point is on (fuzz hunt bucket 0cd1dc38f7). A strip that only bends
 * round is.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { BezierCurve } from './EdgeCurve';
import { developableStripFolds } from './DevelopableStripFold';
import { validateMesh } from './MeshValidator';

type Controls = [Vector3, Vector3, Vector3, Vector3];
const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);
const cubic = (controls: Controls): BezierCurve => ({ type: 'bezier-cubic', controls });

/** An arch in the plane z = 0, from (0, 0) up to y = 1.5 and back to (3, 0). */
const ARCH: Controls = [v(0, 0, 0), v(1, 2, 0), v(2, 2, 0), v(3, 0, 0)];

/** The arch scaled about `apex`: the partner rail of a cone. */
const conic = (a: Controls, apex: Vector3, s: number): Controls =>
    a.map((p) => apex.clone().add(p.clone().sub(apex).multiplyScalar(s))) as Controls;

/** Two wire rails, rail B walked P3 → P0 as the developable-bezier loop wants. */
function railMesh(a: Controls, b: Controls) {
    const mesh = new HalfEdgeMesh();
    const railA = mesh.makeBezierEdge(mesh.addVertex(a[0].clone()), mesh.addVertex(a[3].clone()), cubic(a));
    const railB = mesh.makeBezierEdge(mesh.addVertex(b[3].clone()), mesh.addVertex(b[0].clone()), cubic(b));
    return { mesh, railA, railB };
}

describe('a developable strip that folds over itself is not a face', () => {
    const cases: Array<[string, Controls, boolean]> = [
        // In the arch's plane, seen from (5, 0) the arch turns back: a
        // ruling is tangent to it, and the strip folds there.
        ['flat cone whose rail turns back past a ray from its apex', conic(ARCH, v(5, 0, 0), 0.5), true],
        // A millionth off that plane, as the fuzz hunt found it: it turns
        // back in a sliver of its length, its two sheets a hair apart.
        ['the same cone, a millionth off flat', conic(ARCH, v(5, 0, 1e-6), 0.5), true],
        // Well off it, the strip sweeps back over itself in plan but its
        // sheets are apart: a surface.
        ['the same cone, its apex well off the plane', conic(ARCH, v(5, 0, 1), 0.5), false],
        // Every ruling passes through the apex, halfway along it.
        ['cone with its apex between the rails', conic(ARCH, v(-1, 0, 1), -1), true],
        // Seen from below the arch, it sweeps one way.
        ['cone whose rail sweeps one way round its apex', conic(ARCH, v(1.5, -5, 1), 0.5), false],
        // Half a cylinder: its two ends face apart, and it is no fold.
        ['half a cylinder', [v(1, 0, 0), v(1, 4 / 3, 0), v(-1, 4 / 3, 0), v(-1, 0, 0)].map((p) => p.clone().add(v(0, 0, 2))) as Controls, false],
    ];
    for (const [name, b, folds] of cases) {
        it(`${name}: ${folds ? 'refused' : 'made'}`, () => {
            const a = name === 'half a cylinder' ? [v(1, 0, 0), v(1, 4 / 3, 0), v(-1, 4 / 3, 0), v(-1, 0, 0)] as Controls : ARCH;
            const { mesh, railA, railB } = railMesh(a, b);
            expect(developableStripFolds(railA, railB)).toBe(folds);
            const before = mesh.toJSON();
            const face = mesh.makeDevelopableBezierFace(railA, railB);
            if (folds) {
                expect(face).toBeNull();
                expect(mesh.toJSON()).toEqual(before);
            } else {
                expect(face?.surface.kind).toBe('developable-bezier');
                expect(validateMesh(mesh)).toEqual([]);
            }
        });
    }
});
