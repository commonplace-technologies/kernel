/**
 * ADR-026 Phase 3 — `SurfaceTrim` admission to the `EdgeCurve` union.
 *
 * `SurfaceTrim` is the BREP "edge lies on that surface" device: an edge
 * whose 3D geometry is a 2D `(u, v)` curve on a host face's surface,
 * back-substituted through the host's rail-pair parameterization
 *   S(u, v) = (1 − v) · railA(u) + v · railB(u)
 * (the SAME evaluation `tessellateRuledFace` uses — there is NO
 * `hostFace.surface.parameterAt(u, v)` method; see ADR-026 §3).
 *
 * Tests cover:
 *   1. Type guard `isSurfaceTrim` (and that other guards reject it).
 *   2. Union exhaustiveness — a `switch` over `EdgeCurve['type']` that
 *      handles `surface-trim` compiles with no `any` / `default`.
 *   3. JSON round-trip of both `uv-line` and `uv-arc` trims (deep equality).
 *   4. Tessellation on a real cylinder side face:
 *        - a vertical trim (uv-line, constant-u = a ruling) → a STRAIGHT
 *          3D segment (rulings are straight);
 *        - a horizontal trim (constant-v) → a CURVED 3D polyline that
 *          follows the cylinder (all samples at radius R, constant z);
 *        - a uv-arc trim → samples that lie on the cylinder surface and
 *          genuinely bend (the uv-arc dispatch evaluates the surface).
 *   5. `tessellateHalfEdge` / `sampleHalfEdgeUniform` dispatch on a
 *      `surface-trim` half-edge (with + without the resolving mesh).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import {
    LINE_CURVE,
    edgeCurveToJSON,
    edgeCurveFromJSON,
    isSurfaceTrim,
    SurfaceTrimUnresolved,
    bindSurfaceTrimHost,
    isArc,
    isBezier,
    isRationalBezier,
    type EdgeCurve,
    type SurfaceTrim,
    type ArcCurve,
} from './EdgeCurve';
import { isRuledSurface, hasRails } from './FaceSurface';
import {
    tessellateSurfaceTrim,
    tessellateHalfEdge,
    sampleHalfEdgeUniform,
} from './EdgeTessellation';

/**
 * Build a full cylinder (radius R, axis = +Z, base at z=0, top at z=H)
 * via a circle monogon + extrude, and return the single ruled side
 * face whose rails are full-circle (2π) arcs. Verified by the probe:
 * `makeCircleEdge` + `extrudeFace` yields exactly one ruled side face,
 * railA at z=0 / railB at z=H, both at distance R, with railB swept in
 * the opposite angular sense (the railA: u=0→1, railB: u=1→0
 * convention) — which `tessellateSurfaceTrim` compensates for via the
 * `railB(1 − u)` evaluation.
 */
function makeCylinderSideFace(
    R = 3,
    H = 4,
): { mesh: HalfEdgeMesh; sideFace: Face } {
    const mesh = new HalfEdgeMesh();
    const { face } = mesh.makeCircleEdge(
        new Vector3(0, 0, 0),
        R,
        new Vector3(0, 0, 1),
    );
    mesh.extrudeFace(face, H);
    const sideFace = [...mesh.faces.values()].find(
        (f) => isRuledSurface(f.surface) &&
            hasRails(f.surface) &&
            f.surface.railA.curve.type === 'arc',
    );
    if (!sideFace) throw new Error('test setup: cylinder side face not formed');
    return { mesh, sideFace };
}

/** Distance of a point from the +Z axis (the cylinder radius). */
function radial(p: Vector3): number {
    return Math.hypot(p.x, p.y);
}

/**
 * Create a free wire edge between two free vertices carrying a
 * `SurfaceTrim` curve on both halves (Phase 3 has no authoring tool
 * that emits SurfaceTrim — that is Phase 4 — so tests construct the
 * wire directly). We mint a plain wire pair via `makeBezierEdge`
 * (a degenerate straight cubic; the two free vertices share no face,
 * so the face-split guard doesn't fire) and then overwrite the shared
 * curve with the trim. Returns the forward half-edge.
 */
