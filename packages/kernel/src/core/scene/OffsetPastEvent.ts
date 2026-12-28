/**
 * A flat face pushed past the first event of its slide (an edge beside it
 * shrinking to nothing, an edge of the face itself shrinking to nothing, the
 * face meeting another part of its solid) where a face beside it leans off
 * it. Owner decision 2026-12-23: the push keeps going, every face beside it
 * holding its plane, and a face that shrinks to nothing goes away.
 *
 * Each corner of the face runs along the line where its two side planes
 * meet. Where an edge of the face shrinks to nothing, its two corners meet,
 * and the one corner left runs on along the line where the planes of the
 * edges either side meet (the face's outline moves as a wavefront, its edge
 * events taken in turn, as in a weighted straight skeleton). The solid the
 * face sweeps is the stack of frustums between those outlines, each side in
 * a side plane. Where the outline narrows to a line along an arm of it (two
 * edges either side of the one lost lie on one another), the arm ends in a
 * ridge and the outline goes on without it. Pushed in, it is carved out of the solid; pulled out, it is
 * grown on. Up to the first event it is the slide's own solid, so carrying
 * on has no jump.
 *
 * A face beside that the frustums swallow whole (a chamfer the face passes)
 * goes away with them, and where the face beyond it runs across the face,
 * that face bounds the face from there on: where the whole edge between them
 * is reached at once, the frustums go on in the plane beyond. Elsewhere the
 * plane gone must not come back: where the result has a face in that plane inside the frustums, they
 * ran on through solid the face's true path leaves alone, and the push is
 * refused as before. So too where a corner of the outline would run through
 * an edge of it (a split event), which the stack does not follow, but for
 * one: pushed in, a notch in the outline whose mouth closes (the face
 * passes below the floor of a slot across it) becomes a hole in the face.
 * The outline then runs across the mouth from the start, and the notch is a
 * stack of its own (`notches`), its mouth going on in the floor's plane. No
 * material may stand in it ({@link frustumNotchesEmpty}): what the stack
 * takes there is the slot's own air.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { HalfEdgeMesh as Mesh } from '../half-edge/HalfEdgeMesh';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { outlinePlane } from '../half-edge/FaceFlatness';
import { type PlaneMovePlan } from '../half-edge/PlaneResolve';
import { hasCurvedFace } from '../half-edge/ExactCarve';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import '../half-edge/CurvedSurfaceBuilders'; // registers the extrude this stacks layers with
import { triangulateRings } from '../half-edge/CollinearRuns';
import { meshGLToHalfEdge } from '../half-edge/MeshGLConverter';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { composeAssemblySyncIfReady } from '../half-edge/LiveComposer';
import { contractEdge } from '../half-edge/SeamStubContract';
import { edgeEndsOn, openingRates, type EdgeEnd, type EdgeEnds } from './OffsetCornerEvent';
import { facesAlike } from './OffsetFaceWalls';
import { besidePlane, cornerRate, type Plane } from './BesidePlane';
import { distanceToSegment, outlineKeepsItsTurn, planeFrame, segmentsMeet, type P } from './PlaneOutline';
import { slotsOf, type Outline } from './SlottedOutline';
import { facesAround } from './RuledStanding';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * The plane of a face beside, how far off it the face's corners stand along the pushed face (`off`, 0 where not given),
 * and at signed distance `t` the edge (`ends`) where the face ends and one across the pushed face goes on. `cut`: no
 * face's, the upright side where the pushed face goes on past its edge ({@link cutSide}); `into`, where
 * the face ends instead in a face beside the pushed one already: that face, and the edge they share.
 */
interface Side extends Plane { readonly face: string; readonly off?: number; readonly cut?: true; readonly next?: { readonly t: number; readonly ends: readonly [Vector3, Vector3]; readonly side: Side }; readonly into?: { readonly face: string; readonly ends: readonly [Vector3, Vector3] } }

/**
 * One frustum of the stack: the outline at signed distance `t0`, where its corners are at `t1`, and
 * whether an arm of it has narrowed to a line there (`ridge`: its far outline runs out along the line and back),
 * or a corner of it opened into edges at `t0` (`opened`: near corners coincide).
 * Where the outline parts in two at `t1`, the frustums of each go on in `parts`, and no layer follows.
 */
interface Layer { readonly t0: number; readonly t1: number; readonly near: readonly Vector3[]; readonly far: readonly Vector3[]; ridge?: boolean; readonly opened?: boolean; parts?: readonly (readonly Layer[])[] }

type Segment = readonly [Vector3, Vector3];

/** The plane of a face the frustums swallow, and for one that is a side to the end the edges they leave it by ({@link edgesLeftBy}). */
interface GonePlane extends Plane { readonly widens?: readonly Segment[]; readonly stops?: readonly Segment[] }

/**
 * The solid a flat face sweeps on its slide carried on past its first
 * event: its corners in loop order, the plane beside each edge (edge `i`
 * ends at corner `i`), its outward normal, the signed distance `reach`
 * (along the normal), the frustums to `reach`, and the planes of the faces
 * beside it that the frustums swallow and that must not come back.
 * @internal
 */
export interface SlideFrustum {
    readonly corners: readonly Vector3[];
    readonly rates: readonly Vector3[];
    readonly sides: readonly Side[];
    readonly normal: Vector3;
    readonly reach: number;
    readonly layers: readonly Layer[];
    readonly gone: readonly GonePlane[];
    /** The corners of the solid a corner of the outline runs past, and where faces beside stand off their planes those of each face passed, each with the normals of the faces there that the frustums leave: no other face may be left at one (a fin of the slack's thickness). */
    readonly passed?: readonly { readonly at: Vector3; readonly kept: readonly Vector3[] }[];
    /** The outline narrows to a line (or a point) at `reach`: the solid ends there, and nothing of the face is left. */
    readonly toLine?: true;
    /** The notches of the outline that close into holes on the way, each the frustums it runs through. */
    readonly notches: readonly SlideFrustum[];
    /** The slots taken out of the outline to be followed on their own, less which the frustums are the solid. */
    readonly slots?: readonly Outline<Side>[];
    readonly tol: number;
    /** How far beyond `tol` a corner of a face beside may stand from where the frustums' sides put it ({@link slackOf}). */
    readonly slack: number;
    /** Where the edges its corners slide along end. */
    readonly ends?: EdgeEnds<Side>;
}

/**
 * The stack of frustums `face` sweeps on its slide (`plan`) carried
 * `distance` on, or `null` where it is no solid or not the slide's: a
 * solid with a curved face and a notch that closes, a face with a curved outline, a side that is not flat, a corner that does not
 * slide on a straight line, a corner the plan splits, or an outline that
 * runs through itself or shrinks to nothing. The face's holes are not in
 * it: whoever cuts or grows it answers for them (`pushHoledFacePast`).
 *
 * With `toLine`, the stack up to where the outline narrows to a line or a
 * point within `distance` instead (`reach` is that distance), and `null`
 * where it does not.
 *
 * With no `plan`, `face` is a part of a flat face: its edges where the flat face goes on are cut straight along the push.
 * @internal
 */
