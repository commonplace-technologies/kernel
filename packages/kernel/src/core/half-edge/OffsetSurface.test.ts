/**
 * ADR-014 Phase 2a — `offsetSurface` kernel primitive tests.
 *
 * Covers:
 * - **SHORTEN happy path**: translate the top face of a cube down by
 *   less than the cube's height. Mesh stays a closed manifold; same 6
 *   faces, no cavity, bounding box shrinks.
 * - **Through-cut fallback**: translation distance equals or exceeds
 *   the solid's thickness. `OffsetSurgeryFallback` is thrown; mesh
 *   is reverted exactly to its pre-call state.
 * - **Pre-flight rejections**: degenerate distance, < 3 vertices,
 *   degenerate (zero-area) face, developable-bezier face all throw.
 * - **`isOffsetSurgeryFallback` cross-module identity**: works
 *   across the err-instanceof check the bundler may chunk-split.
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type FaceLoopSelector, type Vertex } from './HalfEdgeMesh';
import type { ArcCurve, BezierCurve, SurfaceTrim } from './EdgeCurve';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { FACE_MOMENT_CACHE_STATS } from './FaceMomentCache';
import { validateMesh } from './MeshValidator';
import {
    offsetSurface,
    isOffsetSurgeryFallback,
    OffsetSurgeryFallback,
} from './OffsetSurface';

function makeCubeMesh(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, {
        min: new Vector3(0, 0, 0),
        max: new Vector3(2, 2, 2),
    });
    return mesh;
}

/** Find the face whose centroid has the largest Z. */
function findTopFace(mesh: HalfEdgeMesh): Face {
    let best: Face | null = null;
    let bestZ = -Infinity;
    for (const face of mesh.faces.values()) {
        const verts = mesh.getFaceVertices(face);
        const cz = verts.reduce((s, v) => s + v.position.z, 0) / verts.length;
        if (cz > bestZ) { bestZ = cz; best = face; }
    }
    return best!;
}

describe('offsetSurface — SHORTEN happy path', () => {
    it('translates the top face inward; cube becomes shorter manifold', () => {
        // Cube spans z=0..2; translate top down by 0.5 → cube z=0..1.5.
        // Note: top face's outer-loop normal points UPWARD (+Z) per
        // ADR-006, so "inward" means negative distance.
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);
        offsetSurface(mesh, top, -0.5);

        // Same 6 faces, valid manifold, shrunk bbox.
        expect(mesh.faces.size).toBe(6);
        expect(validateMesh(mesh)).toEqual([]);
        const bbox = mesh.boundingBox()!;
        expect(bbox.max.z).toBeCloseTo(1.5, 5);
        expect(bbox.min.z).toBeCloseTo(0, 5);
    });

    it('translates the top face outward; cube becomes taller manifold', () => {
        // Outward = positive distance, along the face's outward normal.
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);
        offsetSurface(mesh, top, 0.5);

        expect(mesh.faces.size).toBe(6);
        expect(validateMesh(mesh)).toEqual([]);
        const bbox = mesh.boundingBox()!;
        expect(bbox.max.z).toBeCloseTo(2.5, 5);
        expect(bbox.min.z).toBeCloseTo(0, 5);
    });

    it('does NOT introduce kind: interior tags (composer-tag-strip not needed)', () => {
        // ADR-014 Decision 2 architectural pin: offset never
        // authors a cavity. The composer-substrate path had to
        // strip `kind: 'interior'` tags because the polyhedral
        // composer adds them on negative inputs. The kernel-side
        // offsetSurface path has no such tagging — confirm.
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);
        offsetSurface(mesh, top, -0.5);
        for (const face of mesh.faces.values()) {
            expect(face.kind).not.toBe('interior');
        }
    });
});

