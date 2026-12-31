import { describe, expect, it } from 'vitest';
import { Model } from '../Model';
import { meshOf } from '../half-edge/ModelTable';
import { MeshHistory } from '../commands/MeshHistory';
import { draw, fold, markCrease, meshVerbContext, revolve, validate } from '../kernelApi';
import { foldCurvedCrease } from '../kernelCurvedFold';
import { kernelQuery as query } from '../half-edge/KernelQuery';
import { loadKernel } from '../kernelLoad';
import { computeMassProperties } from '../half-edge/MassProperties';
import { mirror } from './mirrorVerb';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { arcFromThreePoints } from '../math/ArcMath';

type P = [number, number, number];

/** A wedge of a cylinder, a sheet folded on two straight creases, and one folded on a curved crease. */
async function part(): Promise<{ model: Model; valley: string; mountain: string; curved: string }> {
    await loadKernel();
    const model = new Model();
    const wedge = await draw.cuboid(model, {
        base: { kind: 'sector', center: [1, 0, 0], rim: [3, 0, 0], normal: [0, 0, 1], sweepDegrees: 120 },
        height: 1,
    });
    expect(wedge.ok).toBe(true);

    await draw.rectangle(model, { corners: [[1, 3, 0], [4, 3, 0], [4, 5, 0], [1, 5, 0]] });
    const left = await draw.line(model, { points: [[2, 3, 0], [2, 5, 0]] });
    const right = await draw.line(model, { points: [[3, 3, 0], [3, 5, 0]] });
    const valley = left.value!.halfEdgeIds[0];
    const mountain = right.value!.halfEdgeIds[0];
    await markCrease(model, { edgeIds: [valley], kind: 'valley', degrees: 90 });
    await markCrease(model, { edgeIds: [mountain], kind: 'mountain', degrees: 60 });
    const q = query(model);
    const sheetFaces = q.bodyOf(valley)!.faceIds;
    const folded = await fold(model, { faceIds: [...sheetFaces], progress: 1 });
    expect(folded.ok).toBe(true);

    await draw.rectangle(model, { corners: [[1, -4, 0], [3, -4, 0], [3, -2, 0], [1, -2, 0]] });
    const crease = await draw.curve(model, { controls: [[1, -3.2, 0], [1.5, -2.5, 0], [2.4, -3.3, 0], [3, -2.9, 0]] });
    const curved = await foldCurvedCrease(model, { creaseEdgeId: crease.value!.edgeIds[0], degrees: 60 });
    expect(curved.ok, curved.error?.message).toBe(true);
    return { model, valley, mountain, curved: crease.value!.edgeIds[0] };
}

const reflectX = (p: readonly number[]): P => [-p[0], p[1], p[2]];