export function slideFrustum(mesh: HalfEdgeMesh, face: Face, plan: PlaneMovePlan | null, distance: number, toLine = false): SlideFrustum | null {
    const curved = hasCurvedFace(mesh);
    if (plan && plan.splits.length > 0) return null;
    const normal = flatFaceNormal(mesh, face)?.normalize();
    if (!normal) return null;
    const edges = mesh.getFaceHalfEdges(face, 'outer');
    if (edges.length < 3 || edges.some((h) => h.curve && h.curve.type !== 'line')) return null;
    const beside = facesAround(edges.map((h) => h.vertex));
    const moves = new Map(plan?.vertices.map((m) => [m.vertex, m]));
    const corners: Vector3[] = [], rates: Vector3[] = [], sides: Side[] = [];
    for (const h of edges) {
        const m = moves.get(h.vertex);
        const side = (!plan && cutSide(mesh, h, normal)) || (h.twin?.face && sideOf(mesh, h.twin.face, normal, h.vertex.position, 0, Math.sign(distance), beside));
        if ((plan && (!m || m.path)) || !side) return null;
        corners.push(h.vertex.position.clone());
        if (m) rates.push(m.rate.clone());
        sides.push(side);
    }
    if (!plan) for (const [i, side] of sides.entries()) {
        const rate = cornerRate(side, sides[(i + 1) % sides.length], normal);
        if (!rate) return null;
        rates.push(rate);
    }
    const tol = TOLERANCES.facePlanarity * Math.max(1, ...corners.map((p) => p.length()), Math.abs(distance));
    const live: { mesh: HalfEdgeMesh | null } = { mesh }, dir = Math.sign(distance);
    const ends = edgeEndsOn<Side>(live, normal, corners[0], dir, tol, (f, t) => (f === face ? null : sideOf(mesh, f, normal, corners[0], t, dir, beside)));
    const notches = distance < 0 ? closingNotches(mesh, { corners, rates, sides, normal, tol }, distance, beside) : [];
    if (!notches || (curved && notches.length > 0)) return null;
    const base = { corners, rates, sides, normal, reach: distance, notches, tol, slack: slackOf(sides), ends };
    const passed = new Set<string>(), taken = new Set<string>(), held = new Set<string>(), opened: Vector3[] = [];
    const end: { at?: number } = {};
    const layers = frustumLayers(base, distance, passed, taken, toLine ? end : undefined, opened, held);
    // No outline to follow through: the slots in it on their own, where nothing beside is read from facets.
    const apart = !layers && !toLine && !curved && base.slack === 0 && slotsOf(base, normal, tol);
    if (apart) {
        const plain = frustumLayers({ ...base, ...apart.plain }, distance), whole = plain && { ...base, ...apart.plain, slots: apart.slots, layers: plain, gone: [] };
        const solid = whole && frustumSolid(whole, distance);
        return solid && [...solid.vertices.values()].some((v) => Math.abs(v.position.clone().sub(corners[0]).dot(normal) - distance) <= tol) ? whole : null;
    }
    if (!layers || (toLine && end.at === undefined)) return null;
    const frustum = { ...base, layers, gone: [] as GonePlane[], ...(end.at === undefined ? {} : { reach: end.at, toLine: true as const }) };
    for (const f of [...beside, ...[...taken].map((id) => mesh.faces.get(id)!)]) {
        if (f === face || passed.has(f.id) || (!plan && facesAlike(mesh, f, normal))) continue;
        const own = besidePlane(mesh, f);
        const ring = mesh.getFaceVertices(f, 'outer');
        if (!own || !ring.every((v) => insideFrustum(frustum, v.position, frustum.slack))) continue;
        // Gone, the face beyond it takes its place beside the face. One parallel to the face (the
        // low top past a step) bounds nothing: the face meets that part of its solid, and the
        // frustum's side goes on in the plane it had, as a square wall does. One across it (the
        // top past a chamfer) bounds it from there on: the plane gone must not come back. One the
        // frustums have already passed is behind them.
        const beyond = mesh.getFaceHalfEdges(f, 'outer').map((h) => h.twin?.face).filter((g): g is Face => !!g && !beside.has(g) && !passed.has(g.id));
        if (beyond.every((g) => {
            const m = besidePlane(mesh, g)?.n;
            return !!m && Math.abs(m.dot(normal)) >= TOLERANCES.coplanarNormalDot;
        })) continue;
        const leaves = held.has(f.id) ? edgesLeftBy(mesh, f, own.n, base, held) : null;
        if (leaves?.stops.length === 0) continue;
        frustum.gone.push({ ...own, ...leaves });
    }
    live.mesh = null;
    if (base.slack === 0 && opened.length === 0) return frustum;
    for (let at of base.slack === 0 ? [] : sides) for (; at.next && passed.has(at.face); at = at.next.side) opened.push(...at.next.ends);
    const kept = new Map(opened.map((p): [string, Vector3[]] => [cornerKey(p), []]));
    for (const f of mesh.faces.values()) {
        const ring = mesh.getFaceVertices(f, 'outer').map((v) => v.position);
        if (!ring.some((p) => kept.has(cornerKey(p))) || f === face || passed.has(f.id) || (!held.has(f.id) && ring.every((p) => insideFrustum(frustum, p, frustum.slack)))) continue;
        const n = besidePlane(mesh, f)?.n;
        if (n) for (const p of ring) kept.get(cornerKey(p))?.push(n);
    }
    return { ...frustum, passed: opened.map((at) => ({ at, kept: kept.get(cornerKey(at))! })) };
}

/**
 * How far `face` slides (`plan`) toward `distance` before its outline runs into itself, a corner of it onto an edge
 * not at it; `null` where it does not, or some edge of it is not straight.
 * @internal
 */
export function outlineMeetsItselfAt(mesh: HalfEdgeMesh, face: Face, plan: PlaneMovePlan, distance: number): number | null {
    const normal = flatFaceNormal(mesh, face)?.normalize(), edges = mesh.getFaceHalfEdges(face, 'outer');
    const moves = new Map(plan.vertices.map((m) => [m.vertex, m]));
    if (!normal || edges.some((h) => (h.curve && h.curve.type !== 'line') || !moves.has(h.vertex))) return null;
    const corners = edges.map((h) => h.vertex.position), dir = Math.sign(distance);
    const tol = TOLERANCES.facePlanarity * Math.max(1, ...corners.map((p) => p.length()), Math.abs(distance));
    const ring = corners.map((p, i) => ({ p, rate: moves.get(edges[i].vertex)!.rate }));
    const first = Math.min(...ring.flatMap((_, i) => touchesAhead(ring, i, dir, { normal, tol })));
    return first < Math.abs(distance) ? dir * first : null;
}

/**
 * `f`'s plane as a side of the frustums, seen from `from` (signed distance 0) where it is met at
 * `depth`; and, where `f` ends in an edge parallel to the pushed face further on the way `dir` with a
 * flat face across the pushed one beyond it, not one `beside` it already, that face's plane to go on in.
 */
function sideOf(mesh: HalfEdgeMesh, f: Face, normal: Vector3, from: Vector3, depth: number, dir: number, beside: ReadonlySet<Face>): Side | null {
    const plane = besidePlane(mesh, f);
    if (!plane) return null;
    const lean = plane.n.dot(normal);
    const side = { n: plane.n, d: plane.d, face: f.id, off: plane.off / Math.sqrt(Math.max(TOLERANCES.planeResolveMinDet, 1 - lean * lean)) };
    if (f.innerLoops.length > 0) return side;
    const at = (v: Vertex) => v.position.clone().sub(from).dot(normal);
    const end = Math.max(...mesh.getFaceVertices(f, 'outer').map((v) => at(v) * dir));
    const near = TOLERANCES.facePlanarity * Math.max(1, from.length(), Math.abs(end));
    if (end <= depth * dir + near) return side;
    let into: Side['into'];
    for (const h of mesh.getFaceHalfEdges(f, 'outer')) {
        const [a, b, g] = [h.vertex, h.twin?.vertex, h.twin?.face];
        if (!b || !g || Math.min(at(a) * dir, at(b) * dir) < end - near - 2 * side.off) continue;
        if (beside.has(g)) { into = { face: g.id, ends: [a.position.clone(), b.position.clone()] }; continue; }
        const m = besidePlane(mesh, g)?.n;
        if (!m || Math.abs(m.dot(normal)) >= TOLERANCES.coplanarNormalDot) continue;
        const beyond = sideOf(mesh, g, normal, from, end * dir, dir, beside);
        if (beyond) return { ...side, next: { t: end * dir, ends: [a.position.clone(), b.position.clone()], side: beyond } };
    }
    return into ? { ...side, into } : side;
}

