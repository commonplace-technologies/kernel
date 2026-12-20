/**
 * Scoped validation: the violations a
 * scoped run reports are the full run's violations about the entities an
 * edit wrote, in the same words.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { EDIT_SCOPE_FROM_VERTICES, checkWhole, checkWrites, openEditCheck, scopeIds, scopeOf, scopeOfIds, trackWrites, validateScope, validateWhole as validateMesh } from './ScopedValidation';
import { validateMesh as validateFull } from './MeshValidator';
import { reindexMovedVertices } from './ReindexMovedVertices';
import { setVertexTolerance } from './ToleranceOps';

function field(n: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (let i = 0; i < n; i++) addCuboidShell(mesh, { min: new Vector3(i * 3, 0, 0), max: new Vector3(i * 3 + 2, 2, 1) });
    return mesh;
}

describe('ScopedValidation', () => {
    it('a clean edit reports nothing, and the scope is the edit and its neighbors, not the model', () => {
        const mesh = field(20);
        const tracker = trackWrites(mesh)!;
        tracker.take();
        const v = [...mesh.vertices.values()][0];
        v.position.z += 0.5;
        const writes = tracker.take();
        expect(writes.untracked).toBe(false);
        const scope = scopeOf(mesh, writes.entities);
        expect(validateScope(mesh, scope)).toEqual([]);
        expect(scope.faces.size).toBeLessThanOrEqual(6);
        expect(scope.halfEdges.size).toBeLessThan(mesh.halfEdges.size / 10);
    });

    it('reports a broken twin in the words the full run uses', () => {
        const mesh = field(20);
        const tracker = trackWrites(mesh)!;
        tracker.take();
        const h = [...mesh.halfEdges.values()][40];
        const other = [...mesh.halfEdges.values()].find((x) => x !== h && x !== h.twin && x.face !== h.face)!;
        h.twin = other;
        const scoped = validateScope(mesh, scopeOf(mesh, tracker.take().entities));
        const full = validateMesh(mesh);
        expect(full.length, JSON.stringify(full)).toBeGreaterThan(0);
        expect(scoped.length).toBeGreaterThan(0);
        for (const v of scoped) expect(full).toContain(v);
        // Every full-run violation that names the written half-edge is found.
        for (const v of full.filter((x) => x.includes(h.id))) expect(scoped).toContain(v);
    });

    it('reports a face whose loop was spliced to a removed half-edge, through the removed one', () => {
        const mesh = field(5);
        const tracker = trackWrites(mesh)!;
        tracker.take();
        const face = [...mesh.faces.values()][7];
        const gone = face.outerLoop!.next!;
        // Remove the half-edge from the map only: the face still threads through it.
        mesh.halfEdges.delete(gone.id);
        const scoped = validateScope(mesh, scopeOf(mesh, tracker.take().entities));
        expect(scoped.some((v) => v.includes(face.id) && v.includes(gone.id))).toBe(true);
        for (const v of scoped) expect(validateMesh(mesh)).toContain(v);
    });

    it('finds the same scope by id in another copy of the mesh', () => {
        const mesh = field(3);
        const copy = new HalfEdgeMesh();
        copy.fromJSON(mesh.toJSON());
        const tracker = trackWrites(mesh)!;
        tracker.take();
        [...mesh.vertices.values()][2].position.x += 1;
        const scope = scopeOf(mesh, tracker.take().entities);
        const there = scopeOfIds(copy, scopeIds(scope));
        expect(there.halfEdges.size).toBe(scope.halfEdges.size);
        expect(validateScope(copy, there)).toEqual([]);
    });

    it('reads a sheet folded shut as the whole run does, from a scope with no open edge of its own', () => {
        // A strip of two panels folded shut on its crease (x to |x|, as
        // Fold moves it). Rule 20 passes the crease of an open paper
        // sheet; whether the sheet is open is a property of the whole
        // sheet, which a scope of the crease alone does not reach (Thingi
        // 424214, checked by scope under load, 2026-11-26).
        const mesh = new HalfEdgeMesh();
        const xs = [-1, 0, 1];
        const bottom = xs.map((x) => mesh.addVertex(new Vector3(x, 0, 0)));
        const top = xs.map((x) => mesh.addVertex(new Vector3(x, 1, 0)));
        const outline = [...bottom, ...[...top].reverse()];
        outline.forEach((v, k) => mesh.makeFaceEdge(v, outline[(k + 1) % outline.length]));
        mesh.makeFaceEdge(bottom[1], top[1]);
        for (const v of [...bottom, ...top]) {
            v.position.x = Math.abs(v.position.x);
            mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
        }
        reindexMovedVertices(mesh, new Set([...bottom, ...top].map((v) => v.id)));
        expect(validateFull(mesh, undefined, { checkCoplanarFold: true })).toEqual([]);
        const h = [...mesh.halfEdges.values()].find((e) => e.face && e.twin?.face && e.twin.face !== e.face)!;
        expect(h).toBeTruthy();
        const scope = {
            vertices: new Set([h.vertex, h.twin!.vertex]),
            halfEdges: new Set([h, h.twin!]),
            faces: new Set([h.face!, h.twin!.face!]),
        };
        expect(validateScope(mesh, scope).filter((e) => e.includes('zero-dihedral'))).toEqual([]);
    });

    it('holds a tolerance to the cap of the model, not of the edited piece', () => {
        // Rule 35 caps a tolerance at 1e-4 of the model's diagonal: about
        // 6e-3 for the field of 20 boxes, 3e-4 for the one box a scope
        // reaches. A tolerance between the two is in bounds.
        const mesh = field(20);
        const tracker = trackWrites(mesh)!;
        tracker.take();
        const v = [...mesh.vertices.values()][0];
        setVertexTolerance(v, 1e-3);
        expect(v.tol).toBe(1e-3);
        const scope = scopeOf(mesh, tracker.take().entities);
        expect(scope.vertices.has(v)).toBe(true);
        expect(validateFull(mesh).filter((e) => e.includes('[rule35]'))).toEqual([]);
        expect(validateScope(mesh, scope).filter((e) => e.includes('[rule35]'))).toEqual([]);
    });
});

/** Take a face out of its solid, leaving its edges open. */
function openFace(mesh: HalfEdgeMesh, face: Face): void {
    for (const h of mesh.getFaceHalfEdges(face)) h.face = null;
    mesh.faces.delete(face.id);
}

