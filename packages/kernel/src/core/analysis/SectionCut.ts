/**
 * ADR-108 K5 — a section cut: where a plane cuts the solids of some placed
 * bodies, exactly.
 *
 * Each face is cut by the plane with `intersectPlaneFace` (ADR-108 K3.1) in
 * its body's own frame, so a cylinder's wall gives an ellipse or a circle,
 * a cone's a conic, a flat face a segment, never a chain of chords. The
 * curves are stitched into closed loops (`SectionCutCurves.stitch`); the
 * filled regions come from those loops, each curve sampled within the
 * deviation, as rings in the cut's frame, clipped to its strip and
 * grouped with their holes.
 *
 * A host's section planes computed this from kernel internals; the kernel
 * now owns it. What it computes is unchanged; {@link SectionCutCache}, the
 * bounds below and the face models kept per body only skip work.
 *
 * ## A face in the plane, an edge in the plane
 *
 * There the curves do not close as given: a face in the plane reports no
 * curve, and both faces at an edge in the plane report it. The cut is the
 * limit of the cut a hair toward the viewer: the faces that cross that
 * moved plane bound it, so they alone are cut again on the cut's own
 * plane, and a stretch of a curve along an edge in the plane is kept only
 * where its face leaves the edge toward the viewer
 * (`SectionCutRings.onFaceSide`). A face in the plane is then filled when
 * the solid lies behind it (a box's bottom, cut facing up), not when it
 * lies in front (its top). Only if those curves still do not close is the
 * moved cut kept, a hair off the plane (`SECTION_CUT_STATS.shiftedCuts`).
 *
 * ## Fill
 *
 * Each connected CLOSED face component of a body is filled on its own; a
 * body with an open component (a sheet, a flat sketch) that reaches across
 * the plane is listed in `refused`, and its closed components are still
 * filled. Within a component the loops do not cross, so a loop's nesting
 * depth among the component's loops says whether it bounds material
 * (even) or a hole (odd); a component wound inside out (a cavity's shell)
 * flips that. Loops are oriented counter-clockwise for material and
 * clockwise for holes.
 *
 * ## Cost
 *
 * The work that does not depend on the plane (each body's components,
 * which are closed, their extents and winding, every face's bounding
 * sphere) is read once per call, or once per body version with a
 * {@link SectionCutCache}. A component whose faces' spheres all miss the
 * plane is skipped whole; within one, a face is solved only when its own
 * sphere reaches the plane, as before.
 * @internal
 */
import { Vector2, Vector3, type Matrix4Like } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from '../half-edge/FaceBounds';
import { halfEdgeToMeshGL } from '../half-edge/MeshGLConverter';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { intersectPlaneFace, intersectPlaneFaceModel, type PlaneFaceIntersection } from '../math/PlaneFaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { faceModel, type FaceModel } from '../math/CurveSurfaceIntersection';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { COINCIDENT_ROUNDING_REL, SECTION_DEGENERATE_SHIFT_REL } from '../math/tolerances/scene';
import {
    SECTION_CUT_STATS, conicSizeOf, localPlaneOf, minSegmentsOf, sampleCurve, sectionCurve, stitch,
    type LoopPart, type RawCurve, type SectionConic, type SectionLoop,
} from './SectionCutCurves';
import {
    clipRingsToStrip, groupRingsWithHoles, onFaceSide, pointInRing, ringArea,
    type SectionFaceBoundary, type SectionRegion, type SectionStrip,
} from './SectionCutRings';

export { SECTION_CUT_STATS, sectionLoopArea, type SectionConic, type SectionCurve, type SectionLoop } from './SectionCutCurves';
export { clipRingsToHalfPlane, groupRingsWithHoles, type SectionRegion, type SectionStrip } from './SectionCutRings';

// ─── Types ───────────────────────────────────────────────────────────

/**
 * A body to cut: a mesh and where it stands (column-major 4 × 4, the
 * identity when left out).
 * @internal
 */