function makeSurfaceTrimWire(
    mesh: HalfEdgeMesh,
    vA: { position: Vector3 },
    vB: { position: Vector3 },
    trim: SurfaceTrim,
): import('./HalfEdgeMesh').HalfEdge {
    const a = vA as import('./HalfEdgeMesh').Vertex;
    const b = vB as import('./HalfEdgeMesh').Vertex;
    const straight = {
        type: 'bezier-cubic' as const,
        controls: [
            a.position.clone(),
            a.position.clone(),
            b.position.clone(),
            b.position.clone(),
        ] as [Vector3, Vector3, Vector3, Vector3],
    };
    const he = mesh.makeBezierEdge(a, b, straight);
    he.curve = trim;
    if (he.twin) he.twin.curve = trim;
    return he;
}

const R = 3;
const H = 4;

describe('EdgeCurve — SurfaceTrim admission (ADR-026 Phase 3)', () => {
    describe('type guard', () => {
        it('isSurfaceTrim returns true for a surface-trim curve', () => {
            const curve: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: 'face-1',
                uvCurve: { type: 'uv-line', start: [0, 0], end: [1, 1] },
            };
            expect(isSurfaceTrim(curve)).toBe(true);
            // Other guards reject it.
            expect(isArc(curve)).toBe(false);
            expect(isBezier(curve)).toBe(false);
            expect(isRationalBezier(curve)).toBe(false);
        });

        it('isSurfaceTrim returns false for line / arc curves', () => {
            expect(isSurfaceTrim(LINE_CURVE)).toBe(false);
            const arc: ArcCurve = {
                type: 'arc',
                center: new Vector3(0, 0, 0),
                normal: new Vector3(0, 0, 1),
                radius: 1,
                startAngle: 0,
                sweepAngle: Math.PI,
                refAxis: new Vector3(1, 0, 0),
            };
            expect(isSurfaceTrim(arc)).toBe(false);
        });
    });

    describe('union exhaustiveness', () => {
        it('a switch over EdgeCurve handles surface-trim with no any / default', () => {
            // This function exists purely to prove the `surface-trim`
            // case is part of the discriminated union — if it weren't,
            // the exhaustive switch would not narrow `c` to `never` in
            // the final arm and `tsc` (strict) would flag the unhandled
            // case. No `any`, no `default`.
            const describeCurve = (c: EdgeCurve): string => {
                switch (c.type) {
                    case 'line': return 'line';
                    case 'arc': return 'arc';
                    case 'ellipse': return 'ellipse';
                    case 'bezier-cubic': return 'bezier-cubic';
                    case 'rational-bezier-cubic': return 'rational-bezier-cubic';
                    case 'bezier-general': return 'bezier-general';
                    case 'rational-bezier-general': return 'rational-bezier-general';
                    case 'surface-trim': return `surface-trim:${c.uvCurve.type}`;
                    case 'surface-intersection': return 'surface-intersection';
                    case 'patch-intersection': return 'patch-intersection';
                    case 'trim-rim': return 'trim-rim';
                    default: {
                        // Exhaustiveness guard: `c` must be `never` here.
                        const _never: never = c;
                        return _never;
                    }
                }
            };
            const trim: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: 'f',
                uvCurve: { type: 'uv-arc', center: [0.5, 0.5], radius: 0.3, startAngle: 0, sweepAngle: 1 },
            };
            expect(describeCurve(trim)).toBe('surface-trim:uv-arc');
            expect(describeCurve(LINE_CURVE)).toBe('line');
        });
    });

    describe('JSON round-trip', () => {
        it('serializes and deserializes a uv-line SurfaceTrim without loss', () => {
            const curve: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: 'host-abc',
                uvCurve: { type: 'uv-line', start: [0.1, 0.2], end: [0.8, 0.95] },
            };
            const json = edgeCurveToJSON(curve);
            expect(json.type).toBe('surface-trim');
            const back = edgeCurveFromJSON(json);
            expect(isSurfaceTrim(back)).toBe(true);
            // Deep equality of the whole curve value.
            expect(back).toEqual(curve);
            // And the JSON owns its own arrays (no shared references).
            if (json.type !== 'surface-trim') throw new Error('type');
            if (json.uvCurve.type !== 'uv-line') throw new Error('uvtype');
            expect(json.uvCurve.start).not.toBe(curve.uvCurve.type === 'uv-line' ? curve.uvCurve.start : null);
        });

        it('serializes and deserializes a uv-arc SurfaceTrim without loss', () => {
            const curve: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: 'host-xyz',
                uvCurve: {
                    type: 'uv-arc',
                    center: [0.5, 0.4],
                    radius: 0.25,
                    startAngle: 0.3,
                    sweepAngle: -1.9,
                },
            };
            const json = edgeCurveToJSON(curve);
            expect(json.type).toBe('surface-trim');
            const back = edgeCurveFromJSON(json);
            expect(isSurfaceTrim(back)).toBe(true);
            expect(back).toEqual(curve);
        });

        it('round-trips through a JSON.stringify / parse cycle (wire-format stable)', () => {
            const curve: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: 'host-1',
                uvCurve: { type: 'uv-arc', center: [0, 1], radius: 2, startAngle: 1, sweepAngle: 3 },
            };
            const wire = JSON.parse(JSON.stringify(edgeCurveToJSON(curve)));
            const back = edgeCurveFromJSON(wire);
            expect(back).toEqual(curve);
        });
    });

    describe('tessellation on a cylinder side face (rail-pair eval)', () => {
        it('a vertical trim (constant-u uv-line = a ruling) tessellates to a STRAIGHT 3D segment', () => {
            const { mesh, sideFace } = makeCylinderSideFace(R, H);
            const trim: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: sideFace.id,
                uvCurve: { type: 'uv-line', start: [0.3, 0], end: [0.3, 1] },
            };
            const poly = tessellateSurfaceTrim(trim, sideFace, mesh);
            expect(poly).not.toBeNull();
            if (!poly) return;
            expect(poly.length).toBeGreaterThanOrEqual(2);

            // Every sample is on the cylinder (radius R) and at a single
            // constant angle (a ruling is axis-parallel on a vertical
            // cylinder) — i.e. the polyline is a straight vertical line.
            const angle0 = Math.atan2(poly[0].y, poly[0].x);
            for (const p of poly) {
                expect(radial(p)).toBeCloseTo(R, 6);
                expect(Math.atan2(p.y, p.x)).toBeCloseTo(angle0, 6);
            }
            // Spans the full wall height z=0 → z=H.
            const zs = poly.map((p) => p.z);
            expect(Math.min(...zs)).toBeCloseTo(0, 6);
            expect(Math.max(...zs)).toBeCloseTo(H, 6);

            // Collinearity: every interior sample lies on the segment
            // (start → end). Cross-product of (p - start) and (end -
            // start) must vanish.
            const start = poly[0];
            const end = poly[poly.length - 1];
            const dir = new Vector3().subVectors(end, start);
            for (const p of poly) {
                const cross = new Vector3()
                    .subVectors(p, start)
                    .cross(dir);
                expect(cross.length()).toBeLessThan(1e-6);
            }
        });

        it('a horizontal trim (constant-v uv-line) tessellates to a CURVED polyline ON the cylinder', () => {
            const { mesh, sideFace } = makeCylinderSideFace(R, H);
            const trim: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: sideFace.id,
                uvCurve: { type: 'uv-line', start: [0, 0.5], end: [1, 0.5] },
            };
            const poly = tessellateSurfaceTrim(trim, sideFace, mesh);
            expect(poly).not.toBeNull();
            if (!poly) return;
            expect(poly.length).toBeGreaterThan(4);

            // Lies on the cylinder: every sample at radius R and at the
            // constant mid-height z = H/2 (follows the surface).
            for (const p of poly) {
                expect(radial(p)).toBeCloseTo(R, 5);
                expect(p.z).toBeCloseTo(H / 2, 5);
            }

            // Genuinely curved (NOT a straight chord): the polyline's
            // total length is meaningfully longer than the straight
            // distance between its endpoints. (For a half-ish sweep on a
            // circle the arc length >> chord.)
            let arcLen = 0;
            for (let i = 1; i < poly.length; i++) {
                arcLen += poly[i].distanceTo(poly[i - 1]);
            }
            const chord = poly[0].distanceTo(poly[poly.length - 1]);
            expect(arcLen).toBeGreaterThan(chord + 0.5);

            // Direction actually changes between consecutive segments
            // (curvature) — consecutive segment directions are not
            // parallel.
            let sawTurn = false;
            for (let i = 2; i < poly.length; i++) {
                const d1 = new Vector3().subVectors(poly[i - 1], poly[i - 2]);
                const d2 = new Vector3().subVectors(poly[i], poly[i - 1]);
                if (d1.length() > 1e-9 && d2.length() > 1e-9) {
                    const cross = new Vector3().crossVectors(d1, d2);
                    if (cross.length() > 1e-6) { sawTurn = true; break; }
                }
            }
            expect(sawTurn).toBe(true);
        });

        it('a uv-arc trim tessellates to samples that lie on the cylinder and bend', () => {
            const { mesh, sideFace } = makeCylinderSideFace(R, H);
            const trim: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: sideFace.id,
                uvCurve: {
                    type: 'uv-arc',
                    center: [0.5, 0.5],
                    radius: 0.3,
                    startAngle: 0,
                    sweepAngle: Math.PI,
                },
            };
            const poly = tessellateSurfaceTrim(trim, sideFace, mesh);
            expect(poly).not.toBeNull();
            if (!poly) return;
            // uv-arc gets adaptive density.
            expect(poly.length).toBeGreaterThanOrEqual(8);

            // On a vertical cylinder EVERY interior surface point is at
            // radius R (the rails share angle at matching u), so all
            // uv-arc samples lie on the cylinder. z stays within the
            // wall band [0, H].
            for (const p of poly) {
                expect(radial(p)).toBeCloseTo(R, 5);
                expect(p.z).toBeGreaterThanOrEqual(-1e-6);
                expect(p.z).toBeLessThanOrEqual(H + 1e-6);
            }
            // The 3D image bends (not collinear).
            let sawTurn = false;
            for (let i = 2; i < poly.length; i++) {
                const d1 = new Vector3().subVectors(poly[i - 1], poly[i - 2]);
                const d2 = new Vector3().subVectors(poly[i], poly[i - 1]);
                const cross = new Vector3().crossVectors(d1, d2);
                if (cross.length() > 1e-6) { sawTurn = true; break; }
            }
            expect(sawTurn).toBe(true);
        });

        it('returns null when the host face exposes no rail pair (planar)', () => {
            const mesh = new HalfEdgeMesh();
            // A triangle face is `kind: 'planar'` (only 4-edge quads
            // become `ruled` per ADR-003), so it exposes no rail pair —
            // a SurfaceTrim on it can't be evaluated and tessellation
            // returns null.
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 0));
            mesh.makeFaceEdge(v3, v1);
            const planar = [...mesh.faces.values()][0];
            expect(planar.surface.kind).toBe('planar');
            const trim: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: planar.id,
                uvCurve: { type: 'uv-line', start: [0, 0], end: [1, 1] },
            };
            expect(tessellateSurfaceTrim(trim, planar, mesh)).toBeNull();
        });
    });

    describe('tessellateHalfEdge / sampleHalfEdgeUniform dispatch', () => {
        it('tessellateHalfEdge resolves a surface-trim edge via the mesh', () => {
            // Build a cylinder, then add a free wire edge carrying a
            // SurfaceTrim curve between two points ON the cylinder
            // surface, and confirm tessellateHalfEdge dispatches to the
            // surface-trim path (curved, on the cylinder).
            const { mesh, sideFace } = makeCylinderSideFace(R, H);
            // Two surface points at the constant-v=0.5 trim's endpoints.
            const trim: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: sideFace.id,
                uvCurve: { type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5] },
            };
            const ref = tessellateSurfaceTrim(trim, sideFace, mesh)!;
            const pStart = ref[0];
            const pEnd = ref[ref.length - 1];
            const vA = mesh.addVertex(pStart.clone());
            const vB = mesh.addVertex(pEnd.clone());
            const he = makeSurfaceTrimWire(mesh, vA, vB, trim);

            const samples = tessellateHalfEdge(he, undefined, mesh);
            expect(samples.length).toBeGreaterThan(2);
            // Endpoints snapped to vertices.
            expect(samples[0].distanceTo(pStart)).toBeLessThan(1e-9);
            expect(samples[samples.length - 1].distanceTo(pEnd)).toBeLessThan(1e-9);
            // All on the cylinder (curved trim, not the chord).
            for (const p of samples) {
                expect(radial(p)).toBeCloseTo(R, 4);
            }
            // It really is curved vs the straight chord.
            const mid = samples[Math.floor(samples.length / 2)];
            const chordMid = new Vector3().addVectors(pStart, pEnd).multiplyScalar(0.5);
            expect(mid.distanceTo(chordMid)).toBeGreaterThan(1e-3);
        });

        it('tessellateHalfEdge throws, never chords, when no mesh is supplied and no host is bound', () => {
            const { mesh, sideFace } = makeCylinderSideFace(R, H);
            const trim: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: sideFace.id,
                uvCurve: { type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5] },
            };
            const ref = tessellateSurfaceTrim(trim, sideFace, mesh)!;
            const vA = mesh.addVertex(ref[0].clone());
            const vB = mesh.addVertex(ref[ref.length - 1].clone());
            const he = makeSurfaceTrimWire(mesh, vA, vB, trim);

            // No mesh and no host bound → a typed throw, not the chord.
            expect(() => tessellateHalfEdge(he)).toThrow(SurfaceTrimUnresolved);
            // Bound, it reads its host with no mesh.
            bindSurfaceTrimHost(trim, sideFace);
            const samples = tessellateHalfEdge(he);
            expect(samples.length).toBeGreaterThan(2);
            expect(samples[0].distanceTo(ref[0])).toBeLessThan(1e-9);
            expect(samples[samples.length - 1].distanceTo(ref[ref.length - 1])).toBeLessThan(1e-9);
        });

        it('sampleHalfEdgeUniform returns exactly count surface points for a surface-trim edge', () => {
            const { mesh, sideFace } = makeCylinderSideFace(R, H);
            const trim: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: sideFace.id,
                uvCurve: { type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5] },
            };
            const ref = tessellateSurfaceTrim(trim, sideFace, mesh)!;
            const vA = mesh.addVertex(ref[0].clone());
            const vB = mesh.addVertex(ref[ref.length - 1].clone());
            const he = makeSurfaceTrimWire(mesh, vA, vB, trim);

            const samples = sampleHalfEdgeUniform(he, 9, mesh);
            expect(samples.length).toBe(9);
            for (const p of samples) {
                expect(radial(p)).toBeCloseTo(R, 4);
            }
            // Snapped endpoints.
            expect(samples[0].distanceTo(ref[0])).toBeLessThan(1e-9);
            expect(samples[8].distanceTo(ref[ref.length - 1])).toBeLessThan(1e-9);
        });

        it('the twin half-edge tessellates the surface-trim in reverse', () => {
            const { mesh, sideFace } = makeCylinderSideFace(R, H);
            const trim: SurfaceTrim = {
                type: 'surface-trim',
                hostFaceId: sideFace.id,
                uvCurve: { type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5] },
            };
            const ref = tessellateSurfaceTrim(trim, sideFace, mesh)!;
            const vA = mesh.addVertex(ref[0].clone());
            const vB = mesh.addVertex(ref[ref.length - 1].clone());
            const he = makeSurfaceTrimWire(mesh, vA, vB, trim);

            const fwd = tessellateHalfEdge(he, undefined, mesh);
            const rev = tessellateHalfEdge(he.twin!, undefined, mesh);
            expect(fwd.length).toBe(rev.length);
            for (let i = 0; i < fwd.length; i++) {
                expect(fwd[i].distanceTo(rev[rev.length - 1 - i])).toBeLessThan(1e-6);
            }
        });
    });
});
