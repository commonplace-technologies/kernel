/**
 * The sealed hollow of a solid of revolution whose
 * corners the plane solve cannot keep.
 *
 * Offset with every face of a closed solid selected makes a second shell
 * at the distance (`OffsetWall`). Its corners come from the plane solve,
 * which moves each corner linearly with the distance; where a sphere or
 * torus piece meets a face at an angle (a dome on its flat base) the
 * corner of the copies is no such point (the copied sphere meets the
 * copied base on a circle whose radius is not linear in the distance), so
 * the plane solve refuses it (`curved-neighbor`).
 *
 * A solid made by one full turn of a profile about an axis has a copy that
 * is the full turn of the profile's offset: each line moved along its
 * normal, each circle's radius changed, and each corner the meeting of
 * its two offset neighbors (two lines, a line and a circle, or two
 * circles), solved in the profile's plane. That is what is built here,
 * revolved by the same path the Revolve tool takes (`RevolveExact`), so
 * every face of the copy is exact.
 *
 * A part of a turn (end caps: flat faces through the axis) has a copy
 * that is that full turn cut by the end caps' planes, each moved by the
 * distance along its normal: where a sphere or torus meets a moved cap
 * the copy's edge is the plane's section of it (a circle, or a torus's
 * spiric section), which the kernel's exact Boolean cuts. The hollow is
 * then the solid less its copy (or the copy less the solid), by the same
 * Boolean. Moved in place rather than given a wall, the solid becomes
 * its copy (`moveRevolvedInPlace`).
 *
 * Scope: one closed shell, every face selected, every face flat and
 * square to the axis, an end cap through it, or a coaxial cylinder,
 * cone, sphere or torus piece. Anything else is left to the plane
 * solve's refusal.
 */
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { isArc, type ArcCurve } from './EdgeCurve';
import { arcFromThreePoints, pointOnArc } from '../math/ArcMath';
import { faceFrame, patchFacesLoop, reversePatchU, type FaceFrame } from './PlaneResolveFrames';
import type { PlaneMoveLimit } from './PlaneResolve';
import { revolveOpenProfile, revolveProfileFaceted } from './Revolve';
import { exactRevolutionWalls, revolveStations, splitFaceProfile } from './RevolveExact';
import { splitProfileSegments, type ProfileCurve } from './RevolvePatch';
import { addCuboidShell, reverseFaceWindingByComponent } from './CuboidBuilder';
// `addCuboidShell` extrudes: the builders must be registered.
import './CurvedSurfaceBuilders';
import { makeQuadRuledSurface } from './FaceSurface';
import { poleFaceSurface } from './RevolvePoleFaces';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { kernelComposerOrNull } from './LiveComposer';
import { PlaneResolveRejection } from './PlaneResolve';
import { TOLERANCES } from '../math/KernelTolerances';
import { drawFilledFromArrangement } from './FaceDetection';
import { hypot2 } from '../math/hypot';
import { meshToJSON } from './HalfEdgeMeshIO';
import * as libm from '../math/fdlibm';

/** Model-relative tolerance for "on the axis", "in the half-plane", "parallel". */
const REL = TOLERANCES.revolvedHollowRel;
/** A determinant or squared distance below this is degenerate. */
const DEGENERATE = TOLERANCES.revolvedHollowDegenerate;

type V2 = { r: number; z: number };
type Element =
    | { kind: 'line'; a: V2; b: V2 }
    | { kind: 'arc'; a: V2; b: V2; m: V2; c: V2; radius: number };

/**
 * A solid of revolution read as its profile. Valid for the mesh as it
 * was when planned.
 * @internal
 */
export interface RevolvedHollowPlan {
    readonly origin: Vector3;
    /** Unit axis. */
    readonly axis: Vector3;
    /** Unit direction of the profile's half-plane, square to the axis. */
    readonly radial: Vector3;
    /** The profile, in `(r, z)`, in walk order. */
    readonly elements: readonly Element[];
    /** A closed profile (a torus) or one from the axis back to the axis. */
    readonly closed: boolean;
    /** +1 when the solid lies to the left of the walk in `(r, z)`, −1 to its right. */
    readonly inside: 1 | -1;
    /** The nearest distances either side of zero at which the profile's offset breaks. */
    readonly min: PlaneMoveLimit | null;
    readonly max: PlaneMoveLimit | null;
    /** A part of a turn: its end caps' planes (through the axis, outward
     * normals, one per plane), and whether the solid lies in both of
     * their half-spaces (a turn of at most a half) or in either. */
    readonly ends?: { readonly planes: readonly { normal: Vector3; point: Vector3 }[]; readonly within: 'both' | 'either' };
}