export interface SectionCutBody {
    mesh: HalfEdgeMesh;
    matrix?: Matrix4Like | null;
}

/**
 * The cut's plane and frame: `origin` on the plane, `z` its unit normal
 * (toward the viewer), `x` and `y` unit axes in it (`x × y = z`), and the
 * strip of the plane kept.
 * @internal
 */
export interface SectionCutFrame extends SectionStrip {
    origin: Vector3;
    x: Vector3;
    y: Vector3;
    z: Vector3;
}

/** @internal */
export interface SectionCutOptions {
    /** Chord deviation of the rings, world units; unset, each curve at its own render deviation. */
    deviation?: number;
    /** Keeps each body's plane-free work between calls (with `versions`). */
    cache?: SectionCutCache;
    /**
     * Each body's version, by index: while it is the same (`Object.is`) and
     * the body's mesh the same object, `cache` reuses that body's plane-free
     * work. A body with no version is read afresh.
     */
    versions?: readonly unknown[];
    /**
     * Keep each face's model with the body between calls (the default).
     * `false` reads each face through the face model cache every call,
     * which checks the face's content: for a caller whose versions come
     * from the change journal, which does not yet see a face's surface
     * written in place (ADR-120 P2).
     */
    keepFaceModels?: boolean;
}

/**
 * What {@link cutSection} returns.
 * @internal
 */
export interface SectionCutResult {
    /** Every loop, oriented, with its curves (world space). */
    loops: SectionLoop[];
    /** The loops' rings in the frame, unclipped, in the order of `loops`. */
    rings: Vector2[][];
    /** The filled regions: the rings clipped to the strip, grouped with their holes. */
    regions: SectionRegion[];
    /**
     * The bodies (by index, ascending) not filled whole: a face refused,
     * the curves did not close, or an open component reaches across the
     * plane.
     */
    refused: number[];
}

// ─── A body's plane-free work ────────────────────────────────────────

/** A face's bounding sphere, or null when it has no usable bound (never skipped). */
type Sphere = FaceBoundingSphere | null;

interface ComponentPrep {
    faces: Set<string>;
    /** Bounding-box diagonal of its vertices: the join bands' scale. */
    scale: number;
    sign: 1 | -1 | undefined;
    spheres: Map<string, Sphere> | undefined;
    /** The box of its faces' spheres; null when one has no bound. */
    bound: { lo: Vector3; hi: Vector3; rMax: number } | null | undefined;
}

interface BodyPrep {
    closed: ComponentPrep[];
    /** Faces of open components, in the mesh's order. */
    openFaces: string[];
    /** Each face's model, read once and kept with the body (faces stand still while the version does). */
    models: Map<string, FaceModel | string>;
    /** The open faces' corners placed by `matrix` (corners repeat), kept while the matrix is the same. */
    openCorners: { matrix: number[]; points: Vector3[] } | null;
}

/**
 * Each body's plane-free work, kept while the caller's version for it
 * stays the same. One cache can serve many cuts (a plane dragged through
 * a model).
 * @internal
 */
export class SectionCutCache {
    private readonly entries = new WeakMap<HalfEdgeMesh, { version: unknown; prep: BodyPrep }>();

    /** @internal */
    get(mesh: HalfEdgeMesh, version: unknown): BodyPrep | undefined {
        const e = this.entries.get(mesh);
        return e && Object.is(e.version, version) ? e.prep : undefined;
    }

    /** @internal */
    set(mesh: HalfEdgeMesh, version: unknown, prep: BodyPrep): void {
        this.entries.set(mesh, { version, prep });
    }
}

/**
 * A mesh's faces grouped into connected components (faces sharing an
 * edge), by union-find over the half-edge twins.
 * @internal
 */
