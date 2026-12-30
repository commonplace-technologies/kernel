// `sweep` with `position: 'keep'`: the profile is swept where it is drawn,
// not moved so the mean of its corners lies on the path.
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, query, sweep, validate } from '../../kernel/experimental';

type P = [number, number, number];
const SQUARE: P[] = [[1, 0, 0], [2, 0, 0], [2, 0, 1], [1, 0, 1]];
// The same square, with one more point on a side.
const SQUARE_5: P[] = [[1, 0, 0], [2, 0, 0], [2, 0, 0.5], [2, 0, 1], [1, 0, 1]];

async function swept(points: P[], options: { position?: 'center' | 'keep'; orientation?: 'follow' | 'keep' }, path: P[] = [[0, 0, 0], [0, 5, 0]]) {
    await loadKernel();
    const model = new Model();
    const q = query(model);
    const drawn = await draw.line(model, { points: path });
    const profile = await draw.line(model, { points, closed: true });
    if (!drawn.ok || !profile.ok) throw new Error('not drawn');
    const result = await sweep(model, { profileFaceId: profile.created.faces[0], pathEdgeIds: drawn.value!.halfEdgeIds }, options);
    const range = (i: number) => {
        const v = q.vertexIds().map((id) => q.position(id)[i]);
        return [Math.min(...v), Math.max(...v)];
    };
    const shells = q.massProperties()?.shells ?? [];
    return { result, x: range(0), y: range(1), z: range(2), shells, problems: (await validate(model)).problems };
}

const near = (got: number[], want: number[]) => got.forEach((g, i) => expect(g).toBeCloseTo(want[i], 9));

describe("sweep, position: 'keep'", () => {
    it('sweeps the profile where it is drawn, whatever its corner count', async () => {
        for (const profile of [SQUARE, SQUARE_5]) {
            const s = await swept(profile, { position: 'keep' });
            expect(s.result.ok).toBe(true);
            near(s.x, [1, 2]);
            near(s.y, [0, 5]);
            near(s.z, [0, 1]);
            expect(s.shells).toHaveLength(1);
            expect(s.shells[0].closed).toBe(true);
            expect(s.shells[0].volume!).toBeCloseTo(5, 9);
            expect(s.problems).toEqual([]);
        }
    });

    it('the default still centers the profile on the path', async () => {
        const s = await swept(SQUARE, {});
        near(s.x, [-0.5, 0.5]);
        near(s.z, [-0.5, 0.5]);
        const centered = await swept(SQUARE, { position: 'center' });
        near(centered.x, [-0.5, 0.5]);
    });

    it('starts from the end of the path nearer the profile', async () => {
        const s = await swept(SQUARE, { position: 'keep' }, [[0, 5, 0], [0, 0, 0]]);
        expect(s.result.ok).toBe(true);
        near(s.x, [1, 2]);
        near(s.y, [0, 5]);
        expect(s.shells[0].volume!).toBeCloseTo(5, 9);
    });

    it('keeps its distance from the path round a corner, mitered', async () => {
        const s = await swept(SQUARE, { position: 'keep' }, [[0, 0, 0], [0, 5, 0], [5, 5, 0]]);
        expect(s.result.ok).toBe(true);
        near(s.x, [1, 5]);
        near(s.y, [0, 4]);
        expect(s.shells[0].closed).toBe(true);
        // The square's area times the run of its center, 1.5 inside the
        // turn: 3.5 along y, then 3.5 along x.
        expect(s.shells[0].volume!).toBeCloseTo(7, 9);
        expect(s.problems).toEqual([]);
    });

    it("with orientation: 'keep', carries the profile without turning from where it is drawn", async () => {
        const s = await swept(SQUARE, { position: 'keep', orientation: 'keep' });
        expect(s.result.ok).toBe(true);
        near(s.x, [1, 2]);
        near(s.z, [0, 1]);
        expect(s.shells[0].volume!).toBeCloseTo(5, 9);
    });

    it('sweeps a round profile where it is drawn, along a line and round an arc', async () => {
        await loadKernel();
        for (const along of ['line', 'arc'] as const) {
            const model = new Model();
            const path = along === 'line'
                ? await draw.line(model, { points: [[0, 0, 0], [0, 5, 0]] })
                : await draw.arc(model, { start: [0, 0, 0], through: [5 - 5 * Math.SQRT1_2, 5 * Math.SQRT1_2, 0], end: [5, 5, 0] });
            const ring = await draw.circle(model, { center: [1.5, 0, 0.5], radius: 0.4, normal: [0, 1, 0] });
            const r = await sweep(model, { profileFaceId: ring.created.faces[0], pathEdgeIds: path.created.halfEdges }, { position: 'keep' });
            expect(r.ok).toBe(true);
            const shell = query(model).massProperties()!.shells![0];
            expect(shell.closed).toBe(true);
            // Pappus: the disc's area times the run of its center, 1.5 inside the arc.
            const run = along === 'line' ? 5 : 3.5 * Math.PI / 2;
            expect(shell.volume!).toBeCloseTo(Math.PI * 0.16 * run, 9);
            expect((await validate(model)).problems).toEqual([]);
        }
    });

    it('refuses a turn tighter than the profile reaches, and says what to do', async () => {
        await loadKernel();
        const model = new Model();
        const path = await draw.arc(model, { start: [0, 0, 0], through: [0.5 - 0.5 * Math.SQRT1_2, 0.5 * Math.SQRT1_2, 0], end: [0.5, 0.5, 0] });
        const profile = await draw.line(model, { points: SQUARE, closed: true });
        const r = await sweep(model, { profileFaceId: profile.created.faces[0], pathEdgeIds: path.created.halfEdges }, { position: 'keep' });
        expect(r.ok).toBe(false);
        expect(r.error).toMatchObject({
            code: 'path-curve-kind',
            message: 'This path cannot carry the profile where it is drawn. Use lines and arcs that turn no tighter than the profile reaches, '
                + 'with sharp corners only between lines, or sweep it centered on the path.',
        });
    });
});