/**
 * Plan the sealed hollow of `faces` as a solid of revolution, or `null`
 * when they are not one (see the module doc's scope).
 * @internal
 */
export function planRevolvedHollow(mesh: HalfEdgeMesh, faces: readonly Face[]): RevolvedHollowPlan | null {
    const selected = new Set(faces);
    if (selected.size === 0) return null;
    // One closed shell, all of it selected.
    for (const f of selected) {
        for (const he of mesh.getFaceHalfEdges(f, 'all')) {
            const other = he.twin?.face;
            if (!other || !selected.has(other)) return null;
        }
    }
    // The axis: every curved face's, all one line; every flat face square to it.
    const frames: FaceFrame[] = [];
    for (const f of selected) {
        const frame = faceFrame(mesh, f);
        if (!frame) return null;
        frames.push(frame);
    }
    let axis: Vector3 | null = null;
    let origin: Vector3 | null = null;
    let size = 0;
    for (const f of selected) for (const v of mesh.getFaceVertices(f)) size = Math.max(size, v.position.length());
    const tol = REL * Math.max(1, size);
    for (const frame of frames) {
        if (frame.kind === 'plane') continue;
        if (frame.kind === 'prism') return null; // an elliptic wall is not revolved
        const a = frame.axis.clone().normalize();
        const o = frame.kind === 'tube' ? frame.center : frame.base;
        if (!axis || !origin) { axis = a; origin = o.clone(); continue; }
        if (1 - Math.abs(a.dot(axis)) > REL) return null;
        const off = o.clone().sub(origin);
        if (off.addScaledVector(axis, -off.dot(axis)).length() > tol * 1e3) return null;
    }
    if (!axis || !origin) return null;
    // Flat faces square to the axis, or end caps: planes through it.
    const capPlanes: { normal: Vector3; point: Vector3 }[] = [];
    const selectedList = [...selected];
    for (let i = 0; i < frames.length; i++) {
        const frame = frames[i];
        if (frame.kind !== 'plane' || 1 - Math.abs(frame.normal.dot(axis)) <= REL) continue;
        const point = mesh.getFaceVertices(selectedList[i])[0]?.position;
        if (!point) return null;
        const normal = frame.normal.clone().normalize();
        // An end cap holds the axis; any other flat side is not revolved.
        if (Math.abs(normal.dot(axis)) > REL || Math.abs(normal.dot(origin.clone().sub(point))) > tol * 1e3) return null;
        if (!capPlanes.some((q) => q.normal.dot(normal) > 1 - REL)) capPlanes.push({ normal, point: point.clone() });
    }
    if (capPlanes.length > 2) return null;
    const ax = axis;
    const o = origin;
    const rz = (p: Vector3, radial: Vector3): V2 => {
        const q = p.clone().sub(o);
        return { r: q.dot(radial), z: q.dot(ax) };
    };
    const offAxis = (p: Vector3) => {
        const q = p.clone().sub(o);
        return q.addScaledVector(ax, -q.dot(ax));
    };

    // The profile's half-plane: through a corner off the axis.
    let radial: Vector3 | null = null;
    for (const f of selected) {
        for (const v of mesh.getFaceVertices(f)) {
            const d = offAxis(v.position);
            if (d.length() > tol * 1e3) { radial = d.normalize(); break; }
        }
        if (radial) break;
    }
    if (!radial) return null;
    const rad = radial;
    const inHalfPlane = (p: Vector3) => {
        const d = offAxis(p);
        const len = d.length();
        return len <= tol * 1e3 || (d.dot(rad) > 0 && Math.abs(d.dot(rad) - len) <= tol * 1e3);
    };
    const meridianNormal = new Vector3().crossVectors(rad, ax);

    // Its edges: lines and meridian circles with both ends in it.
    const edges: HalfEdge[] = [];
    const seen = new Set<HalfEdge>();
    for (const f of selected) {
        for (const he of mesh.getFaceHalfEdges(f, 'all')) {
            if (seen.has(he)) continue;
            seen.add(he);
            if (he.twin) seen.add(he.twin);
            const a = he.twin!.vertex.position;
            const b = he.vertex.position;
            if (!inHalfPlane(a) || !inHalfPlane(b)) continue;
            if (offAxis(a).length() <= tol * 1e3 && offAxis(b).length() <= tol * 1e3) continue;
            if (isArc(he.curve)) {
                if (1 - Math.abs(he.curve.normal.dot(meridianNormal)) > TOLERANCES.tangentParallelism) continue;
                if (!inHalfPlane(pointOnArc(he.curve, 0.5))) continue;
            } else if (he.curve.type !== 'line') {
                return null;
            }
            edges.push(he);
        }
    }
    if (edges.length === 0) return null;
    // Chain them: from a corner on the axis to the other, or round a loop.
    const at = new Map<Vertex, HalfEdge[]>();
    for (const he of edges) {
        for (const v of [he.vertex, he.twin!.vertex]) at.set(v, [...(at.get(v) ?? []), he]);
    }
    for (const list of at.values()) if (list.length > 2) return null;
    const ends = [...at.entries()].filter(([, list]) => list.length === 1).map(([v]) => v);
    const closed = ends.length === 0;
    if (!closed && ends.length !== 2) return null;
    if (!closed && ends.some((v) => offAxis(v.position).length() > tol * 1e3)) return null;
    let v: Vertex = closed ? edges[0].twin!.vertex : ends[0];
    const walk: { from: Vertex; to: Vertex; he: HalfEdge }[] = [];
    const used = new Set<HalfEdge>();
    for (let i = 0; i < edges.length; i++) {
        const next = at.get(v)!.find((he) => !used.has(he));
        if (!next) break;
        used.add(next);
        const to = next.vertex === v ? next.twin!.vertex : next.vertex;
        walk.push({ from: v, to, he: next });
        v = to;
    }
    if (walk.length !== edges.length) return null;
    const elements: Element[] = walk.map(({ from, to, he }) => {
        const a = rz(from.position, rad);
        const b = rz(to.position, rad);
        if (!isArc(he.curve)) return { kind: 'line', a, b };
        const c = rz(he.curve.center, rad);
        return { kind: 'arc', a, b, m: rz(pointOnArc(he.curve, 0.5), rad), c, radius: he.curve.radius };
    });
    // Which side the solid is: the walk's signed area (closed along the axis).
    const pts: V2[] = [];
    for (const el of elements) pts.push(el.a, ...(el.kind === 'arc' ? [el.m] : []));
    pts.push(elements[elements.length - 1].b);
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % pts.length];
        area += p.r * q.z - q.r * p.z;
    }
    if (Math.abs(area) <= tol) return null;
    const inside: 1 | -1 = area > 0 ? 1 : -1;
    // A part of a turn: in both caps' half-spaces (at most a half turn) or
    // in either (more).
    let capEnds: RevolvedHollowPlan['ends'];
    if (capPlanes.length > 0) {
        const behind = (p: Vector3) => capPlanes.every((q) => q.normal.dot(p.clone().sub(q.point)) <= tol * 1e3);
        const within = [...selected].every((f) => mesh.getFaceVertices(f).every((v) => behind(v.position))) ? 'both' : 'either';
        if (within === 'either' && capPlanes.length !== 2) return null;
        capEnds = { planes: capPlanes, within };
    }
    const partial = { origin: o, axis: ax, radial: rad, elements, closed, inside, min: null, max: null, ends: capEnds };
    if (!offsetProfile(partial, 0)) return null;
    const scale = Math.max(...pts.map((p) => hypot2(p.r, p.z)), REL);
    const ids = faces.map((f) => f.id);
    return { ...partial, min: limitOf(partial, -1, scale, ids), max: limitOf(partial, 1, scale, ids) };
}

