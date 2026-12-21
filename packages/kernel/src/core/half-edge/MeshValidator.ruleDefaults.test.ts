/**
 * The validator's rule numbers are unique, and
 * rules 22 (loop membership) and 23 (face liveness) run unless a caller
 * turns them off.
 *
 * Three numbers were used twice: 24 (planar flatness; surface-intersection
 * edges, now 37), 35 (tolerances; row edges, now 38) and 25 (the vertex
 * ring; ellipse edges, now 39). Rules 22 and 23 were opt-in, so a face
 * whose half-edges were left naming it after it was deleted, or a
 * half-edge labeled with a face it is on no loop of, passed every check a
 * caller did not ask for by name (the W13 gate's included).
 *
 * Rule 11 (vertex rotation closure) followed on 2026-11-24, once the whole
 * suite ran clean with it on.
 *
 * 2026-11-25: rule 14 (Euler–Poincaré) runs on a closed
 * solid whether or not the caller passes `expectClosed`. Rule 10 still
 * needs a sign: the W13 gate passes '+1'. Rule 20 (coplanar fold, §2.1 1b)
 * stays opt-in: on by default it refused 83 corpus models (see the rule).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { validateMesh } from './MeshValidator';
import { addOrientedCuboidShell } from './CuboidBuilder';

function box(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addOrientedCuboidShell(mesh, [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 1, 0), new Vector3(0, 1, 0)], 1);
    expect(validateMesh(mesh)).toEqual([]);
    return mesh;
}

describe('validator rule numbers and defaults', () => {
    it('numbers each top-level rule once', () => {
        const src = readFileSync(fileURLToPath(new URL('./MeshValidator.ts', import.meta.url)), 'utf8');
        const numbers = [...src.matchAll(/^ {4}\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
        expect(numbers.length).toBeGreaterThan(30);
        const repeated = numbers.filter((n, i) => numbers.indexOf(n) !== i);
        expect(repeated).toEqual([]);
    });

    it('rule 23 (face liveness) runs by default', () => {
        const mesh = box();
        const face = [...mesh.faces.values()][0];
        mesh.faces.delete(face.id); // its half-edges still name it
        const errors = validateMesh(mesh);
        expect(errors.some((e) => e.includes(`face ${face.id} is not in the mesh`))).toBe(true);
        expect(validateMesh(mesh, undefined, { checkFaceLiveness: false })
            .some((e) => e.includes('is not in the mesh'))).toBe(false);
    });

    it('rule 22 (loop membership) runs by default', () => {
        const mesh = box();
        const [a, b] = [...mesh.faces.values()];
        // A half-edge of b relabeled with a: on none of a's loops.
        const stray = b.outerLoop!.next!;
        stray.face = a;
        const errors = validateMesh(mesh);
        expect(errors.some((e) => e.startsWith(`Face ${a.id}:`) && e.includes('lie on none of its loops'))).toBe(true);
        expect(validateMesh(mesh, undefined, { checkLoopMembership: false })
            .some((e) => e.includes('lie on none of its loops'))).toBe(false);
    });

    it('rule 11 (vertex rotation closure) runs by default', () => {
        const mesh = box();
        const v = [...mesh.vertices.values()][0];
        // Cut the rotation at v: the twin of its anchor no longer leads on.
        v.halfEdge!.twin!.next = null;
        const rotation = (e: string) => e.startsWith(`Vertex ${v.id}: rotation`);
        expect(validateMesh(mesh).some(rotation)).toBe(true);
        expect(validateMesh(mesh, undefined, { checkRotationClosure: false }).some(rotation)).toBe(false);
    });

    it('rule 20 (coplanar fold) is on by default, and off with false', () => {
        // A flat sheet whose open side (the null-face loop) is labeled a
        // face: the coplanar-fold signature.
        const mesh = new HalfEdgeMesh();
        const vs = [[0, 0], [3, 0], [3, 2], [0, 2]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, vs[i], vs[(i + 1) % 4]);
        const start = [...mesh.faces.values()][0].outerLoop!.twin!;
        const exterior: Face = { id: 'exterior-fold', outerLoop: start, innerLoops: [], surface: { kind: 'planar' } };
        let h: HalfEdge = start;
        do { h.face = exterior; h = h.next!; } while (h !== start);
        mesh.faces.set(exterior.id, exterior);
        const fold = (e: string) => e.includes('zero-dihedral fold');
        expect(validateMesh(mesh).some(fold)).toBe(true);
        expect(validateMesh(mesh, undefined, { checkCoplanarFold: false }).some(fold)).toBe(false);
    });

    it('rule 14 runs on a closed solid without expectClosed; rule 10 still needs a sign', () => {
        const mesh = box();
        let euler = 0;
        let volume: number | null = null;
        expect(validateMesh(mesh, undefined, { eulerCounts: () => { euler++; }, signedVolume: (v) => { volume = v; } })).toEqual([]);
        expect(euler).toBe(1);
        expect(volume).toBeNull();
        // `expectClosed: false` still turns rule 14 off.
        euler = 0;
        validateMesh(mesh, undefined, { expectClosed: false, eulerCounts: () => { euler++; } });
        expect(euler).toBe(0);
    });

    it('rule 14 skips an open mesh', () => {
        const mesh = box();
        const face = [...mesh.faces.values()][0];
        let h: HalfEdge = face.outerLoop!;
        do { h.face = null; h = h.next!; } while (h !== face.outerLoop);
        mesh.faces.delete(face.id);
        let ran = false;
        validateMesh(mesh, undefined, { eulerCounts: () => { ran = true; } });
        expect(ran).toBe(false);
    });
});
