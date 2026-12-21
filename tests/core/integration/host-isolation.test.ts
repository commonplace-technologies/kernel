/**
 * A host cannot change the model through what the kernel hands back
 * (kernel issue https://github.com/commonplace-technologies/kernel/issues/654).
 *
 * `readonly` in the declarations is a promise to the type checker only. A
 * query that returned a live reference to the kernel's storage (a vertex's
 * position, an edge's curve record, a face's control net) would let a host
 * change the model without a verb, outside history and validation. So every
 * public read is called on a model with flat, curved, developable and free
 * curve entities, and everything it returns (arrays, points, records, typed
 * arrays) is written over: pushed to, spliced, assigned. After each, the
 * model's saved document is the same, the same read gives the same answer,
 * and the model still validates.
 *
 * A write that throws counts as a failure too: the kernel freezes its own
 * curve records under test (`KernelJournal`, `KERNEL_SELF_CHECKS`), so a
 * result that throws on a write is one that shares the model's storage, and
 * outside tests that write would land in the model.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
    checkFlatFold,
    erase,
    fillet,
    subtract,
    unite,
    computeEulerPoincareCounts,
    computeSignedVolume,
    develop,
    draw,
    isMeshClosed,
    loadKernel,
    offset,
    paperModel,
    unfold,
    validate,
    viewDrawing,
    type KernelQuery,
} from '../../../packages/kernel/src/kernel/index';
import { computeMassProperties, kernelTessellation, meshVerbContext } from '../../../packages/kernel/src/core/kernelApi';
import { kernelQuery } from '../../../packages/kernel/src/core/half-edge/KernelQuery';
import { loadMesh, saveMesh } from '../../../packages/kernel/src/core/half-edge/MeshDocument';
import { HalfEdgeMesh } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';


/** What a write to one place in a result did. */
interface WriteMark { path: string; threw: string }

/**
 * Write over everything reachable from `value`: each array grows, loses
 * its first member and has its members replaced; each object's own data
 * properties are set to garbage; each typed array is filled with NaN.
 * Returns the writes that threw.
 */
function writeOver(value: unknown, path = '$', seen = new WeakSet<object>(), skipTyped = false): WriteMark[] {
    if (value === null || typeof value !== 'object') return [];
    if (skipTyped && ArrayBuffer.isView(value)) return [];
    if (seen.has(value)) return [];
    seen.add(value);
    const marks: WriteMark[] = [];
    const attempt = (where: string, write: () => void) => {
        try { write(); } catch (error) { marks.push({ path: where, threw: error instanceof Error ? error.message : String(error) }); }
    };
    if (ArrayBuffer.isView(value)) {
        attempt(path, () => { (value as unknown as Float64Array).fill(Number.NaN); });
        return marks;
    }
    if (Array.isArray(value)) {
        // Reach the members first, then wreck the array itself.
        value.forEach((member, i) => marks.push(...writeOver(member, `${path}[${i}]`, seen, skipTyped)));
        attempt(`${path}.push`, () => { value.push('host-garbage'); });
        attempt(`${path}[0]`, () => { value[0] = 'host-garbage'; });
        attempt(`${path}.splice`, () => { value.splice(0, 1); });
        return marks;
    }
    if (value instanceof Map || value instanceof Set) {
        for (const member of value.values()) marks.push(...writeOver(member, `${path}{}`, seen, skipTyped));
        attempt(`${path}.clear`, () => { value.clear(); });
        return marks;
    }
    for (const key of Object.keys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !('value' in descriptor)) continue; // an accessor: an earlier name, read-only by design
        marks.push(...writeOver(descriptor.value, `${path}.${key}`, seen, skipTyped));
        attempt(`${path}.${key}`, () => { (value as Record<string, unknown>)[key] = 'host-garbage'; });
    }
    // Points and vectors with methods (a `Vector3` a read might hand out).
    for (const key of ['x', 'y', 'z'] as const) {
        if (key in value && !Object.prototype.hasOwnProperty.call(value, key)) {
            attempt(`${path}.${key}`, () => { (value as Record<string, unknown>)[key] = Number.NaN; });
        }
    }
    return marks;
}

