/**
 * A refused verb leaves the model as it found it, for every verb (kernel
 * issue https://github.com/commonplace-technologies/kernel/issues/654).
 *
 * `apiOracleCalls.test.ts` covers operands each verb's schema rejects, on
 * an empty model. This covers refusals past the schema, on a model with
 * something in it: well-formed operands that name entities the verb
 * cannot use, or ask for what cannot be built, so that the verb gets as
 * far as its checks or its body before it refuses. After each, the saved
 * document is the same to the byte, the history has no new step, and the
 * model still validates.
 *
 * A step can also be refused after it has run: a host's edit guard
 * (`MeshHistory`'s `editGuard`) or the postcondition gate puts it back.
 * Every verb that builds something is run under a guard that refuses it,
 * and must leave the model as it was; and a verb started from inside the
 * guard (reentrant use) runs after the step it was started from, as a
 * step of its own. The verb fuzzer (`VerbFuzzer.ts`,
 * `refusal-changed-model`) checks the same over random sequences.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import * as kernel from '../../../packages/kernel/src/kernel/index';
import { MeshHistory, draw, loadKernel, validate } from '../../../packages/kernel/src/kernel/index';
import { VERB_OPERANDS } from '../../../packages/kernel/src/core/kernelOperands';
import { kernelQuery } from '../../../packages/kernel/src/core/half-edge/KernelQuery';
import { meshVerbContext } from '../../../packages/kernel/src/core/kernelApi';
import { saveMesh } from '../../../packages/kernel/src/core/half-edge/MeshDocument';
import { HalfEdgeMesh } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

type Ctx = ReturnType<typeof meshVerbContext>;
type Verb = (ctx: Ctx, params: unknown) => Promise<{ ok: boolean; error?: { code: string } }>;

const verbOf = (name: string): Verb => {
    const [a, b] = name.split('.');
    const k = kernel as unknown as Record<string, Record<string, unknown>>;
    return (b ? k[a][b] : k[a]) as Verb;
};

/** The model the refusals are asked of, and the ids they name. */
interface Scene {
    mesh: HalfEdgeMesh;
    top: string;
    bottom: string;
    side: string;
    topEdges: string[];
    verticalEdge: string;
    sheet: string;
    other: HalfEdgeMesh;
}

const flatAt = (mesh: HalfEdgeMesh, z: number) => kernelQuery(mesh).faceIds().find((id) => {
    const f = kernelQuery(mesh).face(id)!;
    return f.outline.every((v) => Math.abs(kernelQuery(mesh).position(v)![2] - z) < 1e-9);
})!;

