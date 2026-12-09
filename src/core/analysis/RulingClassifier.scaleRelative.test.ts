/**
 * ADR-083 Phase 2, Wave 1 — `classifyRuling`'s length comparisons (offset
 * drift, a degenerate span, apex agreement) are relative to the rails' own
 * extent; its ratio comparisons stay dimensionless. A face is classified
 * the same at 2 mm, unit and 100 m scale.
 *
 * Before: the apex band was an absolute 1e-3 — a quarter-cone twisted so
 * its rulings miss a common apex by 5% of the model read `converging` at
 * 2 mm, and one whose rulings miss by 1e-4 of the model read `general` at
 * 100 m.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { classifyRuling } from './RulingClassifier';
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { isRuledSurface } from '../half-edge/FaceSurface';

/** A bare half-edge carrying `curve` from `from` to `to` (what sampling reads). */
function railEdge(from: Vector3, to: Vector3, curve: ArcCurve): HalfEdge {
    const he = { id: 'r', vertex: { position: to }, curve } as unknown as HalfEdge;
    he.twin = { id: 'rt', vertex: { position: from }, twin: he, curve } as unknown as HalfEdge;
    return he;
}

/** A horizontal arc of radius `r` at height `z`, from angle `a0` sweeping `sweep`. */
function arcRail(r: number, z: number, a0: number, sweep: number): HalfEdge {
    const at = (a: number) => new Vector3(r * Math.cos(a), r * Math.sin(a), z);
    return railEdge(at(a0), at(a0 + sweep), {
        type: 'arc', center: new Vector3(0, 0, z), normal: new Vector3(0, 0, 1),
        radius: r, startAngle: a0, sweepAngle: sweep, refAxis: new Vector3(1, 0, 0),
    });
}

/**
 * A quarter frustum of a cone (apex on +Z) with base radius `s`, top radius
 * `s/2` at height `s`, its top rail turned by `twist` about the axis.
 */
function quarterCone(s: number, twist: number): Face {
    const railA = arcRail(s, 0, 0, Math.PI / 2);
    const railB = arcRail(0.5 * s, s, Math.PI / 2 + twist, -Math.PI / 2);
    return { surface: { kind: 'ruled', railA, railB } } as unknown as Face;
}

/** Half-disk digon (radius `s`) extruded by `distance`, optionally tapered. */
function extrudedHalfDisk(s: number, distance: number, taper?: number): { mesh: HalfEdgeMesh; ruled: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(-s, 0, 0));
    const v2 = mesh.addVertex(new Vector3(s, 0, 0));
    mesh.makeFaceEdge(v1, v2);
    mesh.makeArcEdge(v1, v2, {
        type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: s,
        startAngle: Math.PI, sweepAngle: -Math.PI, refAxis: new Vector3(1, 0, 0),
    }, false, true);
    const digon = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === 2)!;
    mesh.extrudeFace(digon, distance, undefined, taper);
    const ruled = [...mesh.faces.values()].find((f) => isRuledSurface(f.surface))!;
    return { mesh, ruled };
}

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('classifyRuling at %s scale behaves as at unit scale', (_label, s) => {
    it('an extruded wall is parallel and validates', () => {
        const { mesh, ruled } = extrudedHalfDisk(s, s);
        expect(classifyRuling(ruled)).toBe('parallel');
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a tapered wall is converging and validates', () => {
        const { mesh, ruled } = extrudedHalfDisk(s, 2 * s, 0.5);
        expect(classifyRuling(ruled)).toBe('converging');
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a quarter cone is converging', () => {
        expect(classifyRuling(quarterCone(s, 0))).toBe('converging');
    });

    it('a quarter cone twisted so its rulings miss the apex by ~5% of the model is general', () => {
        expect(classifyRuling(quarterCone(s, 0.05))).toBe('general');
    });

    it('a quarter cone twisted by 1e-4 rad (apex spread ~1e-4 of the model) is still converging', () => {
        expect(classifyRuling(quarterCone(s, 1e-4))).toBe('converging');
    });
});