describe('offsetSurface — through-cut fallback', () => {
    it('throws OffsetSurgeryFallback when translation exceeds solid thickness', () => {
        // Cube spans z=0..2; translate top down by 3 → would invert
        // every side face. The validator catches this and offsetSurface
        // reverts the mesh state before throwing.
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);
        const preState = mesh.toJSON();

        expect(() => offsetSurface(mesh, top, -3)).toThrow(OffsetSurgeryFallback);

        // Mesh state is exactly the pre-call snapshot.
        expect(JSON.stringify(mesh.toJSON())).toBe(JSON.stringify(preState));
    });

    it('throws when translation equals exactly the thickness (zero-volume residue)', () => {
        // z=0..2 cube + translate down by 2 → top face at z=0.
        // Side faces collapse to zero area; mesh validator should
        // catch the degeneracy.
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);
        expect(() => offsetSurface(mesh, top, -2)).toThrow(OffsetSurgeryFallback);
    });

    it('reverts the mesh to its exact pre-call state on every fallback', () => {
        // Stronger version of the revert check: after multiple
        // failed attempts, the mesh should still be untouched.
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);
        const initialState = mesh.toJSON();

        for (const distance of [-3, -5, -100]) {
            expect(() => offsetSurface(mesh, top, distance)).toThrow();
            expect(JSON.stringify(mesh.toJSON())).toBe(JSON.stringify(initialState));
        }
    });
});

describe('offsetSurface — pre-flight rejections', () => {
    it('rejects degenerate distance (≈ 0)', () => {
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);
        expect(() => offsetSurface(mesh, top, 0)).toThrow(/degenerate distance/);
        expect(() => offsetSurface(mesh, top, 1e-12)).toThrow(/degenerate distance/);
    });

    it('rejects developable-bezier faces (deferred to ADR-009 F5+)', () => {
        // Synthesize a face with developable-bezier surface descriptor.
        // We don't actually need a valid mesh here — the pre-flight
        // check fires before any mesh inspection.
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);
        // Stash the original surface so we don't pollute other tests.
        const originalSurface = top.surface;
        top.surface = {
            kind: 'developable-bezier',
            railA: top.outerLoop!,
            railB: top.outerLoop!.next!,
        };
        try {
            expect(() => offsetSurface(mesh, top, -0.5)).toThrow(/developable-bezier/);
        } finally {
            top.surface = originalSurface;
        }
    });

    it('rejects faces with < 3 vertices (degenerate-polygon guard)', () => {
        // Monkey-patch getFaceVertices to return 2 verts. Uses
        // `FaceLoopSelector` for the loop parameter so the replacement function's type matches the
        // original `HalfEdgeMesh.getFaceVertices` signature
        // (`'outer' | 'all' | number`) and stays type-safe under
        // strict-mode TypeScript.
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);
        const real = mesh.getFaceVertices.bind(mesh);
        const originalVerts = real(top);
        mesh.getFaceVertices = (face: Face, loop?: FaceLoopSelector): Vertex[] =>
            face.id === top.id ? originalVerts.slice(0, 2) : real(face, loop ?? 'outer');
        try {
            expect(() => offsetSurface(mesh, top, -0.5)).toThrow(/only 2 vertices/);
        } finally {
            mesh.getFaceVertices = real;
        }
    });

    it('rejects faces with inner loops (Phase 2a does not handle holes)', () => {
        // Synthesize an inner-loop entry on the top face — the
        // half-edge it points to doesn't have to be valid for this
        // pre-flight check; we just need length > 0 to trigger the
        // guard. Stash + restore for cleanup.
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);
        const originalInnerLoops = top.innerLoops;
        // The pre-flight check only inspects `length`, so a single
        // sentinel half-edge (the outer loop's starting half-edge,
        // re-used) is enough to make the count non-zero.
        top.innerLoops = top.outerLoop ? [top.outerLoop] : [];
        try {
            expect(() => offsetSurface(mesh, top, -0.5)).toThrow(/inner loop/);
        } finally {
            top.innerLoops = originalInnerLoops;
        }
    });

    it('rejects a surface-trim outer edge (its (u, v) curve belongs to another face)', () => {
        // Arc / Bézier edges now translate with the face (see the
        // curved-boundary block below); a SurfaceTrim cannot — its
        // geometry is a curve in its host face's parameter domain.
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);
        const firstHE = mesh.getFaceHalfEdges(top, 'outer')[0];
        const trim: SurfaceTrim = {
            type: 'surface-trim',
            hostFaceId: 'some-other-face',
            uvCurve: { type: 'uv-line', start: [0, 0], end: [1, 0] },
        };
        const originalCurve = firstHE.curve;
        const before = JSON.stringify(mesh.toJSON());
        firstHE.curve = trim;
        try {
            expect(() => offsetSurface(mesh, top, -0.5)).toThrow(OffsetSurgeryFallback);
            expect(firstHE.curve).toBe(trim);
        } finally {
            firstHE.curve = originalCurve;
        }
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});

