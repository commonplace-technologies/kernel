// Two checks no other test reached, found by planting faults in
// MeshValidator.ts (scripts/mutation/run.mjs):
//
//   - rule 8c on a SMALL round hole. A curved hole is read through its
//     dense boundary, whose Newell normal has length twice the hole's
//     area, and the rule compares a cosine: without the normalize, a
//     hole of area under 0.25 wound the wrong way passes.
//   - rule 15's offset: only a developed arc or a geodesic circle may be
//     lifted off its host.
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { SurfaceTrim } from './EdgeCurve';
import { tessellateSurfaceTrim } from './EdgeTessellation';
import { hasRails, isRuledSurface } from './FaceSurface';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

function plateWithRoundHole(radius: number): { mesh: HalfEdgeMesh; plate: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
    mesh.makeFaceEdge(v4, v1);
    const plate = [...mesh.faces.values()][0];
    const { edge } = mesh.makeCircleEdge(new Vector3(5, 5, 0), radius, new Vector3(0, 0, 1));
    if (plate.innerLoops.length === 0) mesh.punchHole(plate, edge.face === plate ? edge : edge.twin!);
    if (plate.innerLoops.length !== 1) throw new Error('the circle did not become a hole of the plate');
    return { mesh, plate };
}

/** Hand the plate the hole's other side, so the hole runs the way the outline does. */
function windHoleTheWrongWay(mesh: HalfEdgeMesh, plate: Face): void {
    const wrong = plate.innerLoops[0].twin!;
    mesh.fillHole(plate, 0);
    let h = wrong;
    do {
        h.face = plate;
        h = h.next!;
    } while (h !== wrong);
    plate.innerLoops.push(wrong);
}

describe('MeshValidator rule 8c: a round hole wound the way its outline is', () => {
    for (const radius of [2, 0.2, 0.02]) {
        it(`passes a hole of radius ${radius} as drawn`, () => {
            const { mesh } = plateWithRoundHole(radius);
            expect(validateMesh(mesh).filter((e) => e.includes('winding'))).toEqual([]);
        });

        it(`objects to a hole of radius ${radius} wound the wrong way`, () => {
            const { mesh, plate } = plateWithRoundHole(radius);
            windHoleTheWrongWay(mesh, plate);
            expect(validateMesh(mesh).join('\n')).toMatch(/innerLoops\[0\] winding is same-direction as outer \(dot=1\.000/);
        });
    }
});

describe('MeshValidator rule 15: the offset of a trim', () => {
    function trimProblems(offset: number | undefined): string[] {
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 3, new Vector3(0, 0, 1));
        mesh.extrudeFace(face, 4);
        const wall = [...mesh.faces.values()].find((f) => isRuledSurface(f.surface) && hasRails(f.surface) && f.surface.railA.curve.type === 'arc');
        if (!wall) throw new Error('the cylinder wall was not formed');
        const onWall: SurfaceTrim = { type: 'surface-trim', hostFaceId: wall.id, uvCurve: { type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5] } };
        const ref = tessellateSurfaceTrim(onWall, wall, mesh)!;
        const a = mesh.addVertex(ref[0].clone());
        const b = mesh.addVertex(ref[ref.length - 1].clone());
        const trim: SurfaceTrim = offset === undefined ? onWall : { ...onWall, offset };
        const he = mesh.makeBezierEdge(a, b, { type: 'bezier-cubic', controls: [a.position.clone(), a.position.clone(), b.position.clone(), b.position.clone()] });
        he.curve = trim;
        if (he.twin) he.twin.curve = trim;
        return validateMesh(mesh).filter((e) => e.includes('surface-trim'));
    }

    it('passes a line on the wall with no offset, and with an offset of zero', () => {
        expect(trimProblems(undefined)).toEqual([]);
        expect(trimProblems(0)).toEqual([]);
    });

    it('objects to a line on the wall lifted off it', () => {
        expect(trimProblems(1).join('\n')).toMatch(/offset is admitted on developed-arc and geodesic-circle trims only/);
        expect(trimProblems(-0.25).join('\n')).toMatch(/offset is admitted on developed-arc and geodesic-circle trims only/);
    });

    it('objects to an offset that is not finite', () => {
        expect(trimProblems(NaN).join('\n')).toMatch(/offset NaN is not finite/);
        expect(trimProblems(Infinity).join('\n')).toMatch(/offset Infinity is not finite/);
    });
});
