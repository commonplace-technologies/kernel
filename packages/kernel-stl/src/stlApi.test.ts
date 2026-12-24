/**
 * The STL package's surface (`stlApi.ts`): a mesh read into kernel bodies
 * with fitted faces, the triangles kept as they are on request, and the
 * refusals said in sentences.
 */
import { describe, expect, it } from 'vitest';
import { kernelQuery, loadMassProperties } from '../../kernel/src/core/half-edge/KernelQuery';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readFileSync } from 'node:fs';
import { readStl, writeStl } from './stlApi';
import { readStep } from '../../kernel-step/src/stepApi';
import { binaryStl, box, cylinder, sphere, torus } from './stlShapes.testutil';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';
import { flatFaceNormal } from '../../kernel/src/core/half-edge/FaceRegion';

/** Triangles in an STL file, binary or ASCII. */
const trianglesIn = (bytes: Uint8Array): number => (new TextDecoder().decode(bytes.slice(0, 6)) === 'solid '
    ? new TextDecoder().decode(bytes).match(/facet normal/g)?.length ?? 0
    : new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true));

type Tri = Parameters<typeof binaryStl>[0][number];

/** The same triangles as ASCII STL, each number printed by `print`. */
const asciiStl = (tris: Tri[], print: (x: number) => string = String): Uint8Array => {
    const lines = ['solid part'];
    for (const t of tris) {
        lines.push('  facet normal 0 0 0', '    outer loop');
        for (const p of t) lines.push(`      vertex ${p.map(print).join(' ')}`);
        lines.push('    endloop', '  endfacet');
    }
    lines.push('endsolid part');
    return new TextEncoder().encode(lines.join('\n'));
};

const volumeOf = async (bytes: Uint8Array, options: Parameters<typeof readStl>[1] = {}) => {
    const r = await readStl(bytes, options);
    if (!r.ok) throw new Error(r.error.message);
    await loadMassProperties();
    let volume = 0;
    for (const b of r.bodies) {
        expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
        volume += kernelQuery(meshOf(b.model))?.massProperties()?.volume ?? 0;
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
        expect(r.report.moved).toBeLessThanOrEqual(r.tolerance);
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
        const { volume } = await volumeOf(binaryStl(box([0, 0, 0], [1, 2, 3])), { units: 'in' });
        expect(volume / (6 * 0.0254 ** 3) - 1).toBeCloseTo(0, 9);
    });

    it('keeps the triangles when fitting is off', async () => {
        const { r, volume } = await volumeOf(binaryStl(cylinder(10, 50)), { fit: false });
        expect(r.report.built.curved).toBe(0);
        expect(r.report.unfitted[0].reason).toBe('Fitting was turned off.');
        expect(r.report.bodies.map((b) => b.fitted)).toEqual([false]);
        // The prism the facets enclose.
        const prism = 0.5 * 32 * Math.sin((2 * Math.PI) / 32) * 0.01 * 0.01 * 0.05;
        expect(volume / prism - 1).toBeCloseTo(0, 6);
    });

    // A small part far from the origin keeps its shape: the weld is the rounding at the part's own size,
    // not at its distance from the origin, and an ASCII file's doubles are read as doubles.
    it('keeps a small part fifty meters out, binary and ASCII', async () => {
        const far = cylinder(0.08, 1).map((t) => t.map(([x, y, z]) => [x, y + 50_000, z] as Tri[number]));
        for (const bytes of [binaryStl(far), asciiStl(far)]) {
            const { r, volume } = await volumeOf(bytes, { fit: false });
            if (!r.ok) throw new Error(r.error.message);
            expect(r.report.degenerate).toBe(0);
            expect(r.report.closedComponentCount).toBe(1);
            const prism = 0.5 * 32 * Math.sin((2 * Math.PI) / 32) * 0.08e-3 * 0.08e-3 * 1e-3;
            expect(Math.abs(volume / prism - 1)).toBeLessThan(1e-2);
        }
    });

    it('refuses what is not an STL file, with a sentence', async () => {
        const r = await readStl(new TextEncoder().encode('not a mesh'));
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.error.code).toBe('unreadable');
            expect(r.error.message.length).toBeGreaterThan(10);
        }
    });
});

