/**
 * `validateMesh` rule 20 — coplanar fold.
 *
 * Across a shared edge the two faces traverse it in opposite directions,
 * so in a flat sheet their loops wind the same way and their Newell
 * normals agree. Two planar faces that share an edge, lie in one plane
 * and face OPPOSITE ways form a zero-dihedral fold: one lies on top of
 * the other. The earlier wrong result was exactly that. The lens fused with
 * the open sheet's unbounded exterior, and the remainder with the
 * outside bulge. That gave two faces covering both sides of every edge,
 * χ = 0, and rules 1–17 all passed it.
 *
 * Pinned here, in the XY plane and a rotated off-origin frame:
 *  - a hand-built fold (the open sheet's exterior loop labeled as a
 *    face) is reported under `checkCoplanarFold`; by default only rule 36
 *    (coincident faces, `CoincidentFaces.ts`) reports it, which reads the
 *    two faces on one loop as lying on each other (rule 36 is left out of
 *    `validate` below, so the rule-20 assertions read rule 20 alone);
 *  - no false positives on a flat multi-face sheet, a sheet with curved
 *    edges, a wedge whose walls meet at a few degrees, a closed cuboid
 *    (real dihedral angles), or a sheet whose
 *    faces are coplanar but NOT adjacent across an edge.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { arcFromThreePoints } from '../math/ArcMath';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

type Frame = { name: string; m: Matrix4 };
const FRAMES: Frame[] = [
    { name: 'XY plane', m: new Matrix4() },
    {
        name: 'rotated, off-origin plane',
        m: new Matrix4().compose(
            new Vector3(7.5, 31.2, -9.8),
            new Quaternion().setFromAxisAngle(new Vector3(0.9, 0.1, -0.4).normalize(), 0.83),
            new Vector3(1, 1, 1),
        ),
    },
];
const P = (f: Frame, x: number, y: number): Vector3 => new Vector3(x, y, 0).applyMatrix4(f.m);

const validate = (mesh: HalfEdgeMesh): string[] =>
    validateMesh(mesh, undefined, { checkCoplanarFold: true, checkCoincidentFaces: false });
const foldErrors = (mesh: HalfEdgeMesh): string[] =>
    validate(mesh).filter((e) => e.includes('zero-dihedral fold'));

/** Closed polygon drawn with the Line tool's sketch op. */
function sheet(f: Frame, pts: [number, number][]): { mesh: HalfEdgeMesh; vs: ReturnType<HalfEdgeMesh['addVertex']>[] } {
    const mesh = new HalfEdgeMesh();
    const vs = pts.map(([x, y]) => mesh.addVertex(P(f, x, y)));
    for (let i = 0; i < vs.length; i++) sketchDrawSegment(mesh, vs[i], vs[(i + 1) % vs.length]);
    return { mesh, vs };
}

/** Label the open sheet's boundary (null-face) loop as a face — a fold. */
function labelExteriorAsFace(mesh: HalfEdgeMesh): Face {
    const inner = [...mesh.faces.values()][0];
    const start = inner.outerLoop!.twin!;
    expect(start.face).toBeNull();
    const exterior: Face = { id: 'exterior-fold', outerLoop: start, innerLoops: [], surface: { kind: 'planar' } };
    let h: HalfEdge = start;
    let n = 0;
    do {
        h.face = exterior;
        h = h.next!;
    } while (h !== start && ++n < 100);
    mesh.faces.set(exterior.id, exterior);
    return exterior;
}

