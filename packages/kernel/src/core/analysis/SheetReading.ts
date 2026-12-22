/**
 * Read a closed solid as a sheet of constant thickness: the shape of a
 * sheet-metal part, a bent bracket or a flat plate (ADR-135's sheet, read
 * back from its plate).
 *
 * A solid is a sheet when every face is one of three things:
 *
 * - a **skin**: a flat face with a facing flat face behind it at the
 *   thickness `t`, or a cylinder with a coaxial cylinder whose radius
 *   differs from its own by `t` (a bend: inside and outside);
 * - a **cut face**: a face that lies inside the thickness behind a skin it
 *   meets (a hole's or slot's wall, the strip round the outline, a bend's
 *   end), every point of it between that skin and its partner;
 * - a **feature in the thickness**: a cut face that does not reach through
 *   (an engraving's floor, flat and part-way into the thickness) or a cone
 *   inside it (a countersink).
 *
 * The thickness is the distance most skin area agrees on, weighted by the
 * smaller face of each facing pair. The skins then fall into two sides,
 * joined face to face across their shared edges; the inside is the side
 * that holds the bends' inside cylinders.
 *
 * Everything is read from the faces' own surfaces: a flat face's plane
 * ({@link facePlane}), and a cylinder from the surface the file named
 * (ADR-134 D5, `Face.recognized`) or from two coaxial circular rails of a
 * ruled face. Nothing is sampled for a fit.
 *
 * @module
 */
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { facePlane } from '../half-edge/SolidEdgeFillet';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import { SHEET_FEATURE_DEPTH, SHEET_PARALLEL, SHEET_THICKNESS_SPREAD, SHEET_THIN_REL } from '../math/tolerances/sheetReading';
import { hypot3 } from '../math/hypot';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import * as libm from '../math/fdlibm';

type V = { readonly x: number; readonly y: number; readonly z: number };

/**
 * A bend of a sheet read from a solid: its inside and outside cylinders.
 * @internal
 */
export interface SheetBend {
    /** The face on the inside cylinder. */
    readonly insideFaceId: string;
    /** The face on the outside cylinder. */
    readonly outsideFaceId: string;
    /** A point on the bend's axis. */
    readonly origin: V;
    /** The axis, unit. */
    readonly axis: V;
    /** The inside radius. */
    readonly radius: number;
}

/**
 * A solid read as a sheet.
 * @internal
 */
export interface SheetReading {
    /** The thickness. */
    readonly thickness: number;
    /** The inside skin's faces: flats and the bends' inside cylinders. */
    readonly inside: readonly string[];
    /** The outside skin's faces. */
    readonly outside: readonly string[];
    /** The bends: each inside cylinder face with an outside one across the thickness. */
    readonly bends: readonly SheetBend[];
    /** Faces inside the thickness that reach through it (hole and slot walls, the outline's strip, the bends' ends). */
    readonly cutFaces: readonly string[];
    /** Flat floors part-way into the thickness (engraving, a pocket). */
    readonly engraved: readonly string[];
    /** Cones inside the thickness (countersinks). */
    readonly countersunk: readonly string[];
    /**
     * The most any skin departs from the stated thickness: a facing pair's
     * distance, or a bend's radii or axes, against `thickness`.
     */
    readonly deviation: number;
}

/**
 * Why a solid is not read as a sheet.
 * @internal
 */
export type SheetReadingRefusal =
    | 'open-shell'
    | 'no-facing-skins'
    | 'too-thick'
    | 'faces-outside-thickness'
    | 'skins-not-two-sides';

/**
 * {@link readSheet}'s answer.
 * @internal
 */
export type SheetReadingResult =
    | { readonly ok: true; readonly sheet: SheetReading }
    | { readonly ok: false; readonly reason: SheetReadingRefusal; readonly faceIds: readonly string[] };

interface Plane { readonly n: V; readonly p: V }
interface Cylinder { readonly o: V; readonly a: V; readonly r: number }
interface FaceInfo { readonly face: Face; readonly area: number; readonly plane?: Plane; readonly cylinder?: Cylinder; readonly cone: boolean }

const dot = (a: V, b: V) => a.x * b.x + a.y * b.y + a.z * b.z;
const sub = (a: V, b: V): V => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

