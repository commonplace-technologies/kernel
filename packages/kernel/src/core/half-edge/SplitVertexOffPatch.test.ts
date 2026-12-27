/**
 * `tolerateCornersOffRails`: a ruled face the imprint carries by value as
 * a `trimmed-rail` keeps a corner a rounding off its rails as a tolerant
 * vertex (ABC 00060088).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCurvedPolygonPrismShell } from './CuboidBuilder';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { EdgeCurveJSON } from './EdgeCurve';
import type { TrimmedRailFaceSurface } from './FaceSurface';
import { railEndBand, railPairOfFace } from './RailPairOfFace';
import { hasRails } from './FaceSurface';
import { cloneRailPair, projectToRailPair, railPairScale } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { tolerateCornersOffRails } from './SplitVertexOffPatch';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { splitEdgeForImprint } from './Imprint';
import { mayBorderTolerantEdge, setEdgeTolerance } from './ToleranceOps';

/** The rounding bands a corner may stand off its rails by (`CORNER_ROUNDING_BANDS`). */
const CORNER_BANDS = 2;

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

describe('tolerateCornersOffRails at a rail end', () => {
    // ABC 0007 00077020: a cylinder wall's arcs end a few 1e-11 off their
    // vertices, inside rule 31's band (read over the arc's whole circle),
    // past the rounding bands; such a corner is held, not left off.
    it('gives a corner at a rail end, off within rule 31 band, its standoff', () => {
        const { face, s, band } = wall(100);
        const was = face.surface;
        if (!hasRails(was)) throw new Error('not a rail face');
        const allowance = Math.min(railEndBand(was.railA), railEndBand(was.railB));
        expect(allowance).toBeGreaterThan(1.1 * CORNER_BANDS * band);
        const v = nudge(face, 0.5 * (allowance + CORNER_BANDS * band));
        const d = projectToRailPair(s.rails, v.position).dist;
        expect(d).toBeGreaterThan(CORNER_BANDS * band);
        tolerateCornersOffRails(face, s);
        expect(v.tol).toBe(d);
    });

    it('still leaves a corner further off than that band', () => {
        const { face, s } = wall(100);
        const was = face.surface;
        if (!hasRails(was)) throw new Error('not a rail face');
        const v = nudge(face, 4 * Math.max(railEndBand(was.railA), railEndBand(was.railB)));
        tolerateCornersOffRails(face, s);
        expect(v.tol).toBeUndefined();
    });
});

/**
 * A cut across a tolerant edge ends on the patch beside it, which the edge
 * may leave by more than its tolerance. A wall built on the edge as its
 * rail borders the pieces that run to that point (ABC 00064677).
 */
describe('a tolerant rail split beside its curve', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); });

    for (const k of [1, 1e-2, 100]) {
        it(`gives both pieces the distance as their tolerance (scale ${k})`, () => {
            // A block whose one side bulges out along a cubic.
            const at = (x: number, y: number): [number, number, number] => [k * x, k * y, 0];
            const mesh = new HalfEdgeMesh();
            const side: EdgeCurveJSON = { type: 'rational-bezier-cubic', controls: [at(0, 0), at(0.3, -0.5), at(0.8, -0.3), at(1, 0)], weights: [1, 1, 1, 1] };
            addCurvedPolygonPrismShell(mesh, [at(0, 0), at(1, 0), at(1, 1), at(0, 1)].map((p) => new Vector3(...p)), [side, { type: 'line' }, { type: 'line' }, { type: 'line' }], k);
            const face = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled' && mesh.getFaceHalfEdges(f, 'outer').some((h) => h.curve.type !== 'line'))!;
            const s: TrimmedRailFaceSurface = { kind: 'trimmed-rail', rails: cloneRailPair(railPairOfFace(face)!.rails), sourceKind: 'ruled' };
            const band = TOLERANCES.railSurfaceIncidenceRel * railPairScale(s.rails);
            face.surface = s;
            const rail = mesh.getFaceHalfEdges(face, 'outer').find((h) => h.curve.type !== 'line')!;
            setEdgeTolerance(rail, 10 * band);
            expect(mayBorderTolerantEdge(mesh, rail)).toBe(true);
            const p = sampleHalfEdgeUniform(rail, 3)[1].clone();
            p.y -= 40 * band;
            const v = splitEdgeForImprint(mesh, rail, p);
            const pieces = mesh.getFaceHalfEdges(face, 'outer').filter((h) => h.curve.type !== 'line' && (h.vertex === v || h.twin!.vertex === v));
            expect(pieces).toHaveLength(2);
            for (const h of pieces) {
                expect(h.tol! / band).toBeGreaterThan(30);
                expect(h.tol! / band).toBeLessThan(40.01);
                expect(mayBorderTolerantEdge(mesh, h)).toBe(true);
            }
        });
    }
});