describe('readStl: caps', () => {
    it('reads a T-junction filled by a cap, its corner where three faces meet, as exact faces', async () => {
        // A block 20 x 10 mm whose top is flat on the left half and rises toward the back on the right, a
        // triangular step between them at x = 10. The front's top edge runs straight from a to b; the two tops
        // meet it at m, between. An exporter's triangle of no width, its corners a, b and m in a row to a
        // nanometer, fills the gap: whichever face it joins, that face's outline runs out along the edge and
        // back, a fold no face may have.
        const P = (x: number, y: number, z: number): Tri[number] => [x, y, z];
        const a = P(0, 0, 10), m = P(10, 1e-9, 10), b = P(20, 0, 10), dl = P(0, 10, 10), ml = P(10, 10, 10), mr = P(10, 10, 12), c = P(20, 10, 12);
        const fan = (pts: Tri[number][]): Tri[] => pts.slice(1, -1).map((_, i) => [pts[0], pts[i + 1], pts[i + 2]]);
        const tris: Tri[] = [
            ...fan([a, m, ml, dl]), ...fan([m, b, c, mr]), [m, mr, ml], [a, b, m],
            ...fan([P(0, 0, 0), P(20, 0, 0), b, a]),
            ...fan([P(0, 0, 0), P(0, 10, 0), P(20, 10, 0), P(20, 0, 0)]),
            ...fan([P(0, 0, 0), a, dl, P(0, 10, 0)]),
            ...fan([P(20, 0, 0), P(20, 10, 0), c, b]),
            ...fan([ml, mr, c, P(20, 10, 0), P(0, 10, 0), dl]),
        ];
        const { r, volume } = await volumeOf(asciiStl(tris));
        expect(r.ok && r.report.unfitted).toEqual([]);
        expect(r.ok && r.report.faces).toMatchObject({ plane: 8, facet: 0 });
        expect(volume / 2.1e-6 - 1).toBeCloseTo(0, 6);
    });
});

describe('readStl: printed precision', () => {
    it('fits a block printed to six digits at that precision: one flat face a side', async () => {
        // A block 60 x 40 x 10 mm, turned 0.3 rad and set away from the origin, its sides each a grid of triangles,
        // printed to six significant digits as OpenSCAD writes ASCII STL: every corner off its true point by up to
        // half a unit in the sixth digit, several times float32's rounding there. Fitted at float32's, each side
        // came in as several planes.
        const [c, s] = [Math.cos(0.3), Math.sin(0.3)];
        const at = (x: number, y: number, z: number): Tri[number] => [100 + c * x - s * y, 150 + s * x + c * y, -70 + z];
        const quad = (o: number[], u: number[], v: number[], nu: number, nv: number): Tri[] => {
            const p = (i: number, j: number) => at(o[0] + (u[0] * i) / nu + (v[0] * j) / nv, o[1] + (u[1] * i) / nu + (v[1] * j) / nv, o[2] + (u[2] * i) / nu + (v[2] * j) / nv);
            const out: Tri[] = [];
            for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) out.push([p(i, j), p(i + 1, j), p(i + 1, j + 1)], [p(i, j), p(i + 1, j + 1), p(i, j + 1)]);
            return out;
        };
        const tris: Tri[] = [
            ...quad([0, 0, 0], [0, 40, 0], [60, 0, 0], 4, 6), ...quad([0, 0, 10], [60, 0, 0], [0, 40, 0], 6, 4),
            ...quad([0, 0, 0], [60, 0, 0], [0, 0, 10], 6, 2), ...quad([60, 40, 0], [-60, 0, 0], [0, 0, 10], 6, 2),
            ...quad([0, 40, 0], [0, -40, 0], [0, 0, 10], 4, 2), ...quad([60, 0, 0], [0, 40, 0], [0, 0, 10], 4, 2),
        ];
        const { r, volume } = await volumeOf(asciiStl(tris, (x) => x.toPrecision(6)));
        expect(r.ok && r.report.unfitted).toEqual([]);
        expect(r.ok && r.report.faces).toMatchObject({ plane: 6, facet: 0 });
        expect(volume / 24e-6 - 1).toBeCloseTo(0, 4);
        for (const b of r.ok ? r.bodies : []) {
            const mesh = meshOf(b.model);
            for (const f of mesh.faces.values()) expect(flatFaceNormal(mesh, f)).not.toBeNull();
        }
    });
    it('fits a cylinder printed to six digits as one cylinder and two caps', async () => {
        // Fitted at float32's rounding, it came in as 12 cylinders and 26 planes.
        const tris = cylinder(10, 20, 64, 4).map((t) => t.map(([x, y, z]) => [150 + x, 150 + y, z - 70] as Tri[number]) as Tri);
        const { r, volume } = await volumeOf(asciiStl(tris, (x) => x.toPrecision(6)));
        expect(r.ok && r.report.unfitted).toEqual([]);
        expect(r.ok && r.report.faces).toMatchObject({ plane: 2, cylinder: 1, facet: 0 });
        expect(volume).toBeGreaterThan(0);
    });
});

