/**
 * Unit tests for `makeQuadRuledSurface` rail-orientation selection.
 *
 * Primary regression: Offset on an arc-bounded face
 * emits side strips with the canonical pattern `[line, arc, line, arc]`
 * (two arcs = curved rails, two lines = straight rulings). Pre-fix,
 * the function applied the twist heuristic without checking curve
 * types and could assign rails to the LINE pair — making the arcs
 * appear in non-rail boundary slots, which the validator rejects
 * with `ruled surface has curved non-rail edge ... (rulings must be
 * straight)`.
 *
 * Fix: when exactly one rail orientation has all-line rulings, force
 * that orientation. The twist heuristic only applies when both
 * orientations are structurally valid (4-line / planar quad).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { makeQuadRuledSurface } from './FaceSurface';
import { arcFromThreePoints } from '../math/ArcMath';
import type { Vertex } from './HalfEdgeMesh';

/**
 * Build a 4-edge cycle with arbitrary curve mix on each edge by
 * directly calling the kernel primitives. Returns the four
 * half-edges in CCW boundary order so the caller can feed them to
 * `makeQuadRuledSurface(edges, …)`.
 */
function buildQuadLoop(
    mesh: HalfEdgeMesh,
    corners: [Vector3, Vector3, Vector3, Vector3],
    curveTypes: ['line' | 'arc', 'line' | 'arc', 'line' | 'arc', 'line' | 'arc'],
): ReturnType<typeof mesh.makeFaceEdge>[] {
    const vs: Vertex[] = corners.map((p) => mesh.addVertex(p));
    const edges: ReturnType<typeof mesh.makeFaceEdge>[] = [];
    for (let i = 0; i < 4; i++) {
        const a = vs[i];
        const b = vs[(i + 1) % 4];
        if (curveTypes[i] === 'arc') {
            // Build an arc with a slight bulge using the midpoint
            // displaced perpendicular to the chord in +Z.
            const mid = new Vector3().addVectors(a.position, b.position).multiplyScalar(0.5);
            mid.z += 0.2;
            const arc = arcFromThreePoints(a.position, mid, b.position);
            edges.push(mesh.makeArcEdge(a, b, arc, false, false));
        } else {
            edges.push(mesh.makeFaceEdge(a, b, true, false));
        }
    }
    return edges;
}

describe('makeQuadRuledSurface — rail-orientation by curve type', () => {
    it('forces rails={1,3} when edges[1] and edges[3] are arcs and edges[0]/edges[2] are lines', () => {
        // Canonical Offset side-strip topology: two parallel arcs
        // connected by two straight rulings. Boundary order:
        //   edges[0] = bottom-line (ruling)
        //   edges[1] = right-arc   (rail)
        //   edges[2] = top-line    (ruling)
        //   edges[3] = left-arc    (rail)
        const mesh = new HalfEdgeMesh();
        const edges = buildQuadLoop(
            mesh,
            [
                new Vector3(0, 0, 0),
                new Vector3(2, 0, 0),
                new Vector3(2, 1, 0),
                new Vector3(0, 1, 0),
            ],
            ['line', 'arc', 'line', 'arc'],
        );

        const surface = makeQuadRuledSurface(edges);

        expect(surface.kind).toBe('ruled');
        if (surface.kind !== 'ruled') return; // narrowing for TS

        // Rails must be the two arcs (edges[1] and edges[3]).
        expect(surface.railA).toBe(edges[1]);
        expect(surface.railB).toBe(edges[3]);
    });

    it('forces rails={0,2} when edges[0] and edges[2] are arcs and edges[1]/edges[3] are lines', () => {
        // Symmetric mirror of the case above — same structural
        // constraint, opposite orientation.
        const mesh = new HalfEdgeMesh();
        const edges = buildQuadLoop(
            mesh,
            [
                new Vector3(0, 0, 0),
                new Vector3(2, 0, 0),
                new Vector3(2, 1, 0),
                new Vector3(0, 1, 0),
            ],
            ['arc', 'line', 'arc', 'line'],
        );

        const surface = makeQuadRuledSurface(edges);

        expect(surface.kind).toBe('ruled');
        if (surface.kind !== 'ruled') return;

        expect(surface.railA).toBe(edges[0]);
        expect(surface.railB).toBe(edges[2]);
    });

    it('falls back to planar when 3+ edges are curved (no valid ruling orientation)', () => {
        // Three arcs and one line — neither rail orientation has
        // all-line rulings. Not a ruled quad; return planar.
        const mesh = new HalfEdgeMesh();
        const edges = buildQuadLoop(
            mesh,
            [
                new Vector3(0, 0, 0),
                new Vector3(2, 0, 0),
                new Vector3(2, 1, 0),
                new Vector3(0, 1, 0),
            ],
            ['arc', 'arc', 'line', 'arc'],
        );

        const surface = makeQuadRuledSurface(edges);

        expect(surface.kind).toBe('planar');
    });

    it('uses the twist heuristic for an all-line quad (both orientations valid)', () => {
        // Slightly-twisted all-line quad. Either rail orientation is
        // structurally valid; the twist heuristic should pick one.
        // We don't assert WHICH orientation — both are correct — but
        // we DO assert kind='ruled' so the surface descriptor lands.
        const mesh = new HalfEdgeMesh();
        const edges = buildQuadLoop(
            mesh,
            [
                new Vector3(0, 0, 0),
                new Vector3(2, 0, 0.1),
                new Vector3(2, 1, 0),
                new Vector3(0, 1, 0.1),
            ],
            ['line', 'line', 'line', 'line'],
        );

        const surface = makeQuadRuledSurface(edges);

        expect(surface.kind).toBe('ruled');
        if (surface.kind !== 'ruled') return;

        const railAIsEdge02 = surface.railA === edges[0] && surface.railB === edges[2];
        const railAIsEdge13 = surface.railA === edges[1] && surface.railB === edges[3];
        expect(railAIsEdge02 || railAIsEdge13).toBe(true);
    });

    it('returns planar when edges.length !== 4', () => {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(0.5, 1, 0));
        const e0 = mesh.makeFaceEdge(v0, v1, true, false);
        const e1 = mesh.makeFaceEdge(v1, v2, true, false);
        const e2 = mesh.makeFaceEdge(v2, v0, true, false);

        const surface = makeQuadRuledSurface([e0, e1, e2]);

        expect(surface.kind).toBe('planar');
    });
});
