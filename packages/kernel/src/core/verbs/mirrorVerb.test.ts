import { describe, expect, it } from 'vitest';
import { Model } from '../Model';
import { meshOf } from '../half-edge/ModelTable';
import { MeshHistory } from '../commands/MeshHistory';
import { draw, fold, loft, markCrease, meshVerbContext, revolve, skin, sweep, validate } from '../kernelApi';
import { sweepProfileAlongPath } from '../half-edge/Sweep';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { setEdgeCurve } from '../half-edge/RadialRingCore';
import { fillFrameWithPatch } from '../half-edge/PatchFill';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { SnapshotCommand } from '../commands/MeshCommands';
import { validateMesh } from '../half-edge/MeshValidator';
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
        const sources = new Set(query(model).bodies().map((b) => b.id).filter((id) => !done.value!.bodyIds.includes(id)));
        expect(done.became!.bodies.map((l) => [l.kind, l.from.length, sources.has(l.from[0])])).toEqual(done.value!.bodyIds.map(() => ['made', 1, true]));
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
    it('a revolved solid mirrors validly and keeps its Revolve record', async () => {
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
        expect(mesh.records.revolutions.size).toBe(1);
    });
});

describe('feature records follow an edit after a mirror', () => {
    /** A square ring swept along an L, one station per path edge, as `SweepRecord.test.ts` makes it. */
    const sweptL = (): HalfEdgeMesh => {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(-1, -1, 0));
        const v1 = mesh.makeEdgeVertex(v0, new Vector3(1, -1, 0)).vertex;
        const v2 = mesh.makeEdgeVertex(v1, new Vector3(1, 1, 0)).vertex;
        const v3 = mesh.makeEdgeVertex(v2, new Vector3(-1, 1, 0)).vertex;
        const face = mesh.makeFaceEdge(v3, v0).face!;
        const p = new HalfEdgeMesh();
        const a = p.addVertex(new Vector3(0, 0, 0));
        const first = p.makeEdgeVertex(a, new Vector3(10, 0, 0));
        const second = p.makeEdgeVertex(first.vertex, new Vector3(10, 10, 0));
        sweepProfileAlongPath(mesh, face, [first.edge, second.edge], 2);
        return mesh;
    };
    const build = {
        revolve: async (): Promise<HalfEdgeMesh> => {
            await loadKernel();
            const model = new Model();
            const profile = await draw.line(model, { points: [[2, 0, 0], [3, 0, 0], [3, 0, 2], [2, 0, 1]], closed: true });
            expect((await revolve(model, { profile: { kind: 'face', faceId: profile.created.faces[0] }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 250 })).ok).toBe(true);
            return meshOf(model);
        },
        sweep: async (): Promise<HalfEdgeMesh> => sweptL(),
    };
    it.each(['revolve', 'sweep'] as const)('%s: mirrored, then a profile corner moved in its plane: the record re-fits, as unmirrored', async (kind) => {
        const run = async (mirrored: boolean) => {
            const mesh = await build[kind]();
            const history = new MeshHistory();
            if (mirrored) expect((await mirror(meshVerbContext(mesh, history), { plane: { origin: [0, 0, 0], normal: [1, 0.3, 0] } })).ok).toBe(true);
            const records = () => mesh.records.revolutions.size + mesh.records.sweeps.size;
            expect(records()).toBe(1);
            const ring = ([...mesh.records.revolutions.values()][0] ?? [...mesh.records.sweeps.values()][0]).rings[0];
            const at = (i: number) => mesh.vertices.get(ring[i])!.position;
            const step = at(1).clone().sub(at(0)).multiplyScalar(0.25);
            const before = mesh.toJSON() as { vertices: { id: string; position: number[] }[] };
            history.execute(new SnapshotCommand(mesh, () => { at(1).add(step); }, 'Move'));
            const moved = [...mesh.vertices.values()].filter((v) => {
                const was = before.vertices.find((w) => w.id === v.id)!.position;
                return v.position.distanceTo(new Vector3(...was)) > 1e-9;
            }).length;
            return { records: records(), moved, valid: validateMesh(mesh) };
        };
        const plain = await run(false);
        expect(plain.records).toBe(1);
        expect(plain.moved).toBeGreaterThan(1);
        expect(await run(true)).toEqual(plain);
    });
});