/** The places reachable from `value` (typed arrays aside) that are not frozen. */
function unfrozen(value: unknown, path = '$', seen = new WeakSet<object>()): string[] {
    if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value) || seen.has(value)) return [];
    seen.add(value);
    const here = Object.isFrozen(value) ? [] : [path];
    const members = Array.isArray(value) ? value.map((m, i) => [`${path}[${i}]`, m] as const)
        : Object.keys(value).map((k) => [`${path}.${k}`, (value as Record<string, unknown>)[k]] as const);
    return [...here, ...members.flatMap(([p, m]) => unfrozen(m, p, seen))];
}

/** A value as plain data, so two answers compare as values. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_k, v: unknown) => (
    ArrayBuffer.isView(v) ? Array.from(v as unknown as ArrayLike<number>) : v instanceof Map ? [...v.entries()] : v
)));

let mesh: HalfEdgeMesh;
let q: KernelQuery;
let saved: string;

beforeAll(async () => {
    await loadKernel();
    mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    // A box with a round boss pushed up from its top: flat faces, a
    // cylinder wall, arcs and a closed solid.
    expect((await draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] }, height: 2 })).ok).toBe(true);
    const disc = await draw.circle(ctx, { center: [2, 1.5, 2], radius: 0.75, normal: [0, 0, 1] });
    expect(disc.ok).toBe(true);
    const discFace = disc.created.faces.find((id) => kernelQuery(mesh).face(id)?.area !== null && (kernelQuery(mesh).face(id)?.area ?? 0) < 2)!;
    expect((await offset(ctx, { mode: 'push', faceIds: [discFace], distance: 1 })).ok).toBe(true);
    // A developable sheet off to one side, and a free Bézier curve.
    expect((await develop(ctx, { kind: 'rail', rail: [[10, 0, 0], [11, 1, 0], [12, 1, 0], [13, 0, 0]], family: { kind: 'cylindrical', offset: [0, 0, 2] } })).ok).toBe(true);
    expect((await draw.curve(ctx, { controls: [[0, 6, 0], [1, 7, 0], [2, 5, 0], [3, 6, 0]] })).ok).toBe(true);
    q = kernelQuery(mesh);
    saved = JSON.stringify(saveMesh(mesh));
    expect(validate(mesh).ok).toBe(true);
}, 120_000);

/**
 * Run `read`, keep its answer as data, write over the answer, and check
 * that the model and a second answer are as they were.
 */
function expectIsolated(name: string, read: () => unknown): void {
    const first = read();
    const before = plain(first);
    const threw = writeOver(first);
    expect(threw, `${name}: a write into the result threw, so the result shares the model's storage`).toEqual([]);
    expect(JSON.stringify(saveMesh(mesh)), `${name}: writing into the result changed the model`).toBe(saved);
    expect(plain(read()), `${name}: writing into the result changed the next answer`).toEqual(before);
}

/**
 * A result the kernel keeps and hands out again (a tessellation frame's
 * records, which the next frame reuses for every face that did not
 * change): every record and list in it is frozen, so a write throws, and
 * its typed arrays are the kernel's, documented as read-only (a renderer
 * uploads them as they are). Writing over the rest changes neither the
 * model nor what is handed out next.
 */
function expectKernelOwned(name: string, read: () => unknown): void {
    const first = read();
    const { faces, edges } = first as { faces: unknown[]; edges: unknown[] };
    expect(faces.flatMap((f, i) => unfrozen(f, `faces[${i}]`)), `${name}: face records not frozen`).toEqual([]);
    expect(edges.flatMap((e, i) => unfrozen(e, `edges[${i}]`)), `${name}: edge records not frozen`).toEqual([]);
    const before = plain(first);
    writeOver(first, '$', new WeakSet(), true);
    expect(JSON.stringify(saveMesh(mesh)), `${name}: writing into the result changed the model`).toBe(saved);
    const next = read() as { faces: unknown; edges: unknown };
    expect(plain(next.faces)).toEqual((before as { faces: unknown }).faces);
    expect(plain(next.edges)).toEqual((before as { edges: unknown }).edges);
}