export function faceComponents(mesh: HalfEdgeMesh): Set<string>[] {
    const parent = new Map<string, string>();
    const find = (x: string): string => {
        let r = x;
        while (parent.get(r) !== r) r = parent.get(r)!;
        let c = x;
        while (parent.get(c) !== r) { const n = parent.get(c)!; parent.set(c, r); c = n; }
        return r;
    };
    for (const id of mesh.faces.keys()) parent.set(id, id);
    for (const he of mesh.halfEdges.values()) {
        const a = he.face?.id;
        const b = he.twin?.face?.id;
        if (!a || !b || !parent.has(a) || !parent.has(b)) continue;
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent.set(ra, rb);
    }
    const groups = new Map<string, Set<string>>();
    for (const id of mesh.faces.keys()) {
        const r = find(id);
        const g = groups.get(r);
        if (g) g.add(id);
        else groups.set(r, new Set([id]));
    }
    return [...groups.values()];
}

/** Bounding-box diagonal of a component's vertices (the join bands' scale). */
function componentScale(mesh: HalfEdgeMesh, faces: ReadonlySet<string>): number {
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const id of faces) {
        const f = mesh.faces.get(id);
        if (!f) continue;
        try {
            for (const v of mesh.getFaceVertices(f, 'outer')) { lo.min(v.position); hi.max(v.position); }
        } catch { /* a corrupt loop adds nothing */ }
    }
    const d = hi.distanceTo(lo);
    return Number.isFinite(d) && d > 0 ? d : 1;
}

/**
 * The body's components, which are closed (every half-edge of their faces
 * has a face on its other side), and the faces of the open ones: one pass
 * over the half-edges.
 */
function prepareBody(mesh: HalfEdgeMesh): BodyPrep {
    const components = faceComponents(mesh);
    const of = new Map<string, number>();
    components.forEach((c, i) => { for (const id of c) of.set(id, i); });
    const open = components.map(() => false);
    for (const he of mesh.halfEdges.values()) {
        if (!he.face) continue;
        const i = of.get(he.face.id);
        if (i !== undefined && !he.twin?.face) open[i] = true;
    }
    const closed: ComponentPrep[] = [];
    const closedIds = new Set<string>();
    components.forEach((faces, i) => {
        if (open[i]) return;
        for (const id of faces) closedIds.add(id);
        closed.push({ faces, scale: componentScale(mesh, faces), sign: undefined, spheres: undefined, bound: undefined });
    });
    const openFaces = [...mesh.faces.keys()].filter((id) => !closedIds.has(id));
    return { closed, openFaces, models: new Map(), openCorners: null };
}

function bodyPrep(body: SectionCutBody, version: unknown, cache: SectionCutCache | undefined): BodyPrep {
    if (!cache || version === undefined) return prepareBody(body.mesh);
    const hit = cache.get(body.mesh, version);
    if (hit) return hit;
    const prep = prepareBody(body.mesh);
    cache.set(body.mesh, version, prep);
    return prep;
}

/** The face's bounding sphere, from its outline's corners; null when there is no usable one. */
function faceSphere(mesh: HalfEdgeMesh, face: Face): Sphere {
    let verts;
    try {
        verts = mesh.getFaceVertices(face, 'outer');
    } catch {
        return null;
    }
    const s: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
    computeFaceBoundingSphere(face, verts, s);
    return Number.isFinite(s.maxRsq) ? s : null;
}

function spheresOf(mesh: HalfEdgeMesh, comp: ComponentPrep): Map<string, Sphere> {
    if (comp.spheres) return comp.spheres;
    const out = new Map<string, Sphere>();
    for (const id of comp.faces) {
        const face = mesh.faces.get(id);
        if (face) out.set(id, faceSphere(mesh, face));
    }
    comp.spheres = out;
    return out;
}

/** Can the plane meet a face with this sphere? (It straddles or touches the plane.) */
function sphereMayCross(sphere: Sphere, plane: { point: Vector3; normal: Vector3 }): boolean {
    if (!sphere) return true;
    const n = plane.normal.clone().normalize();
    const dist = n.x * (sphere.cx - plane.point.x) + n.y * (sphere.cy - plane.point.y) + n.z * (sphere.cz - plane.point.z);
    const r = Math.sqrt(sphere.maxRsq);
    return Math.abs(dist) <= r * (1 + RESOLUTION_REL) + COINCIDENT_ROUNDING_REL * (r + Math.abs(dist));
}