/** The side along the push from edge `h` of the pushed face, where the face across `h` goes on in its plane; `null` elsewhere. */
function cutSide(mesh: HalfEdgeMesh, h: HalfEdge, normal: Vector3): Side | null {
    if (!h.twin?.face || !facesAlike(mesh, h.twin.face, normal)) return null;
    const n = h.vertex.position.clone().sub(h.prev!.vertex.position).cross(normal).normalize();
    return { n, d: n.dot(h.vertex.position), face: `cut:${h.id}`, cut: true };
}

/**
 * How far a corner of the faces beside may stand from where the planes put it: each corner moves along its planes from
 * where it is, so it is out by what the corner it left and the one it reaches stand off the two planes that meet there.
 */
function slackOf(sides: readonly Side[]): number {
    let most = 0;
    for (const s of sides) for (let at: Side | undefined = s; at; at = at.next?.side) most = Math.max(most, at.off ?? 0);
    return 4 * most;
}

/**
 * The notches of the outline whose mouths close within `distance`, taken out of `w` (its corners, rates and
 * sides) and given back as frustums of their own. A notch runs between two edges in one face; its mouth closes where its two
 * ends reach the ends of an edge of that face parallel to the pushed one, where a floor across the pushed face
 * begins. `null` where a notch that closes has no frustums to `distance`.
 */
function closingNotches(mesh: HalfEdgeMesh, w: { corners: Vector3[]; rates: Vector3[]; sides: Side[]; normal: Vector3; tol: number }, distance: number, beside: ReadonlySet<Face>): SlideFrustum[] | null {
    const out: SlideFrustum[] = [];
    const { corners, rates, sides, normal, tol } = w;
    for (let again = true; again;) {
        again = false;
        const n = corners.length;
        for (let i = 0; i < n && !again; i++) {
            // Edge i ends at corner i, where the notch starts; edge j starts at the corner before it, where the notch ends.
            for (let span = 2; span < n - 1 && !again; span++) {
                const j = (i + span) % n, end = (j - 1 + n) % n;
                if (sides[i].face !== sides[j].face) continue;
                // The other way round, the rest of the outline runs between the same two edges.
                if (corners[end].clone().sub(corners[i]).dot(corners[i].clone().sub(corners[(i - 1 + n) % n])) <= 0) continue;
                const mouth = floorEdge(mesh, sides[i], corners[0], [[corners[i], rates[i]], [corners[end], rates[end]]], normal, distance, tol, beside);
                if (!mouth) continue;
                // Turned round, so the notch is wound as the outline is.
                const ring = Array.from({ length: span }, (_, k) => (end - k + n) % n);
                const notch = {
                    corners: ring.map((k) => corners[k]),
                    rates: ring.map((k) => rates[k]),
                    sides: ring.map((_, k): Side => (k === 0 ? { ...sides[i], next: mouth } : sides[ring[k - 1]])),
                    normal, reach: distance, notches: [], gone: [], tol, slack: slackOf(sides),
                };
                const layers = frustumLayers(notch, distance);
                if (!layers) return null;
                out.push({ ...notch, layers });
                const keep = corners.map((_, k) => !ring.includes(k));
                for (const list of [corners, rates, sides] as unknown[][]) list.splice(0, n, ...list.filter((_, k) => keep[k]));
                again = true;
            }
        }
    }
    return out;
}

/** The edge of the face of `side` that both corners (each where it is and its rate) reach the ends of at once within `distance`, and the flat face across the pushed one beyond it. */
function floorEdge(mesh: HalfEdgeMesh, side: Side, from: Vector3, runs: readonly (readonly [Vector3, Vector3])[], normal: Vector3, distance: number, tol: number, beside: ReadonlySet<Face>): Side['next'] {
    for (const h of mesh.getFaceHalfEdges(mesh.faces.get(side.face)!, 'outer')) {
        const [a, b, g] = [h.vertex.position, h.twin?.vertex.position, h.twin?.face];
        if (!b || !g || beside.has(g)) continue;
        const t = a.clone().sub(from).dot(normal);
        if (Math.abs(b.clone().sub(from).dot(normal) - t) > tol || t * Math.sign(distance) <= tol || Math.abs(t) >= Math.abs(distance)) continue;
        const [p, q] = runs.map(([at, rate]) => at.clone().addScaledVector(rate, t));
        const n = flatFaceNormal(mesh, g)?.normalize();
        if (!n || Math.abs(n.dot(normal)) >= TOLERANCES.coplanarNormalDot || !sameEnds([p, q], [a, b], tol)) continue;
        return { t, ends: [a.clone(), b.clone()], side: { n, d: n.dot(a), face: g.id } };
    }
    return undefined;
}

type Wavefront = Pick<SlideFrustum, 'corners' | 'rates' | 'sides' | 'normal' | 'tol' | 'slack' | 'ends' >;

/**
 * The frustums from the face to signed distance `travel`, each edge event
 * (an edge shrinking to nothing) or side passed ending one; `null` where the
 * outline runs through itself, shrinks below a triangle, or its two sides at
 * a corner left meet in no line across the face. The faces whose planes the
 * frustums leave for the ones beyond go in `passed`, the ones beyond in `taken`.
 * The corners of the solid where a corner of the outline opens go in `opened`, the faces in whose planes its last sides lie in `held`.
 * With `end`, an outline that shrinks to nothing ends the stack there, and `end.at` says where.
 * @internal
 */
export function frustumLayers(w: Wavefront, travel: number, passed?: Set<string>, taken?: Set<string>, end?: { at?: number }, opened?: Vector3[], held?: Set<string>): Layer[] | null {
    return followOutline(w, startingOutline(w), 0, travel, { passed, taken, end, opened, held });
}

const startingOutline = (w: Pick<Wavefront, 'corners' | 'rates' | 'sides' | 'normal'>): Corner[] => w.corners.map((p, i, all) => ({
    p: p.clone(), rate: w.rates[i].clone(), side: w.sides[i],
    hand: Math.sign(p.clone().sub(all[(i - 1 + all.length) % all.length]).dot(w.normal.clone().cross(w.sides[i].n))),
}));

/** What {@link frustumLayers} notes on the way. */
interface Noted { readonly passed?: Set<string>; readonly taken?: Set<string>; readonly end?: { at?: number }; readonly opened?: Vector3[]; readonly held?: Set<string> }