/** The first distance (in `sign`'s direction) at which the offset profile breaks, or `null` within `10 × scale`. */
function limitOf(plan: RevolvedHollowPlan, sign: 1 | -1, scale: number, faceIds: readonly string[]): PlaneMoveLimit | null {
    const steps = 400;
    let lo = 0;
    let hi: number | null = null;
    for (let i = 1; i <= steps; i++) {
        const t = (10 * scale * i) / steps;
        if (!offsetProfile(plan, sign * t)) { hi = t; break; }
        lo = t;
    }
    if (hi === null) return null;
    let bad: number = hi;
    for (let k = 0; k < 50; k++) {
        const mid = 0.5 * (lo + bad);
        if (offsetProfile(plan, sign * mid)) lo = mid; else bad = mid;
    }
    return { t: sign * bad, reason: 'edge-collapses', faceIds, vertexIds: [] };
}

const sub = (p: V2, q: V2): V2 => ({ r: p.r - q.r, z: p.z - q.z });
const add = (p: V2, q: V2, s = 1): V2 => ({ r: p.r + s * q.r, z: p.z + s * q.z });
const dot = (p: V2, q: V2) => p.r * q.r + p.z * q.z;
const cross = (p: V2, q: V2) => p.r * q.z - p.z * q.r;
const len = (p: V2) => hypot2(p.r, p.z);
const unit = (p: V2): V2 => { const l = len(p); return { r: p.r / l, z: p.z / l }; };

