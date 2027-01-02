import { describe, expect, it } from 'vitest';
import { draw } from '../kernelApi';
import { Model } from '../Model';
import { redo, saveModel, undo } from '../../kernel/core';


describe('draw.points undo and redo', () => {
    it('gives the points back with the ids the draw gave them', async () => {
        const m = new Model();
        const r = await draw.points(m, { points: [[1, 1, 0.5], [0.5, 1.5, 0.5]] });
        expect(r.ok).toBe(true);
        const before = JSON.stringify(saveModel(m).mesh);
        expect(undo(m)).toBe(true);
        expect(redo(m)).toBe(true);
        expect(JSON.stringify(saveModel(m).mesh)).toBe(before);
    });
});
