/**
 * The converter's trimmed grid on a cone, with the host-patch chunk not
 * loaded: no wall triangle faces into the solid.
 *
 * Written for the converter's own trimmed-grid emitter, which the
 * tessellation core replaced (plan 2026-11-24); it now pins the core on
 * the same 24 placements. Nothing in this file loads the host-patch
 * chunk (the first assertion checks); the per-column triangulator is
 * registered the way the lazy chunks register it. The framed path, the
 * BSP gateway and the reason a cone needs this at all are in
 * `packages/kernel/src/core/bsp/TessellationGateway.frustumFacing.test.ts`.
 *
 * Measured before the fix over the 24 placements below: 2 had a wall
 * triangle facing in (placements 2 and 15).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { paneOnWallWires } from './WallPane.testutil';
import { hasRails } from './FaceSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { isEffectivelyPlanar } from './RuledSurface';
import { hostPatchImplOrNull } from './HostPatchCore';
import { halfEdgeToMeshGL } from './MeshGLConverter';
// Registers the per-column triangulator (as the lazy chunks do).
import '../math/RuledStripColumnTrim';
import { kernelLine } from './KernelLine.testutil';

const R = 5;
const H = 8;
const TAPER = 0.6;

function frustum(): { mesh: HalfEdgeMesh; host: Face } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(), R, new Vector3(0, 0, 1));
    const bottom = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, H, undefined, TAPER);
    closeBottomFromNullFaceLoop(mesh, bottom);
    const host = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f))!;
    return { mesh, host };
}

function surfaceAt(host: Face, u: number, v: number): Vector3 {
    if (!hasRails(host.surface)) throw new Error('not a rail host');
    const [a] = sampleHalfEdgeAtParameters(host.surface.railA, [u]);
    const [b] = sampleHalfEdgeAtParameters(host.surface.railB, [1 - u]);
    return a.multiplyScalar(1 - v).addScaledVector(b, v);
}

/** The frustum's true outward unit normal at `p`. */
function outward(p: Vector3): Vector3 {
    const rad = Math.hypot(p.x, p.y);
    return new Vector3((p.x / rad) * H, (p.y / rad) * H, R * (1 - TAPER)).normalize();
}

describe('the converter on a holed frustum (host-patch chunk not loaded)', () => {
    it('no wall triangle faces into the solid, 24 window placements', () => {
        expect(hostPatchImplOrNull()).toBeNull();
        const facingIn: number[] = [];
        for (let i = 0; i < 24; i++) {
            const { mesh, host } = frustum();
            const u0 = 0.3 + i * 0.0011;
            const u1 = u0 + 0.137;
            // A plain drawn window (line edges, a planar pane), walked
            // counter-clockwise in (u, v).
            const corners = [
                surfaceAt(host, u0, 0.21), surfaceAt(host, u1, 0.21),
                surfaceAt(host, u1, 0.63), surfaceAt(host, u0, 0.63),
            ].map((p) => mesh.addVertex(p));
            for (let k = 0; k < 4; k++) kernelLine(mesh, corners[k], corners[(k + 1) % 4]);
            // The arrangement, which fills the loop in the app, is not loaded here.
            paneOnWallWires(mesh, host, corners);
            expect(host.innerLoops.length).toBe(1);

            const ids = new Map<string, number>();
            for (const f of mesh.faces.values()) ids.set(f.id, f === host ? 1 : 2);
            const soup = halfEdgeToMeshGL(mesh, 0, undefined, ids);
            const vp = soup.vertProperties;
            const at = (j: number) => new Vector3(vp[3 * j], vp[3 * j + 1], vp[3 * j + 2]);
            let wall = 0;
            for (let t = 0; t < soup.triVerts.length; t += 3) {
                if (soup.faceID![t / 3] !== 1) continue;
                wall++;
                const a = at(soup.triVerts[t]);
                const b = at(soup.triVerts[t + 1]);
                const c = at(soup.triVerts[t + 2]);
                const n = b.clone().sub(a).cross(c.clone().sub(a));
                // Float32 positions: a triangle thinner than the rounding has no winding to read.
                if (n.length() < 1e-9) continue;
                const mid = a.add(b).add(c).divideScalar(3);
                if (n.dot(outward(mid)) <= 0 && !facingIn.includes(i)) facingIn.push(i);
            }
            expect(wall).toBeGreaterThan(100);
        }
        expect(facingIn, 'placements with a wall triangle facing in').toEqual([]);
    });
});