/** The unit outward normal (away from the solid) at `p` on `el`. */
function outwardAt(plan: Pick<RevolvedHollowPlan, 'inside'>, el: Element, p: V2): V2 {
    let t: V2;
    if (el.kind === 'line') {
        t = unit(sub(el.b, el.a));
    } else {
        const radial = unit(sub(p, el.c));
        t = { r: -radial.z, z: radial.r };
        if (dot(t, sub(el.b, el.a)) < 0) t = { r: -t.r, z: -t.z };
    }
    // The solid lies to the left of the walk when `inside` is +1: outward is right.
    return plan.inside === 1 ? { r: t.z, z: -t.r } : { r: -t.z, z: t.r };
}

/** An element's offset carrier: a line (point, direction) or a circle (center, radius). */
type Carrier = { kind: 'line'; p: V2; d: V2 } | { kind: 'circle'; c: V2; radius: number };

function carrierOf(plan: Pick<RevolvedHollowPlan, 'inside'>, el: Element, d: number): Carrier | null {
    if (el.kind === 'line') {
        const n = outwardAt(plan, el, el.a);
        return { kind: 'line', p: add(el.a, n, d), d: unit(sub(el.b, el.a)) };
    }
    const n = outwardAt(plan, el, el.m);
    const sigma = Math.sign(dot(n, sub(el.m, el.c)));
    const radius = el.radius + sigma * d;
    return radius > 0 ? { kind: 'circle', c: el.c, radius } : null;
}

/** The meetings of two carriers. */
function meet(x: Carrier, y: Carrier): V2[] {
    if (x.kind === 'line' && y.kind === 'line') {
        const den = cross(x.d, y.d);
        if (Math.abs(den) < DEGENERATE) return [];
        const t = cross(sub(y.p, x.p), y.d) / den;
        return [add(x.p, x.d, t)];
    }
    if (x.kind === 'circle' && y.kind === 'line') return meet(y, x);
    if (x.kind === 'line' && y.kind === 'circle') {
        const f = sub(x.p, y.c);
        const b = dot(f, x.d);
        const c = dot(f, f) - y.radius * y.radius;
        let disc = b * b - c;
        if (disc < 0) {
            if (disc < -REL * y.radius * y.radius) return [];
            disc = 0;
        }
        const s = Math.sqrt(disc);
        return [add(x.p, x.d, -b - s), add(x.p, x.d, -b + s)];
    }
    const cx = x as Extract<Carrier, { kind: 'circle' }>;
    const cy = y as Extract<Carrier, { kind: 'circle' }>;
    const dv = sub(cy.c, cx.c);
    const dd = len(dv);
    if (dd < DEGENERATE) return [];
    const a = (cx.radius * cx.radius - cy.radius * cy.radius + dd * dd) / (2 * dd);
    let h2 = cx.radius * cx.radius - a * a;
    if (h2 < 0) {
        if (h2 < -REL * cx.radius * cx.radius) return [];
        h2 = 0;
    }
    const h = Math.sqrt(h2);
    const u = unit(dv);
    const base = add(cx.c, u, a);
    const perp = { r: -u.z, z: u.r };
    return [add(base, perp, h), add(base, perp, -h)];
}

const nearest = (pts: V2[], to: V2): V2 | null =>
    pts.length === 0 ? null : pts.reduce((best, p) => (len(sub(p, to)) < len(sub(best, to)) ? p : best));

/**
 * The profile offset by `d` (outward positive): its corners re-solved, each
 * element with its new ends (and an arc's new mid point). `null` when an
 * element would collapse or turn over, or a corner leave its half-plane.
 * @internal
 */