/** The frustums from the outline `ring` at signed distance `t` on ({@link frustumLayers}). */
function followOutline(w: Wavefront, ring: Corner[], t: number, travel: number, noted: Noted): Layer[] | null {
    const { taken, end, opened, held } = noted;
    const layers: Layer[] = [];
    let justOpened = false;
    const dir = Math.sign(travel);
    // Each turn but the last drops a corner or puts a side on its next plane: a round wall read from
    // triangles is many planes, one beyond the other. Twice over, for the turns that settle in two.
    let events = w.corners.length;
    for (let { sides } = w; sides.length > 0; sides = sides.flatMap((s) => (s.next ? [s.next.side] : []))) events += sides.length;
    for (let turn = 0; turn <= 2 * events; turn++) {
        // The first edge to shrink to nothing: edge i ends at corner i, starts at corner i − 1. Or the first side to end.
        let first = Infinity;
        for (let i = 0; i < ring.length; i++) {
            const c = ring[i], b = ring[(i - 1 + ring.length) % ring.length];
            const dp = c.p.clone().sub(b.p), dr = c.rate.clone().sub(b.rate);
            const rr = dr.lengthSq();
            const s = rr === 0 ? Infinity : -dp.dot(dr) / rr;
            if (!c.fresh && s * dir > -w.tol && dp.clone().addScaledVector(dr, s).length() <= w.tol) first = Math.min(first, Math.abs(s));
            for (const s of touchesAhead(ring, i, dir, w)) first = Math.min(first, s);
            for (const e of endsAhead(ring, i, t, dir, w)) first = Math.min(first, (e.t - t) * dir);
            const { next } = c.side;
            if (!next || (next.t - t) * dir < -w.tol) continue;
            const [e, f] = [c, b].map((x) => x.p.clone().addScaledVector(x.rate, next.t - t));
            if (reachesEnd(ring, i, [e, f], next.ends, w.tol + w.slack)) first = Math.min(first, Math.max(0, (next.t - t) * dir));
        }
        const step = Math.max(0, Math.min(first, Math.abs(travel - t)));
        const at = ring.map((c): Corner => ({ ...c, fresh: false, p: c.p.clone().addScaledVector(c.rate, dir * step) }));
        for (const [i, c] of at.entries()) c.p = endAt(at, i, t + dir * step, w)?.at.clone() ?? c.p;
        if (w.slack > 0) meetTheEnds(at, t + dir * step, w);
        // Two edges gone at one distance: the second takes no layer of its own.
        const layer: Layer | undefined = step > w.tol || layers.length === 0 ? { t0: t, t1: t + dir * step, near: ring.map((c) => c.p), far: at.map((c) => c.p.clone()), opened: justOpened } : undefined;
        if (layer) layers.push(layer);
        t += dir * step;
        for (let i = 0; i < at.length; i++) takeNext(at, i, t, w, noted);
        const settled = settle(at, w.normal, w.tol);
        if (!settled) return null;
        const last = layers[layers.length - 1];
        if (settled === 'nothing') {
            if (!end) return null;
            end.at = t;
            last.ridge = true;
            return layers;
        }
        if (settled.ridge) last.ridge = true;
        ring = settled.ring;
        const rings = partAll(ring, dir, w);
        if (!rings) return null;
        if (rings.length !== 1 && Math.abs(travel - t) > w.tol) {
            // The face is gone at the end of its last part, or never within `travel`.
            const ends = rings.map((): { at?: number } => ({}));
            const parts = rings.map((part, k) => followOutline(w, part, t, travel, { ...noted, end: ends[k] }));
            if (!parts.every((on) => on !== null) || !outlinesStayApart(parts, travel, w)) return null;
            last.parts = parts;
            last.ridge ||= parts.length === 0;
            const gone = ends.every((e) => e.at !== undefined);
            if (gone && !end) return null;
            if (gone) end!.at = dir * Math.max(t * dir, ...ends.map((e) => e.at! * dir));
            return layers;
        }
        if (!outlineKeepsItsTurn(w.corners, dropCoincident(ring.map((c) => c.p), w.tol), w.normal, w.tol)) return null;
        if (Math.abs(travel - t) <= w.tol) {
            for (const c of ring) held?.add(c.side.face);
            return layers;
        }
        if (first === Infinity) return null;
        for (let i = 0; i < ring.length; i++) if (takeNext(ring, i, t, w, noted) === false) return null;
        const open = ring.map((_, i) => endAt(ring, i, t, w));
        justOpened = false;
        for (let i = ring.length - 1; i >= 0; i--) {
            const e = open[i];
            const rates = e && opening(ring, i, e, w);
            if (!e || !rates) continue;
            const hand = handOpened(ring, i, e, w)!;
            ring[i].rate = rates[0];
            ring.splice(i + 1, 0, ...e.between.map((side, k): Corner => ({ p: e.at.clone(), rate: rates[k + 1], side, hand, fresh: true })));
            for (const s of e.between) taken?.add(s.face);
            opened?.push(e.at);
            events += e.between.length + 1;
            justOpened = true;
        }
    }
    return null;
}

/** Puts edge `i` of the outline on the plane beyond where its side ends at `t`: `true` where it did, `false` (and nothing changed) where a corner of it then meets no line. */
function takeNext(ring: Corner[], i: number, t: number, w: Wavefront, { passed, taken }: Noted): boolean | undefined {
    const n = ring.length, j = (i - 1 + n) % n, { side } = ring[i];
    if (!side.next || Math.abs(side.next.t - t) > w.tol || !reachesEnd(ring, i, [ring[i].p, ring[j].p], side.next.ends, w.tol + w.slack)) return undefined;
    const beyond = side.next.side;
    const rates = [cornerRate(ring[j].side, beyond, w.normal), cornerRate(beyond, ring[(i + 1) % n].side, w.normal)];
    if (!rates[0] || !rates[1]) return false;
    passed?.add(side.face); taken?.add(beyond.face);
    ring[i] = { ...ring[i], side: beyond, rate: rates[1] };
    ring[j] = { ...ring[j], rate: rates[0] };
    return true;
}

/** The outlines `ring` parts in at one level, those with less than a triangle left out: itself alone where no corner of it crosses an edge. `null` where one cannot go on. */
function partAll(ring: Corner[], dir: number, w: Wavefront): Corner[][] | null {
    const halves = partAt(ring, dir, w);
    if (!halves) return [ring];
    const out: Corner[][] = [];
    for (const half of halves) {
        const settled = settle(half, w.normal, w.tol);
        if (settled === 'nothing') continue;
        // Turned the other way round, it is a hole in what is left: not followed.
        if (!settled || !turnsAlike(w.corners, settled.ring.map((c) => c.p), w)) return null;
        const parts = partAll(settled.ring, dir, w);
        if (!parts) return null;
        out.push(...parts);
    }
    return out;
}

/** Whether the outlines of `parts`, apart but for the corner they parted at, stay so on the way to `travel`: none grows into another. */
function outlinesStayApart(parts: readonly (readonly Layer[])[], travel: number, w: Wavefront): boolean {
    const dir = Math.sign(travel), start = parts[0]?.[0]?.t0 ?? travel;
    const ends = (on: readonly Layer[]): number[] => on.flatMap((l) => [l.t1, ...(l.parts ?? []).flatMap(ends)]);
    const levels = [...new Set(parts.flatMap(ends))].filter((t) => (t - start) * dir > w.tol);
    const [u, v] = planeFrame(w.normal);
    return levels.every((t) => {
        const at = parts.map((on) => outlinesAt(on, t, dir, w.tol).map((ring) => ring.map((p): P => [p.dot(u), p.dot(v)])));
        return at.every((a, k) => at.slice(k + 1).every((b) => a.every((r) => b.every((q) =>
            !r.some((p, i) => q.some((c, m) => segmentsMeet(p, r[(i + 1) % r.length], c, q[(m + 1) % q.length])))))));
    });
}

/** How a corner of the outline stands to an edge j not at it: how far off its line, and how fast that grows on the way. */
function offEdge(ring: readonly Pick<Corner, 'p' | 'rate'>[], i: number, j: number, dir: number, normal: Vector3): { off: number; rate: number } | null {
    const n = ring.length, from = ring[(j - 1 + n) % n];
    const along = ring[j].p.clone().sub(from.p);
    if (i === j || i === (j - 1 + n) % n || along.lengthSq() === 0) return null;
    const left = normal.clone().cross(along.normalize());
    return { off: left.dot(ring[i].p.clone().sub(ring[j].p)), rate: left.dot(ring[i].rate.clone().sub(ring[j].rate)) * dir };
}

/** How much further on corner `i` of the outline comes to lie on an edge not at it, for each such edge. */
function touchesAhead(ring: readonly Pick<Corner, 'p' | 'rate'>[], i: number, dir: number, w: Pick<Wavefront, 'normal' | 'tol'>): number[] {
    const n = ring.length, out: number[] = [];
    for (let j = 0; j < n; j++) {
        const o = offEdge(ring, i, j, dir, w.normal);
        if (!o || Math.abs(o.off) <= w.tol || o.off * o.rate >= 0) continue;
        const s = -o.off / o.rate;
        const [p, a, b] = [ring[i], ring[(j - 1 + n) % n], ring[j]].map((c) => c.p.clone().addScaledVector(c.rate, dir * s));
        if (onSegment(p, a, b, w.tol)) out.push(s);
    }
    return out;
}

