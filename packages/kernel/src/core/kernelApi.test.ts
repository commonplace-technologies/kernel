import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { Vector3 } from './math/linear';
import { reverseFaceWindingByComponent } from './half-edge/CuboidBuilder';
import { computeMassProperties, develop, draw, fillet, fold, markCrease, meshVerbContext, offset, patch, regrain, unfold, validate } from './kernelApi';
// (Loads the arrangement: a loop an edge closes is filled from it, ADR-080 W23.)
import './arrangement/ArrangementFaceSync';

const BOX = { base: { kind: 'rectangle' as const, corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] as [[number, number, number], [number, number, number], [number, number, number], [number, number, number]] }, height: 3 };

describe('the kernel 0.1 surface (plan 132 step 5)', () => {
    it('draw.cuboid commits a valid closed solid, and validate says so', async () => {
        const mesh = new HalfEdgeMesh();
        expect((await draw.cuboid(meshVerbContext(mesh), BOX)).ok).toBe(true);
        expect(validate(mesh, { expectClosed: true })).toEqual({ ok: true, problems: [], unchecked: [] });
    });

    it('validate names the entity a problem is on', async () => {
        const mesh = new HalfEdgeMesh();
        await draw.cuboid(meshVerbContext(mesh), BOX);
        const h = [...mesh.halfEdges.values()][0];
        h.twin!.twin = null;
        const report = validate(mesh);
        expect(report.ok).toBe(false);
        expect(report.problems.some((p) => p.entity?.kind === 'half-edge' && p.entity.id === h.twin!.id)).toBe(true);
        expect(report.problems.every((p) => p.message.length > 0)).toBe(true);
    });

    it('validate checks a closed solid as one without being asked: inside out fails, and a void says so with its sign', async () => {
        const mesh = new HalfEdgeMesh();
        await draw.cuboid(meshVerbContext(mesh), BOX);
        reverseFaceWindingByComponent([...mesh.faces.values()]);
        expect(validate(mesh).problems.some((p) => /signed volume/.test(p.message))).toBe(true);
        expect(validate(mesh, { sign: '-1' }).ok).toBe(true);
    });

    it('fillet and patch pick their verb by the parameters given, and refuse with a code', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const edge = await fillet(ctx, { edgeId: 'none', radius: 1 } as never);
        const corner = await fillet(ctx, { firstEdgeId: 'none', secondEdgeId: 'none', radius: 1 } as never);
        const fill = await patch(ctx, { edgeIds: ['none'] } as never);
        const grain = await regrain(ctx, { faceIds: ['none'] } as never);
        const carried = await regrain(ctx, { faceId: 'none' } as never);
        for (const r of [edge, corner, fill, grain, carried]) {
            expect(r.ok).toBe(false);
            expect(typeof r.error?.code).toBe('string');
        }
        expect(mesh.faces.size).toBe(0);
    });

    it('develop makes a developable face from a rail and its ruling family', async () => {
        const mesh = new HalfEdgeMesh();
        const made = await develop(meshVerbContext(mesh), {
            kind: 'rail',
            rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]],
            family: { kind: 'cylindrical', offset: [0, 0, 2] },
        });
        expect(made.error).toBeUndefined();
        expect(mesh.faces.has(made.value!.faceId)).toBe(true);
        expect(validate(mesh).ok).toBe(true);
    });

    it('offset pushes a face of a solid as one undoable step, and refuses bad operands with a code', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        await draw.cuboid(ctx, BOX);
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 3) < 1e-9))!;
        const pushed = await offset(ctx, { mode: 'push', faceIds: [top.id], distance: 1 });
        expect(pushed.error).toBeUndefined();
        expect(computeMassProperties(mesh).volume).toBeCloseTo(8, 9);
        expect(validate(mesh, { expectClosed: true }).ok).toBe(true);

        const none = await offset(ctx, { mode: 'push', faceIds: ['none'], distance: 1 });
        expect(none.error?.code).toBe('unknown-face');
        const bad = await offset(ctx, { mode: 'push', faceIds: [], distance: 1 });
        expect(bad.error?.code).toBe('invalid-operands');
        expect(computeMassProperties(mesh).volume).toBeCloseTo(8, 9);

        expect(ctx.commandManager.undo()).toBe(true);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(6, 9);
    });

    it('markCrease, fold and unfold: a two-panel sheet folded to a right angle and laid back flat', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const vs = [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        vs.forEach((v, i) => mesh.makeFaceEdge(v, vs[(i + 1) % vs.length]));
        mesh.makeFaceEdge(vs[1], vs[4]);
        expect(mesh.faces.size).toBe(2);
        const crease = [...mesh.halfEdges.values()].find((h) => h.vertex === vs[4] && h.twin?.vertex === vs[1])!.id;

        expect((await markCrease(ctx, { edgeIds: [crease], kind: 'valley', degrees: 90 })).ok).toBe(true);
        const folded = await fold(ctx, { faceIds: [...mesh.faces.keys()], progress: 1 });
        expect(folded.error).toBeUndefined();
        expect(folded.value!.outcome).toBe('reached');
        expect(Math.abs(Object.values(folded.value!.angles)[0])).toBeCloseTo(90, 6);
        expect(validate(mesh).ok).toBe(true);

        const pattern = unfold(mesh);
        expect(pattern.refused).toEqual([]);
        expect(pattern.islands.length).toBe(1);
        expect(pattern.islands[0].pieces.length).toBe(2);
        const folds = pattern.islands[0].pieces.flatMap((p) => p.edges.filter((e) => e.role === 'fold'));
        expect(folds.length).toBe(2);
        for (const e of folds) expect(Math.abs(e.foldDegrees!)).toBeCloseTo(90, 6);

        const bad = await fold(ctx, { faceIds: [] });
        expect(bad.error?.code).toBe('invalid-operands');
        expect(ctx.commandManager.undo()).toBe(true);
        expect([...mesh.vertices.values()].every((v) => Math.abs(v.position.z) < 1e-12)).toBe(true);
    });
});