/**
 * Can the plane meet any face of the component? False only when every
 * face's sphere misses it by more than {@link sphereMayCross}'s band, read
 * off the box of the spheres (with that band's rounding term doubled).
 */
function componentMayCross(mesh: HalfEdgeMesh, comp: ComponentPrep, plane: { point: Vector3; normal: Vector3 }): boolean {
    if (comp.bound === undefined) {
        const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
        let rMax = 0;
        let ok = true;
        for (const s of spheresOf(mesh, comp).values()) {
            if (!s) { ok = false; break; }
            const r = Math.sqrt(s.maxRsq);
            rMax = Math.max(rMax, r);
            lo.min(new Vector3(s.cx - r, s.cy - r, s.cz - r));
            hi.max(new Vector3(s.cx + r, s.cy + r, s.cz + r));
        }
        comp.bound = ok && Number.isFinite(lo.x) ? { lo, hi, rMax } : null;
    }
    const b = comp.bound;
    if (!b) return true;
    const n = plane.normal.clone().normalize();
    const c = b.lo.clone().add(b.hi).multiplyScalar(0.5);
    const h = b.hi.clone().sub(b.lo).multiplyScalar(0.5);
    const mid = n.dot(c.sub(plane.point));
    const reach = Math.abs(n.x) * h.x + Math.abs(n.y) * h.y + Math.abs(n.z) * h.z;
    const near = Math.abs(mid) - reach;
    const band = b.rMax * RESOLUTION_REL + 2 * COINCIDENT_ROUNDING_REL * (b.rMax + Math.abs(mid) + reach);
    return !(near > band);
}

/** The sign of a closed component's enclosed volume: +1 outward, −1 inside out. */
function componentSign(mesh: HalfEdgeMesh, faces: ReadonlySet<string>): 1 | -1 {
    let polyhedral = true;
    for (const id of faces) {
        const f = mesh.faces.get(id);
        if (!f) continue;
        if (f.surface.kind !== 'planar' && f.surface.kind !== 'ruled') { polyhedral = false; break; }
        for (const head of [f.outerLoop, ...f.innerLoops]) {
            let h: HalfEdge | null = head;
            for (let k = 0; h && k < 100000; k++) {
                if (h.curve.type !== 'line') { polyhedral = false; break; }
                h = h.next;
                if (h === head) break;
            }
            if (!polyhedral) break;
        }
        if (!polyhedral) break;
    }
    let v6 = 0;
    if (polyhedral) {
        let o: Vector3 | null = null;
        for (const id of faces) {
            const f = mesh.faces.get(id);
            if (!f) continue;
            for (const head of [f.outerLoop, ...f.innerLoops]) {
                if (!head) continue;
                const pts: Vector3[] = [];
                let h: HalfEdge | null = head;
                for (let k = 0; h && k < 100000; k++) { pts.push(h.vertex.position); h = h.next; if (h === head) break; }
                o ??= pts[0];
                const a = pts[0].clone().sub(o);
                for (let i = 1; i + 1 < pts.length; i++) {
                    v6 += a.dot(pts[i].clone().sub(o).cross(pts[i + 1].clone().sub(o)));
                }
            }
        }
    } else {
        const soup = halfEdgeToMeshGL(mesh, 0, faces);
        const P = soup.vertProperties, T = soup.triVerts, np = soup.numProp;
        const nv = P.length / np;
        let ox = 0, oy = 0, oz = 0;
        for (let i = 0; i < P.length; i += np) { ox += P[i]; oy += P[i + 1]; oz += P[i + 2]; }
        ox /= nv; oy /= nv; oz /= nv;
        for (let t = 0; t + 2 < T.length; t += 3) {
            const a = np * T[t], b = np * T[t + 1], c = np * T[t + 2];
            const ax = P[a] - ox, ay = P[a + 1] - oy, az = P[a + 2] - oz;
            const bx = P[b] - ox, by = P[b + 1] - oy, bz = P[b + 2] - oz;
            const cx = P[c] - ox, cy = P[c + 1] - oy, cz = P[c + 2] - oz;
            v6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
        }
    }
    return v6 >= 0 ? 1 : -1;
}