function onSegment(p: Vector3, a: Vector3, b: Vector3, tol: number): boolean {
    const ab = b.clone().sub(a), long = ab.length();
    const s = long > 0 ? p.clone().sub(a).dot(ab) / (long * long) : 0;
    return p.distanceTo(a.clone().addScaledVector(ab, Math.min(1, Math.max(0, s)))) <= tol;
}

/** The two outlines the outline parts in where a corner of it has come to lie on an edge not at it and would cross it (a split event); `null` where none has. */
function partAt(ring: readonly Corner[], dir: number, w: Wavefront): [Corner[], Corner[]] | null {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            const o = offEdge(ring, i, j, dir, w.normal), from = ring[(j - 1 + n) % n];
            if (!o || Math.abs(o.off) > w.tol || Math.abs(o.rate) <= TOLERANCES.planeResolveMinDet || !onSegment(ring[i].p, from.p, ring[j].p, w.tol)) continue;
            const run = (a: number, b: number): Corner[] => Array.from({ length: (b - a + n) % n + 1 }, (_, k) => ring[(a + k) % n]);
            // Edge j ends at corner i on one side and starts there on the other. Where two sides run back along one another, `settle` takes them.
            const turn = (c: Corner, next: Corner): Corner => ({ ...c, p: ring[i].p.clone(), rate: cornerRate(c.side, next.side, w.normal) ?? c.rate });
            const after = ring[(i + 1) % n];
            return [
                [...((j - 1 - i + n) % n === 0 ? [] : run((i + 1) % n, (j - 1 + n) % n)), turn(ring[j], after)],
                [...run(j, (i - 1 + n) % n), turn(ring[i], ring[j])],
            ];
        }
    }
    return null;
}

/** The ends corner `i` of the outline, at `t`, comes to where the outline opens, or where the edge to a corner beside it runs out as well but for the slack. */
const openEnds = (ring: readonly Corner[], i: number, t: number, w: Wavefront): EdgeEnd<Side>[] => (w.ends?.(ring[i].side.face, ring[(i + 1) % ring.length].side.face) ?? []).filter((e) => {
    const comes = (c: Corner): boolean => c.p.clone().addScaledVector(c.rate, e.t - t).distanceTo(e.at) <= w.tol + w.slack;
    return comes(ring[i]) && (e.between.length > 0 ? opening(ring, i, e, w) !== null : w.slack > 0 && [1, ring.length - 1].some((k) => comes(ring[(i + k) % ring.length])));
});

/**
 * The hand of the sides that `e` brings in at corner `i` of the outline, `null` where the corner stays between its two
 * sides. It opens where the sides between cut it off: the outline turns one way through them all, the solid on one hand
 * of it. Where they stand out past the corner instead, or the solid is on one hand before it and on the other after, the
 * two sides go straight on, but for one that runs out: whose edge with the first beside it ends where its own edge in the
 * outline does.
 */
function handOpened(ring: readonly Corner[], i: number, { between, far }: EdgeEnd<Side>, w: Pick<Wavefront, 'normal' | 'tol'>): number | null {
    const n = ring.length, turn = (a: Side, b: Side): number => a.n.clone().cross(b.n).dot(w.normal);
    const [before, a, b, after] = [-1, 0, 1, 2].map((k) => ring[(i + k + n) % n]), sides = [a.side, ...between, b.side];
    const whole = Math.sign(turn(a.side, b.side));
    if (a.hand === b.hand && sides.slice(1).every((next, k) => turn(sides[k], next) * whole >= -TOLERANCES.planeResolveMinDet)) return a.hand;
    const runsOut = ({ side }: Corner, beyond: Corner, end: EdgeEnd<Side>['far'][number]): boolean => !!end
        && (end.faces.includes(beyond.side.face) || !!side.next?.ends.some((p) => p.distanceTo(end.at) <= w.tol));
    return runsOut(a, before, far[0]) ? a.hand : runsOut(b, after, far[far.length - 1]) ? b.hand : null;
}

/** The rates of the corners that corner `i` of the outline opens into at `e`; `null` where it goes on as it is. */
function opening(ring: readonly Corner[], i: number, e: EdgeEnd<Side>, w: Wavefront): Vector3[] | null {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    if (e.between.length === 0 || handOpened(ring, i, e, w) === null) return null;
    return openingRates(a.side, e, b.side, w.normal, (x, y) => cornerRate(x, y, w.normal));
}

/** The ends ahead of corner `i` of the outline at `t`. */
function endsAhead(ring: readonly Corner[], i: number, t: number, dir: number, w: Wavefront): EdgeEnd<Side>[] {
    return openEnds(ring, i, t, w).filter((e) => (e.t - t) * dir > w.tol);
}

/** The end corner `i` of the outline is at, at `t`. */
const endAt = (ring: readonly Corner[], i: number, t: number, w: Wavefront): EdgeEnd<Side> | null =>
    openEnds(ring, i, t, w).find((e) => Math.abs(e.t - t) <= w.tol) ?? null;

/** A corner of the moving outline: where it is, its move for each unit the face goes, and the side its edge from the corner before lies in, `hand` 1 where that edge has the solid on its left (seen against the way the face faces) and -1 on its right, `fresh` while that edge has no length yet. */
interface Corner { p: Vector3; rate: Vector3; side: Side; readonly hand: number; fresh?: boolean }

/** Where the faces beside stand off their planes, puts the corners of each edge that reaches the end of its face at `t` on that end, so no sliver is left between. */
function meetTheEnds(at: { p: Vector3; readonly side: Side }[], t: number, w: Wavefront): void {
    const ends = at.map(({ p, side: { next } }, i) => {
        const from = at[(i - 1 + at.length) % at.length].p;
        if (!next || Math.abs(next.t - t) > w.tol + w.slack || !sameEnds([p, from], next.ends, w.tol + w.slack)) return null;
        const [a, b] = next.ends;
        return p.distanceTo(a) + from.distanceTo(b) <= p.distanceTo(b) + from.distanceTo(a) ? [a, b] : [b, a];
    });
    ends.forEach((e, i) => {
        if (!e) return;
        at[i].p = e[0].clone();
        at[(i - 1 + at.length) % at.length].p = e[1].clone();
    });
}

/** Whether two points are the two `ends`, either way round. */
function sameEnds([a, b]: readonly Vector3[], [p, q]: readonly Vector3[], tol: number): boolean {
    return (a.distanceTo(p) <= tol && b.distanceTo(q) <= tol) || (a.distanceTo(q) <= tol && b.distanceTo(p) <= tol);
}

/** Whether edge `i` of the outline, its corners now at `at`, is the edge `ends` its side ends in, or the part of it up to a side cut straight. */
function reachesEnd(ring: readonly Corner[], i: number, at: readonly [Vector3, Vector3], ends: readonly [Vector3, Vector3], tol: number): boolean {
    if (sameEnds(at, ends, tol)) return true;
    const n = ring.length, cut = [ring[(i + 1) % n].side.cut, ring[(i - 1 + n) % n].side.cut];
    return at.every((p, k) => ends.some((e) => e.distanceTo(p) <= tol) || (!!cut[k] && onSegment(p, ends[0], ends[1], tol)));
}

/**
 * The outline with each edge shrunk to nothing left out, and each run out
 * along a line and back (`ridge`: an arm that has narrowed to it); `'nothing'`
 * where less than a triangle is left, `null` where a corner left cannot move on.
 */