function offsetProfile(plan: Pick<RevolvedHollowPlan, 'elements' | 'closed' | 'inside'>, d: number): Element[] | null {
    const els = plan.elements;
    const n = els.length;
    const carriers = els.map((el) => carrierOf(plan, el, d));
    if (carriers.some((c) => !c)) return null;
    const corner = (k: number): V2 | null => {
        // The corner at the start of element k.
        const el = els[k];
        const guess = add(el.a, outwardAt(plan, el, el.a), d);
        if (!plan.closed && k === 0) return nearest(meet(carriers[0]!, { kind: 'line', p: { r: 0, z: 0 }, d: { r: 0, z: 1 } }), guess);
        const prev = carriers[(k + n - 1) % n]!;
        const here = carriers[k]!;
        const pts = meet(prev, here);
        if (pts.length === 0) {
            // Two pieces of one line or one circle (a corner that is no
            // corner): the point moves along their normal.
            if (prev.kind === 'line' && here.kind === 'line') return guess;
            if (prev.kind === 'circle' && here.kind === 'circle' && len(sub(prev.c, here.c)) <= REL * Math.max(1, prev.radius)
                && Math.abs(prev.radius - here.radius) <= REL * Math.max(1, prev.radius)) return guess;
            return null;
        }
        return nearest(pts, guess);
    };
    const starts: V2[] = [];
    for (let k = 0; k < n; k++) {
        const c = corner(k);
        if (!c) return null;
        starts.push(c);
    }
    let last: V2 | null;
    if (plan.closed) {
        last = starts[0];
    } else {
        const el = els[n - 1];
        last = nearest(meet(carriers[n - 1]!, { kind: 'line', p: { r: 0, z: 0 }, d: { r: 0, z: 1 } }), add(el.b, outwardAt(plan, el, el.b), d));
    }
    if (!last) return null;
    const size = Math.max(...els.map((el) => Math.max(len(el.a), len(el.b))), 1);
    const out: Element[] = [];
    for (let k = 0; k < n; k++) {
        const el = els[k];
        const a = starts[k];
        const b = k + 1 < n ? starts[k + 1] : last;
        if (a.r < -REL * size || b.r < -REL * size) return null;
        if (el.kind === 'line') {
            if (!(dot(sub(b, a), sub(el.b, el.a)) > REL * size * size)) return null;
            out.push({ kind: 'line', a, b });
            continue;
        }
        const carrier = carriers[k] as Extract<Carrier, { kind: 'circle' }>;
        // The arc keeps its turning direction; its new span must stay short of a half turn.
        const turn = Math.sign(cross(sub(el.a, el.c), sub(el.m, el.c)));
        const angle = (p: V2) => libm.atan2(p.z - el.c.z, p.r - el.c.r);
        let span = (angle(b) - angle(a)) * turn;
        while (span < 0) span += 2 * Math.PI;
        while (span >= 2 * Math.PI) span -= 2 * Math.PI;
        if (!(span > REL) || span > Math.PI) return null;
        const mid = angle(a) + (turn * span) / 2;
        const m = { r: el.c.r + carrier.radius * libm.cos(mid), z: el.c.z + carrier.radius * libm.sin(mid) };
        out.push({ kind: 'arc', a, b, m, c: el.c, radius: carrier.radius });
    }
    return out;
}

/** A profile point back in the model. */
function toModel(plan: RevolvedHollowPlan, p: V2): Vector3 {
    return plan.origin.clone().addScaledVector(plan.radial, p.r).addScaledVector(plan.axis, p.z);
}

/**
 * The copy at `d`, as pairs of points for a preview: the offset profile at
 * four quarter turns, and the circle each of its corners turns round.
 * @internal
 */
export function revolvedHollowSegments(plan: RevolvedHollowPlan, d: number): Vector3[] {
    const prof = offsetProfile(plan, d);
    if (!prof) return [];
    const pairs: Vector3[] = [];
    const around = (p: V2, q: number) => {
        const v = toModel(plan, p).sub(plan.origin);
        return v.applyAxisAngle(plan.axis, q).add(plan.origin);
    };
    for (let k = 0; k < 4; k++) {
        const q = (k * Math.PI) / 2;
        for (const el of prof) {
            if (el.kind === 'line') { pairs.push(around(el.a, q), around(el.b, q)); continue; }
            const pts: V2[] = [];
            const a0 = libm.atan2(el.a.z - el.c.z, el.a.r - el.c.r);
            const am = libm.atan2(el.m.z - el.c.z, el.m.r - el.c.r);
            let half = am - a0;
            while (half > Math.PI) half -= 2 * Math.PI;
            while (half < -Math.PI) half += 2 * Math.PI;
            for (let i = 0; i <= 8; i++) {
                const t = a0 + (2 * half * i) / 8;
                pts.push({ r: el.c.r + el.radius * libm.cos(t), z: el.c.z + el.radius * libm.sin(t) });
            }
            for (let i = 0; i < 8; i++) pairs.push(around(pts[i], q), around(pts[i + 1], q));
        }
    }
    for (const el of prof) {
        if (el.a.r <= REL) continue;
        for (let i = 0; i < 32; i++) pairs.push(around(el.a, (i * Math.PI) / 16), around(el.a, ((i + 1) * Math.PI) / 16));
    }
    return pairs;
}

