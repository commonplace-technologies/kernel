/**
 * ADR-006 addendum (built 2026-10-18, "Sew and trim" part 2) — a trimmed
 * NURBS face: a `trimmed-patch` face on a NURBS surface whose boundary
 * half-edges carry their trim curves in the surface's `(u, v)`
 * (`HalfEdge.paramTrim`). Save / load byte-exact, validator rule 27(e),
 * the fill trimmed in `(u, v)`, the pick inside the trim only, the compose
 * converter, a split edge, a copy.
 *
 * Truth is the fixture's own surface (`bumpPoint`) and an area by
 * quadrature over the trimmed region written here.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { faceFillTriangles } from './FaceFillTriangles';
import { computeFaceSurfaceArea } from './FaceArea';
import { raycastFace } from './RuledSurface';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { projectToGrid } from '../math/GridSurface';
import { buildTrimmedBump, bumpPoint, lineTrim } from './TrimmedNurbsFace.testutil';
import { paramTrimFromJSON, paramTrimToJSON, reverseParamTrim, transposeParamTrim } from './ParametricTrim';
import { trimAt, trimUVsOf, usableTrim } from './ParametricTrimEval';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import type { TrimmedPatchFaceSurface } from './FaceSurface';
import { rewriteCurveRecord } from './EdgeCurveCopy.testutil';
import { rewriteFaceSurface } from './EdgeCurveCopy';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const HOLE: [number, number] = [0.4, 0.6];

function trimmedFace(mesh: HalfEdgeMesh): Face {
    const f = [...mesh.faces.values()].find((x) => x.surface.kind === 'trimmed-patch');
    if (!f) throw new Error('no trimmed face');
    return f;
}

/** `(u, v)` of a point on the face's surface. */
function uvOf(face: Face, p: Vector3): { u: number; v: number; dist: number } {
    return projectToGrid((face.surface as TrimmedPatchFaceSurface).patch, p);
}

const inRegion = (u: number, v: number, hole: boolean, m = 0) =>
    u > 0.2 - m && u < 0.8 + m && v > 0.2 - m && v < 0.8 + m && !(hole && u > HOLE[0] + m && u < HOLE[1] - m && v > HOLE[0] + m && v < HOLE[1] - m);

/** `∬ |S_u × S_v|` over `[a, b]² \ hole`, by a 64 × 64 midpoint rule with central differences. */
function areaByQuadrature(n: NurbsSurfaceBicubic, hole: boolean): number {
    const N = 192, h = 1e-6;
    let sum = 0;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        const u = 0.2 + ((i + 0.5) * 0.6) / N, v = 0.2 + ((j + 0.5) * 0.6) / N;
        if (hole && u > HOLE[0] && u < HOLE[1] && v > HOLE[0] && v < HOLE[1]) continue;
        const su = bumpPoint(n, u + h, v).sub(bumpPoint(n, u - h, v)).divideScalar(2 * h);
        const sv = bumpPoint(n, u, v + h).sub(bumpPoint(n, u, v - h)).divideScalar(2 * h);
        sum += su.cross(sv).length() * (0.6 / N) ** 2;
    }
    return sum;
}

