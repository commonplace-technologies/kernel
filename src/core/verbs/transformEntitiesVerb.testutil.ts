/**
 * The transforms `transformEntitiesVerb.test.ts` checks against their plans
 * and a host test checks against
 * the host's Move, Rotate and Scale verbs: one list, so the two cover the
 * same cases.
 */
import { Matrix4, Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { box, type Frame } from '../half-edge/PlaneResolve.testutil';
import { roofedBox, sheet, vertexAt } from '../half-edge/BendResolve.testutil';

/** @internal */
export const translation = (x: number, y: number, z: number) => new Matrix4().makeTranslation(x, y, z);
/**
 * `m` about `pivot`.
 * @internal
 */
export const about = (pivot: Vector3, m: Matrix4) => new Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
    .multiply(m).multiply(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));

/** @internal */
export interface TransformCase {
    name: string;
    build: () => HalfEdgeMesh;
    ids: (mesh: HalfEdgeMesh) => string[];
    matrix: (mesh: HalfEdgeMesh) => Matrix4;
    bend?: 'twist' | 'flat' | 'fold';
    /** The same operation as the host's Move, Rotate or Scale verb takes it, with `bend`. */
    modeler:
        | { verb: 'move'; vector: [number, number, number] }
        | { verb: 'rotate'; pivot: [number, number, number]; axis: [number, number, number]; angle: number }
        | { verb: 'scale'; origin: [number, number, number]; factor: number; axis?: [number, number, number] };
}

/**
 * The box's top face.
 * @internal
 */
export const topFace = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].find((f) => {
    const vs = mesh.getFaceVertices(f, 'outer');
    return vs.every((v) => Math.abs(v.position.z - vs[0].position.z) < 1e-9) && vs[0].position.z > 0.5;
})!.id;

/** @internal */
export function transformCases(F: Frame): TransformCase[] {
    return [
        {
            name: 'a box\'s top face moved up (nothing bends)',
            build: () => box(F),
            ids: (m) => [topFace(m)],
            matrix: () => translation(0, 0, 1),
            modeler: { verb: 'move', vector: [0, 0, 1] },
        },
        {
            name: 'a box\'s top corner moved out (twist)',
            build: () => box(F),
            ids: (m) => [vertexAt(m, F, 1, 1, 1).id],
            matrix: () => translation(0.3, 0.2, 0),
            bend: 'twist',
            modeler: { verb: 'move', vector: [0.3, 0.2, 0] },
        },
        {
            name: 'a box\'s top corner moved out (keep flat)',
            build: () => box(F),
            ids: (m) => [vertexAt(m, F, 1, 1, 1).id],
            matrix: () => translation(0.3, 0.2, 0),
            bend: 'flat',
            modeler: { verb: 'move', vector: [0.3, 0.2, 0] },
        },
        {
            name: 'a box\'s top corner moved out (fold)',
            build: () => box(F),
            ids: (m) => [vertexAt(m, F, 1, 1, 1).id],
            matrix: () => translation(0, 0, 0.4),
            bend: 'fold',
            modeler: { verb: 'move', vector: [0, 0, 0.4] },
        },
        {
            name: 'a box\'s top corner slid onto the next (weld)',
            build: () => box(F),
            ids: (m) => [vertexAt(m, F, 1, 1, 1).id],
            matrix: () => translation(-2, 0, 0),
            bend: 'twist',
            modeler: { verb: 'move', vector: [-2, 0, 0] },
        },
        {
            name: 'a box\'s top face rotated about its center (flat)',
            build: () => box(F),
            ids: (m) => [topFace(m)],
            matrix: () => about(new Vector3(0, 0, 1), new Matrix4().makeRotationZ(0.2)),
            bend: 'flat',
            modeler: { verb: 'rotate', pivot: [0, 0, 1], axis: [0, 0, 1], angle: 0.2 * 180 / Math.PI },
        },
        {
            name: 'a box\'s top face tilted about an edge (twist)',
            build: () => box(F),
            ids: (m) => [topFace(m)],
            matrix: () => about(new Vector3(0, -1, 1), new Matrix4().makeRotationX(0.15)),
            bend: 'twist',
            modeler: { verb: 'rotate', pivot: [0, -1, 1], axis: [1, 0, 0], angle: 0.15 * 180 / Math.PI },
        },
        {
            name: 'a box\'s top face scaled about its center',
            build: () => box(F),
            ids: (m) => [topFace(m)],
            matrix: () => about(new Vector3(0, 0, 1), new Matrix4().makeScale(1.5, 1.5, 1.5)),
            modeler: { verb: 'scale', origin: [0, 0, 1], factor: 1.5 },
        },
        {
            name: 'a sheet\'s edge scaled along x',
            build: () => sheet(F, [[0, 0], [2, 0], [2, 2], [0, 2]]).mesh,
            ids: (m) => {
                const a = vertexAt(m, F, 2, 0, 0);
                const b = vertexAt(m, F, 2, 2, 0);
                return [m.findHalfEdge(a, b)!.id];
            },
            matrix: () => new Matrix4().makeScale(1.25, 1, 1),
            modeler: { verb: 'scale', origin: [0, 0, 0], factor: 1.25, axis: [1, 0, 0] },
        },
        {
            name: 'the bottom edge of a side under a pyramid roof turned in plan (flat: two corners split)',
            build: () => roofedBox(F),
            ids: (m) => [vertexAt(m, F, 1, 1, 0).id, vertexAt(m, F, 1, -1, 0).id],
            matrix: () => about(new Vector3(1, 0, 0), new Matrix4().makeRotationZ(0.2)),
            bend: 'flat',
            modeler: { verb: 'rotate', pivot: [1, 0, 0], axis: [0, 0, 1], angle: 0.2 * 180 / Math.PI },
        },
    ];
}
