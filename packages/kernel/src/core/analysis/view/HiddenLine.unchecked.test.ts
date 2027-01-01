/**
 * What the hidden-line tester cannot check exactly, it reports: an item it
 * cannot triangulate (it hides nothing) and a curved face whose true
 * surface it cannot evaluate (its triangles decide instead).
 */
import { describe, expect, it, vi } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';

import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../../half-edge/CuboidBuilder';
import { projectionPlaneFrame } from './ProjectionPlaneFrame';
import { projectMeshesToPlane, type ProjectableMeshItem } from './ProjectedEntities';
import type { CutConvention } from './CutConventions';
import { buildVisibilityTester } from './HiddenLine';

const broken = vi.hoisted(() => ({ meshes: new Set<unknown>(), rails: false, answers: false }));

vi.mock('../../half-edge/MeshGLConverter', async (original) => {
    const m = await original<typeof import('../../half-edge/MeshGLConverter')>();
    return {
        ...m,
        halfEdgeToMeshGL: (mesh: unknown, ...rest: unknown[]) => {
            if (broken.meshes.has(mesh)) throw new Error('unreadable mesh');
            return (m.halfEdgeToMeshGL as (...a: unknown[]) => unknown)(mesh, ...rest);
        },
    };
});

vi.mock('./HiddenLineRailFace', async (original) => {
    const m = await original<typeof import('./HiddenLineRailFace')>();
    class RailPairFace extends m.RailPairFace {
        constructor(...args: ConstructorParameters<typeof m.RailPairFace>) {
            if (broken.rails) throw new Error('not evaluable');
            super(...args);
        }

        override covers(...args: Parameters<InstanceType<typeof m.RailPairFace>['covers']>): boolean {
            if (broken.answers) throw new Error('refused the point');
            return super.covers(...args);
        }

        override silhouettes(...args: Parameters<InstanceType<typeof m.RailPairFace>['silhouettes']>) {
            if (broken.answers) throw new Error('refused the view');
            return super.silhouettes(...args);
        }
    }
    return { ...m, RailPairFace };
});

const SOUTH = projectionPlaneFrame({ position: [0, -20, 0], lookAt: [0, -10, 0], up: [0, 0, 1] });
const HALFSPACE: CutConvention = { kind: 'halfspace' };

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

function cylinder(r: number, h: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), r, new Vector3(0, 0, 1));
    const bottom = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, h);
    closeBottomFromNullFaceLoop(mesh, bottom);
    return mesh;
}

const item = (mesh: HalfEdgeMesh): ProjectableMeshItem => ({ mesh, worldMatrix: new Matrix4() });

describe('hidden-line removal — what it could not check', () => {
    it('nothing, when every occluder is answered exactly', () => {
        const items = [item(box([0, 0, 0], [1, 1, 1])), item(cylinder(1, 2))];
        expect(buildVisibilityTester(items, SOUTH, HALFSPACE, [], []).unchecked).toEqual({ items: [], faces: [] });
    });

    it('an item it cannot triangulate', () => {
        const front = box([0, -3, 0], [2, -2, 2]);
        broken.meshes.add(front);
        try {
            const items = [item(box([0, 0, 0], [1, 1, 1])), item(front)];
            expect(buildVisibilityTester(items, SOUTH, HALFSPACE, [], []).unchecked).toEqual({ items: [1], faces: [] });
        } finally {
            broken.meshes.delete(front);
        }
    });

    it('a curved face whose true surface it cannot evaluate', () => {
        const mesh = cylinder(1, 2);
        const wall = [...mesh.faces.values()].find((f) => f.surface.kind !== 'planar')!;
        broken.rails = true;
        try {
            const tester = buildVisibilityTester([item(mesh)], SOUTH, HALFSPACE, [], []);
            expect(tester.unchecked).toEqual({ items: [], faces: [{ item: 0, faceId: wall.id }] });
        } finally {
            broken.rails = false;
        }
    });

    it('a curved face whose evaluator fails while answering, listed once', () => {
        const mesh = cylinder(1, 2);
        const wall = [...mesh.faces.values()].find((f) => f.surface.kind !== 'planar')!;
        // A box behind the cylinder: its front edges ask the wall.
        const items = [item(mesh), item(box([-3, 3, 0.5], [3, 4, 1.5]))];
        broken.answers = true;
        try {
            const tester = buildVisibilityTester(items, SOUTH, HALFSPACE, [], []);
            expect(tester.unchecked.faces).toEqual([]);
            projectMeshesToPlane(items, SOUTH, HALFSPACE, tester);
            expect(tester.unchecked).toEqual({ items: [], faces: [{ item: 0, faceId: wall.id }] });
        } finally {
            broken.answers = false;
        }
    });
});
