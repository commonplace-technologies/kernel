/**
 * A solid touching the inside of the other's face along a line, from one
 * side (`ImprintLineContact`): a quarter cylinder lying in a box, its flat
 * wall up to the box's top. The imprint used to leave the line on the top
 * face as a loose wire and refuse (`imprint:invalid`); the BSP fallback's
 * union then changed with the operand order (fuzz hunt 4293349a53).
 *
 * The touch is kept and never shared, as at a point (decided 2026-12-09):
 * where the result keeps surface on both sides of the line, each solid
 * keeps its own surface there, and the face the line lies in gets no edge
 * along it (#627).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { draw } from '../../kernel';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { findDisjointFaceShells } from '../half-edge/DisjointShells';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadExactBooleanEngine, meshDifference, meshIntersection, meshUnion } from './MeshBoolean';
import { meshVerbContext } from '../kernelApi';

type P3 = [number, number, number];

async function box(corners: [P3, P3, P3, P3] = [[0, 0, 1], [1.5, 0, 1], [1.5, 1.5, 1], [0, 1.5, 1]], height = 0.5): Promise<HalfEdgeMesh> {
    const m = new HalfEdgeMesh();
    const r = await draw.cuboid(meshVerbContext(m), { base: { kind: 'rectangle', corners }, height });
    expect(r.ok).toBe(true);
    return m;
}

/** A quarter of a cylinder of radius 0.5 about the y axis through (0.5, ·, 1), from y = 0.5 to 1: its flat wall x = 0.5 reaches the box's top. */
async function quarterCylinder(): Promise<HalfEdgeMesh> {
    const m = new HalfEdgeMesh();
    const center: P3 = [0.5, 0.5, 1];
    const r = await draw.cuboid(meshVerbContext(m), { base: { kind: 'sector', center, rim: [0.5, 0.5, 1.5], normal: [0, 1, 0], sweep: Math.PI / 2 }, height: 0.5 });
    expect(r.ok).toBe(true);
    return m;
}

/** A cylinder of radius 1 about the z axis, from z = 0 to 3. */
async function cylinder(): Promise<HalfEdgeMesh> {
    const m = new HalfEdgeMesh();
    const r = await draw.cuboid(meshVerbContext(m), { base: { kind: 'sector', center: [0, 0, 0], rim: [1, 0, 0], normal: [0, 0, 1], sweepDegrees: 360 }, height: 3 });
    expect(r.ok).toBe(true);
    return m;
}

const OPTS = { exactFirst: true, refitCurvedFaces: true } as const;

describe('a solid touching a face along a line inside it', () => {
    beforeAll(async () => { await loadExactBooleanEngine(); });

    it('unites and intersects exactly, in either order', async () => {
        const [a, b] = [await box(), await quarterCylinder()];
        const quarter = computeSignedVolume(b);
        for (const [x, y] of [[a, b], [b, a]]) {
            const u = meshUnion(x, y, OPTS);
            expect(u.ok && u.engine?.used).toBe('exact');
            if (u.ok) expect(computeSignedVolume(u.mesh)).toBeCloseTo(1.125, 9);
            const i = meshIntersection(x, y, OPTS);
            expect(i.ok && i.engine?.used).toBe('exact');
            if (i.ok) expect(computeSignedVolume(i.mesh)).toBeCloseTo(quarter, 9);
        }
    });

    it('cuts a groove up from the bottom whose edge touches the top along the line, the touch unshared', async () => {
        const [a, b] = [await box(), await quarterCylinder()];
        const d = meshDifference(a, b, OPTS);
        expect(d.ok && d.engine?.used).toBe('exact');
        if (!d.ok) return;
        expect(computeSignedVolume(d.mesh)).toBeCloseTo(1.125 - computeSignedVolume(b), 9);
        expect(validateMesh(d.mesh)).toEqual([]);
        // One shell, the groove's edge on the top face but no edge of it: the top keeps one loop.
        expect(findDisjointFaceShells(d.mesh)).toHaveLength(1);
        const top = [...d.mesh.faces.values()].filter((f) => d.mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1.5) < 1e-9));
        expect(top).toHaveLength(1);
        expect(top[0].innerLoops ?? []).toHaveLength(0);
        expect(d.mesh.getFaceVertices(top[0])).toHaveLength(4);
    });

    it("unites a box whose edge lies 7e-7 into a cylinder's wall: two solids touching along the line, in either order", async () => {
        // The box's corner edge, from z = 1 to 2, lies along the wall a
        // radian round from its seam, its two sides leaving the wall at 45
        // degrees (fuzz hunt 4293349a53, run 70: refused in one order, the
        // fallback's answer in the other).
        const e = 1 - 7e-7;
        const s = 0.5;
        const [c, n] = [Math.cos(1), Math.sin(1)];
        const at = (out: number, along: number): P3 => [(e + out) * c - along * n, (e + out) * n + along * c, 1];
        const [a, b] = [await box([at(0, 0), at(s, -s), at(2 * s, 0), at(s, s)], 1), await cylinder()];
        const want = computeSignedVolume(a) + computeSignedVolume(b);
        for (const [x, y] of [[a, b], [b, a]]) {
            const u = meshUnion(x, y, OPTS);
            expect(u.ok && u.engine?.used).toBe('exact');
            if (!u.ok) continue;
            expect(computeSignedVolume(u.mesh)).toBeCloseTo(want, 6);
            expect(validateMesh(u.mesh)).toEqual([]);
            expect(findDisjointFaceShells(u.mesh)).toHaveLength(2);
            // The wall keeps its one loop: no edge where the box touches it.
            expect(u.mesh.faces.size).toBe(6 + 3);
            expect(u.mesh.vertices.size).toBe(8 + 2);
        }
    });
});