/** Distance from `p` to the line through `o` along unit `a`. */
function offAxis(p: V, o: V, a: V): number {
    const d = sub(p, o);
    const along = dot(d, a);
    return hypot3(d.x - along * a.x, d.y - along * a.y, d.z - along * a.z);
}

function halfEdgesOf(face: Face): HalfEdge[] {
    const out: HalfEdge[] = [];
    const walk = (start: HalfEdge | null) => {
        let h = start;
        if (!h) return;
        do {
            out.push(h);
            h = h.next;
        } while (h && h !== start);
    };
    walk(face.outerLoop);
    for (const loop of face.innerLoops) walk(loop);
    return out;
}

/** A face's points: its vertices, the middle of each straight edge, and three points along each curved one. */
function pointsOf(face: Face): V[] {
    const out: V[] = [];
    for (const h of halfEdgesOf(face)) {
        const a = h.twin?.vertex.position, b = h.vertex.position;
        out.push(b);
        if (!a) continue;
        if (h.curve.type === 'line') out.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });
        else out.push(...sampleHalfEdgeAtParameters(h, [0.25, 0.5, 0.75]));
    }
    return out;
}

/** A ruled face's cylinder, from two circular rails on one axis with one radius. */
function railCylinder(face: Face, tol: number): Cylinder | null {
    const arcs = halfEdgesOf(face).map((h) => h.curve).filter((c) => c.type === 'arc');
    if (arcs.length < 2) return null;
    const first = arcs[0];
    for (const c of arcs) {
        if (Math.abs(c.radius - first.radius) > tol) return null;
        if (1 - Math.abs(dot(c.normal, first.normal)) > SHEET_PARALLEL) return null;
        if (offAxis(c.center, first.center, first.normal) > tol) return null;
    }
    return { o: first.center, a: first.normal, r: first.radius };
}

/** A plane face's area from its points (vertices and samples along its edges), by the shoelace formula about its normal. */
function planeArea(face: Face, n: V): number {
    let area = 0;
    for (const loop of [face.outerLoop, ...face.innerLoops]) {
        const pts: V[] = [];
        let h = loop;
        if (h) do {
            const a = h.twin?.vertex.position;
            if (a) pts.push(a);
            if (a && h.curve.type !== 'line') pts.push(...sampleHalfEdgeAtParameters(h, [0.25, 0.5, 0.75]));
            h = h.next!;
        } while (h && h !== loop);
        let c = { x: 0, y: 0, z: 0 };
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i], q = pts[(i + 1) % pts.length];
            c = { x: c.x + p.y * q.z - p.z * q.y, y: c.y + p.z * q.x - p.x * q.z, z: c.z + p.x * q.y - p.y * q.x };
        }
        area += dot(c, n) / 2;
    }
    return Math.abs(area);
}

/** A cylinder face's area from its points: length along the axis times the arc its points span. */
function cylinderArea(face: Face, c: Cylinder): number {
    const pts = pointsOf(face);
    let lo = Infinity, hi = -Infinity, chord = 0;
    const across = pts.map((p) => { const d = sub(p, c.o); const s = dot(d, c.a); lo = Math.min(lo, s); hi = Math.max(hi, s); return sub(d, { x: c.a.x * s, y: c.a.y * s, z: c.a.z * s }); });
    for (const a of across) for (const b of across) { const d = sub(a, b); chord = Math.max(chord, hypot3(d.x, d.y, d.z)); }
    return (hi - lo) * 2 * c.r * libm.asin(Math.min(1, chord / (2 * c.r)));
}

function faceInfo(mesh: HalfEdgeMesh, face: Face, tol: number): FaceInfo {
    // Area weighs a skin's vote for the thickness; read from the face's
    // points, which is enough to weigh and costs no tessellation.
    const claim = face.recognized;
    const cone = claim?.type === 'cone';
    if (face.surface.kind === 'planar' || face.surface.kind === 'ruled') {
        const plane = facePlane(mesh, face);
        if (plane) return { face, area: planeArea(face, plane.normal), plane: { n: plane.normal, p: plane.point }, cone };
    }
    if (claim?.type === 'cylinder') {
        const cylinder = { o: claim.origin, a: claim.axis, r: claim.radius };
        return { face, area: cylinderArea(face, cylinder), cylinder, cone };
    }
    if (face.surface.kind === 'ruled' || face.surface.kind === 'trimmed-rail') {
        const cylinder = railCylinder(face, tol);
        if (cylinder) return { face, area: cylinderArea(face, cylinder), cylinder, cone };
    }
    return { face, area: 0, cone };
}