/** A face's boundary for `onFaceSide`; null when its loops cannot be read. */
function boundaryOf(mesh: HalfEdgeMesh, face: Face): SectionFaceBoundary | null {
    try {
        const edges = mesh.getFaceHalfEdges(face, 'all').map((h) => ({
            a: h.twin!.vertex.position, b: h.vertex.position,
            mid: h.curve.type === 'line' ? null : sampleHalfEdgeUniform(h, 2, mesh)[1],
        }));
        const planarNormal = face.surface.kind === 'planar' ? mesh.computePathNormal(mesh.getFaceVertices(face, 'outer')).clone() : null;
        return { edges, planarNormal };
    } catch {
        return null;
    }
}

// ─── One body against one plane ──────────────────────────────────────

/** Column-major identity. */
const IDENTITY: Matrix4Like = { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };

interface ComponentCut {
    refused: boolean;
    /** A face of the component lies in the plane. */
    coplanar: boolean;
    parts: LoopPart[][] | null;
    /** The faces that gave a curve. */
    faces: Set<string>;
}

interface BodyCut {
    ok: boolean;
    loops: SectionLoop[];
    rings: Vector2[][];
}

/** Does any of the open faces reach across the plane? */
function openFacesCross(body: SectionCutBody, prep: BodyPrep, frame: SectionCutFrame): boolean {
    const M = body.matrix ?? IDENTITY;
    const m = Array.from(M.elements);
    let corners = prep.openCorners;
    if (!corners || corners.matrix.some((v, i) => !Object.is(v, m[i]))) {
        const points: Vector3[] = [];
        for (const id of prep.openFaces) {
            const face = body.mesh.faces.get(id);
            if (!face) continue;
            for (const vert of body.mesh.getFaceVertices(face)) points.push(vert.position.clone().applyMatrix4(M));
        }
        corners = prep.openCorners = { matrix: m, points };
    }
    const p = new Vector3();
    let lo = Infinity;
    let hi = -Infinity;
    for (const w of corners.points) {
        const z = p.copy(w).sub(frame.origin).dot(frame.z);
        lo = Math.min(lo, z);
        hi = Math.max(hi, z);
    }
    return lo < 0 && hi > 0;
}

/**
 * `intersectPlaneFace` on a face whose model the body keeps: the face is
 * read (and its content key written) once per body version, not once per
 * cut. The same model the face model cache hands out, so the same curves.
 */
function cutFace(models: Map<string, FaceModel | string>, mesh: HalfEdgeMesh, face: Face, plane: { point: Vector3; normal: Vector3 }): PlaneFaceIntersection {
    let model = models.get(face.id);
    if (model === undefined) {
        const len = plane.normal.length();
        if (!(len > 0) || !Number.isFinite(len)) return intersectPlaneFace(plane, face, { faces: mesh.faces });
        model = cachedFaceModel(face, { faces: mesh.faces }, faceModel, true);
        models.set(face.id, model);
    }
    if (typeof model === 'string') return intersectPlaneFace(plane, face, { faces: mesh.faces });
    return intersectPlaneFaceModel(plane, model, face.surface.kind);
}

/**
 * The loops where the frame's plane cuts the closed components of a body,
 * oriented, with their rings in the frame. `ok` is false when a face
 * refused or the curves did not close.
 */