describe('mirror (prototype)', () => {
    it('mirrors a curved, folded part in place: valid, same volume, fronts mirrored, ids kept', async () => {
        const { model, valley, mountain } = await part();
        const mesh = meshOf(model);
        const q = query(model);
        const volume = computeMassProperties(mesh).volume;
        const faces = [...mesh.faces.keys()];
        const normalsBefore = new Map(faces.map((f) => {
            const d = q.faceDomain(f)!;
            const u = (d.u[0] + d.u[1]) / 2, v = (d.v[0] + d.v[1]) / 2;
            return [f, { at: q.facePointAt(f, u, v)!, n: q.faceNormalAt(f, u, v)! }];
        }));
        const marks = [mesh.halfEdges.get(valley)!.crease, mesh.halfEdges.get(mountain)!.crease];
        const steps = [mesh.halfEdges.get(valley)!.foldSteps, mesh.halfEdges.get(mountain)!.foldSteps];

        const history = new MeshHistory();
        const done = await mirror(meshVerbContext(mesh, history), { plane: { origin: [0, 0, 0], normal: [1, 0, 0] } });
        expect(done.ok, done.error?.message).toBe(true);
        expect(validate(model).ok).toBe(true);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(volume, 9);
        expect([...mesh.faces.keys()].sort()).toEqual([...faces].sort());

        for (const f of faces) {
            const was = normalsBefore.get(f)!;
            const mirroredPoint = reflectX(was.at);
            const hit = q.projectToFace(f, mirroredPoint)!;
            expect(Math.hypot(...hit.point.map((c, i) => c - mirroredPoint[i]) as P)).toBeLessThan(1e-7);
            const n = q.faceNormalAt(f, hit.u, hit.v)!;
            const want = reflectX(was.n);
            expect(n[0] * want[0] + n[1] * want[1] + n[2] * want[2], `face ${f}`).toBeGreaterThan(1 - 1e-6);
        }
        expect([mesh.halfEdges.get(valley)!.crease, mesh.halfEdges.get(mountain)!.crease]).toEqual(marks);
        expect([mesh.halfEdges.get(valley)!.foldSteps, mesh.halfEdges.get(mountain)!.foldSteps]).toEqual(steps);
        expect(done.became!.faces.every((l) => l.kind === 'kept')).toBe(true);
    });

    it('mirrors a copy: the original stays, the copy is the image', async () => {
        const { model } = await part();
        const mesh = meshOf(model);
        const volume = computeMassProperties(mesh).volume;
        const faces = mesh.faces.size;
        const done = await mirror(meshVerbContext(mesh, new MeshHistory()), { plane: { origin: [0, 0, 0], normal: [1, 0, 0] }, copy: true });
        expect(done.ok, done.error?.message).toBe(true);
        expect(validate(model).ok).toBe(true);
        expect(mesh.faces.size).toBe(2 * faces);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(2 * volume, 9);
        expect(done.became!.faces.every((l) => l.kind === 'made' && l.from.length === 1 && l.fromOther === undefined)).toBe(true);
    });

    it.each(['cubic', 'arc'] as const)('a mirrored %s curved fold lays flat again, as the mirror image of the flat sheet', async (kind) => {
        const flatOf = async (mirrored: boolean): Promise<string[]> => {
            const model = kind === 'cubic' ? (await part()).model : await arcSheet();
            const mesh = meshOf(model);
            if (mirrored) expect((await mirror(meshVerbContext(mesh, new MeshHistory()), { plane: { origin: [0, 0, 0], normal: [1, 0, 0] } })).ok).toBe(true);
            const crease = [...mesh.halfEdges.values()].find((h) => h.curvedFold)!;
            const back = await foldCurvedCrease(model, { creaseEdgeId: crease.id, degrees: 0 });
            expect(back.ok, back.error?.message).toBe(true);
            expect(validate(model).ok).toBe(true);
            const sheet = query(model).bodyOf(back.value!.faceIds[0])!;
            return sheet.vertexIds.map((id) => mesh.vertices.get(id)!.position.toArray())
                .map((p) => (mirrored ? reflectX(p) : p).map((c) => (Math.abs(c) < 5e-7 ? 0 : c).toFixed(6)).join(',')).sort();
        };
        expect(await flatOf(true)).toEqual(await flatOf(false));
    });

    it('undo puts the mirrored part back exactly', async () => {
        const { model } = await part();
        const mesh = meshOf(model);
        const before = JSON.stringify(mesh.toJSON());
        const history = new MeshHistory();
        expect((await mirror(meshVerbContext(mesh, history), { plane: { origin: [0.5, 0, 0], normal: [1, 1, 0] } })).ok).toBe(true);
        expect(validate(model).ok).toBe(true);
        history.undo();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('refuses a plane with no normal, and an unknown body', async () => {
        const { model } = await part();
        const mesh = meshOf(model);
        expect((await mirror(meshVerbContext(mesh, new MeshHistory()), { plane: { origin: [0, 0, 0], normal: [0, 0, 0] } })).error?.code).toBe('zero-normal');
        expect((await mirror(meshVerbContext(mesh, new MeshHistory()), { plane: { origin: [0, 0, 0], normal: [1, 0, 0] }, bodyIds: ['nope'] })).error?.code).toBe('unknown-body');
    });

    it('mirrors one body and leaves the rest', async () => {
        const { model, valley } = await part();
        const mesh = meshOf(model);
        const q = query(model);
        const sheet = q.bodyOf(valley)!;
        const others = [...mesh.vertices.values()].filter((v) => !sheet.vertexIds.includes(v.id)).map((v) => v.position.toArray().join(','));
        const done = await mirror(meshVerbContext(mesh, new MeshHistory()), { plane: { origin: [0, 0, 0], normal: [1, 0, 0] }, bodyIds: [sheet.id] });
        expect(done.ok, done.error?.message).toBe(true);
        expect(validate(model).ok).toBe(true);
        expect(done.value!.bodyIds).toEqual([sheet.id]);
        expect([...mesh.vertices.values()].filter((v) => !sheet.vertexIds.includes(v.id)).map((v) => v.position.toArray().join(','))).toEqual(others);
    });
});

/** A ring sector about (1, 1), radii 0.5 / 1 / 1.6, from 20° to 125°, creased along radius 1 and folded 70°. */
async function arcSheet(): Promise<Model> {
    await loadKernel();
    const mesh = new HalfEdgeMesh();
    const p = (r: number, deg: number) => new Vector3(1 + r * Math.cos((deg * Math.PI) / 180), 1 + r * Math.sin((deg * Math.PI) / 180), 0);
    const vs = [0.5, 1, 1.6].map((r) => [mesh.addVertex(p(r, 20)), mesh.addVertex(p(r, 125))]);
    const arc = (r: number) => arcFromThreePoints(p(r, 20), p(r, 70), p(r, 125));
    mesh.makeFaceEdge(vs[0][0], vs[1][0]);
    mesh.makeFaceEdge(vs[1][0], vs[2][0]);
    mesh.makeArcEdge(vs[2][0], vs[2][1], arc(1.6));
    mesh.makeFaceEdge(vs[2][1], vs[1][1]);
    mesh.makeFaceEdge(vs[1][1], vs[0][1]);
    mesh.makeArcEdge(vs[0][1], vs[0][0], arcFromThreePoints(p(0.5, 125), p(0.5, 70), p(0.5, 20)));
    const crease = mesh.makeArcEdge(vs[1][0], vs[1][1], arc(1));
    const model = new Model();
    meshOf(model).fromJSON(mesh.toJSON());
    const folded = await foldCurvedCrease(model, { creaseEdgeId: crease.id, degrees: 70 });
    expect(folded.ok, folded.error?.message).toBe(true);
    return model;
}

describe('feature records', () => {
    // Known gap: the Revolve record is dropped by the mirror (its reconcile fits
    // a similarity), so the solid stays exact but stops re-deriving from its profile.
    it('a revolved solid mirrors validly', async () => {
        await loadKernel();
        const model = new Model();
        const profile = await draw.line(model, { points: [[2, 0, 0], [3, 0, 0], [3, 0, 2], [2, 0, 1]], closed: true });
        const r = await revolve(model, { profile: { kind: 'face', faceId: profile.created.faces[0] }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 250 });
        expect(r.ok, r.error?.message).toBe(true);
        const mesh = meshOf(model);
        const volume = computeMassProperties(mesh).volume;
        const done = await mirror(meshVerbContext(mesh, new MeshHistory()), { plane: { origin: [0, 0, 0], normal: [1, 0.3, 0] } });
        expect(done.ok, done.error?.message).toBe(true);
        expect(validate(model).ok).toBe(true);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(volume, 9);
    });
});

describe('control', () => {
    it('an unmirrored curved fold lays flat again', async () => {
        const { model } = await part();
        const mesh = meshOf(model);
        const crease = [...mesh.halfEdges.values()].find((h) => h.curvedFold)!;
        const back = await foldCurvedCrease(model, { creaseEdgeId: crease.id, degrees: 0 });
        expect(back.ok).toBe(true);
        const zs = [...mesh.vertices.values()].filter((v) => v.position.y < -1).map((v) => v.position.z);
        expect(Math.max(...zs.map(Math.abs))).toBeLessThan(1e-7);
    });
});
