// Regression for docs/limitations/retired/hand-drawn-closed-shells-are-not-oriented-on-closure-at-the-kernel-rep.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from '../MeshValidator';
import { MeshHistory } from '../../commands/MeshHistory';
import { SnapshotCommand } from '../../commands/MeshCommands';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

// ---------------------------------------------------------------------------
// Hand-drawn closed shells were not oriented on closure at the KERNEL — CLOSED 2026-10-15 per `ShellClosure.ts`
// ---------------------------------------------------------------------------
// The limitations list: "Hand-drawn closed shells were not oriented on closure
// at the kernel". The command-boundary repair stays as the backstop.
// The fuller suites are `HousePrimitive.test.ts`, `HandDrawnSolids.test.ts`,
// `../../commands/ShellOrientationNormalizer.test.ts` and
// `WireCornerOrientation.test.ts`.
describe('regression: hand-drawn closed shells are not oriented on closure at the kernel — CLOSED 2026-10-15', () => {
    // The golden-path house, outline first, every edge through the Line
    // tool's op. 2×2 plan, walls to z = 2, ridge along Y at x = 1, z = 3.
    const P: readonly [number, number, number][] = [
        [0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0],
        [0, 0, 2], [2, 0, 2], [2, 2, 2], [0, 2, 2],
        [1, 0, 3], [1, 2, 3],
    ];
    const OUTLINE_FIRST: readonly [number, number][] = [
        [0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [1, 5], [2, 6], [3, 7],
        [4, 7], [5, 6], [4, 8], [8, 5], [7, 9], [9, 6], [8, 9],
    ];
    const drawHouseInto = (mesh: HalfEdgeMesh) => {
        const v = P.map((p) => mesh.addVertex(new Vector3(p[0], p[1], p[2])));
        for (const [a, b] of OUTLINE_FIRST) sketchDrawSegment(mesh, v[a], v[b]);
    };

    it('mitigation: drawn through a command, the house closes right-side-out', () => {
        const mesh = new HalfEdgeMesh();
        const cmds = new MeshHistory();
        cmds.execute(new SnapshotCommand(mesh, () => drawHouseInto(mesh), 'draw house'));
        expect(mesh.faces.size).toBe(7);
        expect(validateMesh(mesh, '+1')).toEqual([]);
    });

    it('at the kernel, with no command, the house closes with positive volume', () => {
        const mesh = new HalfEdgeMesh();
        drawHouseInto(mesh);
        expect(computeSignedVolume(mesh)).toBeGreaterThan(0);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('closes right-side-out at the kernel (was it.fails until ShellClosure, 2026-10-15)', () => {
        const mesh = new HalfEdgeMesh();
        drawHouseInto(mesh);
        expect(validateMesh(mesh, '+1')).toEqual([]);
    });
});