describe('a host cannot change the model through a query result', () => {
    it('kernelQuery: every read, on every face, edge and vertex', () => {
        const faces = q.faceIds(), edges = q.edgeIds(), vertices = q.vertexIds();
        expect(faces.length).toBeGreaterThan(8);
        expectIsolated('counts', () => q.counts());
        expectIsolated('bounds', () => q.bounds());
        expectIsolated('faceIds', () => q.faceIds());
        expectIsolated('edgeIds', () => q.edgeIds());
        expectIsolated('vertexIds', () => q.vertexIds());
        expectIsolated('bodies', () => q.bodies());
        expectIsolated('massProperties', () => q.massProperties());
        for (const id of faces) {
            expectIsolated(`face ${id}`, () => q.face(id));
            expectIsolated(`faceSurface ${id}`, () => q.faceSurface(id));
            expectIsolated(`faceDomain ${id}`, () => q.faceDomain(id));
            expectIsolated(`faceTriangles ${id}`, () => q.faceTriangles(id));
            expectIsolated(`facePointAt ${id}`, () => q.facePointAt(id, 0.5, 0.5));
            expectIsolated(`faceNormalAt ${id}`, () => q.faceNormalAt(id, 0.5, 0.5));
            expectIsolated(`neighborsOfFace ${id}`, () => q.neighborsOfFace(id));
            expectIsolated(`bodyOf ${id}`, () => q.bodyOf(id));
            expectIsolated(`develop ${id}`, () => q.develop(id));
            const p = q.facePointAt(id, 0.5, 0.5);
            if (p) {
                expectIsolated(`projectToFace ${id}`, () => q.projectToFace(id, p));
                expectIsolated(`tangentPlane ${id}`, () => q.tangentPlane(id, p));
                expectIsolated(`classifyPointOnFace ${id}`, () => q.classifyPointOnFace(id, p));
            }
        }
        for (const id of edges) {
            expectIsolated(`edge ${id}`, () => q.edge(id));
            expectIsolated(`edgeCurve ${id}`, () => q.edgeCurve(id));
            expectIsolated(`edgePolyline ${id}`, () => q.edgePolyline(id));
            expectIsolated(`edgePointAt ${id}`, () => q.edgePointAt(id, 0.25));
        }
        for (const id of vertices) {
            expectIsolated(`vertex ${id}`, () => q.vertex(id));
            expectIsolated(`position ${id}`, () => q.position(id));
            expectIsolated(`vertexRing ${id}`, () => q.vertexRing(id));
        }
        expectIsolated('intersectEdges', () => q.intersectEdges(edges[0], edges[1]));
        expectIsolated('intersectEdgeFace', () => q.intersectEdgeFace(edges[0], faces[0]));
        expectIsolated('pickFace', () => q.pickFace([2, 1.5, 10], [0, 0, -1]));
        expectIsolated('pickEdge', () => q.pickEdge([0, 0, 10], [0, 0, -1], 0.1));
        expectIsolated('classifyPointInBody', () => q.classifyPointInBody([1, 1, 1]));
        expectIsolated('unfold', () => q.unfold());
    });

    it('the free reads: tessellation, measures, checks, patterns and drawings', () => {
        expectKernelOwned('kernelTessellation.frame', () => kernelTessellation(mesh).frame({ curvature: false, faceDebug: false }));
        const tess = kernelTessellation(mesh);
        expectIsolated('kernelTessellation.vertices', () => tess.vertices());
        expectIsolated('kernelTessellation.faceCentroids', () => tess.faceCentroids());
        expectIsolated('kernelTessellation.pointMarks', () => tess.pointMarks());
        for (const id of q.vertexIds()) expectIsolated(`kernelTessellation.position ${id}`, () => tess.position(id));
        expectIsolated('kernelTessellation.selectedEdgeSegments', () => tess.selectedEdgeSegments(new Set(q.edgeIds())));
        expectIsolated('kernelTessellation.selectedVertexPositions', () => tess.selectedVertexPositions(new Set(q.vertexIds())));
        expectIsolated('kernelTessellation.selectedFaceTriangles', () => tess.selectedFaceTriangles(new Set(q.faceIds())));
        expectIsolated('validate', () => validate(mesh));
        expectIsolated('isMeshClosed', () => isMeshClosed(mesh));
        expectIsolated('computeEulerPoincareCounts', () => computeEulerPoincareCounts(mesh));
        expectIsolated('computeSignedVolume', () => computeSignedVolume(mesh));
        expectIsolated('computeMassProperties', () => computeMassProperties(mesh));
        expectIsolated('unfold', () => unfold(mesh));
        expectIsolated('paperModel', () => paperModel(mesh));
        expectIsolated('checkFlatFold', () => checkFlatFold(mesh, q.faceIds()));
        expectIsolated('viewDrawing', () => viewDrawing(mesh, { direction: [-1, 1, -0.8], hidden: 'dashed' }));
    });

    it('a saved document is a copy: writing over it changes neither the model nor what it loads as', () => {
        expectIsolated('saveMesh', () => saveMesh(mesh));
        const doc = saveMesh(mesh);
        const loaded = loadMesh(doc);
        expect(loaded.ok).toBe(true);
        writeOver(doc);
        expect(JSON.stringify(saveMesh(mesh))).toBe(saved);
        if (loaded.ok) expect(JSON.stringify(saveMesh(loaded.mesh))).toBe(saved);
    });
});