/** Closed monogon cylinder, radius 2, z ∈ [0, 5]. */
function makeMonogonCylinder(): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 2, new Vector3(0, 0, 1));
    const baseTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 5);
    closeBottomFromNullFaceLoop(mesh, baseTwin);
    return { mesh, top: findTopFace(mesh) };
}

/** A prism whose top has three straight edges and one cubic Bézier. */
function makeBezierPrism(): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(-2, -1, 0));
    const { vertex: b } = mesh.makeEdgeVertex(a, new Vector3(2, -1, 0));
    const { vertex: c } = mesh.makeEdgeVertex(b, new Vector3(2, 1, 0));
    const d = mesh.addVertex(new Vector3(-2, 1, 0));
    const bez: BezierCurve = {
        type: 'bezier-cubic',
        controls: [
            new Vector3(2, 1, 0), new Vector3(1, 3, 0),
            new Vector3(-1, 3, 0), new Vector3(-2, 1, 0),
        ],
    };
    mesh.makeBezierEdge(c, d, bez);
    mesh.makeFaceEdge(d, a);
    const sketch = [...mesh.faces.values()][0];
    const baseTwin = sketch.outerLoop!.twin!;
    mesh.extrudeFace(sketch, 5);
    closeBottomFromNullFaceLoop(mesh, baseTwin);
    return { mesh, top: findTopFace(mesh) };
}

function curvedOuterEdge(mesh: HalfEdgeMesh, face: Face) {
    return mesh.getFaceHalfEdges(face, 'outer').find((h) => h.curve.type !== 'line')!;
}