function settle(at: readonly Corner[], normal: Vector3, tol: number): { ring: Corner[]; ridge: boolean } | 'nothing' | null {
    const ring = [...at];
    let ridge = false;
    for (let i = 0; i < ring.length;) {
        const n = ring.length;
        if (n < 3) return 'nothing';
        const [j, k] = [(i - 1 + n) % n, (i + 1) % n];
        const [u, v] = [ring[i].p.clone().sub(ring[j].p), ring[k].p.clone().sub(ring[i].p)];
        const [short, long] = u.length() <= v.length() ? [u, v] : [v, u];
        const back = short.length() > tol && u.dot(v) < 0 && short.clone().cross(long).length() <= tol * long.length();
        if (u.length() > tol && !back) { i++; continue; }
        if (back) ridge = true;
        // Edge i goes (it shrank away, or lies back on the longer one after it), or the shorter one after it does.
        if (back && short === v) ring[k] = { ...ring[k], side: ring[i].side };
        ring.splice(i, 1);
        const kept = back && short === v ? k : j;
        const m = kept > i ? kept - 1 : kept;
        const rate = cornerRate(ring[m].side, ring[(m + 1) % ring.length].side, normal);
        // Two sides back on one another with no line between them: the run between goes in a later turn, or no outline is left.
        if (rate) ring[m] = { ...ring[m], rate };
        else if (dropLevelStep(ring, m, tol) || runInto(ring, m, normal, tol)) ridge = true; // the levels either side differ, as at a ridge
        else if (!doublesBack(ring, m, tol)) return null;
        i = 0;
    }
    return ring.length < 3 ? 'nothing' : { ring, ridge };
}

/**
 * A notch or a bump in a straight run whose two walls shrink to nothing at
 * one distance, corner `i` where the first of them went: its floor has come
 * level with the run either side, two sides in one plane, and past there
 * that plane alone bounds the face. Makes the four edges left of them one
 * in `ring`; `false`, `ring` as it was, where `i` is no such corner.
 */
function dropLevelStep(ring: Corner[], i: number, tol: number): boolean {
    const n = ring.length, at = (k: number) => (i + k + n) % n;
    // Edge k ends at corner k. The run, the floor, the other wall and the run; or the run, the other wall, the floor and the run.
    for (const [before, wall, after] of [[0, 2, 3], [-2, -1, 1]].map((ks) => ks.map(at))) {
        const gone = ring[wall].p.distanceTo(ring[(wall - 1 + n) % n].p) <= tol;
        if (n < 6 || !gone || ring[before].side.n.dot(ring[after].side.n) < TOLERANCES.coplanarNormalDot) continue;
        const keep = ring.filter((_, k) => ![0, 1, 2].some((s) => (before + s) % n === k));
        ring.splice(0, n, ...keep);
        return true;
    }
    return false;
}

/**
 * Two edges of the outline in line at corner `i`, the side of one having run out in the plane of the other's (a slope
 * down to the end of an L, where the arm beside it ends): made one edge in `ring`, on the plane that goes on. `false`,
 * `ring` as it was, elsewhere.
 */
function runInto(ring: Corner[], i: number, normal: Vector3, tol: number): boolean {
    const n = ring.length, [h, k, l] = [(i - 1 + n) % n, (i + 1) % n, (i + 2) % n];
    const ends = (at: number, on: number): boolean => ring[at].side.into?.face === ring[on].side.face
        && sameEnds([ring[at].p, ring[(at - 1 + n) % n].p], ring[at].side.into!.ends, tol);
    if (n < 4 || !(ends(i, k) || ends(k, i))) return false;
    const on = ends(i, k) ? ring[k] : ring[i];
    const before = cornerRate(ring[h].side, on.side, normal), after = cornerRate(on.side, ring[l].side, normal);
    if (!before || !after) return false;
    ring[h] = { ...ring[h], rate: before };
    ring[k] = { ...ring[k], rate: after, side: on.side, hand: on.hand };
    ring.splice(i, 1);
    return true;
}

/** Whether the outline runs back along itself at corner `i`, or has no length there: `settle` takes that corner next. */
function doublesBack(ring: readonly Corner[], i: number, tol: number): boolean {
    const n = ring.length;
    const u = ring[i].p.clone().sub(ring[(i - 1 + n) % n].p), v = ring[(i + 1) % n].p.clone().sub(ring[i].p);
    if (u.length() <= tol || v.length() <= tol) return true;
    return u.dot(v) < 0 && u.clone().cross(v).length() <= tol * Math.max(u.length(), v.length());
}

const cornerKey = (p: Vector3): string => p.toArray().join();

/** `ps` with each corner that coincides with the one before it left out. */
function dropCoincident(ps: readonly Vector3[], tol: number): Vector3[] {
    return ps.filter((p, i) => p.distanceTo(ps[(i - 1 + ps.length) % ps.length]) > tol);
}

/** The outlines at signed distance `t`: more than one where the outline has parted. */
function outlinesAt(layers: readonly Layer[], t: number, dir: number, tol: number): Vector3[][] {
    const layer = layers.find((l) => (t - l.t0) * dir <= Math.abs(l.t1 - l.t0) + tol);
    const last = layers[layers.length - 1];
    if (!layer) return last.parts ? last.parts.flatMap((on) => (on.length > 0 ? outlinesAt(on, t, dir, tol) : [])) : last.ridge ? [] : [last.far.map((p) => p.clone())];
    const span = layer.t1 - layer.t0;
    const s = span === 0 ? 0 : (t - layer.t0) / span;
    return [layer.near.map((p, i) => p.clone().lerp(layer.far[i], s))];
}

/** Whether `p` is inside the frustums or on their boundary, to their tolerance and `slack` more. */
function insideFrustum(f: SlideFrustum, p: Vector3, slack = 0): boolean {
    const t = p.clone().sub(f.corners[0]).dot(f.normal);
    if ((t * Math.sign(f.reach)) < -f.tol - slack || Math.abs(t) > Math.abs(f.reach) + f.tol + slack) return false;
    const dir = Math.sign(f.reach);
    const rings = outlinesAt(f.layers, dir * Math.min(Math.abs(f.reach), Math.max(0, t * dir)), dir, f.tol);
    const [u, w] = planeFrame(f.normal);
    const q = [p.dot(u), p.dot(w)] as const;
    return rings.some((ring) => {
        const pts = ring.map((r) => [r.dot(u), r.dot(w)] as const);
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            const [a, b] = [pts[i], pts[j]];
            if (distanceToSegment(q, a, b) <= f.tol + slack) return true;
            if ((a[1] > q[1]) !== (b[1] > q[1]) && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
        }
        return inside;
    });
}

/**
 * The edges by which the outline leaves `face` (outward normal `n`), one of its sides to the end, but for those it
 * shares with other sides (`held`). At `widens` its plane stays the outline's: the solid widens there on a push in (the
 * cut goes on into it in that plane) and falls away on a push out (the wall grown stands free of it). At `stops` it is
 * the other way round, and what stands past there is not the plane's.
 */
function edgesLeftBy(mesh: HalfEdgeMesh, face: Face, n: Vector3, { normal, corners, reach }: Pick<SlideFrustum, 'normal' | 'corners' | 'reach'>, held: ReadonlySet<string>): { widens: Segment[]; stops: Segment[] } {
    const dir = Math.sign(reach), beyondReach = (v: Vertex): boolean => v.position.clone().sub(corners[0]).dot(normal) * dir >= Math.abs(reach);
    const widens: Segment[] = [], stops: Segment[] = [];
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        const from = h.prev!.vertex, g = h.twin?.face, along = h.vertex.position.clone().sub(from.position).normalize();
        if ((g && held.has(g.id)) || (beyondReach(h.vertex) && beyondReach(from)) || along.clone().cross(n).dot(normal) * dir < -TOLERANCES.planeResolveMinDet) continue;
        const beyond = g && besidePlane(mesh, g)?.n;
        (beyond && along.cross(beyond).dot(n) * dir < -TOLERANCES.planeResolveMinDet ? widens : stops).push([from.position.clone(), h.vertex.position.clone()]);
    }
    return { widens, stops };
}