describe('a trimmed NURBS face whose half-edges carry their trim curves', () => {
    it('builds as one trimmed-patch face, every boundary half-edge with a usable trim, validator-clean', () => {
        const mesh = new HalfEdgeMesh();
        buildTrimmedBump(mesh, { hole: HOLE });
        const face = trimmedFace(mesh);
        expect(mesh.faces.size).toBe(1);
        expect(face.innerLoops.length).toBe(1);
        const g = (face.surface as TrimmedPatchFaceSurface).patch;
        const loops = [mesh.getFaceHalfEdges(face, 'outer'), mesh.getFaceHalfEdges(face, 0)];
        for (const he of loops.flat()) expect(usableTrim(he, g)).not.toBeNull();
        // The other side of a sheet's boundary carries none.
        for (const he of loops.flat()) expect(he.twin!.paramTrim).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: false })).toEqual([]);
    });

    it('save / load is byte-exact and keeps every trim', () => {
        const mesh = new HalfEdgeMesh();
        buildTrimmedBump(mesh, { hole: HOLE });
        const text = JSON.stringify(mesh.toJSON());
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(text));
        expect(JSON.stringify(loaded.toJSON())).toBe(text);
        expect([...loaded.halfEdges.values()].filter((h) => h.paramTrim).length).toBe(8);
        expect(validateMesh(loaded, '+1', { expectClosed: false })).toEqual([]);
    });

    it('the trim JSON parses back to the same curve, and a malformed one to nothing', () => {
        const t = lineTrim([0.2, 0.25], [0.7, 0.3], 1e-4);
        expect(paramTrimFromJSON(JSON.parse(JSON.stringify(paramTrimToJSON(t))))).toEqual(t);
        const bad = paramTrimToJSON(t);
        expect(paramTrimFromJSON({ ...bad, pieces: [{ c: bad.pieces[0].c.slice(1), w: bad.pieces[0].w }] })).toBeUndefined();
        expect(paramTrimFromJSON({ ...bad, pieces: [{ c: bad.pieces[0].c, w: [1, 0, 1, 1] }] })).toBeUndefined();
        expect(paramTrimFromJSON({ ...bad, tolerance: -1 })).toBeUndefined();
        expect(paramTrimFromJSON({ ...bad, type: 'nope' })).toBeUndefined();
        // Reversed and transposed are what they say.
        expect(trimAt(reverseParamTrim(t), 0.25)).toEqual(trimAt(t, 0.75).map((x) => expect.closeTo(x, 12)));
        expect(trimAt(transposeParamTrim(t), 0.4)).toEqual([trimAt(t, 0.4)[1], trimAt(t, 0.4)[0]]);
    });

    it('a point of a half-edge is read along its trim: its (u, v) is on the trim and its image on the edge', () => {
        const mesh = new HalfEdgeMesh();
        const b = buildTrimmedBump(mesh);
        const face = trimmedFace(mesh);
        const g = (face.surface as TrimmedPatchFaceSurface).patch;
        const he = mesh.getFaceHalfEdges(face, 'outer')[0];
        const pts = [0, 0.3, 0.55, 1].map((t) => bumpPoint(b.nurbs, 0.2 + 0.6 * t, 0.2));
        const uv = trimUVsOf(g, he.paramTrim!, pts);
        uv.forEach((q, i) => {
            expect(q[1]).toBeCloseTo(0.2, 12);
            expect(q[0]).toBeCloseTo(0.2 + 0.6 * [0, 0.3, 0.55, 1][i], 7);
        });
    });

    describe('validator rule 27(e)', () => {
        const withTrim = (edit: (he: HalfEdge, mesh: HalfEdgeMesh) => void) => {
            const mesh = new HalfEdgeMesh();
            buildTrimmedBump(mesh, { hole: HOLE });
            const he = mesh.getFaceHalfEdges(trimmedFace(mesh), 'outer')[1];
            edit(he, mesh);
            return validateMesh(mesh, '+1', { expectClosed: false });
        };

        it('a trim that does not end at its vertices', () => {
            const errs = withTrim((he) => { he.paramTrim = lineTrim([0.8, 0.25], [0.8, 0.8]); });
            expect(errs.some((e) => e.includes('does not end at the half-edge'))).toBe(true);
        });

        it('a trim that strays from its edge between its ends', () => {
            const errs = withTrim((he) => {
                const p = lineTrim([0.8, 0.2], [0.8, 0.8]).pieces[0];
                he.paramTrim = { type: 'parametric-rational-bezier-cubic', tolerance: 0, pieces: [{ ...p, controls: [p.controls[0], [0.7, 0.4], [0.7, 0.6], p.controls[3]] }] };
            });
            expect(errs.some((e) => e.includes('strays'))).toBe(true);
        });

        it('a trim the edge stays within the tolerance of passes', () => {
            const errs = withTrim((he) => {
                const p = lineTrim([0.8, 0.2], [0.8, 0.8]).pieces[0];
                // About 1e-3 of the domain off: well within a tolerance of 0.1.
                he.paramTrim = { type: 'parametric-rational-bezier-cubic', tolerance: 0.1, pieces: [{ ...p, controls: [p.controls[0], [0.801, 0.4], [0.801, 0.6], p.controls[3]] }] };
            });
            expect(errs).toEqual([]);
        });

        it('a trim with pieces that do not join, or a weight that is not positive', () => {
            const gap = withTrim((he) => {
                const a = lineTrim([0.8, 0.2], [0.8, 0.5]).pieces[0], b = lineTrim([0.8, 0.51], [0.8, 0.8]).pieces[0];
                he.paramTrim = { type: 'parametric-rational-bezier-cubic', tolerance: 0, pieces: [a, b] };
            });
            expect(gap.some((e) => e.includes('not continuous'))).toBe(true);
            const w = withTrim((he) => {
                const p = he.paramTrim!.pieces[0];
                he.paramTrim = { ...he.paramTrim!, pieces: [{ ...p, weights: [1, -1, 1, 1] }] };
            });
            expect(w.some((e) => e.includes('weight'))).toBe(true);
        });

        it('a trim on a half-edge whose face is not a trimmed-patch', () => {
            const errs = withTrim((he) => { he.twin!.paramTrim = lineTrim([0.8, 0.8], [0.8, 0.2]); });
            expect(errs.some((e) => e.includes('its face is not a trimmed-patch'))).toBe(true);
        });
    });

    it('the fill lies inside the trim, outside the hole, and has the region\'s area', () => {
        const mesh = new HalfEdgeMesh();
        const b = buildTrimmedBump(mesh, { hole: HOLE });
        const face = trimmedFace(mesh);
        const pos = faceFillTriangles(mesh, face)!;
        expect(pos.length).toBeGreaterThan(9 * 20);
        let area = 0;
        for (let i = 0; i < pos.length; i += 9) {
            const a = new Vector3(pos[i], pos[i + 1], pos[i + 2]), p = new Vector3(pos[i + 3], pos[i + 4], pos[i + 5]), c = new Vector3(pos[i + 6], pos[i + 7], pos[i + 8]);
            const q = uvOf(face, a.clone().add(p).add(c).divideScalar(3));
            expect(inRegion(q.u, q.v, true, 1e-9)).toBe(true);
            // Wound as the face: its normal along S_u × S_v (the bump's +z side).
            const n = p.clone().sub(a).cross(c.clone().sub(a));
            expect(n.z).toBeGreaterThan(0);
            area += n.length() / 2;
        }
        const truth = areaByQuadrature(b.nurbs, true);
        expect(Math.abs(area - truth) / truth).toBeLessThan(2e-3);
        expect(Math.abs(computeFaceSurfaceArea(mesh, face) - truth) / truth).toBeLessThan(1e-4);
    });

    it('the compose converter emits the face trimmed too', () => {
        const mesh = new HalfEdgeMesh();
        buildTrimmedBump(mesh, { hole: HOLE });
        const face = trimmedFace(mesh);
        const gl = halfEdgeToMeshGL(mesh, 0);
        const P = gl.vertProperties, T = gl.triVerts;
        expect(T.length).toBeGreaterThan(0);
        const at = (k: number) => new Vector3(P[3 * k], P[3 * k + 1], P[3 * k + 2]);
        for (let i = 0; i < T.length; i += 3) {
            const q = uvOf(face, at(T[i]).add(at(T[i + 1])).add(at(T[i + 2])).divideScalar(3));
            expect(inRegion(q.u, q.v, true, 1e-9)).toBe(true);
        }
    });

    it('the compose converter emits the face again as it did, and afresh when its surface was edited in place', () => {
        const mesh = new HalfEdgeMesh();
        buildTrimmedBump(mesh, { hole: HOLE });
        const soup = () => {
            const gl = halfEdgeToMeshGL(mesh, 0);
            return { P: Array.from(gl.vertProperties), T: Array.from(gl.triVerts) };
        };
        const first = soup();
        // The face's placement and triangles are kept: the same soup.
        expect(soup()).toEqual(first);
        // A control point moved in place: the surface reads afresh, as a
        // copy of the edited mesh (nothing kept for it) reads.
        rewriteFaceSurface<TrimmedPatchFaceSurface>(trimmedFace(mesh), (x) => {
            const g = x.patch as unknown as { surface: NurbsSurfaceBicubic };
            g.surface.controls[Math.floor(g.surface.controls.length / 2)].z += 0.05;
        });
        const edited = soup();
        expect(edited).not.toEqual(first);
        const copy = new HalfEdgeMesh();
        copy.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        const gl = halfEdgeToMeshGL(copy, 0);
        expect(edited).toEqual({ P: Array.from(gl.vertProperties), T: Array.from(gl.triVerts) });
    });

    it('the pick hits inside the trim only: not outside it on the surface, not in the hole', () => {
        const mesh = new HalfEdgeMesh();
        const b = buildTrimmedBump(mesh, { hole: HOLE });
        const face = trimmedFace(mesh);
        const verts = mesh.getFaceVertices(face);
        const shoot = (u: number, v: number) => {
            const target = bumpPoint(b.nurbs, u, v);
            const out = new Vector3();
            const hit = raycastFace(face, verts, new Ray(target.clone().add(new Vector3(0, 0, 50)), new Vector3(0, 0, -1)), out);
            return { hit, err: out.distanceTo(target) };
        };
        for (const [u, v] of [[0.3, 0.3], [0.7, 0.5], [0.5, 0.25], [0.35, 0.7]]) {
            const r = shoot(u, v);
            expect(r.hit).toBe(true);
            expect(r.err).toBeLessThan(1e-6);
        }
        for (const [u, v] of [[0.1, 0.1], [0.9, 0.5], [0.5, 0.95], [0.5, 0.5], [0.45, 0.55]]) expect(shoot(u, v).hit).toBe(false);
    });

    it('splitting a boundary edge cuts its trim in two, each piece keeping its tolerance; the face is still valid', () => {
        const mesh = new HalfEdgeMesh();
        const b = buildTrimmedBump(mesh, { hole: HOLE });
        const face = trimmedFace(mesh);
        const he = mesh.getFaceHalfEdges(face, 'outer')[0];
        const curve = he.curve;
        if (curve.type !== 'bezier-cubic') throw new Error('fixture');
        const tolerance = he.paramTrim!.tolerance;
        mesh.splitEdge(he, bumpPoint(b.nurbs, 0.5, 0.2));
        expect(he.paramTrim?.tolerance).toBe(tolerance);
        expect(he.next!.paramTrim?.tolerance).toBe(tolerance);
        expect([...mesh.halfEdges.values()].filter((h) => h.paramTrim).length).toBe(9);
        expect(validateMesh(mesh, '+1', { expectClosed: false })).toEqual([]);
        expect(faceFillTriangles(mesh, face)!.length).toBeGreaterThan(0);
    });

    it('a boundary standing off the surface within its trims\' tolerance is valid; without the trims it is not', () => {
        const lift = (withTrims: boolean) => {
            const mesh = new HalfEdgeMesh();
            buildTrimmedBump(mesh, { hole: HOLE });
            // Every boundary point 4e-3 above the surface (a file's edge
            // tolerance), the trims saying so.
            const up = new Vector3(0, 0, 4e-3);
            for (const v of mesh.vertices.values()) v.position.add(up);
            const curves = new Set([...mesh.halfEdges.values()].map((h) => h.curve));
            for (const c of curves) if (c.type === 'bezier-cubic') rewriteCurveRecord(mesh, c, (x) => { for (const q of x.controls) q.add(up); });
            for (const h of mesh.halfEdges.values()) {
                if (!h.paramTrim) continue;
                if (withTrims) h.paramTrim = { ...h.paramTrim, tolerance: 4e-3 };
                else h.paramTrim = undefined;
            }
            return validateMesh(mesh, '+1', { expectClosed: false });
        };
        expect(lift(true)).toEqual([]);
        expect(lift(false).some((e) => e.includes('off the face\'s surface'))).toBe(true);
    });

    it('a copy of the face carries its trims', () => {
        const mesh = new HalfEdgeMesh();
        buildTrimmedBump(mesh, { hole: HOLE });
        mesh.duplicateEntitiesMapped(new Set(mesh.vertices.keys()));
        expect(mesh.faces.size).toBe(2);
        expect([...mesh.halfEdges.values()].filter((h) => h.paramTrim).length).toBe(16);
        expect(validateMesh(mesh, '+1', { expectClosed: false })).toEqual([]);
    });
});