describe('writeStl', () => {
    it('writes a fitted cylinder that reads back as the same cylinder, binary and ASCII', async () => {
        const first = await volumeOf(binaryStl(cylinder(10, 50)));
        for (const ascii of [false, true]) {
            const w = writeStl(first.r.ok ? first.r.bodies : [], { ascii });
            expect(w.ledger.filter((e) => e.effect === 'lost' && e.subject === 'faces')).toEqual([]);
            expect(trianglesIn(w.bytes)).toBeGreaterThan(32);
            // The ledger says what STL could not hold, and leaves out no face.
            expect(w.ok).toBe(true);
            expect(w.ledger.map((e) => [e.effect, e.subject])).toEqual([['changed', 'faces'], ['lost', 'surfaces'], ['kept', 'units']]);
            expect(w.ledger[0].detail).toBe(`Written as ${trianglesIn(w.bytes)} triangles; curved faces lie within the chord tolerance of their surfaces.`);
            expect(w.ledger[2].detail).toBe('Lengths are written in millimeters.');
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
        const moved = writeStl(bodies.map((b) => ({ model: b.model, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1] })), { units: 'm' });
        const view = new DataView(moved.bytes.buffer);
        expect(trianglesIn(moved.bytes)).toBe(12);
        for (let t = 0; t < 12; t++) for (let k = 0; k < 3; k++) expect(view.getFloat32(84 + 50 * t + 12 + 12 * k, true)).toBeGreaterThanOrEqual(1 - 1e-6);
        const back = await volumeOf(moved.bytes, { units: 'm' });
        // Float32 at 1 m holds a millimeter part to about 6e-8 m: a few parts in 1e5 of its volume.
        expect(back.volume / 6e-9 - 1).toBeCloseTo(0, 3);
        const cyl = await volumeOf(binaryStl(cylinder(10, 50)));
        const coarse = trianglesIn(writeStl(cyl.r.ok ? cyl.r.bodies : []).bytes);
        const fine = trianglesIn(writeStl(cyl.r.ok ? cyl.r.bodies : [], { maxDeviation: 0.001 }).bytes);
        expect(fine).toBeGreaterThan(coarse);
    });

    it('writes a body placed by a mirror right side out', async () => {
        // Found by the STL round-trip property (tests/core/tests/fuzz/format-round-trip): a mirroring placement wrote
        // every triangle inside out, and the file enclosed a negative volume.
        const first = await volumeOf(binaryStl(box([0, 0, 0], [1, 2, 3])));
        const bodies = first.r.ok ? first.r.bodies : [];
        const mirrored = writeStl(bodies.map((b) => ({ model: b.model, matrix: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })), { units: 'mm' });
        const view = new DataView(mirrored.bytes.buffer);
        let volume = 0;
        for (let t = 0; t < trianglesIn(mirrored.bytes); t++) {
            const p = [0, 1, 2].map((k) => [0, 1, 2].map((i) => view.getFloat32(84 + 50 * t + 12 + 12 * k + 4 * i, true)));
            volume += (p[0][0] * (p[1][1] * p[2][2] - p[1][2] * p[2][1]) - p[0][1] * (p[1][0] * p[2][2] - p[1][2] * p[2][0]) + p[0][2] * (p[1][0] * p[2][1] - p[1][1] * p[2][0])) / 6;
        }
        expect(volume).toBeCloseTo(6, 4);
        expect((await volumeOf(mirrored.bytes)).volume / first.volume).toBeCloseTo(1, 6);
    });

    it('writes a file that closes where the body does, curved edges included', async () => {
        // Each face drawn on its own samples a curved edge its own way: the two faces of the edge part, and the
        // file has cracks. Drawn over one sampling of the edges, the faces meet on the same points.
        for (const name of ['box-cross-holes', 'box-filleted', 'cone-frustum', 'slanted-hole', 'torus-half']) {
            const read = await readStep(readFileSync(`test-models/import/step/occt/${name}.step`));
            if (!read.ok) throw new Error(read.error.message);
            for (const maxDeviation of [undefined, 0.01]) {
                const w = writeStl(read.bodies, maxDeviation === undefined ? {} : { maxDeviation });
                const again = await readStl(w.bytes, { fit: false });
                expect(again.ok && [name, again.report.closedComponentCount, again.report.componentCount]).toEqual([name, 1, 1]);
            }
        }
    }, 60_000);
});