describe('validateMesh rule 20 — coplanar fold', () => {
    for (const frame of FRAMES) {
        describe(frame.name, () => {
            it('reports a face covering the unbounded exterior of an open sheet', () => {
                const { mesh } = sheet(frame, [[0, 0], [3, 0], [3, 2], [0, 2]]);
                expect(validate(mesh)).toEqual([]);
                labelExteriorAsFace(mesh);
                // Every other rule is satisfied: twins, closure, continuity,
                // labels. Rule 36 reads the two faces on one loop, and rule 20
                // (on by default since 2026-11-26) the fold.
                const byDefault = validateMesh(mesh);
                expect(byDefault).toHaveLength(2);
                expect(byDefault.filter((e) => /\[rule36\] coincident in one shell/.test(e))).toHaveLength(1);
                expect(byDefault.filter((e) => e.includes('zero-dihedral fold'))).toHaveLength(1);
                expect(validate(mesh)).toEqual(foldErrors(mesh));
                expect(foldErrors(mesh)).toHaveLength(1);
            });

            it('reports the fold when the exterior is bounded by an arc too', () => {
                // A "D": three straight sides and an arc bulging past x = 3.
                const mesh = new HalfEdgeMesh();
                const vs = [[3, 0], [3, 2], [0, 2], [0, 0]].map(([x, y]) => mesh.addVertex(P(frame, x, y)));
                sketchDrawSegment(mesh, vs[1], vs[2]);
                sketchDrawSegment(mesh, vs[2], vs[3]);
                sketchDrawSegment(mesh, vs[3], vs[0]);
                mesh.makeArcEdge(vs[0], vs[1], arcFromThreePoints(P(frame, 3, 0), P(frame, 4, 1), P(frame, 3, 2))!);
                expect(mesh.faces.size).toBe(1);
                expect(validate(mesh)).toEqual([]);
                labelExteriorAsFace(mesh);
                expect(validate(mesh)).toEqual(foldErrors(mesh));
                expect(foldErrors(mesh)).toHaveLength(1);
            });

            it('is silent on a flat sheet split into several faces', () => {
                const { mesh, vs } = sheet(frame, [[0, 0], [2, 0], [4, 0], [4, 2], [2, 2], [0, 2]]);
                sketchDrawSegment(mesh, vs[1], vs[4]);
                expect(mesh.faces.size).toBe(2);
                expect(validate(mesh)).toEqual([]);
            });

            it('is silent on a concave (L-shaped) sheet with a chord from a reflex corner', () => {
                const { mesh, vs } = sheet(frame, [[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]]);
                sketchDrawSegment(mesh, vs[3], vs[0]);
                expect(mesh.faces.size).toBe(2);
                expect(validate(mesh)).toEqual([]);
            });
        });
    }

    // The antiparallel bound was `-1 + rel`, a
    // cosine gap of 0.01, so any two faces meeting at a dihedral under
    // ~8.1° were reported as folded onto each other.
    for (const deg of [4, 1]) {
        it(`is silent on a wedge whose walls meet at ${deg}°`, () => {
            const { mesh } = sheet(FRAMES[0], [[0, 0], [3.5, 0], [0, 3.5 * Math.tan((deg * Math.PI) / 180)]]);
            mesh.extrudeFace([...mesh.faces.values()][0], 0.25);
            expect(validate(mesh)).toEqual([]);
        });
    }

    it('is silent on a closed cuboid (real dihedral angles)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 2, 3) });
        expect(validate(mesh)).toEqual([]);
    });
});

describe('validateMesh rule 20 — a face with no area', () => {
    it('reads no side off a sliver with no area, which rule 34 reports instead', () => {
        // Its Newell normal is rounding noise, antiparallel to its
        // neighbor as often as not (Thingi 100732: collinear slivers of
        // the BSP Boolean's reference assembly, which allows them).
        const { mesh, vs } = sheet(FRAMES[0], [[0, 0], [2, 0], [1, 1]]);
        expect(mesh.faces.size).toBe(1);
        labelExteriorAsFace(mesh);
        expect(foldErrors(mesh)).toHaveLength(1);
        vs[2].position.y = 1e-15;
        const errors = validateMesh(mesh);
        expect(errors.filter((e) => e.includes('zero-dihedral fold'))).toEqual([]);
        expect(errors.some((e) => e.includes('zero-area face'))).toBe(true);
    });
});