describe('a host cannot change the model through a verb result', () => {
    /** A box 4 × 3 × 2 with a line across its top, and a second box crossing it. */
    async function scene() {
        const m = new HalfEdgeMesh();
        const ctx = meshVerbContext(m);
        expect((await draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] }, height: 2 })).ok).toBe(true);
        const other = new HalfEdgeMesh();
        expect((await draw.cuboid(meshVerbContext(other), { base: { kind: 'rectangle', corners: [[1, 1, 1], [3, 1, 1], [3, 2, 1], [1, 2, 1]] }, height: 3 })).ok).toBe(true);
        return { m, ctx, other };
    }
    const topOf = (m: HalfEdgeMesh) => kernelQuery(m).faceIds().find((id) => kernelQuery(m).face(id)!.outline.every((v) => kernelQuery(m).position(v)![2] === 2))!;

    const RUNS: { name: string; run: (s: Awaited<ReturnType<typeof scene>>) => Promise<unknown> }[] = [
        { name: 'draw.circle', run: ({ ctx }) => draw.circle(ctx, { center: [2, 1.5, 2], radius: 0.5, normal: [0, 0, 1] }) },
        { name: 'draw.curve', run: ({ ctx }) => draw.curve(ctx, { controls: [[0, 6, 0], [1, 7, 0], [2, 5, 0], [3, 6, 0]] }) },
        { name: 'draw.line', run: ({ ctx }) => draw.line(ctx, { points: [[2, 0, 2], [2, 3, 2]] }) },
        { name: 'offset', run: ({ m, ctx }) => offset(ctx, { mode: 'push', faceIds: [topOf(m)], distance: 1 }) },
        { name: 'unite', run: ({ ctx, other }) => unite(ctx, { other }) },
        { name: 'subtract', run: ({ ctx, other }) => subtract(ctx, { other }) },
        { name: 'fillet', run: ({ m, ctx }) => fillet(ctx, { kind: 'edge', edgeId: kernelQuery(m).face(topOf(m))!.edgeIds[0], radius: 0.25 }) },
        { name: 'develop', run: ({ ctx }) => develop(ctx, { kind: 'rail', rail: [[10, 0, 0], [11, 1, 0], [12, 1, 0], [13, 0, 0]], family: { kind: 'cylindrical', offset: [0, 0, 2] } }) },
        { name: 'erase', run: async ({ m, ctx }) => {
            const line = await draw.line(ctx, { points: [[2, 0, 2], [2, 3, 2]] });
            expect(line.ok).toBe(true);
            const edge = line.created.halfEdges.map((id) => kernelQuery(m).edgeIdOf(id)).find((id) => id !== null)!;
            return erase(ctx, { entityIds: [edge] });
        } },
    ];

    for (const r of RUNS) {
        it(`${r.name}: writing over its result (value, created, removed, became, notices)`, async () => {
            const s = await scene();
            const result = await r.run(s) as { ok: boolean };
            expect(result.ok).toBe(true);
            const after = JSON.stringify(saveMesh(s.m));
            const kept = plain(result);
            expect(writeOver(result), `${r.name}: a write into its result threw, so the result shares the model's storage`).toEqual([]);
            expect(JSON.stringify(saveMesh(s.m)), `${r.name}: writing into its result changed the model`).toBe(after);
            // Undo and redo still restore what the verb found and made.
            s.ctx.commandManager.undo();
            s.ctx.commandManager.redo();
            expect(JSON.stringify(saveMesh(s.m))).toBe(after);
            expect(kept).toBeTruthy();
        });
    }
});
