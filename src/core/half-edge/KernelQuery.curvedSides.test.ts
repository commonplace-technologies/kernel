/**
 * `kernelQuery(…).face(id)` and `faceSurface(id)` on faces whose sides
 * are curved, found while building the kernel's MCP server (2026-12-04):
 *
 * 1. a disc bounded by one circle read `area: 0` and `normal: null`
 *    (its outline has one corner);
 * 2. a round sweep's end cap (four arcs) read the area of the square its
 *    corners span, 2/π of the disc's;
 * 3. the flat ends of a developable vault thickened with an Offset wall
 *    (`trimmed-rail` regions of two rails in one plane) read
 *    `flat: false` and a surface of `other`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { kernelQuery, type KernelQuery } from './KernelQuery';
import { draw, meshVerbContext, offset, sweep } from '../kernelApi';
import { makeDevelopable, makeDevelopableParams } from '../verbs/developableVerb';
import { loadKernelParts } from '../kernelPart';
// (Loads the arrangement: a loop an edge closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

async function disc(radius: number): Promise<{ q: KernelQuery; id: string }> {
    const mesh = new HalfEdgeMesh();
    expect((await draw.circle(meshVerbContext(mesh), { center: [0, 0, 0], radius, normal: [0, 0, 1] })).ok).toBe(true);
    const q = kernelQuery(mesh);
    const [id] = q.faceIds();
    return { q, id };
}

// First: `loadKernelParts` below loads the exact measure for the rest of the file.
describe('face reads on curved sides (exact measure not loaded)', () => {
    it('a disc still reads its normal, and its chorded area within 1 %', async () => {
        const { q, id } = await disc(1);
        const f = q.face(id)!;
        expect(f.normal).not.toBeNull();
        // Chorded: a little short of πr².
        expect(f.area!).toBeLessThan(Math.PI);
        expect(f.area! / Math.PI).toBeGreaterThan(0.99);
    });
});

describe('face reads on curved sides (exact measure loaded)', () => {
    beforeAll(() => loadKernelParts());

    it('a disc bounded by one circle has its normal and the area πr²', async () => {
        const { q, id } = await disc(2);
        const f = q.face(id)!;
        expect(f.edgeIds).toHaveLength(1);
        expect(f.flat).toBe(true);
        expect(f.normal).not.toBeNull();
        expect(dot(f.normal!, [0, 0, 1])).toBeCloseTo(1, 12);
        expect(f.area!).toBeCloseTo(Math.PI * 4, 9);
        const s = q.faceSurface(id)!;
        expect(s.kind).toBe('plane');
        if (s.kind === 'plane') expect(dot(s.normal, f.normal!)).toBeCloseTo(1, 12);
    });

    it('faceNormalAt and faceSurface face the way face(id).normal does, on a disc either way up', async () => {
        for (const up of [1, -1]) {
            const mesh = new HalfEdgeMesh();
            expect((await draw.circle(meshVerbContext(mesh), { center: [0, 0, 0], radius: 1, normal: [0, 0, up] })).ok).toBe(true);
            const q = kernelQuery(mesh);
            const [id] = q.faceIds();
            const n = q.face(id)!.normal!;
            const d = q.faceDomain(id)!;
            const at = q.faceNormalAt(id, (d.u[0] + d.u[1]) / 2, (d.v[0] + d.v[1]) / 2)!;
            expect(dot(at, n)).toBeCloseTo(1, 12);
            const s = q.faceSurface(id)!;
            if (s.kind === 'plane') expect(dot(s.normal, n)).toBeCloseTo(1, 12);
        }
    });

    it("a round sweep's end caps (arc sides) read πr², not the square of their corners", async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const r = 0.025;
        await draw.circle(ctx, { center: [0, 0, 0], radius: r, normal: [1, 0, 0] });
        const [profile] = [...mesh.faces.keys()];
        await draw.line(ctx, { points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] });
        const q = kernelQuery(mesh);
        const path = q.edgeIds().filter((e) => q.edge(e)!.wire);
        expect((await sweep(ctx, { profileFaceId: profile, pathEdgeIds: path }, { orientation: 'follow' })).ok).toBe(true);
        const caps = q.faceIds().map((id) => q.face(id)!).filter((f) => f.flat && f.edgeIds.every((e) => q.edge(e)!.curve === 'arc'));
        expect(caps).toHaveLength(2);
        for (const cap of caps) {
            expect(cap.area!).toBeCloseTo(Math.PI * r * r, 12);
            expect(q.faceSurface(cap.id)!.kind).toBe('plane');
        }
        // The two caps face out of the pipe: along -x at the start, +y at the end.
        const normals = caps.map((c) => c.normal!).sort((a, b) => a[1] - b[1]);
        expect(dot(normals[0], [-1, 0, 0])).toBeCloseTo(1, 9);
        expect(dot(normals[1], [0, 1, 0])).toBeCloseTo(1, 9);
    });

    it("a thickened vault's flat ends read flat, with their area, on a plane facing out", async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        // A rail in y = 0 rising to z = 0.75, swept 2 along +y.
        expect((await makeDevelopable(ctx, makeDevelopableParams.parse({
            kind: 'rail',
            rail: [[0, 0, 0], [1, 0, 1], [2, 0, 1], [3, 0, 0]], family: { kind: 'cylindrical', offset: [0, 2, 0] },
        }))).ok).toBe(true);
        const [sheet] = [...mesh.faces.keys()];
        expect((await offset(ctx, { mode: 'wall', faceIds: [sheet], distance: 0.05 })).ok).toBe(true);
        const q = kernelQuery(mesh);
        const ends = q.faceIds().map((id) => q.face(id)!).filter((f) => f.surface === 'trimmed-rail' && f.flat);
        expect(ends).toHaveLength(2);
        for (const end of ends) {
            const s = q.faceSurface(end.id)!;
            expect(s.kind).toBe('plane');
            if (s.kind !== 'plane') continue;
            // In y = 0 facing -y, or in y = 2 facing +y.
            const out = s.origin[1] < 1 ? -1 : 1;
            expect(s.origin[1]).toBeCloseTo(out < 0 ? 0 : 2, 9);
            expect(s.normal[1]).toBeCloseTo(out, 9);
            expect(end.normal![1]).toBeCloseTo(out, 9);
            expect(Math.abs(dot(s.uAxis, s.normal))).toBeLessThan(1e-12);
            expect(Math.abs(dot(s.vAxis, s.normal))).toBeLessThan(1e-12);
            // Stored on rails, it keeps their (u, v); every point of it lies
            // on the plane, and its normal there is the plane's.
            const domain = q.faceDomain(end.id)!;
            expect(domain.space).toBe('uv');
            for (const [a, b] of [[0.2, 0.3], [0.5, 0.5], [0.9, 0.7]]) {
                const u = domain.u[0] + a * (domain.u[1] - domain.u[0]);
                const v = domain.v[0] + b * (domain.v[1] - domain.v[0]);
                const p = q.facePointAt(end.id, u, v)!;
                expect(Math.abs(dot([p[0] - s.origin[0], p[1] - s.origin[1], p[2] - s.origin[2]], s.normal))).toBeLessThan(1e-9);
                expect(dot(q.faceNormalAt(end.id, u, v)!, s.normal)).toBeCloseTo(1, 9);
            }
            // The wall's cross-section: its thickness times the rail's length, near enough.
            const railLength = q.edgeLength(end.edgeIds.find((e) => q.edge(e)!.curve === 'bezier-cubic')!)!;
            expect(end.area! / (0.05 * railLength)).toBeGreaterThan(0.95);
            expect(end.area! / (0.05 * railLength)).toBeLessThan(1.05);
        }
    });
});