/**
 * Build the copy at `d` into `mesh` as a shell of its own, and turn
 * whichever shell faces the hollow (the copy behind the faces, or the
 * originals in front of them) inward. Returns the copy's faces.
 * @throws {Error} when the offset profile breaks at `d` (the plan's range
 *   says where); `mesh` is then untouched.
 * @internal
 */
export function buildRevolvedHollow(mesh: HalfEdgeMesh, plan: RevolvedHollowPlan, faces: readonly Face[], d: number): Face[] {
    const shell = fullTurnCopy(plan, d);
    // A part of a turn: the full turn's copy cut by its end caps' planes,
    // each moved by `d` along its normal; the hollow between it and the
    // solid by the same Boolean.
    if (plan.ends) {
        if (computeSignedVolume(shell) < 0) turnInward(shell, [...shell.faces.values()]);
        return hollowByBoolean(mesh, faces, cutToEnds(shell, plan.ends, d, reachOf(mesh, plan.origin) + Math.abs(d)), d);
    }
    const copy = shell;
    // The hollow lies between the shells: the copy faces out when it is
    // the outer one, in (at the hollow) when it is the inner one.
    if (computeSignedVolume(copy) > 0 !== d > 0) turnInward(copy, [...copy.faces.values()]);

    const merged = meshToJSON(mesh);
    const extra = meshToJSON(copy);
    merged.vertices = [...merged.vertices, ...extra.vertices];
    merged.halfEdges = [...merged.halfEdges, ...extra.halfEdges];
    merged.faces = [...merged.faces, ...extra.faces];
    mesh.fromJSON(merged);
    if (d > 0) turnInward(mesh, faces.map((f) => mesh.faces.get(f.id)!).filter(Boolean));
    return extra.faces.map((f: { id: string }) => mesh.faces.get(f.id)!).filter(Boolean);
}

/**
 * Move the solid of `faces` (every face of its shell) in place by `d`:
 * the solid becomes its copy at `d` (a part of a turn's cut to its moved
 * end caps), the rest of `mesh` untouched. Returns the copy's faces.
 * @throws {Error} when the offset profile breaks at `d`; `mesh` is then untouched.
 * @throws {PlaneResolveRejection} (`curved-neighbor`) when a part of a
 *   turn's cut cannot be made; `mesh` is then untouched.
 * @internal
 */
export function moveRevolvedInPlace(mesh: HalfEdgeMesh, plan: RevolvedHollowPlan, faces: readonly Face[], d: number): Face[] {
    let copy = fullTurnCopy(plan, d);
    if (computeSignedVolume(copy) < 0) turnInward(copy, [...copy.faces.values()]);
    if (plan.ends) copy = cutToEnds(copy, plan.ends, d, reachOf(mesh, plan.origin) + Math.abs(d));
    // The solid's shell out, the copy in.
    const gone = new Set(faces.map((f) => f.id));
    const json = meshToJSON(mesh);
        const kept = new Set<string>();
    json.halfEdges = json.halfEdges.filter((h: { id: string; face?: string; vertex: string }) => {
        if (h.face !== undefined && gone.has(h.face)) return false;
        kept.add(h.vertex);
        return true;
    });
    json.faces = json.faces.filter((f: { id: string }) => !gone.has(f.id));
    json.vertices = json.vertices.filter((v: { id: string }) => kept.has(v.id));
    const extra = meshToJSON(copy);
    json.vertices = [...json.vertices, ...extra.vertices];
    json.halfEdges = [...json.halfEdges, ...extra.halfEdges];
    json.faces = [...json.faces, ...extra.faces];
    mesh.fromJSON(json);
    return extra.faces.map((f: { id: string }) => mesh.faces.get(f.id)!).filter(Boolean);
}

