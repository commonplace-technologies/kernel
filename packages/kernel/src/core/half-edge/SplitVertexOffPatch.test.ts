/**
 * `tolerateCornersOffRails`: a ruled face the imprint carries by value as
 * a `trimmed-rail` keeps a corner a rounding off its rails as a tolerant
 * vertex (ABC 00060088).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCurvedPolygonPrismShell } from './CuboidBuilder';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { EdgeCurveJSON } from './EdgeCurve';
import type { TrimmedRailFaceSurface } from './FaceSurface';
import { railPairOfFace } from './RailPairOfFace';
import { cloneRailPair, projectToRailPair, railPairScale } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { tolerateCornersOffRails } from './SplitVertexOffPatch';

/** A round prism of three 120° walls, `k` across; one ruled wall and its trimmed-rail surface. */
function wall(k: number): { face: Face; s: TrimmedRailFaceSurface; band: number } {
    const corners: Vector3[] = [];
    const curves: EdgeCurveJSON[] = [];
    for (let i = 0; i < 3; i++) {
        const a = (2 * Math.PI * i) / 3;
        corners.push(new Vector3(k * Math.cos(a), k * Math.sin(a), 0));
        curves.push({ type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: k, startAngle: a, sweepAngle: (2 * Math.PI) / 3, refAxis: [1, 0, 0] });
    }
    const mesh = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(mesh, corners, curves, 2 * k);
    const face = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled')!;
    const s: TrimmedRailFaceSurface = { kind: 'trimmed-rail', rails: cloneRailPair(railPairOfFace(face)!.rails), sourceKind: 'ruled' };
    return { face, s, band: TOLERANCES.railSurfaceIncidenceRel * railPairScale(s.rails) };
}

/** The corner at the start of the face's outer loop, moved out radially by `d`. */
function nudge(face: Face, d: number) {
    const v = face.outerLoop!.vertex;
    const p = v.position;
    p.add(new Vector3(p.x, p.y, 0).setLength(d));
    return v;
}

describe('tolerateCornersOffRails', () => {
    for (const k of [1, 1e-2, 100]) {
        it(`gives a corner a rounding off the rails its standoff (scale ${k})`, () => {
            const { face, s, band } = wall(k);
            const v = nudge(face, 1.05 * band);
            const d = projectToRailPair(s.rails, v.position).dist;
            expect(d).toBeGreaterThan(band);
            expect(tolerateCornersOffRails(face, s)).toBe(s);
            expect(v.tol).toBe(d);
        });
    }

    it('leaves a corner further off than rounding', () => {
        const { face, s, band } = wall(1);
        const v = nudge(face, 5 * band);
        tolerateCornersOffRails(face, s);
        expect(v.tol).toBeUndefined();
    });

    it('leaves the corners of a face already trimmed', () => {
        const { face, s, band } = wall(1);
        const v = nudge(face, 1.05 * band);
        face.surface = s;
        tolerateCornersOffRails(face, s);
        expect(v.tol).toBeUndefined();
    });
});
