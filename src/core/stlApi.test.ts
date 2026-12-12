/**
 * The STL package's surface (`stlApi.ts`): a mesh read into kernel bodies
 * with fitted faces, the triangles kept as they are on request, and the
 * refusals said in sentences.
 */
import { describe, expect, it } from 'vitest';
import { kernelQuery, loadMassProperties } from './half-edge/KernelQuery';
import { validateMesh } from './half-edge/MeshValidator';
import { readStl, writeStl } from './stlApi';
import { binaryStl, box, cylinder, sphere, torus } from './io/stl/stlShapes.testutil';

type Tri = Parameters<typeof binaryStl>[0][number];

/** The same triangles as ASCII STL. */
const asciiStl = (tris: Tri[]): Uint8Array => {
    const lines = ['solid part'];
    for (const t of tris) {
        lines.push('  facet normal 0 0 0', '    outer loop');
        for (const p of t) lines.push(`      vertex ${p[0]} ${p[1]} ${p[2]}`);
        lines.push('    endloop', '  endfacet');
    }
    lines.push('endsolid part');
    return new TextEncoder().encode(lines.join('\n'));
};

const volumeOf = async (bytes: Uint8Array, options: Parameters<typeof readStl>[1] = {}) => {
    const r = await readStl(bytes, options);
    if (!r.ok) throw new Error(r.message);
    await loadMassProperties();
    let volume = 0;
    for (const b of r.bodies) {
        expect(validateMesh(b.mesh, '+1', { expectClosed: true })).toEqual([]);
        volume += kernelQuery(b.mesh)?.massProperties()?.volume ?? 0;
    }
    return { r, volume };
};

describe('readStl', () => {
    it('reads a faceted cylinder back as an exact one, in meters', async () => {
        // 20 mm across, 50 mm tall, in 32 facets.
        const { r, volume } = await volumeOf(binaryStl(cylinder(10, 50)));
        expect(r.report.faces).toMatchObject({ plane: 2, cylinder: 1, facet: 0 });
        expect(r.report.built.curved).toBeGreaterThan(0);
        // The exact cylinder, not the 32-sided prism the facets enclose.
        expect(volume / (Math.PI * 0.01 * 0.01 * 0.05) - 1).toBeCloseTo(0, 6);
        // Said to be fitted, and within what.
        expect(r.report.bodies).toEqual([{ bodyId: r.bodies[0].id, fitted: true, tolerance: r.tolerance }]);
    });

    it('reads ASCII as binary, and spheres and tori as whole solids', async () => {
        const s = await volumeOf(asciiStl(sphere(10)));
        expect(s.r.report.faces.sphere).toBe(1);
        expect(s.volume / ((4 / 3) * Math.PI * 0.01 ** 3) - 1).toBeCloseTo(0, 6);
        const t = await volumeOf(binaryStl(torus(20, 5)));
        expect(t.r.report.faces.torus).toBe(1);
        expect(t.volume / (2 * Math.PI ** 2 * 0.02 * 0.005 ** 2) - 1).toBeCloseTo(0, 6);
    });

    it('takes the unit it is given', async () => {
        const { volume } = await volumeOf(binaryStl(box([0, 0, 0], [1, 2, 3])), { unit: 'in' });
        expect(volume / (6 * 0.0254 ** 3) - 1).toBeCloseTo(0, 9);
    });

    it('keeps the triangles when fitting is off', async () => {
        const { r, volume } = await volumeOf(binaryStl(cylinder(10, 50)), { fit: false });
        expect(r.report.built.curved).toBe(0);
        expect(r.report.unfitted[0].reason).toBe('fitting was turned off');
        expect(r.report.bodies.map((b) => b.fitted)).toEqual([false]);
        // The prism the facets enclose.
        const prism = 0.5 * 32 * Math.sin((2 * Math.PI) / 32) * 0.01 * 0.01 * 0.05;
        expect(volume / prism - 1).toBeCloseTo(0, 6);
    });

    it('refuses what is not an STL file, with a sentence', async () => {
        const r = await readStl(new TextEncoder().encode('not a mesh'));
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.code).toBe('unreadable');
            expect(r.message.length).toBeGreaterThan(10);
        }
    });
});

describe('writeStl', () => {
    it('writes a fitted cylinder that reads back as the same cylinder, binary and ASCII', async () => {
        const first = await volumeOf(binaryStl(cylinder(10, 50)));
        for (const ascii of [false, true]) {
            const w = writeStl(first.r.ok ? first.r.bodies : [], { ascii });
            expect(w.skippedFaces).toBe(0);
            expect(w.triangles).toBeGreaterThan(32);
            if (ascii) expect(new TextDecoder().decode(w.bytes.slice(0, 6))).toBe('solid ');
            const again = await volumeOf(w.bytes);
            expect(again.r.report.faces).toMatchObject({ plane: 2, cylinder: 1, facet: 0 });
            expect(again.volume / first.volume - 1).toBeCloseTo(0, 6);
        }
    });

    it('writes in the unit asked for, where each body stands, and keeps a tighter chord', async () => {
        const first = await volumeOf(binaryStl(box([0, 0, 0], [1, 2, 3])));
        const bodies = first.r.ok ? first.r.bodies : [];
        // Moved 1 m along x, written in meters.
        const moved = writeStl(bodies.map((b) => ({ mesh: b.mesh, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1] })), { unit: 'm' });
        const view = new DataView(moved.bytes.buffer);
        expect(moved.triangles).toBe(12);
        for (let t = 0; t < 12; t++) for (let k = 0; k < 3; k++) expect(view.getFloat32(84 + 50 * t + 12 + 12 * k, true)).toBeGreaterThanOrEqual(1 - 1e-6);
        const back = await volumeOf(moved.bytes, { unit: 'm' });
        // Float32 at 1 m holds a millimeter part to about 6e-8 m: a few parts in 1e5 of its volume.
        expect(back.volume / 6e-9 - 1).toBeCloseTo(0, 3);
        const cyl = await volumeOf(binaryStl(cylinder(10, 50)));
        const coarse = writeStl(cyl.r.ok ? cyl.r.bodies : []).triangles;
        const fine = writeStl(cyl.r.ok ? cyl.r.bodies : [], { maxDeviation: 0.001 }).triangles;
        expect(fine).toBeGreaterThan(coarse);
    });
});