/** The full turn of the profile's offset at `d`, as a mesh of its own. */
function fullTurnCopy(plan: RevolvedHollowPlan, d: number): HalfEdgeMesh {
    const prof = offsetProfile(plan, d);
    if (!prof) throw new Error('buildRevolvedHollow: the profile does not offset that far');
    const shell = new HalfEdgeMesh();
    const axis = { origin: plan.origin.clone(), direction: plan.axis.clone() };
    const curveOf = (el: Element): ArcCurve | null =>
        el.kind === 'arc' ? arcFromThreePoints(toModel(plan, el.a), toModel(plan, el.m), toModel(plan, el.b)) : null;
    const stations = revolveStations(2 * Math.PI);
    const step = (2 * Math.PI) / stations;
    if (plan.closed) {
        const points = prof.map((el) => toModel(plan, el.a));
        const v0 = shell.addVertex(points[0].clone());
        let prev = v0;
        for (let i = 1; i < points.length; i++) prev = shell.makeEdgeVertex(prev, points[i].clone()).vertex;
        const face = drawFilledFromArrangement(shell, () => [shell.makeFaceEdge(prev, v0)], false)[0].face!;
        for (const he of shell.getFaceHalfEdges(face, 'outer')) {
            const a = he.twin!.vertex.position;
            const k = points.findIndex((p) => p.distanceTo(a) < REL * Math.max(1, p.length()));
            const b = he.vertex.position;
            const forward = points[(k + 1) % points.length].distanceTo(b) < REL * Math.max(1, b.length());
            const curve = curveOf(prof[forward ? k : (k + points.length - 1) % points.length]);
            if (curve) { he.curve = curve; he.twin!.curve = curve; }
        }
        const segs = splitFaceProfile(shell, face, Math.PI / 2);
        const { sideFaces } = revolveProfileFaceted(shell, face, axis, stations, 2 * Math.PI);
        exactRevolutionWalls(shell, sideFaces, axis, step, segs);
    } else {
        const points = [...prof.map((el) => toModel(plan, el.a)), toModel(plan, prof[prof.length - 1].b)];
        const curves: (ProfileCurve | null)[] = prof.map(curveOf);
        const sp = splitProfileSegments(points, curves, false, Math.PI / 2);
        const verts = sp.points.map((p) => shell.addVertex(p.clone()));
        const { sideFaces } = revolveOpenProfile(shell, verts, axis, stations, 2 * Math.PI);
        exactRevolutionWalls(shell, sideFaces, axis, step, sp.curves.map((curve, k) => ({ a: sp.points[k], b: sp.points[k + 1], curve })));
    }
    return shell;
}

/** The farthest a vertex of `mesh` lies from `p`. */
function reachOf(mesh: HalfEdgeMesh, p: Vector3): number {
    let r = 0;
    for (const v of mesh.vertices.values()) r = Math.max(r, v.position.distanceTo(p));
    return r;
}

/**
 * The full turn `shell` (facing out) cut to a part of a turn: kept in
 * both of the end caps' half-spaces (a turn of at most a half) or in
 * either, each plane moved by `d` along its outward normal. Runs the
 * kernel's exact Boolean (`kernelComposerOrNull`); refused while it has
 * not loaded, or when the cut does not leave one solid.
 */
function cutToEnds(shell: HalfEdgeMesh, ends: NonNullable<RevolvedHollowPlan['ends']>, d: number, reach: number): HalfEdgeMesh {
    const composer = kernelComposerOrNull();
    const refuse = (why: string): never => {
        throw new PlaneResolveRejection('curved-neighbor', /* internal */ `a part of a turn: ${why}`);
    };
    if (!composer) return refuse(/* internal */ 'the Boolean that cuts its copy at its end caps has not loaded.');
    const size = 4 * reach;
    const planes = ends.planes.map((q) => ({ normal: q.normal, point: q.point.clone().addScaledVector(q.normal, d) }));
    // What is cut away: beyond either plane (at most a half turn), or
    // beyond both (more): the first's far side less the second's near one.
    const beyond = (q: { normal: Vector3; point: Vector3 }, side: 1 | -1) => halfSpaceBox(q.point, q.normal.clone().multiplyScalar(side), size);
    const negatives: HalfEdgeMesh[] = [];
    if (ends.within === 'both') {
        for (const q of planes) negatives.push(beyond(q, 1));
    } else {
        const wedge = composer.composeAssemblySyncIfReady([beyond(planes[0], 1)], [{ mesh: beyond(planes[1], -1) }]);
        if (!wedge) return refuse(/* internal */ 'the wedge outside its ends could not be built.');
        negatives.push(wedge.mesh);
    }
    let out: HalfEdgeMesh | null = null;
    try {
        out = composer.composeAssemblySyncIfReady([shell], negatives.map((mesh) => ({ mesh })))?.mesh ?? null;
    } catch (e) {
        return refuse(/* internal */ `the cut at its end caps failed (${(e as Error).message}).`);
    }
    if (!out || out.faces.size === 0 || validateMesh(out, '+1', { expectClosed: true }).length > 0) return refuse(/* internal */ 'the cut at its end caps does not leave one clean solid.');
    return out;
}

