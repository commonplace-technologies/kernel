/**
 * The user's program (`userProgram.ts`) against the TypeScript source. The
 * nightly where-users-run workflow runs the same file against the built
 * packages in Node, Chromium, Firefox and WebKit.
 */
import { describe, expect, it } from 'vitest';
import { runUserProgram } from './userProgram';

describe("a user's program, through the package names", () => {
    it('every stage gives its closed-form answer and a valid model', async () => {
        const { stages, wrong } = await runUserProgram();
        if (process.env.USER_PROGRAM_PRINT) console.log(JSON.stringify(stages, null, 1));
        expect(wrong).toEqual([]);
        expect(stages.map((s) => s.stage)).toEqual([
            'box', 'hole', 'block', 'undo', 'redo', 'tower', 'unite', 'beforeSlot', 'subtract', 'revolve', 'load',
        ]);
        for (const s of stages) expect(s.triangles, s.stage).toBeGreaterThan(0);
    }, 120_000);
});
