/**
 * The fixtures of DrawnFin.test.ts (ADR-110 phase 4): a box, and a fin
 * drawn standing on its upright x = y = 2 with the Line tool's commit.
 */
import { expect } from 'vitest';
import type { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { addOrientedCuboidShell } from './CuboidBuilder';
import { at, type RadialFrame } from './RadialFixtures.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../controller/DrawCommit';
import type { CommandExecutor } from '../commands/Command';
import { SnapshotCommand } from '../commands/MeshCommands';

/**
 * The box [0, 2]³ in frame `f`.
 * @internal
 */
export function box(f: RadialFrame): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addOrientedCuboidShell(mesh, [at(f, 0, 0, 0), at(f, 2, 0, 0), at(f, 2, 2, 0), at(f, 0, 2, 0)], 2 * f.s);
    return mesh;
}

/**
 * The Line tool's commit, one segment per command (line tool).
 * @internal
 */
export function drawLine(mesh: HalfEdgeMesh, cm: CommandExecutor, a: Vector3, b: Vector3): boolean {
    return cm.execute(new SnapshotCommand(mesh, () => {
        const v1 = resolveDrawVertex(mesh, a);
        const v2 = resolveDrawVertex(mesh, b);
        if (v1 !== v2) sketchDrawSegment(mesh, v1, v2);
    }, 'Draw Line'));
}

/**
 * A fin standing on the box's upright x = y = 2, from `z0` to `z1`, leaning `deg` out of the x = 2 face.
 * @internal
 */
export function finCorners(f: RadialFrame, z0: number, z1: number, deg = 20): Vector3[] {
    const t = (deg * Math.PI) / 180;
    const dx = 1.2 * Math.sin(t), dy = -1.2 * Math.cos(t);
    return [at(f, 2, 2, z0), at(f, 2, 2, z1), at(f, 2 + dx, 2 + dy, z1), at(f, 2 + dx, 2 + dy, z0)];
}

/**
 * Draw the fin's sides with the Line tool: all four, or the three off the box.
 * @internal
 */
export function drawFin(mesh: HalfEdgeMesh, cm: CommandExecutor, c: Vector3[], sides: number[]): void {
    for (const i of sides) expect(drawLine(mesh, cm, c[i], c[(i + 1) % 4])).toBe(true);
}

/**
 * The faces not in `old`.
 * @internal
 */
export const newFaces = (mesh: HalfEdgeMesh, old: Set<string>): Face[] => [...mesh.faces.values()].filter((x) => !old.has(x.id));

/**
 * The upright's half-edge from (2,2,z0) to (2,2,z1).
 * @internal
 */
export function uprightHalf(mesh: HalfEdgeMesh, f: RadialFrame, z0: number, z1: number): HalfEdge {
    const tol = 1e-9 * f.s;
    const a = mesh.findVertexAt(at(f, 2, 2, z0), tol)!;
    const b = mesh.findVertexAt(at(f, 2, 2, z1), tol)!;
    const h = mesh.findHalfEdge(a, b);
    if (!h) throw new Error('no upright piece');
    return h;
}

