/**
 * A round wall drawn as two arcs is one cylinder in two faces, split along
 * two rulings. Pushing one of them moves it alone: the other stays where
 * it is, and the push steps at each ruling, as beside a flat neighbor in
 * the wall's own plane. This was refused at any distance (#949: DeepCAD
 * 0022-00223102), and pushed in it was rolled back as invalid.
 *
 * Ground truth: the cylinder's volume with half an annulus added or taken.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { draw, offset, unite, validate } from '@commonplace-technologies/kernel';
import { computeMassProperties, meshVerbContext } from '../kernelApi';
import { kernelQuery } from './KernelQuery';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { findSolidShells } from './DisjointShells';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';

const R = 2, H = 3, B = 0.2, A = 0.3;
/** `∫ √(R² − x²) dx`. */
const chord = (x: number): number => (x * Math.sqrt(R * R - x * x) + R * R * Math.asin(x / R)) / 2;
/** The solid to start: the plate, the disk above its top edge, and the tab past the disk's top. */
const START = (6 * (4 - B) + Math.PI * R * R / 2 + B * Math.sqrt(R * R - B * B) + R * R * Math.asin(B / R)
    + 2 * A - (chord(A) - chord(-A) - 1.5 * 2 * A)) * H;
/** `∫ ρ acos(A / ρ) dρ`: the annulus from the ruling at angle 0 round to the tab's side. */
const toTab = (rho: number): number => (rho * rho / 2) * Math.acos(A / rho) - (A / 2) * Math.sqrt(rho * rho - A * A);

async function twoArcCylinder(): Promise<{ mesh: HalfEdgeMesh; halves: string[]; top: string }> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    expect((await draw.arc(ctx, { start: [R, 0, 0], through: [0, R, 0], end: [-R, 0, 0] })).ok).toBe(true);
    expect((await draw.arc(ctx, { start: [-R, 0, 0], through: [0, -R, 0], end: [R, 0, 0] })).ok).toBe(true);
    const q = kernelQuery(mesh);
    const disk = q.faceIds()[0];
    const up = Math.sign(q.face(disk)!.normal![2]) || 1;
    expect((await offset(ctx, { mode: 'push', faceIds: [disk], distance: up * H })).ok).toBe(true);
    // A plate across its foot, joined: the cut walls are read as the
    // cylinder they are, and the arcs' ends are left above the plate (the
    // upper arc runs on into two slivers of the lower one).
    const plate = new HalfEdgeMesh();
    const pc = meshVerbContext(plate);
    expect((await draw.line(pc, { points: [[-3, -B, 0], [3, -B, 0], [3, -4, 0], [-3, -4, 0], [-3, -B, 0]] })).ok).toBe(true);
    const base = kernelQuery(plate).faceIds()[0];
    const pu = Math.sign(kernelQuery(plate).face(base)!.normal![2]) || 1;
    expect((await offset(pc, { mode: 'push', faceIds: [base], distance: pu * H })).ok).toBe(true);
    expect((await unite(ctx, { other: plate })).ok).toBe(true);
    // A tab across the upper arc's top, joined: the upper arc is cut in two.
    const tab = new HalfEdgeMesh();
    const tc = meshVerbContext(tab);
    expect((await draw.line(tc, { points: [[-A, 1.5, 0], [A, 1.5, 0], [A, 2.5, 0], [-A, 2.5, 0], [-A, 1.5, 0]] })).ok).toBe(true);
    const tf = kernelQuery(tab).faceIds()[0];
    const tu = Math.sign(kernelQuery(tab).face(tf)!.normal![2]) || 1;
    expect((await offset(tc, { mode: 'push', faceIds: [tf], distance: tu * H })).ok).toBe(true);
    expect((await unite(ctx, { other: tab })).ok).toBe(true);
    const q2 = kernelQuery(mesh);
    const halves = q2.faceIds().filter((id) => !q2.face(id)!.flat);
    // The upper arc's piece right of the tab (its normal leans to +x).
    const top = halves.find((id) => q2.face(id)!.surface === 'trimmed-rail' && (q2.face(id)!.normal?.[1] ?? 0) > 0.3 && (q2.face(id)!.normal?.[0] ?? 0) > 0.3)!;
    return { mesh, halves, top };
}

beforeAll(async () => {
    await loadKernel();
});

describe('a push of one face of a cylinder drawn as two arcs', () => {
    it('is the upper arc in two pieces and two slivers of the lower one to start', async () => {
        const { mesh, halves, top } = await twoArcCylinder();
        expect(halves).toHaveLength(4);
        expect(top).toBeDefined();
        expect(computeMassProperties(mesh).volume).toBeCloseTo(START, 9);
    });

    it.each([0.5, 1.5, -0.5, -1.5])('by %s steps at both rulings', async (d) => {
        const { mesh, top } = await twoArcCylinder();
        const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [top], distance: d });
        expect(r.ok, JSON.stringify(r.error)).toBe(true);
        expect(validate(mesh, { expectClosed: true }).problems).toEqual([]);
        expect(findSolidShells(mesh).solids).toHaveLength(1);
        const outer = Math.max(R, R + d), inner = Math.min(R, R + d);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(START + Math.sign(d) * (toTab(outer) - toTab(inner)) * H, 9);
    });

    // Two faces of one drawn cylinder, each fitted on its own, agree to the
    // band a re-fit holds a neighbor to, not to the last bit (DeepCAD
    // 0090-00903160: centers 3.7e-9 apart on a part 0.1 across).
    it.each([0.5, -0.5])('by %s steps there too when the slivers were fitted a hair off', async (d) => {
        const { mesh, halves, top } = await twoArcCylinder();
        const off = new Vector3(3e-8, 0, 0);
        for (const id of halves) {
            const f = mesh.faces.get(id)!;
            if (id === top || f.surface.kind !== 'trimmed-rail' || f.surface.rails.railA.type !== 'arc' || f.surface.rails.railB.type !== 'arc') continue;
            const { railA, railB } = f.surface.rails;
            f.surface = { ...f.surface, rails: { railA: { ...railA, center: railA.center.clone().add(off) }, railB: { ...railB, center: railB.center.clone().add(off) } } };
        }
        const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [top], distance: d });
        expect(r.ok, JSON.stringify(r.error)).toBe(true);
        expect(validate(mesh, { expectClosed: true }).problems).toEqual([]);
        const outer = Math.max(R, R + d), inner = Math.min(R, R + d);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(START + Math.sign(d) * (toTab(outer) - toTab(inner)) * H, 6);
    });

    // Past the axis the sweep has no wall to make: the refusal says so,
    // not that the outline holds something an offset cannot carry.
    it('past its axis is refused as past the curve', async () => {
        const { mesh, top } = await twoArcCylinder();
        const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [top], distance: -2.5 });
        expect(r.ok).toBe(false);
        expect(r.error?.message).toMatch(/deeper than the curve of this wall allows/);
    });
});