/** Whether two segments run along one another for more than `tol`. */
function segmentsOverlap([a, b]: Segment, [c, d]: Segment, tol: number): boolean {
    const long = a.distanceTo(b);
    if (long <= tol) return false;
    const u = b.clone().sub(a).divideScalar(long), [s, t] = [c, d].map((p) => p.clone().sub(a).dot(u));
    if (c.distanceTo(a.clone().addScaledVector(u, s)) > tol || d.distanceTo(a.clone().addScaledVector(u, t)) > tol) return false;
    return Math.min(long, Math.max(s, t)) - Math.max(0, Math.min(s, t)) > tol;
}

/** Whether at each corner the frustums ran past, all that is left are faces they leave there, or a wall in the plane of one: no two back to back, which is a fin. */
function cornersPassedAreGone(f: SlideFrustum, passed: NonNullable<SlideFrustum['passed']>, result: HalfEdgeMesh): boolean {
    const there = passed.map((): Vector3[] => []);
    for (const face of result.faces.values()) {
        const ring = result.getFaceVertices(face, 'outer');
        const at = passed.flatMap((p, k) => (ring.some((v) => p.at.distanceTo(v.position) <= f.tol) ? [k] : []));
        const n = at.length > 0 ? besidePlane(result, face)?.n : undefined;
        for (const k of at) {
            if (!n || !passed[k].kept.some((m) => Math.abs(m.dot(n)) >= TOLERANCES.coplanarNormalDot) || there[k].some((m) => m.dot(n) <= -TOLERANCES.coplanarNormalDot)) return false;
            there[k].push(n);
        }
    }
    return true;
}

/**
 * Whether the result left no face in the plane of a face the frustums
 * swallowed, inside them, and no corner they ran past: the face went away,
 * as its slide takes it.
 * @internal
 */
export function frustumCarveKeepsGoneFacesGone(f: SlideFrustum, result: HalfEdgeMesh): boolean {
    if (f.passed && !cornersPassedAreGone(f, f.passed, result)) return false;
    if (f.gone.length === 0) return true;
    for (const face of result.faces.values()) {
        const n = besidePlane(result, face)?.n;
        if (!n) continue;
        const ring = result.getFaceVertices(face, 'outer').map((v) => v.position);
        const middle = ring.reduce((s, p) => s.add(p), new Vector3()).divideScalar(ring.length);
        for (const g of f.gone) {
            // Where the faces beside stand off their planes, what is left of one is turned by as much: its corners alone say.
            if (f.slack === 0 && Math.abs(Math.abs(n.dot(g.n)) - 1) > 1 - TOLERANCES.coplanarNormalDot) continue;
            if (ring.some((p) => Math.abs(g.n.dot(p) - g.d) > f.tol + f.slack)) continue;
            if (!insideFrustum(f, middle)) continue;
            // A bar joined to part of the face's width is cut on in its plane: that wall starts where the face ended on the bar.
            const along = (edges: readonly Segment[] = []): boolean => ring.some((q, i) => edges.some((e) => segmentsOverlap([ring[(i - 1 + ring.length) % ring.length], q], e, f.tol + f.slack)));
            if (!along(g.widens) || along(g.stops)) return false;
        }
    }
    return true;
}

/**
 * Whether no material of `solid` stands in a notch that closes into a hole
 * on the way: the frustums then take only air there, and the walls of the
 * notch hold their planes as the slide keeps them. `false` too while the
 * composer has not loaded.
 * @internal
 */
export function frustumNotchesEmpty(f: SlideFrustum, solid: HalfEdgeMesh): boolean {
    return f.notches.every((notch) => {
        const air = frustumSolid(notch, notch.reach);
        const left = air && composeAssemblySyncIfReady([solid], [{ mesh: air }])?.mesh;
        // A layer of the tolerance on its walls is no material.
        return !!air && !!left && Math.abs(computeSignedVolume(solid) - computeSignedVolume(left)) <= f.tol * surfaceArea(air);
    });
}

function surfaceArea(mesh: HalfEdgeMesh): number {
    let area = 0;
    for (const face of mesh.faces.values()) {
        const ps = mesh.getFaceVertices(face, 'outer').map((v) => v.position);
        const sum = new Vector3();
        for (let i = 1; i + 1 < ps.length; i++) sum.add(ps[i].clone().sub(ps[0]).cross(ps[i + 1].clone().sub(ps[0])));
        area += sum.length() / 2;
    }
    return area;
}

/**
 * The solid of the frustums carried to signed distance `travel` (past
 * `reach`: a cutter that comes out past a far wall; one that narrows to a
 * line ends there), on its own; `null` where it is no solid that far.
 * @internal
 */
export function frustumSolid(f: SlideFrustum, travel: number): HalfEdgeMesh | null {
    if (f.slots) {
        const block = frustumSolid({ ...f, slots: undefined }, travel), air = f.slots.map((slot) => shaftThrough(slot, f.normal, travel, f.tol));
        return block && air.every((mesh) => mesh !== null) ? composeAssemblySyncIfReady([block], air.map((mesh) => ({ mesh })))?.mesh ?? null : null;
    }
    const layers = f.toLine ? f.layers : frustumLayers(f, travel);
    if (!layers) return null;
    if (layers.some(outlineChanges)) return ridgedSolid(f, layers);
    const mesh = new Mesh();
    try {
        addPolygonPrismShell(mesh, f.corners, layers[0].t1);
        const cap = [...mesh.faces.values()].find((x) => mesh.getFaceVertices(x, 'outer').every((v) => Math.abs(v.position.clone().sub(f.corners[0]).dot(f.normal) - layers[0].t1) <= f.tol));
        if (!cap || !stackOn(mesh, cap, f, layers, true)) return null;
        return mesh;
    } catch {
        return null;
    }
}

/**
 * The solid the outline `w` sweeps from a little behind its plane to a little past `travel`, or to where it closes, to be
 * taken out of a stack `travel` deep: no two caps in one plane. `null` where it is no solid.
 * @internal
 */
export function shaftThrough(w: Outline<Side>, normal: Vector3, travel: number, tol: number): HalfEdgeMesh | null {
    // Behind the plane an outline that opens out closes in: as little a way as keeps every edge of it.
    for (let past = travel / 2; Math.abs(past) > Math.abs(travel) / 100; past /= 2) {
        const corners = w.corners.map((p, i) => p.clone().addScaledVector(w.rates[i], -past));
        const kept = corners.every((p, i) => p.clone().sub(corners.at(i - 1)!).dot(w.corners[i].clone().sub(w.corners.at(i - 1)!)) > 0);
        const base = { ...w, corners, normal, notches: [], gone: [], tol, slack: 0 }, end: { at?: number } = {};
        const layers = kept && frustumLayers(base, travel + past, undefined, undefined, end);
        const solid = layers && frustumSolid({ ...base, layers, reach: end.at ?? travel + past, ...(end.at === undefined ? {} : { toLine: true as const }) }, travel + past);
        if (solid) return solid;
    }
    return null;
}

/**
 * Grow the frustums on `face` of `mesh` (the face itself): each layer
 * extruded from the cap the one before left, its new corners put where the
 * slide takes them, and an edge shrunk to nothing contracted. `false`
 * where a step fails (the mesh then partly built: the caller restores it).
 * @internal
 */
export function growFrustum(mesh: HalfEdgeMesh, face: Face, f: SlideFrustum): boolean {
    try {
        return stackOn(mesh, face, f, f.layers, false);
    } catch {
        return false;
    }
}

/**
 * Whether {@link growFrustum} does not build the frustums on `mesh`, and {@link frustumSolid} is fused on whole
 * instead: an arm of the face narrows to a ridge on the way, or the solid has a curved face, whose edges a step may meet.
 * @internal
 */
export const frustumFusedWhole = (mesh: HalfEdgeMesh, f: SlideFrustum): boolean => !!f.slots || f.layers.some(outlineChanges) || hasCurvedFace(mesh);