describe('offsetSurface — curved boundary edges translate with the face', () => {
    it('a monogon cap (one corner) shortens the cylinder; its arc moves with it', () => {
        const { mesh, top } = makeMonogonCylinder();
        offsetSurface(mesh, top, -2, { expectClosed: true, componentSign: '+1' });

        expect(mesh.faces.size).toBe(3);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const he = curvedOuterEdge(mesh, top);
        const arc = he.curve as ArcCurve;
        expect(he.vertex.position.z).toBeCloseTo(3, 12);
        expect(arc.center.z).toBeCloseTo(3, 12);
        expect(arc.radius).toBe(2);
        // Twins that shared one curve object still share one.
        expect(he.twin!.curve).toBe(arc);
    });

    it('a twin carrying its OWN copy of the curve is moved too', () => {
        const { mesh, top } = makeMonogonCylinder();
        const he = curvedOuterEdge(mesh, top);
        const own = he.curve as ArcCurve;
        he.twin!.curve = { ...own, center: own.center.clone(), normal: own.normal.clone(), refAxis: own.refAxis.clone() };

        offsetSurface(mesh, top, -2);

        expect((he.curve as ArcCurve).center.z).toBeCloseTo(3, 12);
        expect((he.twin!.curve as ArcCurve).center.z).toBeCloseTo(3, 12);
        expect(he.twin!.curve).not.toBe(he.curve);
    });

    it('a cubic Bézier edge\'s control points move with the face', () => {
        const { mesh, top } = makeBezierPrism();
        offsetSurface(mesh, top, -2, { expectClosed: true, componentSign: '+1' });

        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const bez = curvedOuterEdge(mesh, top).curve as BezierCurve;
        expect(bez.type).toBe('bezier-cubic');
        for (const p of bez.controls) expect(p.z).toBeCloseTo(3, 12);
        for (const v of mesh.getFaceVertices(top)) expect(v.position.z).toBeCloseTo(3, 12);
    });

    it('a post-validation failure restores the curve objects as well as the positions', () => {
        // componentSign '-1' makes rule 10 reject the (correctly
        // outward) result, forcing the rollback path.
        const { mesh, top } = makeBezierPrism();
        const he = curvedOuterEdge(mesh, top);
        const original = he.curve as BezierCurve;
        const before = JSON.stringify(mesh.toJSON());

        expect(() => offsetSurface(mesh, top, -2, { componentSign: '-1' })).toThrow(/post-translation/);

        expect(he.curve).toBe(original);
        expect(he.twin!.curve).toBe(original);
        for (const p of original.controls) expect(p.z).toBeCloseTo(5, 12);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});

describe('isOffsetSurgeryFallback', () => {
    it('returns true for a thrown OffsetSurgeryFallback', () => {
        try {
            throw new OffsetSurgeryFallback('test reason', 'degenerate');
        } catch (err) {
            expect(isOffsetSurgeryFallback(err)).toBe(true);
        }
    });

    it('returns false for other errors', () => {
        expect(isOffsetSurgeryFallback(new Error('other'))).toBe(false);
        expect(isOffsetSurgeryFallback('not an error')).toBe(false);
        expect(isOffsetSurgeryFallback(null)).toBe(false);
        expect(isOffsetSurgeryFallback(undefined)).toBe(false);
    });

    it('matches by Error.name (bundler chunk-splitting safe)', () => {
        // Simulate a cross-bundle thrown error: an Error instance
        // whose `name` matches but whose prototype chain might differ
        // due to chunk-splitting. The function-by-name check still
        // returns true; the `instanceof OffsetSurgeryFallback`
        // alternative would not.
        const fakeFromOtherBundle = new Error('faux');
        fakeFromOtherBundle.name = 'OffsetSurgeryFallback';
        expect(isOffsetSurgeryFallback(fakeFromOtherBundle)).toBe(true);
    });
});

describe('OffsetSurgeryFallback.kind discriminator (Phase 4)', () => {
    it('exposes the .kind tag from offsetSurface throws', () => {
        // Each pre/post-flight check carries a categorized kind so
        // the extrude tool's catch can branch — `'through-cut'` on a `-1`
        // operand rejects per ADR-014 Q2; everything else falls
        // through to the composer-substrate path.
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);

        // 'degenerate' — distance below tolerance.
        try { offsetSurface(mesh, top, 0); }
        catch (err) {
            expect(isOffsetSurgeryFallback(err)).toBe(true);
            expect((err as OffsetSurgeryFallback).kind).toBe('degenerate');
        }

        // 'through-cut' — inward distance reaches the back-face depth.
        try { offsetSurface(mesh, top, -2); }
        catch (err) {
            expect(isOffsetSurgeryFallback(err)).toBe(true);
            expect((err as OffsetSurgeryFallback).kind).toBe('through-cut');
        }
    });
});

describe('offsetSurface — expectClosed option (ADR-078 fast-follow)', () => {
    it('honors { expectClosed: true } on a valid closed-solid shorten', () => {
        // offsetSurface translates positions only (V/E/F/H unchanged), so
        // the Euler–Poincaré invariant trivially still holds — the option
        // must NOT false-reject a legitimate translate. Locks the new
        // signature + that closed-solid offsets stay clean under rule 14.
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);
        offsetSurface(mesh, top, -0.5, { expectClosed: true });
        expect(mesh.faces.size).toBe(6);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const bbox = mesh.boundingBox()!;
        expect(bbox.max.z).toBeCloseTo(1.5, 5);
    });

    it('omitting opts preserves legacy local-rule validation (back-compat)', () => {
        const mesh = makeCubeMesh();
        const top = findTopFace(mesh);
        offsetSurface(mesh, top, -0.5);
        expect(mesh.faces.size).toBe(6);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('offsetSurface: the volume is measured last', () => {
    const measured = () => FACE_MOMENT_CACHE_STATS.hits + FACE_MOMENT_CACHE_STATS.misses + FACE_MOMENT_CACHE_STATS.uncacheable;

    it('is not measured on a mesh another rule refused, and is on one they passed', () => {
        // ABC 0007 00071608: 370 s of a 390 s push measured a mesh already found broken.
        const { mesh: broken, top } = makeBezierPrism();
        const [a, b] = [...broken.vertices.values()].filter((v) => v.position.z === 0 && v.position.y < 0);
        a.position.copy(b.position); // an edge of the bottom with no length
        expect(validateMesh(broken).length).toBeGreaterThan(0);
        let before = measured();
        expect(() => offsetSurface(broken, top, 0.5, { expectClosed: true, componentSign: '+1' })).toThrow(/post-translation/);
        expect(measured()).toBe(before);

        const sound = makeBezierPrism();
        before = measured();
        offsetSurface(sound.mesh, sound.top, 0.5, { expectClosed: true, componentSign: '+1' });
        expect(measured()).toBeGreaterThan(before);
    });
});