function cutBody(body: SectionCutBody, index: number, prep: BodyPrep, frame: SectionCutFrame, deviation: number | undefined, models: Map<string, FaceModel | string>): BodyCut {
    const out: BodyCut = { ok: true, loops: [], rings: [] };
    const M = body.matrix ?? IDENTITY;
    const mesh = body.mesh;
    const plane = localPlaneOf(M, frame.origin, frame.z);
    if (!plane) return out;
    const toFrame = (p: Vector3) => {
        const q = p.clone().sub(frame.origin);
        return new Vector2(q.dot(frame.x), q.dot(frame.y));
    };
    for (const comp of prep.closed) {
        if (!componentMayCross(mesh, comp, plane)) continue;
        const scale = comp.scale;
        const spheres = spheresOf(mesh, comp);
        const solve = (pl: { point: Vector3; normal: Vector3 }, only?: ReadonlySet<string>, side?: 1 | -1): ComponentCut => {
            const raws: RawCurve[] = [];
            const faces = new Set<string>();
            let coplanar = false;
            for (const id of only ?? comp.faces) {
                const face = mesh.faces.get(id);
                if (!face || !sphereMayCross(spheres.get(id) ?? null, pl)) continue;
                SECTION_CUT_STATS.faceSolves++;
                const res = cutFace(models, mesh, face, pl);
                if (res.kind === 'refused') return { refused: true, coplanar, parts: null, faces };
                if (res.coplanar) coplanar = true;
                if (res.curves.length > 0) faces.add(id);
                const recs = side === undefined ? res.curves : onFaceSide(boundaryOf(mesh, face), res.curves, pl, side, RESOLUTION_REL * scale);
                if (!recs) return { refused: true, coplanar, parts: null, faces };
                for (const rec of recs) raws.push({ rec, faceId: id, p0: rec.point(0), p1: rec.point(1) });
            }
            // A curve the plane only touches along (a ruling of a wall it is
            // tangent to) bounds no area: left out unless the loops need it.
            const crossing = raws.filter((r) => !r.rec.tangent);
            const parts = stitch(crossing, scale) ?? (crossing.length < raws.length ? stitch(raws, scale) : null);
            return { refused: false, coplanar, parts, faces };
        };
        let cut = solve(plane);
        if (!cut.refused && (cut.coplanar || !cut.parts)) {
            // A face lies in the plane, or the plane passes along an edge so
            // that both faces at it report it: cut a hair toward the viewer
            // (then away), and cut the faces that cross THAT plane again on
            // the plane itself (module doc).
            const unit = plane.normal.clone().normalize();
            for (const sgn of [1, -1]) {
                const moved = solve({ point: plane.point.clone().addScaledVector(unit, sgn * SECTION_DEGENERATE_SHIFT_REL * scale), normal: plane.normal });
                if (moved.refused || moved.coplanar || !moved.parts) continue;
                const onPlane = moved.faces.size > 0 ? solve(plane, moved.faces, sgn as 1 | -1) : moved;
                if (!onPlane.refused && onPlane.parts) {
                    cut = onPlane;
                } else {
                    SECTION_CUT_STATS.shiftedCuts++;
                    cut = moved;
                }
                break;
            }
        }
        if (cut.refused || !cut.parts) { out.ok = false; continue; }
        const parts = cut.parts;
        if (parts.length === 0) continue;

        // Sample each loop (world), then orient it.
        const sampled = parts.map((loop) => {
            const pts: Vector3[] = [];
            for (const part of loop) {
                const c = sectionCurve(part.raw.faceId, part.raw.rec, part.reversed, M);
                const ss = sampleCurve(c.point, deviation, minSegmentsOf(part.raw.rec), conicSizeOf(part.raw.rec, M));
                // The node, once; then the interior samples.
                pts.push(part.start ? part.start.clone().applyMatrix4(M) : ss[0].p);
                for (let k = 1; k + 1 < ss.length; k++) pts.push(ss[k].p);
            }
            return { loop, pts, ring: pts.map(toFrame) };
        }).filter((l) => l.ring.length >= 3 && ringArea(l.ring) !== 0);
        if (sampled.length === 0) continue;
        if (comp.sign === undefined) comp.sign = componentSign(mesh, comp.faces);
        const sign = comp.sign;
        for (const l of sampled) {
            const probe = l.ring[0].clone().add(l.ring[1]).multiplyScalar(0.5);
            const depth = sampled.filter((o) => o !== l && pointInRing(probe, o.ring)).length;
            const want: 1 | -1 = (depth % 2 === 0 ? sign : -sign) as 1 | -1;
            let { loop, pts, ring } = l;
            if (Math.sign(ringArea(ring)) !== want) {
                loop = [...loop].reverse().map((p) => ({ ...p, reversed: !p.reversed }));
                pts = [...pts].reverse();
                ring = [...ring].reverse();
            }
            out.loops.push({
                body: index,
                curves: loop.map((p) => sectionCurve(p.raw.faceId, p.raw.rec, p.reversed, M)),
                points: pts,
                orientation: want,
            });
            out.rings.push(ring);
        }
    }
    return out;
}