/** An arc from `a` to `b` bowed up by `sweep` (as `PatchFillRecord.test.ts` makes it). */
function bowedArc(a: Vector3, b: Vector3, sweep: number): ArcCurve {
    const up = new Vector3(0, 0, 1);
    const half = sweep / 2;
    const r = a.distanceTo(b) / (2 * Math.sin(half));
    const center = a.clone().add(b).multiplyScalar(0.5).addScaledVector(up, -r * Math.cos(half));
    const ref = a.clone().sub(center).divideScalar(r);
    const toB = b.clone().sub(center).divideScalar(r);
    const bin = toB.addScaledVector(ref, -Math.cos(sweep)).divideScalar(Math.sin(sweep));
    return { type: 'arc', center, normal: ref.clone().cross(bin).normalize(), radius: r, startAngle: 0, sweepAngle: sweep, refAxis: ref };
}

describe('every feature record kind, mirrored: nothing follows, the image is exact', () => {
    const build: Record<string, (model: Model) => Promise<unknown>> = {
        'loft': async (model) => {
            const base = await draw.rectangle(model, { corners: [[10, 0, 0], [12, 0, 0], [12, 2, 0], [10, 2, 0]] });
            const head = await draw.rectangle(model, { corners: [[10.5, 0.5, 3], [11.5, 0.5, 3], [11.5, 1.5, 3], [10.5, 1.5, 3]] });
            return loft(model, { sourceFaceId: base.created.faces[0], targetFaceIds: [head.created.faces[0]] });
        },
        'sweep of a circle': async (model) => {
            const ring = await draw.circle(model, { center: [0, 10, 0], radius: 0.2, normal: [1, 0, 0] });
            const rail = await draw.line(model, { points: [[0, 10, 0], [3, 10, 0], [3, 13, 0]] });
            return sweep(model, { profileFaceId: ring.created.faces[0], pathEdgeIds: rail.value!.halfEdgeIds });
        },
        'loft along a rail': async (model) => {
            const base = await draw.rectangle(model, { corners: [[-4, -1, 0], [-2, -1, 0], [-2, 1, 0], [-4, 1, 0]] });
            const head = await draw.rectangle(model, { corners: [[2, -1, 5], [4, -1, 5], [4, 1, 5], [2, 1, 5]] });
            const rail = await draw.arc(model, { start: [-4, -1, 0], through: [-1.5, -1, 4.2], end: [2, -1, 5] });
            return loft(model, { sourceFaceId: base.created.faces[0], targetFaceIds: [head.created.faces[0]], railEdgeIds: rail.value!.halfEdgeIds });
        },
        'patch fill': async (model) => {
            const mesh = meshOf(model);
            addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
            const lid = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5))!;
            const frame = mesh.getFaceHalfEdges(lid, 'outer');
            frame.forEach((h) => setEdgeCurve(h, bowedArc(h.twin!.vertex.position, h.vertex.position, Math.PI * 40 / 180)));
            for (const h of frame) h.twin!.face!.surface = { kind: 'planar' };
            for (const h of frame) h.face = null;
            mesh.faces.delete(lid.id);
            mesh.spatialIndex.remove(lid.id);
            return { ok: typeof fillFrameWithPatch(mesh, frame[0]) !== 'string' };
        },
        'skin': async (model) => {
            const a = await draw.curve(model, { controls: [[6, 10, 0], [7, 10, 1], [8, 10, 1], [9, 10, 0]] });
            const b = await draw.curve(model, { controls: [[6, 12, 0], [7, 12, 1], [8, 12, 1], [9, 12, 0]] });
            return skin(model, { firstRailEdgeId: a.created.halfEdges[0], secondRailEdgeId: b.created.halfEdges[0] });
        },
    };
    it.each(Object.keys(build))('%s', async (kind) => {
        await loadKernel();
        const model = new Model();
        expect((await build[kind](model) as { ok: boolean }).ok).toBe(true);
        const mesh = meshOf(model);
        const count = () => Object.fromEntries(Object.entries(mesh.records).filter(([, m]) => m instanceof Map).map(([k, m]) => [k, (m as Map<string, unknown>).size]));
        const records = count();
        const before = new Map([...mesh.vertices].map(([id, v]) => [id, v.position.clone()]));
        const n = new Vector3(1, 0.3, 0.2).normalize();
        const r = await mirror(meshVerbContext(mesh, new MeshHistory()), { plane: { origin: [1, 2, 0], normal: [n.x, n.y, n.z] } });
        expect(r.ok, r.error?.message).toBe(true);
        expect(validate(model).ok).toBe(true);
        expect(count()).toEqual(records);
        const o = new Vector3(1, 2, 0);
        for (const [id, p] of before) {
            const image = p.clone().sub(n.clone().multiplyScalar(2 * p.clone().sub(o).dot(n)));
            expect(mesh.vertices.get(id)!.position.distanceTo(image)).toBeLessThan(1e-9);
        }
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
