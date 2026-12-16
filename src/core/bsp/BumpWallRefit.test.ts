/**
 * ADR-108 K4 — an Offset bump's side wall (rails that are `surface-trim`
 * rims) and its lifted cap come back on their surfaces through a Boolean.
 * They used to bail `source-rails-not-carried` and stay faceted, so a
 * Solidify across a raised circle refused `would-facet`.
 *
 * A solid cylinder carries a developed circle raised (or recessed) off its
 * wall; a slab across the bump cuts the cylinder, the bump's side and its
 * cap. The wall's rims are carried by value (the wall's surface, the
 * developed circle, the offset: `RailTrimRim`), the cap as the wall's rows
 * lifted by the offset.
 *
 * Ground truth is the host's own geometry, never the kernel's development:
 * a point is on the side wall when its radial foot on the cylinder is at
 * unrolled distance `r` from the disc's center and its radial offset is
 * between 0 and `d`; on the cap when its radial offset is `d`. The volume
 * below the slab is closed form (`BumpWallSolids.testutil.volumeBelow`).
 * Three frames: axis-aligned; rotated off-origin; building scale tilted
 * off-origin.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { railPairPoint, type RailPairValue } from '../math/RailPairSurface';
import { meshDifference, meshIntersection } from './MeshBoolean';
import { emptyRefitReport } from './RefitReportStart';
import {
    BUMP_FRAMES,
    bumpedCylinder,
    developedFromCenter,
    signedOffset,
    slabAbove,
    slabBelow,
    volumeBelow,
    type BumpedCylinder,
} from './BumpWallSolids.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

const TIMEOUT = 300_000;

/** The faces of the result on the bump's side wall and on its cap. */
function bumpFaces(c: BumpedCylinder, mesh: HalfEdgeMesh): { walls: Face[]; caps: Face[] } {
    const tol = 1e-9 * c.host.scale;
    const walls: Face[] = [], caps: Face[] = [];
    for (const f of mesh.faces.values()) {
        const vs = mesh.getFaceVertices(f, 'all').map((v) => v.position);
        if (vs.every((p) => Math.abs(signedOffset(c.host, p) - c.d) < tol)) caps.push(f);
        else if (vs.every((p) => Math.abs(developedFromCenter(c, p) - c.r) < tol
            && signedOffset(c.host, p) > Math.min(0, c.d) - tol && signedOffset(c.host, p) < Math.max(0, c.d) + tol)) walls.push(f);
    }
    return { walls, caps };
}

function expectWallSurface(c: BumpedCylinder, rails: RailPairValue): void {
    const tol = 1e-9 * c.host.scale;
    for (let i = 0; i <= 16; i++) {
        const u = i / 16;
        for (const v of [0, 0.25, 0.5, 0.75, 1]) {
            const p = railPairPoint(rails, u, v);
            expect(Math.abs(developedFromCenter(c, p) - c.r)).toBeLessThan(tol);
        }
        // One rail on the wall, the other lifted by `d`.
        const ends = [signedOffset(c.host, railPairPoint(rails, u, 0)), signedOffset(c.host, railPairPoint(rails, u, 1))].sort((a, b) => a - b);
        expect(Math.abs(ends[0] - Math.min(0, c.d))).toBeLessThan(tol);
        expect(Math.abs(ends[1] - Math.max(0, c.d))).toBeLessThan(tol);
    }
}

function expectCapSurface(c: BumpedCylinder, rails: RailPairValue): void {
    const tol = 1e-9 * c.host.scale;
    for (let i = 0; i <= 16; i++) {
        for (const v of [0, 0.3, 0.6, 1]) {
            expect(Math.abs(signedOffset(c.host, railPairPoint(rails, i / 16, v)) - c.d)).toBeLessThan(tol);
        }
    }
}

describe.each(BUMP_FRAMES.map((f, k) => ({ ...f, k })))('ADR-108 K4 — a bump comes back on its surfaces through a Boolean — $name', ({ k }) => {
    it.each([
        { sign: 1 as const, op: 'difference' },
        { sign: -1 as const, op: 'difference' },
        { sign: 1 as const, op: 'intersection' },
    ])('bump $sign, $op with a slab across it: side and cap one face each, nothing faceted, closed-form volume', ({ sign, op }) => {
        const c = bumpedCylinder(k, sign);
        expect(validateMesh(c.mesh, '+1', { expectClosed: true })).toEqual([]);
        const report = emptyRefitReport();
        const r = op === 'difference'
            ? meshDifference(c.mesh, slabAbove(c), { refitCurvedFaces: true, refitReport: report })
            : meshIntersection(c.mesh, slabBelow(c), { refitCurvedFaces: true, refitReport: report });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(JSON.stringify(report.bailed)).toBe('[]');
        expect(report.stillFacetedCount).toBe(0);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        // Base disc, cylinder wall, slab face, bump side, bump cap.
        expect(r.mesh.faces.size).toBe(5);

        const { walls, caps } = bumpFaces(c, r.mesh);
        expect(walls.length).toBe(1);
        expect(caps.length).toBe(1);
        const wall = walls[0], cap = caps[0];
        expect(wall.surface.kind).toBe('trimmed-rail');
        expect(cap.surface.kind).toBe('trimmed-rail');
        if (wall.surface.kind !== 'trimmed-rail' || cap.surface.kind !== 'trimmed-rail') return;
        expect(wall.surface.rails.railA.type).toBe('trim-rim');
        expect(wall.surface.rails.railB.type).toBe('trim-rim');
        expectWallSurface(c, wall.surface.rails);
        expectCapSurface(c, cap.surface.rails);

        // The soup's chords of the R cylinder hold the volume to ~2δ/R.
        const want = volumeBelow(c);
        expect(Math.abs(computeSignedVolume(r.mesh) - want) / want).toBeLessThan(3e-3);
    }, TIMEOUT);

    it('save / load: the carried rims read back to the same surface', () => {
        const c = bumpedCylinder(k, 1);
        const r = meshDifference(c.mesh, slabAbove(c), { refitCurvedFaces: true });
        if (!r.ok) throw new Error('Boolean failed');
        const { walls } = bumpFaces(c, r.mesh);
        const back = new (r.mesh.constructor as new () => HalfEdgeMesh)();
        back.fromJSON(JSON.parse(JSON.stringify(r.mesh.toJSON())));
        expect(validateMesh(back, '+1', { expectClosed: true })).toEqual([]);
        const wall = back.faces.get(walls[0].id)!;
        if (wall.surface.kind !== 'trimmed-rail') throw new Error('not trimmed-rail');
        expectWallSurface(c, wall.surface.rails);
    }, TIMEOUT);
});
