import { describe, expect, it } from 'vitest';
import { draw, validate } from '../kernelApi';
import { Model } from '../Model';
import { query } from '../modelApi';

describe('a drawn shape whose sides or ends are within its own weld', () => {
    it('draw.rectangle refuses a side the weld would close, and draws the rest', async () => {
        for (const [width, depth] of [[1e-200, 1], [1e-12, 1], [1e-7, 1], [1, 1e6]]) {
            const m = new Model();
            const r = await draw.rectangle(m, { origin: [0, 0, 0], xAxis: [1, 0, 0], normal: [0, 0, 1], width, depth });
            expect(r.ok ? 'ok' : r.error.message).toBe('A side has no length.');
            expect(query(m).edgeIds()).toHaveLength(0);
        }
        for (const [width, depth] of [[2e-6, 1], [1e-7, 1e-7], [1, 1e5]]) {
            const m = new Model();
            const r = await draw.rectangle(m, { origin: [0, 0, 0], xAxis: [1, 0, 0], normal: [0, 0, 1], width, depth });
            expect(r.ok).toBe(true);
            expect(query(m).faceIds()).toHaveLength(1);
        }
    });

    it('draw.curve refuses ends the weld read off its controls would join', async () => {
        const controls = (h: number): [[number, number, number], [number, number, number], [number, number, number], [number, number, number]] => [[-1, -2, -3], [3 * h, 2 * h, 3 * h], [-3 * h, -h, 0], [-1, 0, 1]];
        const far = new Model();
        const r = await draw.curve(far, { controls: controls(1e6) });
        expect(r.ok ? 'ok' : r.error.message).toBe('The two ends are the same point.');
        const near = new Model();
        expect((await draw.curve(near, { controls: controls(1e5) })).ok).toBe(true);
        expect(query(near).edgeIds()).toHaveLength(1);
    });

    it('draw.curve from a point a weld from a vertex ends on that vertex', async () => {
        const m = new Model();
        const j = 1e-6;
        const o: [number, number, number] = [0.5 + j, 0.7 * j, 0.3 * j];
        await draw.cuboid(m, { base: { kind: 'rectangle', corners: [o, [o[0] + 0.5, o[1], o[2]], [o[0] + 0.5, o[1] + 0.5, o[2]], [o[0], o[1] + 0.5, o[2]]] }, height: 0.5 });
        const r = await draw.curve(m, { controls: [[1, 0, 0], [1.5, 0, 0], [2, 0, 0], [2.5, 0, 0]] });
        expect(r.ok).toBe(true);
        expect(validate(m).problems).toEqual([]);
    });
});