// ─── The cut ─────────────────────────────────────────────────────────

/**
 * Cut `bodies` by the frame's plane, exactly: every loop (oriented, its
 * curves naming their faces), the loops' rings in the frame, the filled
 * regions (the rings clipped to the frame's strip, grouped with their
 * holes), and the bodies that could not be filled whole. Reads the
 * meshes; changes nothing.
 * @internal
 */
export function cutSection(
    bodies: readonly SectionCutBody[], frame: SectionCutFrame, opts: SectionCutOptions = {},
): SectionCutResult {
    const loops: SectionLoop[] = [];
    const rings: Vector2[][] = [];
    const refused: number[] = [];
    bodies.forEach((body, index) => {
        const prep = bodyPrep(body, opts.versions?.[index], opts.cache);
        let refuse = prep.openFaces.length > 0 && openFacesCross(body, prep, frame);
        if (prep.closed.length > 0) {
            const cut = cutBody(body, index, prep, frame, opts.deviation, opts.keepFaceModels === false ? new Map() : prep.models);
            if (!cut.ok) refuse = true;
            loops.push(...cut.loops);
            rings.push(...cut.rings);
        }
        if (refuse) refused.push(index);
    });
    return { loops, rings, regions: groupRingsWithHoles(clipRingsToStrip(rings, frame)), refused };
}

/**
 * One curve where a plane meets a face, world space: its points (the exact
 * curve sampled within the deviation, ends included), and its ellipse or
 * circle when it is one.
 * @internal
 */
export interface SectionFaceTrace {
    points: Vector3[];
    conic: SectionConic | null;
    /** The points ARE the curve (a segment), or `conic` states it exactly. */
    exact: boolean;
}

/**
 * Where the plane meets `face` (placed by `matrix`), world space: one trace
 * per curve, a segment or a conic arc carried exactly. Empty when the
 * plane misses the face; null when the face cannot be answered.
 * @internal
 */
export function sectionFaceTraces(
    mesh: HalfEdgeMesh,
    face: Face,
    matrix: Matrix4Like | null,
    plane: { point: Vector3; normal: Vector3 },
    deviation?: number,
): SectionFaceTrace[] | null {
    const M = matrix ?? IDENTITY;
    const local = localPlaneOf(M, plane.point, plane.normal);
    if (!local || !sphereMayCross(faceSphere(mesh, face), local)) return [];
    SECTION_CUT_STATS.faceSolves++;
    const res = intersectPlaneFace(local, face, { faces: mesh.faces });
    if (res.kind === 'refused') return null;
    return res.curves.map((rec) => {
        const c = sectionCurve(face.id, rec, false, M);
        const straight = rec.kind === 'segment' || rec.kind === 'ruling';
        const points = straight ? [c.point(0), c.point(1)] : sampleCurve(c.point, deviation, minSegmentsOf(rec)).map((q) => q.p);
        return { points, conic: c.conic, exact: straight || c.conic !== null };
    });
}
