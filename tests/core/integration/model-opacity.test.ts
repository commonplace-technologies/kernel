// The model is opaque at run time, not only in the types (plan: the model
// behind a handle, D6). A host makes a model and runs verbs on it through the
// package entry; nothing it can reach from the handle, the handle's
// prototype, a copy, a verb's result, the query, the tessellation and its
// frame, or a reloaded model is one
// of the kernel's own objects (the mesh, or a face, half-edge or vertex in
// it). A breadth-first walk over every property, getter, and Map or Set
// entry, from each of those roots, fails on the first one it meets.
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, loadModel, query, saveModel, subtract, tessellate, undo } from '../../../packages/kernel/src/kernel/index';
import { meshOf } from '../../../packages/kernel/src/core/half-edge/ModelTable';

const base = { shape: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] } as const;

/** Every kernel object of `models`: each mesh, and every face, half-edge and vertex in it. */
function kernelObjects(models: readonly Model[]): Set<object> {
    const found = new Set<object>();
    for (const model of models) {
        const mesh = meshOf(model);
        found.add(mesh);
        for (const f of mesh.faces.values()) found.add(f);
        for (const h of mesh.halfEdges.values()) found.add(h);
        for (const v of mesh.vertices.values()) found.add(v);
    }
    return found;
}

/** The path to the first kernel object reachable from `roots`, or null. */
function firstReachable(roots: Readonly<Record<string, unknown>>, kernel: ReadonlySet<object>): string | null {
    const seen = new Set<object>();
    const queue: [unknown, string][] = Object.entries(roots).map(([name, value]) => [value, name]);
    while (queue.length > 0) {
        const [value, path] = queue.shift()!;
        if (value === null || (typeof value !== 'object' && typeof value !== 'function')) continue;
        const object = value as object;
        if (kernel.has(object)) return path;
        if (seen.has(object)) continue;
        seen.add(object);
        if (object instanceof Map) {
            for (const [k, v] of object) queue.push([k, `${path}.key`], [v, `${path}.get(${String(k)})`]);
        } else if (object instanceof Set) {
            for (const v of object) queue.push([v, `${path}.entry`]);
        }
        // Own properties, then the getters along the prototype chain read on
        // the object itself (so `model.id` is read, not `Model.prototype.id`).
        for (let proto: object | null = object; proto && proto !== Object.prototype && proto !== Function.prototype; proto = Object.getPrototypeOf(proto)) {
            for (const key of Reflect.ownKeys(proto)) {
                const d = Object.getOwnPropertyDescriptor(proto, key)!;
                const name = `${path}.${String(key)}`;
                if (d.get) {
                    let read: unknown;
                    try { read = d.get.call(object); } catch { continue; }
                    queue.push([read, name]);
                } else if (proto === object || typeof d.value !== 'function') {
                    queue.push([d.value, name]);
                }
            }
        }
    }
    return null;
}

describe('the model is opaque at run time (plan 122, D6)', () => {
    it('reaches no kernel object from the handle, a verb result, the query or a reload', async () => {
        await loadKernel();
        const model = new Model();
        const drawn = await draw.cuboid(model, { base, height: 2.5 });
        expect(drawn.ok).toBe(true);
        const cutter = new Model();
        await draw.cuboid(cutter, {
            base: { shape: 'rectangle', corners: [[1, 1, 1], [3, 1, 1], [3, 2, 1], [1, 2, 1]] },
            height: 5,
        });
        const cut = await subtract(model, { other: cutter });
        expect(cut.ok).toBe(true);

        const copy = model.clone();
        const q = query(model);
        const t = tessellate(model);
        const frame = t.frame({ curvature: false, faceDebug: false });
        const saved = saveModel(model);
        const loaded = loadModel(JSON.parse(JSON.stringify(saved)));
        expect(loaded.ok).toBe(true);
        const reloaded = loaded.ok ? loaded.model : null;

        const kernel = kernelObjects([model, cutter, copy, ...(reloaded ? [reloaded] : [])]);
        expect(kernel.size).toBeGreaterThan(40);
        expect(firstReachable({
            model,
            prototype: Object.getPrototypeOf(model),
            copy,
            cutter,
            drawn,
            cut,
            query: q,
            tessellation: t,
            frame,
            reads: {
                faces: q.faceIds().map((id) => [q.face(id), q.faceSurface(id), q.faceDomain(id), q.neighborsOfFace(id)]),
                edges: q.edgeIds().map((id) => [q.edge(id), q.edgeCurve(id)]),
                vertices: q.vertexIds().map((id) => [q.vertex(id), q.vertexRing(id)]),
                bodies: q.bodies(),
                pick: q.pickFace([2, 0.5, 10], [0, 0, -1]),
                mass: q.massProperties(),
            },
            saved,
            loaded,
        }, kernel)).toBeNull();

        expect(undo(model)).toBe(true);
        expect(firstReachable({ model, query: query(model) }, kernelObjects([model]))).toBeNull();
    });

    it('finds a kernel object when one is reachable, so the walk is not empty', () => {
        const model = new Model();
        const mesh = meshOf(model);
        expect(firstReachable({ leak: { deep: new Map([['m', mesh]]) } }, kernelObjects([model]))).toBe('leak.deep.get(m)');
    });
});
