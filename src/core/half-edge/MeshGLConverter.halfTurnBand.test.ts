/**
 * A ruled wall over an arc of a half-turn or more is wound like its face
 * in the compose soup (found 2026-10-15, ADR-107 slice 3).
 *
 * `emitBilinearGrid` checked every grid's winding against the Newell
 * normal of the face's four CORNERS. On a band whose rails turn a
 * half-turn or more the corners say nothing about which side is out, and
 * the wall went into the soup inside-out: a cylinder raised from a circle
 * of three arcs (one of 210°) read a third of its volume, and every
 * Boolean and rule 10 read that soup. Validator-clean; the kernel's own
 * volume (each face's flux) was right throughout.
 *
 * Ground truth: `π·r²·h` (the soup is within its chords of it).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';

import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { computeFaceFlux } from './FaceArea';
import { perpendicular } from './DevelopedArcTrim.testutil';
import { RENDER_DEVIATION_REL } from '../math/tolerances/halfEdge';

const FRAMES = [
    { name: 'axis-aligned, at the origin', C: new Vector3(), n: new Vector3(0, 0, 1), r: 2 },
    { name: 'tilted, off-origin', C: new Vector3(13.7, -4.2, 6.9), n: new Vector3(0.31, -0.52, 0.79).normalize(), r: 3 },
    { name: 'building scale, tilted, off-origin', C: new Vector3(250, -130, 12), n: new Vector3(-0.4, 0.3, 0.86).normalize(), r: 40 },
];

/** A circle of radius `r` about `C` in the plane of `n`, split into arcs at `deg` (increasing). */
function arcCircle(C: Vector3, n: Vector3, r: number, deg: number[]): { mesh: HalfEdgeMesh; face: Face } {
    const e1 = perpendicular(n);
    const e2 = new Vector3().crossVectors(n, e1);
    const angles = deg.map((d) => (d * Math.PI) / 180);
    const mesh = new HalfEdgeMesh();
    const at = (a: number) => C.clone().addScaledVector(e1, r * Math.cos(a)).addScaledVector(e2, r * Math.sin(a));
    const verts = angles.map((a) => mesh.addVertex(at(a)));
    for (let i = 0; i < angles.length; i++) {
        const j = (i + 1) % angles.length;
        const sweep = (j === 0 ? angles[0] + 2 * Math.PI : angles[j]) - angles[i];
        const arc: ArcCurve = { type: 'arc', center: C.clone(), normal: n.clone(), radius: r, startAngle: angles[i], sweepAngle: sweep, refAxis: e1.clone() };
        mesh.makeArcEdge(verts[i], verts[j], arc, false, angles.length === 2);
    }
    const face = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === angles.length)!;
    return { mesh, face };
}

/** Signed volume of the compose soup itself, about its center. */
function soupVolume(mesh: HalfEdgeMesh): number {
    const { vertProperties: P, triVerts: T } = halfEdgeToMeshGL(mesh, 0);
    let ox = 0, oy = 0, oz = 0;
    for (let i = 0; i < P.length; i += 3) { ox += P[i]; oy += P[i + 1]; oz += P[i + 2]; }
    const n = P.length / 3;
    const o = new Vector3(ox / n, oy / n, oz / n);
    let v6 = 0;
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    for (let t = 0; t < T.length; t += 3) {
        a.set(P[3 * T[t]], P[3 * T[t] + 1], P[3 * T[t] + 2]).sub(o);
        b.set(P[3 * T[t + 1]], P[3 * T[t + 1] + 1], P[3 * T[t + 1] + 2]).sub(o);
        c.set(P[3 * T[t + 2]], P[3 * T[t + 2] + 1], P[3 * T[t + 2] + 2]).sub(o);
        v6 += a.dot(b.clone().cross(c));
    }
    return v6 / 6;
}

describe('a wall over an arc of a half-turn or more faces out in the compose soup', () => {
    for (const f of FRAMES) {
        for (const deg of [[0, 40, 150], [0, 100], [30, 250]]) {
            it(`${f.name}: a circle of arcs at ${deg.join(', ')}° raised into a cylinder`, () => {
                const { mesh, face } = arcCircle(f.C, f.n, f.r, deg);
                const h = 1.5 * f.r;
                const baseTwin = face.outerLoop!.twin!;
                mesh.extrudeFace(face, h);
                closeBottomFromNullFaceLoop(mesh, baseTwin);
                expect(validateMesh(mesh)).toEqual([]);
                const want = Math.PI * f.r * f.r * h;
                // The kernel's own volume (each face's flux) is exact, and its
                // sign is the way round the face's winding made the solid.
                let flux = 0;
                for (const x of mesh.faces.values()) flux += computeFaceFlux(mesh, x, f.C) / 3;
                expect(Math.abs(Math.abs(flux) - want)).toBeLessThan(1e-9 * want);
                // The soup, which every Boolean and rule 10 read, agrees within
                // its chords (each arc at 1e-3 of its own radius).
                const chords = 3 * RENDER_DEVIATION_REL * want;
                expect(Math.abs(soupVolume(mesh) - flux)).toBeLessThan(chords);
                expect(Math.abs(computeSignedVolume(mesh) - flux)).toBeLessThan(chords);
            });
        }
    }
});
