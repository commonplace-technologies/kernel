// The model handle (plan: the model behind a handle, slice M2): a host
// holds a `Model`, every function that took the mesh takes it, and the
// handle holds nothing a host can read.
import { describe, expect, it } from 'vitest';
import {
    Model,
    draw,
    isMeshClosed,
    loadKernel,
    subtract,
    validate,
    viewDrawing,
} from '../../kernel/index';
import { modelOf } from '../Model';
import { meshOf, meshOrNull } from './ModelTable';
import { computeMassProperties, kernelTessellation, meshVerbContext } from '../kernelApi';
import { kernelQuery } from './KernelQuery';
import { loadMesh, saveMesh } from './MeshDocument';
import { HalfEdgeMesh } from './HalfEdgeMesh';

const base = { shape: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] } as const;

describe('Model', () => {
    it('is edited, read, measured and saved as the mesh it hides is', async () => {
        await loadKernel();
        const model = new Model();
        const box = await draw.cuboid(meshVerbContext(model), { base, height: 2.5 });
        expect(box.ok).toBe(true);

        expect(kernelQuery(model).counts()).toMatchObject({ faceCount: 6, edgeCount: 12, vertexCount: 8 });
        expect(kernelTessellation(model).frame({ curvature: false, faceDebug: false }).faces).toHaveLength(6);
        expect(computeMassProperties(model).volume).toBeCloseTo(30, 9);
        expect(isMeshClosed(model)).toBe(true);
        expect(validate(model, { expectClosed: true }).ok).toBe(true);
        expect(viewDrawing(model, { direction: [0, 0, -1] }).faces.length).toBeGreaterThan(0);
        expect(saveMesh(model)).toEqual(saveMesh(meshOf(model)));

        const loaded = loadMesh(JSON.parse(JSON.stringify(saveMesh(model))));
        expect(loaded.ok && kernelQuery(loaded.mesh).faceIds().sort()).toEqual(kernelQuery(model).faceIds().sort());
    });

    it('is a Boolean verb\'s other operand', async () => {
        await loadKernel();
        const model = new Model();
        await draw.cuboid(meshVerbContext(model), { base, height: 2.5 });
        const cutter = new Model();
        await draw.cuboid(meshVerbContext(cutter), {
            base: { shape: 'rectangle', corners: [[1, 1, 1], [3, 1, 1], [3, 2, 1], [1, 2, 1]] },
            height: 5,
        });
        const cut = await subtract(meshVerbContext(model), { other: cutter });
        expect(cut.ok).toBe(true);
        expect(computeMassProperties(model).volume).toBeCloseTo(30 - 2 * 1.5, 6);
        expect(computeMassProperties(cutter).volume).toBeCloseTo(10, 9);
        const same = await subtract(meshVerbContext(model), { other: model });
        expect(same.ok).toBe(false);
    });

    it('holds nothing a host can read', () => {
        const model = new Model();
        expect(Object.keys(model)).toEqual([]);
        expect(Object.getOwnPropertyNames(model)).toEqual([]);
        expect(Object.getOwnPropertySymbols(model)).toEqual([]);
        expect(JSON.stringify(model)).toBe('{}');
        expect(Object.getOwnPropertyNames(Model.prototype).sort()).toEqual(['clone', 'constructor', 'id']);
        expect(typeof model.id).toBe('string');
        expect(model.id).not.toBe(new Model().id);
    });

    it('copies with clone, keeping ids and sharing nothing', async () => {
        await loadKernel();
        const model = new Model();
        await draw.cuboid(meshVerbContext(model), { base, height: 2.5 });
        const copy = model.clone();
        expect(copy).toBeInstanceOf(Model);
        expect(kernelQuery(copy).faceIds().sort()).toEqual(kernelQuery(model).faceIds().sort());
        await draw.cuboid(meshVerbContext(copy), {
            base: { shape: 'rectangle', corners: [[10, 0, 0], [11, 0, 0], [11, 1, 0], [10, 1, 0]] },
            height: 1,
        });
        expect(kernelQuery(copy).counts().faceCount).toBe(12);
        expect(kernelQuery(model).counts().faceCount).toBe(6);
    });

    it('is one handle per mesh, and nothing else reads as one', () => {
        const mesh = new HalfEdgeMesh();
        expect(modelOf(mesh)).toBe(modelOf(mesh));
        expect(meshOf(modelOf(mesh))).toBe(mesh);
        expect(meshOrNull({})).toBeNull();
        expect(meshOrNull(null)).toBeNull();
        expect(kernelQuery({})).toBeNull();
        expect(() => meshOf({} as Model)).toThrow(TypeError);
    });
});
