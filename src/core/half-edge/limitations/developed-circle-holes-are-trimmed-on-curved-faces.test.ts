// Regression for docs/limitations/retired/raycastface-did-not-trim-inner-loops.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3, Ray } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../HalfEdgeMesh';
import { cylinderWall, surfaceAt } from '../../bsp/TessellationGateway.hostPatch.testutil';
import { loadHostPatchImpl } from '../HostPatchCore';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';
import { raycastFace } from '../RuledSurface';

// ADR-026 slice 4c-5 — developed-circle holes are trimmed on curved faces.
// Before the slice a ray at a decal's center tied, and lost: the wall's
// strip covers the disc region at the same `t`, and the `host-patch` disc
// was not pickable at all (no branch of its own; its rim is not planar).
// Now the wall rejects hits inside the ring (analytic, in the development:
// `|D(u, v) − D(center)| < r`) and the disc accepts exactly those.
describe('regression: developed-circle holes are trimmed on curved faces', () => {
    beforeAll(async () => { await loadHostPatchImpl(); });

    /** Nearest face hit over the whole mesh (what every pick site does). */
    function pickFace(mesh: HalfEdgeMesh, ray: Ray): Face | null {
        let best: Face | null = null;
        let bestT = Infinity;
        for (const f of mesh.faces.values()) {
            const out = new Vector3();
            if (!raycastFace(f, mesh.getFaceVertices(f), ray, out)) continue;
            const t = out.distanceTo(ray.origin);
            if (t < bestT) { bestT = t; best = f; }
        }
        return best;
    }
    const radialRay = (p: Vector3) => {
        const d = p.clone().setZ(0).normalize();
        return new Ray(p.clone().addScaledVector(d, 20), d.negate());
    };

    it('a ray at the disc center picks the disc; beside it, the wall', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        const { disc } = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 1.5);
        expect(pickFace(w.mesh, radialRay(surfaceAt(w.host, 0.3, 0.5)))?.id).toBe(disc.id);
        expect(pickFace(w.mesh, radialRay(surfaceAt(w.host, 0.3, 0.88)))?.id).toBe(w.host.id);
    });

    it('through an erased disc (a sheet hole) the wall answers with its far side', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        const { disc } = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 1.5);
        w.mesh.deleteEntities(new Set([disc.id]));
        const c = surfaceAt(w.host, 0.3, 0.5);
        const ray = radialRay(c);
        const out = new Vector3();
        const host = w.mesh.faces.get(w.host.id)!;
        expect(raycastFace(host, w.mesh.getFaceVertices(host), ray, out)).toBe(true);
        // The far side: a full diameter past the (trimmed) near hit.
        expect(out.distanceTo(c)).toBeGreaterThan(9.9);
    });
});