/**
 * The hollow between the solid of `faces` and its copy `copy` (facing
 * out): the solid less the copy inside it (`d < 0`), or the copy less the
 * solid (`d > 0`), written into `mesh`. Returns the copy's faces: the
 * result's shell that is not the solid's outside (`d < 0`), or is (`d > 0`).
 */
function hollowByBoolean(mesh: HalfEdgeMesh, faces: readonly Face[], copy: HalfEdgeMesh, d: number): Face[] {
    const composer = kernelComposerOrNull()!;
    const solid = new HalfEdgeMesh();
    solid.fromJSON(meshToJSON(mesh));
    const [outer, inner] = d < 0 ? [solid, copy] : [copy, solid];
    let result: HalfEdgeMesh | null = null;
    try {
        result = composer.composeAssemblySyncIfReady([outer], [{ mesh: inner }])?.mesh ?? null;
    } catch (e) {
        throw new PlaneResolveRejection('curved-neighbor', /* internal */ `a part of a turn: the hollow failed (${(e as Error).message}).`, faces.map((f) => f.id));
    }
    if (!result) throw new PlaneResolveRejection('curved-neighbor', /* internal */ 'a part of a turn: the hollow was not built.', faces.map((f) => f.id));
    // The two shells: the copy's is the inner (`d < 0`) or the outer one.
    const shells = shellsOf(result);
    if (shells.length !== 2) throw new PlaneResolveRejection('curved-neighbor', /* internal */ 'a part of a turn: the hollow is not two shells.', faces.map((f) => f.id));
    const vol = (fs: Face[]) => Math.abs(shellVolume(result!, fs));
    const [small, large] = vol(shells[0]) < vol(shells[1]) ? [shells[0], shells[1]] : [shells[1], shells[0]];
    const copyIds = new Set((d < 0 ? small : large).map((f) => f.id));
    mesh.fromJSON(meshToJSON(result));
    return [...mesh.faces.values()].filter((f) => copyIds.has(f.id));
}

/** The faces of `mesh` in groups joined across edges. */
function shellsOf(mesh: HalfEdgeMesh): Face[][] {
    const seen = new Set<Face>();
    const out: Face[][] = [];
    for (const start of mesh.faces.values()) {
        if (seen.has(start)) continue;
        const group: Face[] = [];
        const queue = [start];
        seen.add(start);
        while (queue.length > 0) {
            const f = queue.pop()!;
            group.push(f);
            for (const h of mesh.getFaceHalfEdges(f, 'all')) {
                const g = h.twin?.face;
                if (g && !seen.has(g)) { seen.add(g); queue.push(g); }
            }
        }
        out.push(group);
    }
    return out;
}

/** The signed volume `faces` enclose, as a mesh of their own. */
function shellVolume(mesh: HalfEdgeMesh, faces: Face[]): number {
    const json = meshToJSON(mesh);
    const ids = new Set(faces.map((f) => f.id));
    json.faces = json.faces.filter((f: { id: string }) => ids.has(f.id));
    const part = new HalfEdgeMesh();
    part.fromJSON(json);
    return computeSignedVolume(part);
}

/** A box standing on the plane through `point` square to `normal`, on its `normal` side, `size` across and deep. */
function halfSpaceBox(point: Vector3, normal: Vector3, size: number): HalfEdgeMesh {
    const z = normal.clone().normalize();
    const x = new Vector3().crossVectors(Math.abs(z.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0), z).normalize();
    const y = new Vector3().crossVectors(z, x);
    const local = new HalfEdgeMesh();
    addCuboidShell(local, { min: new Vector3(-size, -size, 0), max: new Vector3(size, size, size) });
    const json = meshToJSON(local);
    for (const v of json.vertices) {
        const [a, b, c] = v.position;
        v.position = point.clone().addScaledVector(x, a).addScaledVector(y, b).addScaledVector(z, c).toArray();
    }
    const box = new HalfEdgeMesh();
    box.fromJSON(json);
    return box;
}

/** Turn `faces` over, their surfaces with them. */
function turnInward(mesh: HalfEdgeMesh, faces: Face[]): void {
    reverseFaceWindingByComponent(faces);
    for (const f of faces) {
        const s = f.surface;
        if (s.kind === 'rational-bezier-bicubic-patch') {
            if (!patchFacesLoop(mesh, f, s)) f.surface = reversePatchU(s);
        } else if (s.kind === 'trimmed-rail') {
            f.surface = poleFaceSurface(mesh, f) ?? s;
        } else if (s.kind === 'ruled') {
            const loop = mesh.getFaceEdges(f, 'outer');
            if (loop.length === 4) f.surface = makeQuadRuledSurface(loop);
        }
    }
}