/** Whether a layer is more than edges going away one by one, which an extrude and its contracted edges build. */
const outlineChanges = (l: Layer): boolean => !!(l.ridge || l.opened || l.parts);

/**
 * The stack built from its outlines: each side of each layer a flat polygon,
 * taking every corner of the outlines either side of a level that lies on its
 * edge there, and the two caps. `null` where they close no solid.
 */
function ridgedSolid(f: SlideFrustum, layers: readonly Layer[]): HalfEdgeMesh | null {
    const points: Vector3[] = [];
    const index = (p: Vector3): number => {
        const k = points.findIndex((q) => q.distanceTo(p) <= f.tol);
        return k >= 0 ? k : points.push(p) - 1;
    };
    // The plane each triangle was filled in: sides that lean on past one another by a twist's little stay apart.
    const tris: number[] = [], within: number[] = [], planes: Plane[] = [];
    const between = (a: number, b: number, level: readonly number[]): number[] => {
        const ab = points[b].clone().sub(points[a]);
        const along = (k: number) => points[k].clone().sub(points[a]).dot(ab) / ab.lengthSq();
        return a === b ? [] : level.filter((k) => k !== a && k !== b && along(k) > 0 && along(k) < 1
            && points[a].clone().addScaledVector(ab, along(k)).distanceTo(points[k]) <= f.tol).sort((x, y) => along(x) - along(y));
    };
    // `out`: the way the polygon faces. Each is fanned or clipped in its own plane.
    const fill = (ring: readonly number[], out: Vector3): boolean => {
        const loop = ring.filter((k, i) => k !== ring[(i - 1 + ring.length) % ring.length]);
        if (loop.length < 3) return true;
        let plane = planes.findIndex(({ n, d }) => n.dot(out) > 0 && loop.every((k) => Math.abs(n.dot(points[k]) - d) <= f.tol + f.slack));
        if (plane < 0) plane = planes.push({ n: out, d: out.dot(points[loop[0]]) }) - 1;
        const [u, w] = planeFrame(out);
        const got = triangulateRings([loop], points, (i) => ({ x: points[i].dot(u), y: points[i].dot(w) }));
        for (let i = 0; got && i < got.length; i += 3) {
            const [a, b, c] = [got[i], got[i + 1], got[i + 2]];
            const turn = points[b].clone().sub(points[a]).cross(points[c].clone().sub(points[a])).dot(out);
            tris.push(a, ...(turn > 0 ? [b, c] : [c, b]));
            within.push(plane);
        }
        return !!got;
    };
    const dir = Math.sign(f.reach);
    if (!fill(layers[0].near.map(index), f.normal.clone().multiplyScalar(-dir))) return null;
    // The sides of a stack and what closes it; `below`: the corners at its first level that are not its own.
    const stack = (on: readonly Layer[], below: readonly Vector3[]): boolean => {
        const last = on[on.length - 1], parts = last.parts ?? [];
        const starts = parts.flatMap((part) => part[0]?.near ?? []);
        // The corners at each level: layer `l` goes from levels[l] to levels[l + 1].
        const levels = [[...below, ...on[0].near], ...on.map((l, k) => [...l.far, ...(on[k + 1]?.near ?? starts)])].map((ps) => [...new Set(ps.map(index))]);
        for (const [l, layer] of on.entries()) {
            const n = layer.near.length;
            for (let i = 0; i < n; i++) {
                const j = (i - 1 + n) % n;
                const [a, b, c, d] = [layer.near[j], layer.near[i], layer.far[i], layer.far[j]].map(index);
                // The outline turns left seen from in front, so a side faces right of its edge.
                const edge = a !== b ? points[b].clone().sub(points[a]) : points[c].clone().sub(points[d]);
                const up = points[c].clone().add(points[d]).sub(points[a]).sub(points[b]).multiplyScalar(dir);
                if (!fill([a, ...between(a, b, levels[l]), b, c, ...between(c, d, levels[l + 1]), d], edge.cross(up).normalize())) return false;
            }
        }
        if (parts.some((part) => part.length > 0)) return parts.every((part) => part.length === 0 || stack(part, [...last.far, ...starts]));
        return fill(settledRing(last.far, f.tol).map(index), f.normal.clone().multiplyScalar(dir));
    };
    if (!stack(layers, [])) return null;
    try {
        const soup = { numProp: 3 as const, vertProperties: new Float64Array(points.flatMap((p) => p.toArray())), triVerts: new Uint32Array(tris) };
        let mesh = meshGLToHalfEdge(soup, { mergeCoplanar: true });
        // Joined, two sides a twist's little apart make one that is not flat: each plane's own triangles only, then.
        const flat = (face: Face): boolean => (outlinePlane(mesh, face, f.tol)?.off ?? Infinity) <= f.tol + f.slack;
        if (![...mesh.faces.values()].every(flat)) mesh = meshGLToHalfEdge(soup, { mergeCoplanar: true, mergeWithin: new Uint32Array(within) });
        return validateMesh(mesh, '+1', { expectClosed: true }).length === 0 ? mesh : null;
    } catch {
        return null;
    }
}

/** `ps` without the corners that lie on the one before or run out along a line and back. */
function settledRing(ps: readonly Vector3[], tol: number): Vector3[] {
    const ring = [...ps];
    for (let i = 0; ring.length >= 3 && i < ring.length;) {
        const at = ring.map((p) => ({ p })) as unknown as Corner[];
        if (doublesBack(at, i, tol)) { ring.splice(i, 1); i = 0; } else i++;
    }
    return ring;
}

/** The stack from `cap` on: the first layer already standing (`built`), or extruded from `cap`. */
function stackOn(mesh: HalfEdgeMesh, start: Face, f: SlideFrustum, layers: readonly Layer[], built: boolean): boolean {
    const before = new Set(built ? [] : mesh.faces.keys());
    let cap: Face | undefined = start;
    for (let i = 0; i < layers.length; i++) {
        const layer = layers[i];
        if (!cap) return false;
        let top: Vertex[];
        if (i === 0 && built) top = mesh.getFaceVertices(cap, 'outer');
        else {
            const made: { topFace?: Face } = {};
            top = mesh.extrudeFace(cap, Math.abs(layer.t1 - layer.t0), made);
            cap = made.topFace;
        }
        // Each new corner where the slide takes the corner it was swept from.
        const straight = layer.near.map((p) => p.clone().addScaledVector(f.normal, layer.t1 - layer.t0));
        for (const v of top) {
            let best = 0;
            for (let k = 1; k < straight.length; k++) if (straight[k].distanceToSquared(v.position) < straight[best].distanceToSquared(v.position)) best = k;
            v.position.copy(layer.far[best]);
        }
        if (i === layers.length - 1) break;
        if (!cap) return false;
        for (let again = true; again;) {
            again = false;
            for (const h of mesh.getFaceHalfEdges(cap, 'outer')) {
                const from = h.prev?.vertex;
                if (!from || from.position.distanceTo(h.vertex.position) > f.tol) continue;
                if (!contractEdge(mesh, h, from, h.vertex, 0)) return false;
                again = true;
                break;
            }
        }
    }
    // Every side lies in a side plane: a wall the extrude made ruled is flat (one an edge shrank away is a triangle).
    for (const x of mesh.faces.values()) {
        if (before.has(x.id)) continue;
        if (x.surface.kind === 'ruled') x.surface = { kind: 'planar' };
        mesh.reindexFace(x);
    }
    return true;
}

/** Whether two outlines turn the same way. */
function turnsAlike(a: readonly Vector3[], b: readonly Vector3[], w: Wavefront): boolean {
    const turn = (ps: readonly Vector3[]) => ps.reduce((s, p, i) => s + p.clone().sub(ps[0]).cross(ps[(i + 1) % ps.length].clone().sub(ps[0])).dot(w.normal), 0);
    return turn(a) * turn(b) > 0;
}