/** Depth of a point behind a facing-out plane. */
const planeDepth = (pl: Plane) => (p: V) => -dot(sub(p, pl.p), pl.n);

/**
 * Read `mesh`, one closed shell, as a sheet of constant thickness, or
 * say why it is not one.
 * @internal
 */
export function readSheet(mesh: HalfEdgeMesh): SheetReadingResult {
    const faces = [...mesh.faces.values()];
    for (const h of mesh.halfEdges.values()) {
        if (!h.face || !h.twin?.face) return { ok: false, reason: 'open-shell', faceIds: [] };
    }
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const v of mesh.vertices.values()) {
        const p = v.position;
        lo = [Math.min(lo[0], p.x), Math.min(lo[1], p.y), Math.min(lo[2], p.z)];
        hi = [Math.max(hi[0], p.x), Math.max(hi[1], p.y), Math.max(hi[2], p.z)];
    }
    const size = hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    const resolution = RESOLUTION_REL * size;
    const info = faces.map((f) => faceInfo(mesh, f, resolution));
    const byFace = new Map(info.map((i) => [i.face, i]));
    const planes = info.filter((i) => i.plane);
    const cylinders = info.filter((i) => i.cylinder);

    // Candidate thicknesses: facing flat pairs (the second behind the first) and coaxial cylinder pairs.
    const candidates: { t: number; weight: number }[] = [];
    const facing = (a: Plane, b: Plane) => dot(a.n, b.n) < SHEET_PARALLEL - 1;
    const coaxialWithin = (a: Cylinder, b: Cylinder, tol: number) =>
        1 - Math.abs(dot(a.a, b.a)) <= SHEET_PARALLEL && offAxis(b.o, a.o, a.a) <= tol;
    for (let i = 0; i < planes.length; i++) {
        for (let j = i + 1; j < planes.length; j++) {
            const a = planes[i].plane!, b = planes[j].plane!;
            if (!facing(a, b)) continue;
            const t = dot(sub(a.p, b.p), a.n);
            if (t > resolution) candidates.push({ t, weight: Math.min(planes[i].area, planes[j].area) });
        }
    }
    for (let i = 0; i < cylinders.length; i++) {
        for (let j = i + 1; j < cylinders.length; j++) {
            const a = cylinders[i].cylinder!, b = cylinders[j].cylinder!;
            const t = Math.abs(a.r - b.r);
            if (t > resolution && coaxialWithin(a, b, SHEET_THICKNESS_SPREAD * t)) {
                candidates.push({ t, weight: Math.min(cylinders[i].area, cylinders[j].area) });
            }
        }
    }
    if (!candidates.length) return { ok: false, reason: 'no-facing-skins', faceIds: [] };
    // The thickness most skin area agrees on, to within the spread: a
    // window sliding over the candidates sorted by thickness (its ends
    // grow with it), the area summed across it.
    candidates.sort((a, b) => a.t - b.t);
    let thickness = 0, best = -1, w = 0, from = 0, to = 0;
    for (const c of candidates) {
        const reach = SHEET_THICKNESS_SPREAD * c.t;
        while (to < candidates.length && candidates[to].t <= c.t + reach) w += candidates[to++].weight;
        while (candidates[from].t < c.t - reach) w -= candidates[from++].weight;
        if (w > best) { best = w; thickness = c.t; }
    }
    if (thickness > SHEET_THIN_REL * size) return { ok: false, reason: 'too-thick', faceIds: [] };
    const spread = SHEET_THICKNESS_SPREAD * thickness;
    const near = (d: number) => Math.abs(d - thickness) <= spread;

    // Skins: each face with a partner at the thickness; the deviation is the worst partner's miss.
    const partner = new Map<Face, FaceInfo>();
    let deviation = 0;
    for (const a of planes) {
        for (const b of planes) {
            if (a === b || !facing(a.plane!, b.plane!)) continue;
            const d = dot(sub(a.plane!.p, b.plane!.p), a.plane!.n);
            if (!near(d)) continue;
            if (!partner.has(a.face)) partner.set(a.face, b);
            deviation = Math.max(deviation, Math.abs(d - thickness));
        }
    }
    const bends: SheetBend[] = [];
    for (const a of cylinders) {
        for (const b of cylinders) {
            if (a === b) continue;
            const ca = a.cylinder!, cb = b.cylinder!;
            if (!near(Math.abs(ca.r - cb.r)) || !coaxialWithin(ca, cb, spread)) continue;
            if (!partner.has(a.face)) partner.set(a.face, b);
            deviation = Math.max(deviation, Math.abs(Math.abs(ca.r - cb.r) - thickness), offAxis(cb.o, ca.o, ca.a));
            if (ca.r < cb.r) bends.push({ insideFaceId: a.face.id, outsideFaceId: b.face.id, origin: ca.o, axis: ca.a, radius: ca.r });
        }
    }

    // How deep a point lies behind each skin (0 at the skin, the thickness at its partner).
    const depthOf = new Map<Face, (p: V) => number>();
    for (const [face, other] of partner) {
        const own = byFace.get(face)!;
        if (own.plane) depthOf.set(face, planeDepth(own.plane));
        else {
            const c = own.cylinder!, inside = other.cylinder!.r > c.r;
            depthOf.set(face, (p) => (inside ? offAxis(p, c.o, c.a) - c.r : c.r - offAxis(p, c.o, c.a)));
        }
    }

    // Every other face lies inside the thickness behind a skin it meets, or behind one of its neighbors' skins.
    const cutFaces: string[] = [], engraved: string[] = [], countersunk: string[] = [], outsideThickness: string[] = [];
    for (const i of info) {
        if (partner.has(i.face)) continue;
        const skins = new Set<Face>();
        for (const h of halfEdgesOf(i.face)) { const o = h.twin?.face; if (o && partner.has(o)) skins.add(o); }
        if (!skins.size) {
            for (const h of halfEdgesOf(i.face)) {
                const o = h.twin?.face;
                if (!o) continue;
                for (const g of halfEdgesOf(o)) { const s = g.twin?.face; if (s && partner.has(s)) skins.add(s); }
            }
        }
        const depths = [...skins].map((s) => depthOf.get(s)!);
        const points = pointsOf(i.face);
        const inThickness = (d: number) => d >= -spread && d <= thickness + spread;
        if (!depths.length || !points.every((p) => depths.some((f) => inThickness(f(p))))) {
            outsideThickness.push(i.face.id);
            continue;
        }
        const partWay = (d: number) => d > SHEET_FEATURE_DEPTH * thickness && d < (1 - SHEET_FEATURE_DEPTH) * thickness;
        if (i.cone) countersunk.push(i.face.id);
        else if (i.plane && points.every((p) => depths.some((f) => partWay(f(p))))) engraved.push(i.face.id);
        else cutFaces.push(i.face.id);
    }
    if (outsideThickness.length) return { ok: false, reason: 'faces-outside-thickness', faceIds: outsideThickness };

    // Two sides: the skins joined face to face across their edges.
    const side = new Map<Face, number>();
    let sides = 0;
    for (const start of partner.keys()) {
        if (side.has(start)) continue;
        const stack = [start];
        side.set(start, sides);
        while (stack.length) {
            const f = stack.pop()!;
            for (const h of halfEdgesOf(f)) {
                const o = h.twin?.face;
                if (o && partner.has(o) && !side.has(o)) { side.set(o, sides); stack.push(o); }
            }
        }
        sides++;
    }
    const members = (k: number) => [...side].filter(([, s]) => s === k).map(([f]) => f);
    if (sides !== 2) {
        const counts = [...Array(sides).keys()].sort((a, b) => members(b).length - members(a).length);
        return { ok: false, reason: 'skins-not-two-sides', faceIds: counts.slice(2).flatMap((k) => members(k).map((f) => f.id)) };
    }
    const insides = new Set(bends.map((b) => b.insideFaceId));
    const insideScore = (k: number) => members(k).filter((f) => insides.has(f.id)).length;
    const inner = insideScore(1) > insideScore(0) ? 1 : 0;
    return {
        ok: true,
        sheet: {
            thickness,
            inside: members(inner).map((f) => f.id),
            outside: members(1 - inner).map((f) => f.id),
            bends,
            cutFaces,
            engraved,
            countersunk,
            deviation,
        },
    };
}
