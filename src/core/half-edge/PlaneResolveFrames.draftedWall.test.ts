/**
 * A shallow drafted wall (a cone between two circles of different radii,
 * a little apart along the axis) is within the sampled outline's planarity
 * band of a plane, but its two arcs' centers are not in one plane: it must
 * not read as a flat face to the plane-move solve. It did, so a push beside it bent it flat or was
 * refused as a "coplanar corner" (ABC 00060961, 00061028, 00069769).
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop, reverseFaceWindingByComponent } from './CuboidBuilder';
import { faceFrame } from './PlaneResolveFrames';
import { FRAMES, P, Z, curvedWalls, round, type Frame } from './PlaneResolve.testutil';

/** A full-turn frustum on the local z axis (one circle, a seamed wall): radius 1 at z = 0, radius `r` at z = `h`. */
function shallow(f: Frame, r: number, h: number): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const disk = m.makeCircleEdge(P(f, 0, 0, h), r * f.s, Z.clone().transformDirection(f.m)).face;
    const bottom = disk.outerLoop!.twin!;
    m.extrudeFace(disk, -h * f.s, undefined, 1 / r);
    closeBottomFromNullFaceLoop(m, bottom);
    // Pushed against the disc's normal, the shell is built inside out: turned, as the Offset tool's sketch push does.
    reverseFaceWindingByComponent([...m.faces.values()]);
    return m;
}

describe.each(FRAMES)('A shallow drafted wall — $name', (f) => {
    it('does not read as a plane', () => {
        const mesh = shallow(f, 0.5, 0.005);
        const walls = curvedWalls(mesh);
        expect(walls.length).toBeGreaterThan(0);
        for (const wall of walls) expect(faceFrame(mesh, wall)?.kind).not.toBe('plane');
    });

    it('a tall cone wall still reads as no plane, and a flat cap still does', () => {
        const mesh = round(f, false, 0.5);
        for (const wall of curvedWalls(mesh)) expect(faceFrame(mesh, wall)?.kind).not.toBe('plane');
        const caps = [...mesh.faces.values()].filter((face) => face.surface.kind === 'planar');
        expect(caps.length).toBeGreaterThan(0);
        for (const cap of caps) expect(faceFrame(mesh, cap)?.kind).toBe('plane');
    });
});