/** One refusing call per case; every verb has at least one. */
const CASES: { verb: string; why: string; params: (s: Scene) => unknown }[] = [
    { verb: 'draw.line', why: 'two points in one place', params: () => ({ points: [[1, 1, 2], [1, 1, 2]] }) },
    { verb: 'draw.line', why: 'on a face that is not there', params: () => ({ points: [[1, 1, 2], [2, 1, 2]], surfaceHostFaceId: 'no-such-face' }) },
    { verb: 'draw.rectangle', why: 'four corners in one place', params: () => ({ corners: [[1, 1, 2], [1, 1, 2], [1, 1, 2], [1, 1, 2]] }) },
    { verb: 'draw.points', why: 'a point that is not finite', params: () => ({ points: [[Number.POSITIVE_INFINITY, 0, 0]] }) },
    { verb: 'draw.circle', why: 'radius zero', params: () => ({ center: [2, 1.5, 2], radius: 0, normal: [0, 0, 1] }) },
    { verb: 'draw.circle', why: 'on a face that is not there', params: () => ({ center: [2, 1.5, 2], radius: 0.5, normal: [0, 0, 1], hostFaceId: 'no-such-face' }) },
    { verb: 'draw.ellipse', why: 'an axis of length zero', params: () => ({ center: [2, 1.5, 2], axis: [0, 0, 0], secondRadius: 0.5, normal: [0, 0, 1] }) },
    { verb: 'draw.arc', why: 'three points in a line', params: () => ({ start: [0, 0, 2], through: [1, 0, 2], end: [2, 0, 2] }) },
    { verb: 'draw.arcTwoPoint', why: 'its ends in one place', params: () => ({ start: [1, 1, 2], end: [1, 1, 2], bulge: [0, 1, 0] }) },
    { verb: 'draw.arcCenterRadius', why: 'its start on its center', params: () => ({ center: [1, 1, 2], start: [1, 1, 2], sweepDegrees: 90 }) },
    { verb: 'draw.curve', why: 'every control in one place', params: () => ({ controls: [[1, 1, 2], [1, 1, 2], [1, 1, 2], [1, 1, 2]] }) },
    { verb: 'draw.cuboid', why: 'height zero', params: () => ({ base: { kind: 'rectangle', corners: [[5, 0, 0], [6, 0, 0], [6, 1, 0], [5, 1, 0]] }, height: 0 }) },
    { verb: 'loft', why: 'a face lofted to itself', params: (s) => ({ sourceFaceId: s.top, targetFaceIds: [s.top] }) },
    { verb: 'revolve', why: 'a profile that is not there', params: () => ({ profile: { kind: 'face', faceId: 'no-such-face' }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 90 }) },
    { verb: 'skin', why: 'one edge as both rails', params: (s) => ({ firstRailEdgeId: s.topEdges[0], secondRailEdgeId: s.topEdges[0] }) },
    { verb: 'sweep', why: 'a profile swept along its own edge', params: (s) => ({ profileFaceId: s.top, pathEdgeIds: [s.topEdges[0]] }) },
    { verb: 'imprint', why: 'a face on itself', params: (s) => ({ firstFaceId: s.top, secondFaceId: s.top }) },
    { verb: 'merge', why: 'an entity that is not there', params: () => ({ entityIds: ['no-such-entity'] }) },
    { verb: 'erase', why: 'an entity that is not there', params: () => ({ entityIds: ['no-such-entity'] }) },
    { verb: 'annotate', why: 'a face that is not there', params: (s) => ({ faceIds: [s.top, 'no-such-face'], color: '#ff0000' }) },
    { verb: 'unite', why: 'the model with itself', params: (s) => ({ other: s.mesh }) },
    { verb: 'subtract', why: 'the model from itself', params: (s) => ({ other: s.mesh }) },
    { verb: 'intersect', why: 'the model with itself', params: (s) => ({ other: s.mesh }) },
    { verb: 'insert', why: 'the model into itself', params: (s) => ({ other: s.mesh }) },
    { verb: 'mirror', why: 'a plane with no normal', params: () => ({ plane: { origin: [0, 0, 0], normal: [0, 0, 0] } }) },
    { verb: 'mirror', why: 'a body that is not there', params: () => ({ plane: { origin: [0, 0, 0], normal: [1, 0, 0] }, bodyIds: ['no-such-body'] }) },
    { verb: 'insert', why: 'a matrix that scales', params: (s) => ({ other: s.other, matrix: { elements: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1] } }) },
    { verb: 'move', why: 'a matrix that flattens everything', params: () => ({ matrix: { elements: new Array(16).fill(0) } }) },
    { verb: 'transformEntities', why: 'an entity that is not there', params: () => ({ entityIds: ['no-such-entity'], matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1] } }) },
    { verb: 'offset', why: 'a face that is not there', params: () => ({ mode: 'push', faceIds: ['no-such-face'], distance: 1 }) },
    { verb: 'offset', why: 'the top pushed in past the bottom', params: (s) => ({ mode: 'push', faceIds: [s.top], distance: -5 }) },
    { verb: 'develop', why: 'a rail of one point', params: () => ({ kind: 'rail', rail: [[0, 0, 5], [0, 0, 5], [0, 0, 5], [0, 0, 5]], family: { kind: 'cylindrical', offset: [0, 0, 2] } }) },
    { verb: 'regrain', why: 'a face that is not there', params: () => ({ kind: 'flip', faceIds: ['no-such-face'] }) },
    { verb: 'markCrease', why: 'an edge that is not there', params: () => ({ edgeIds: ['no-such-edge'], kind: 'valley' }) },
    { verb: 'fold', why: 'held to a face that is not there', params: (s) => ({ faceIds: [s.sheet], groundFaceId: 'no-such-face', angles: [{ edgeId: s.topEdges[0], degrees: 45 }] }) },
    { verb: 'foldCurvedCrease', why: 'a straight edge of a box', params: (s) => ({ creaseEdgeId: s.verticalEdge, degrees: 30 }) },
    { verb: 'foldLayers', why: 'faces that are not there', params: () => ({ faceIds: ['no-such-face'], layerFaceIds: ['no-such-face'], from: [0, 0, 0], to: [1, 0, 0] }) },
    { verb: 'layOutNet', why: 'a face that is not there', params: () => ({ faceIds: ['no-such-face'] }) },
    { verb: 'foldUpNet', why: 'a face that is not there', params: () => ({ faceIds: ['no-such-face'], angles: [{ edgeId: 'no-such-edge', degrees: 90 }] }) },
    { verb: 'fillet', why: 'a radius larger than the box', params: (s) => ({ kind: 'edge', edgeId: s.verticalEdge, radius: 50 }) },
    { verb: 'patch', why: 'four edges that are not a loop', params: (s) => ({ kind: 'frame', edgeIds: [s.topEdges[0], s.topEdges[0], s.topEdges[1], s.topEdges[1]] }) },
];

