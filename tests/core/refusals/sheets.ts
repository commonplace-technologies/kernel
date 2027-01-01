/**
 * Flat sheets drawn through the public API, for the fold verbs' refusals.
 */
import { expect } from 'vitest';
import { Model, draw, query } from '@commonplace-technologies/kernel';
import { RESOLUTION_REL } from '../../../packages/kernel/src/core/math/tolerances/basis';

/**
 * A point.
 * @internal
 */
export type P = readonly [number, number, number];

const near = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < RESOLUTION_REL;

/**
 * The vertex at `p`.
 * @internal
 */
export function vertexAt(model: Model, p: P): string {
    const q = query(model);
    const id = q.vertexIds().find((v) => near(q.position(v)!, p));
    if (!id) throw new Error(`no vertex at ${p}`);
    return id;
}

/**
 * An edge from `a` to `b` (either half).
 * @internal
 */
export function edgeBetween(model: Model, a: P, b: P): string {
    const q = query(model);
    const id = q.edgeIds().find((e) => {
        const r = q.edge(e)!;
        if (!r.start) return false;
        const [s, t] = [q.position(r.start)!, q.position(r.end)!];
        return (near(s, a) && near(t, b)) || (near(s, b) && near(t, a));
    });
    if (!id) throw new Error(`no edge from ${a} to ${b}`);
    return id;
}

/**
 * The face with a corner at `p`.
 * @internal
 */
export function faceAt(model: Model, p: P): string {
    const q = query(model);
    const id = q.faceIds().find((f) => q.face(f)!.outline.some((v) => near(q.position(v)!, p)));
    if (!id) throw new Error(`no face has a corner at ${p}`);
    return id;
}

/**
 * A 2 × 2 square at (`x`, 0, 0) creased down its middle: two panels.
 * @internal
 */
export async function creasedSquare(model: Model, x = 0): Promise<{ crease: string }> {
    expect((await draw.rectangle(model, { corners: [[x, 0, 0], [x + 2, 0, 0], [x + 2, 2, 0], [x, 2, 0]] })).ok).toBe(true);
    expect((await draw.line(model, { points: [[x + 1, 0, 0], [x + 1, 2, 0]] })).ok).toBe(true);
    return { crease: edgeBetween(model, [x + 1, 0, 0], [x + 1, 2, 0]) };
}

/**
 * A 4 × 4 square with a corner O = (2, 2) inside where three creases meet: an odd vertex.
 * @internal
 */
export async function threeCreaseSquare(model: Model): Promise<{ crease: string; o: string }> {
    expect((await draw.rectangle(model, { corners: [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]] })).ok).toBe(true);
    for (const end of [[2, 0, 0], [4, 4, 0], [0, 4, 0]] as const) expect((await draw.line(model, { points: [[2, 2, 0], end] })).ok).toBe(true);
    expect(query(model).faceIds()).toHaveLength(3);
    return { crease: edgeBetween(model, [2, 2, 0], [2, 0, 0]), o: vertexAt(model, [2, 2, 0]) };
}

/**
 * Every face id of the model.
 * @internal
 */
export const allFaces = (model: Model) => query(model).faceIds();
