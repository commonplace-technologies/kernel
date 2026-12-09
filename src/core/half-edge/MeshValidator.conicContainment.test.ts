/**
 * Validator rule 8d reads a flat face's arcs and ellipses exactly.
 *
 * A curved outer loop was read through its chord polygon, whose chords run
 * inside each arc by up to the chord sag. A hole coming nearer the rim than
 * that tested "outside": a gear whose tooth tips run 15 µm inside a 28 mm
 * disc (ABC 00060961) was refused, and its shell came in faceted.
 * `ConicLoopContainment.ts` adds the cap between each chord and its arc.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { conicLoopTest } from './ConicLoopContainment';
import { tessellateHalfEdge } from './EdgeTessellation';
import type { EllipseCurve } from './EdgeCurve';

const R = 1;

/**
 * A disc of radius `R` with a star-shaped hole: `teeth` tips at `tip`, roots at half `R`, a tip first. Drawn with
 * its tips well inside, then moved out (drawing reads the rim through its chords too: a follow-up).
 */
function gearInDisc(tip: number, teeth = 12, phase = 0.1): { mesh: HalfEdgeMesh; disc: Face } {
    const mesh = new HalfEdgeMesh();
    const { face: disc } = mesh.makeCircleEdge(new Vector3(), R, new Vector3(0, 0, 1));
    const pts: Vector3[] = [];
    for (let i = 0; i < 2 * teeth; i++) {
        const a = phase + (i * Math.PI) / teeth;
        const r = i % 2 === 0 ? 0.8 * R : R / 2;
        pts.push(new Vector3(r * Math.cos(a), r * Math.sin(a), 0));
    }
    const vs = [mesh.addVertex(pts[0])];
    for (let i = 1; i < pts.length; i++) vs.push(mesh.makeEdgeVertex(vs[i - 1], pts[i]).vertex);
    mesh.makeFaceEdge(vs[vs.length - 1], vs[0]);
    expect(disc.innerLoops.length).toBe(1);
    for (const { position: p } of vs) if (p.length() > 0.6 * R) p.multiplyScalar(tip / p.length());
    return { mesh, disc };
}

describe('validator rule 8d — arcs and ellipses read exactly, not as their chords', () => {
    it('a hole whose tips run nearer the rim than the chord sag is inside the disc', () => {
        const { mesh } = gearInDisc(R * (1 - 1e-6));
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a gear whose tips run just past the rim still crosses it (rule 8e)', () => {
        const { mesh } = gearInDisc(R * (1 + 1e-4));
        expect(validateMesh(mesh).filter((e) => /outer edge .* crosses innerLoops\[0\] edge/.test(e)).length).toBe(24);
    });

    /** A small triangle hole at radius `r`, midway along one of the rim's chords (where they sag the most). */
    function triangleNearRim(r: number): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        const { face: disc, edge } = mesh.makeCircleEdge(new Vector3(), R, new Vector3(0, 0, 1));
        const mid = Math.PI / (tessellateHalfEdge(edge).length - 1);
        const at = (rr: number, a: number) => new Vector3(rr * Math.cos(a), rr * Math.sin(a), 0);
        const corners = [[0.8, mid - 0.05], [0.8, mid + 0.05], [0.7, mid]] as const;
        const vs = [mesh.addVertex(at(...corners[0]))];
        vs.push(mesh.makeEdgeVertex(vs[0], at(...corners[1])).vertex);
        vs.push(mesh.makeEdgeVertex(vs[1], at(...corners[2])).vertex);
        mesh.makeFaceEdge(vs[2], vs[0]);
        expect(disc.innerLoops.length).toBe(1);
        // Moved out to the rim: 1e-4 across, nearer the circle than its chord (which sags 1e-3 here).
        const shape = [[r, mid - 5e-5], [r, mid + 5e-5], [r - 1e-4, mid]] as const;
        vs.forEach((v, i) => v.position.copy(at(...shape[i])));
        return mesh;
    }

    it('a hole between a chord and its arc is inside; one just past the arc is reported (rule 8d)', () => {
        expect(validateMesh(triangleNearRim(R * (1 - 2e-4)))).toEqual([]);
        const errors = validateMesh(triangleNearRim(R * (1 + 2e-4)));
        expect(errors.some((e) => /innerLoops\[0\] vertex .* falls outside outer loop/.test(e))).toBe(true);
    });

    it('the exact test agrees with the circle itself on both sides of the chords, and with an ellipse', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(new Vector3(), R, new Vector3(0, 0, 1));
        const outer = mesh.getFaceHalfEdges(face, 'outer');
        const inside = conicLoopTest(outer, new Vector3(0, 0, 1))!;
        for (let k = 0; k < 360; k++) {
            const a = (k * Math.PI) / 180 + 0.0123;
            const dir = new Vector3(Math.cos(a), Math.sin(a), 0);
            expect(inside(dir.clone().multiplyScalar(R * (1 - 1e-7)))).toBe(true);
            expect(inside(dir.clone().multiplyScalar(R * (1 + 1e-7)))).toBe(false);
            expect(inside(dir.clone().multiplyScalar(R * 0.5))).toBe(true);
        }

        // The same loop read as an ellipse with semi-axes 2 and 0.5, axes turned 30°.
        const t = Math.PI / 6;
        const U = new Vector3(2 * Math.cos(t), 2 * Math.sin(t), 0);
        const V = new Vector3(-0.5 * Math.sin(t), 0.5 * Math.cos(t), 0);
        const ellipse: EllipseCurve = { type: 'ellipse', center: new Vector3(), axisU: U, axisV: V, startAngle: 0, sweepAngle: 2 * Math.PI };
        const m2 = new HalfEdgeMesh();
        const { face: f2, edge } = m2.makeCircleEdge(new Vector3(), R, new Vector3(0, 0, 1));
        edge.curve = ellipse;
        edge.twin!.curve = ellipse;
        edge.vertex.position.copy(U);
        const insideE = conicLoopTest(m2.getFaceHalfEdges(f2, 'outer'), new Vector3(0, 0, 1))!;
        for (let k = 0; k < 360; k++) {
            const a = (k * Math.PI) / 180 + 0.0123;
            const p = U.clone().multiplyScalar(Math.cos(a)).add(V.clone().multiplyScalar(Math.sin(a)));
            expect(insideE(p.clone().multiplyScalar(1 - 1e-7))).toBe(true);
            expect(insideE(p.clone().multiplyScalar(1 + 1e-7))).toBe(false);
        }
    });
});