let scene: Scene;

beforeAll(async () => {
    await loadKernel();
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    expect((await draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] }, height: 2 })).ok).toBe(true);
    expect((await draw.rectangle(ctx, { corners: [[10, 0, 0], [12, 0, 0], [12, 2, 0], [10, 2, 0]] })).ok).toBe(true);
    const q = kernelQuery(mesh);
    const top = flatAt(mesh, 2);
    const bottom = q.faceIds().find((id) => id !== top && q.face(id)!.outline.every((v) => q.position(v)![2] === 0) && q.face(id)!.outline.every((v) => q.position(v)![0] <= 4))!;
    const sheet = q.faceIds().find((id) => q.face(id)!.outline.every((v) => q.position(v)![0] >= 10))!;
    const side = q.neighborsOfFace(top)![0];
    const topEdges = [...q.face(top)!.edgeIds];
    const verticalEdge = q.edgeIds().find((id) => {
        const e = q.edge(id)!;
        const [a, b] = [q.position(e.start!)!, q.position(e.end)!];
        return a[0] === b[0] && a[1] === b[1] && a[0] <= 4;
    })!;
    const other = new HalfEdgeMesh();
    expect((await draw.cuboid(meshVerbContext(other), { base: { kind: 'rectangle', corners: [[1, 1, 1], [3, 1, 1], [3, 2, 1], [1, 2, 1]] }, height: 3 })).ok).toBe(true);
    scene = { mesh, top, bottom, side, topEdges, verticalEdge, sheet, other };
}, 120_000);

describe('a refused verb leaves the model as it found it', () => {
    it('every verb has a case here', () => {
        const covered = new Set(CASES.map((c) => c.verb));
        expect(Object.keys(VERB_OPERANDS).filter((v) => !covered.has(v))).toEqual([]);
    });

    for (const c of CASES) {
        it(`${c.verb}: ${c.why}`, async () => {
            const ctx = meshVerbContext(scene.mesh);
            const before = JSON.stringify(saveMesh(scene.mesh));
            const steps = ctx.commandManager.undoCount();
            let result: Awaited<ReturnType<Verb>>;
            try {
                result = await verbOf(c.verb)(ctx, c.params(scene));
            } catch (error) {
                throw new Error(`${c.verb} threw instead of refusing: ${error instanceof Error ? error.message : String(error)}`);
            }
            if (result.ok) ctx.commandManager.undo(); // keep the scene for the cases after
            expect(result.ok, `${c.verb} (${c.why}) was expected to refuse`).toBe(false);
            expect(result.error?.code).not.toBe('threw');
            expect(JSON.stringify(saveMesh(scene.mesh)), `${c.verb} refused (${result.error?.code}) and changed the model`).toBe(before);
            expect(ctx.commandManager.undoCount()).toBe(steps);
            expect(validate(scene.mesh).ok).toBe(true);
        });
    }
});

/** A box, with a line drawn across its top, and the ids the edits below name. */
async function guardedBox(history: MeshHistory) {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh, history);
    expect((await draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] }, height: 2 })).ok).toBe(true);
    const line = await draw.line(ctx, { points: [[2, 0, 2], [2, 3, 2]] });
    expect(line.ok).toBe(true);
    const q = kernelQuery(mesh);
    const lineEdge = line.created.halfEdges[0];
    const top = flatAt(mesh, 2);
    const vertical = q.edgeIds().find((id) => {
        const e = q.edge(id)!;
        const [a, b] = [q.position(e.start!)!, q.position(e.end!)!];
        return a[0] === 0 && b[0] === 0 && a[1] === 0 && b[1] === 0;
    })!;
    const other = new HalfEdgeMesh();
    expect((await draw.cuboid(meshVerbContext(other), { base: { kind: 'rectangle', corners: [[1, 1, 1], [3, 1, 1], [3, 2, 1], [1, 2, 1]] }, height: 3 })).ok).toBe(true);
    return { mesh, ctx, top, lineEdge, vertical, other };
}