describe('openEditCheck, the check an edit runs on a large mesh', () => {
    const big = () => field(Math.ceil(EDIT_SCOPE_FROM_VERTICES / 8) + 2);

    it('a valid push on a large mesh passes, its whole-solid rules run on the box it touched', () => {
        const mesh = big();
        expect(mesh.vertices.size).toBeGreaterThanOrEqual(EDIT_SCOPE_FROM_VERTICES);
        const check = openEditCheck(mesh);
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5))!;
        mesh.extrudeFace(top, 0.5);
        expect(check.validate('+1', { expectClosed: true })).toEqual([]);
        expect(validateFull(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('an edit that opens a solid fails the Euler–Poincaré rule as the full run does', () => {
        const mesh = big();
        const check = openEditCheck(mesh);
        openFace(mesh, [...mesh.faces.values()][9]);
        const scoped = check.validate('+1', { expectClosed: true });
        const full = validateFull(mesh, '+1', { expectClosed: true });
        expect(full.some((e) => e.includes('Euler'))).toBe(true);
        expect(scoped.some((e) => e.includes('Euler'))).toBe(true);
    });

    it('a local fault is reported in the words of the full run', () => {
        const mesh = big();
        const check = openEditCheck(mesh);
        const h = [...mesh.halfEdges.values()][40];
        h.twin = [...mesh.halfEdges.values()][400];
        const scoped = check.validate('+1', { expectClosed: true });
        // Rule 25 (the ring, one count over the mesh) is never scoped.
        const full = validateFull(mesh, '+1', { expectClosed: true }).filter((x) => !x.startsWith('Vertex ring'));
        expect(scoped.length).toBeGreaterThan(0);
        for (const v of full.filter((x) => x.includes(h.id))) expect(scoped).toContain(v);
    });

    it('under the threshold it is the full run', () => {
        const mesh = field(3);
        const check = openEditCheck(mesh);
        openFace(mesh, [...mesh.faces.values()][2]);
        expect(check.validate('+1', { expectClosed: true })).toEqual(validateFull(mesh, '+1', { expectClosed: true }));
    });
});

describe('the gate\'s scoped check runs the whole-solid rules its whole check runs', () => {
    /** A box with many loose points: a model large enough to be checked by scope. */
    function bigBox(): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 3, 2) });
        for (let i = 0; i < EDIT_SCOPE_FROM_VERTICES; i++) mesh.addVertex(new Vector3(10 + i, 10, 0), { point: true });
        return mesh;
    }

    it('a step that turns the solid inside out is fresh, scoped or whole, as the full run with its sign says', () => {
        const mesh = bigBox();
        expect(validateFull(mesh, '+1')).toEqual([]);
        const tracker = trackWrites(mesh)!;
        tracker.take();
        // Mirrored in x: every loop now winds the other way round its solid.
        for (const v of mesh.vertices.values()) if (v.halfEdge) v.position.x = -v.position.x;
        reindexMovedVertices(mesh, new Set([...mesh.vertices.values()].filter((v) => v.halfEdge).map((v) => v.id)));
        const full = validateFull(mesh, '+1');
        expect(full.some((e) => e.startsWith('Mesh: signed volume'))).toBe(true);
        const { fresh } = checkWrites(mesh, tracker.take().entities, new Set());
        expect(fresh.filter((e) => e.startsWith('Mesh: signed volume'))).toEqual(full.filter((e) => e.startsWith('Mesh: signed volume')));
        expect(checkWhole(mesh, new Set()).fresh.some((e) => e.startsWith('Mesh: signed volume'))).toBe(true);
        tracker.close();
    });

    it('a clean step on the solid adds nothing', () => {
        const mesh = bigBox();
        const tracker = trackWrites(mesh)!;
        tracker.take();
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 1.5))!;
        mesh.extrudeFace(top, 0.5);
        expect(checkWrites(mesh, tracker.take().entities, new Set()).fresh).toEqual([]);
        tracker.close();
    });
});