type Box = Awaited<ReturnType<typeof guardedBox>>;

const BUILDS: { verb: string; params: (b: Box) => unknown }[] = [
    { verb: 'draw.line', params: () => ({ points: [[0, 1, 2], [4, 1, 2]] }) },
    { verb: 'draw.circle', params: () => ({ center: [1, 1.5, 2], radius: 0.5, normal: [0, 0, 1] }) },
    { verb: 'draw.cuboid', params: () => ({ base: { kind: 'rectangle', corners: [[6, 0, 0], [7, 0, 0], [7, 1, 0], [6, 1, 0]] }, height: 1 }) },
    { verb: 'erase', params: (b) => ({ entityIds: [b.lineEdge] }) },
    { verb: 'annotate', params: (b) => ({ faceIds: [b.top], color: '#ff0000', tags: ['roof'] }) },
    { verb: 'offset', params: (b) => ({ mode: 'push', faceIds: [b.top], distance: 1 }) },
    { verb: 'unite', params: (b) => ({ other: b.other }) },
    { verb: 'subtract', params: (b) => ({ other: b.other }) },
    { verb: 'intersect', params: (b) => ({ other: b.other }) },
    { verb: 'fillet', params: (b) => ({ kind: 'edge', edgeId: b.vertical, radius: 0.3 }) },
    { verb: 'move', params: () => ({ matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1] } }) },
    { verb: 'mirror', params: () => ({ plane: { origin: [-1, 0, 0], normal: [1, 0, 0] }, copy: true }) },
    { verb: 'insert', params: (b) => ({ other: b.other, matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 9, 0, 0, 1] } }) },
    { verb: 'transformEntities', params: (b) => ({ entityIds: [b.top], matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 1] } }) },
    { verb: 'develop', params: () => ({ kind: 'rail', rail: [[10, 0, 0], [11, 1, 0], [12, 1, 0], [13, 0, 0]], family: { kind: 'cylindrical', offset: [0, 0, 2] } }) },
];

describe('a step refused after it ran is put back', () => {
    for (const c of BUILDS) {
        it(`${c.verb}, refused by the host's edit guard`, async () => {
            let refuse = false;
            const history = new MeshHistory({ editGuard: { check: () => refuse } });
            const b = await guardedBox(history);
            const before = JSON.stringify(saveMesh(b.mesh));
            const steps = history.undoCount();
            refuse = true;
            const result = await verbOf(c.verb)(b.ctx, c.params(b));
            expect(result.ok, `${c.verb} was expected to be refused by the guard`).toBe(false);
            expect(result.error?.code).toBe('read-only-context');
            expect(JSON.stringify(saveMesh(b.mesh)), `${c.verb}: the guard refused it, and the model changed`).toBe(before);
            expect(history.undoCount()).toBe(steps);
            // And the same step, allowed, commits: the guard was what refused it.
            refuse = false;
            const allowed = await verbOf(c.verb)(b.ctx, c.params(b));
            expect(allowed.ok, `${c.verb}: ${allowed.error?.code}`).toBe(true);
            expect(validate(b.mesh).ok).toBe(true);
        });
    }

    it('a verb started from inside the guard runs after the step, as a step of its own', async () => {
        let inner: Promise<Awaited<ReturnType<Verb>>> | null = null;
        let b: Box | null = null;
        const history = new MeshHistory({
            editGuard: {
                check: () => {
                    if (b && !inner) inner = draw.cuboid(b.ctx, { base: { kind: 'rectangle', corners: [[6, 0, 0], [7, 0, 0], [7, 1, 0], [6, 1, 0]] }, height: 1 });
                    return false;
                },
            },
        });
        b = await guardedBox(history);
        const start = JSON.stringify(saveMesh(b.mesh));
        const steps = history.undoCount();
        const outer = await verbOf('offset')(b.ctx, { mode: 'push', faceIds: [b.top], distance: 1 });
        expect(outer.ok).toBe(true);
        expect(inner).not.toBeNull();
        const nested = await inner!;
        expect(nested.ok).toBe(true);
        expect(history.undoCount()).toBe(steps + 2);
        expect(validate(b.mesh).ok).toBe(true);
        expect(kernelQuery(b.mesh).bodies().length).toBe(2);
        history.undo();
        history.undo();
        expect(JSON.stringify(saveMesh(b.mesh))).toBe(start);
    });
});
