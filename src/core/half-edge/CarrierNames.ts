/**
 * Names read off carriers (Rockwood, "Carrier-Based Naming", December
 * 2026): a flat face is named by its plane carrier and the side of each
 * of a few other carriers it lies on; an edge by its two carriers and the
 * same kind of sides. A name is a query, not a label: {@link resolveFaceName}
 * returns every face of the model now consistent with it, which may be
 * none (what it named is gone), one, or several (it was split).
 *
 * - **Describe** gives a short name that singles a face out: its carrier,
 *   then, chosen greedily, sides of carriers the face lies wholly on one
 *   side of that put each other face on its carrier wholly on the other
 *   side. The shortest such name is a minimum set cover, NP-hard in
 *   general; the greedy choice (Johnson 1974) is within a factor ln n of
 *   it. Its choices read only which side of each carrier each face lies
 *   on, broken by carrier id, so an edit that moves faces without any
 *   corner crossing a carrier (one that keeps the arrangement's oriented
 *   matroid) gives the same name.
 * - **Resolve** returns the faces on the name's carrier, facing its way,
 *   that share area with the region its sides cut out. After a split both
 *   pieces share area with it; after a merge the merged face does.
 *
 * Carriers that coincide are **aliases**: a name on one resolves on the
 * other. Two kinds: a carrier whose faces were merged into another's
 * (saved, `into`), and two live plane carriers within the weld of one
 * another (decided when the name is read; ADR-310 makes that decision
 * stick). A ghost aliases nothing but what was merged into it: a face
 * drawn later on a deleted face's plane never answers to its names.
 *
 * Flat faces and straight edges only. Curved faces have no carrier with a
 * global side yet; they are the next phase.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { CarrierTable, LineCarrier, PlaneCarrier } from './CarrierTable';
import { carrierBand, readFlatFace, type FlatFaceReading } from './CarrierSync';
import { faceFillTriangles } from './FaceFillTriangles';
import { edgeOf } from './RadialRingCore';
import { toleranceContext } from '../ToleranceContext';
import { ringNext } from './VertexRing';

/** The most half-edges one vertex ring walk reads (a corrupt ring stops here). */
const RING_WALK_CAP = 1 << 16;

/**
 * The side of one carrier a name asks for: `1` in front of a plane
 * (where its normal points), or to the left of a line as seen from the
 * front of its host plane; `-1` the other side.
 * @internal
 */
export interface CarrierSide {
    readonly carrier: string;
    readonly side: 1 | -1;
}

/**
 * A flat face's name: the plane carrier it lies on, facing the carrier's
 * way, and the sides that single it out.
 * @internal
 */
export interface FaceName {
    readonly on: string;
    readonly sides: readonly CarrierSide[];
}

/**
 * A straight edge's name: the two carriers it lies on (two planes, or a
 * plane and a line in it), and the sides that single it out.
 * @internal
 */
export interface EdgeName {
    readonly on: readonly [string, string];
    readonly sides: readonly CarrierSide[];
}

// --- Carrier geometry ------------------------------------------------

/** A plane carrier followed through its merges: the plane it reads as, and whether it faces the other way. */
function settledPlane(t: CarrierTable, id: string): { plane: PlaneCarrier; flip: boolean } | null {
    let flip = false;
    let at = t.plane(id);
    for (let i = 0; at && at.into !== undefined && i <= t.carriers.size; i++) {
        const next = t.plane(at.into);
        if (!next) break;
        if (at.flip) flip = !flip;
        at = next;
    }
    return at ? { plane: at, flip } : null;
}

/**
 * The signed distance of `p` from carrier `id`: in front of a plane, or to
 * the left of a line within its host plane; `null` for a carrier the
 * table does not hold.
 * @internal
 */
export function carrierSignedDistance(t: CarrierTable, id: string, p: Vector3): number | null {
    const c = t.carriers.get(id);
    if (!c) return null;
    if (c.kind === 'plane') {
        const s = settledPlane(t, id);
        if (!s) return null;
        const [nx, ny, nz] = s.plane.normal;
        const d = nx * p.x + ny * p.y + nz * p.z - s.plane.offset;
        return s.flip ? -d : d;
    }
    const m = lineSideNormal(t, c);
    if (!m) return null;
    return m.dot(p.clone().sub(new Vector3(...c.point)));
}

/** The normal of the plane through a line, square to its host: host normal × direction. */
function lineSideNormal(t: CarrierTable, l: LineCarrier): Vector3 | null {
    const h = settledPlane(t, l.host);
    if (!h) return null;
    const n = new Vector3(...h.plane.normal);
    if (h.flip) n.negate();
    const m = n.cross(new Vector3(...l.direction));
    const len = m.length();
    return len > 0 ? m.divideScalar(len) : null;
}

/**
 * The plane carriers that read as `id`'s (its aliases), `id`'s own
 * included, each with `1` when it faces `id`'s way and `-1` when it faces
 * the other (the far side of two solids that touch).
 */
function planeAliases(t: CarrierTable, id: string, band: number): Map<string, 1 | -1> {
    const root = settledPlane(t, id);
    const out = new Map<string, 1 | -1>();
    if (!root) return out;
    const rootWay = root.flip ? -1 : 1;
    const heads = new Map<string, 1 | -1>([[root.plane.id, rootWay]]);
    if (!root.plane.ghost) {
        const [nx, ny, nz] = root.plane.normal;
        const cos = Math.cos(toleranceContext.angular);
        for (const c of t.carriers.values()) {
            if (c.kind !== 'plane' || c.ghost || c.into !== undefined || c.id === root.plane.id) continue;
            const dot = nx * c.normal[0] + ny * c.normal[1] + nz * c.normal[2];
            if (Math.abs(dot) < cos) continue;
            if (Math.abs(c.offset - Math.sign(dot) * root.plane.offset) <= band) heads.set(c.id, (dot > 0 ? rootWay : -rootWay) as 1 | -1);
        }
    }
    for (const c of t.carriers.values()) {
        if (c.kind !== 'plane') continue;
        const s = settledPlane(t, c.id);
        const way = s ? heads.get(s.plane.id) : undefined;
        if (s && way !== undefined) out.set(c.id, (s.flip ? -way : way) as 1 | -1);
    }
    return out;
}

/** The line carriers that read as `id`'s: live lines along it, on planes that alias its host. */
function lineAliases(t: CarrierTable, id: string, band: number): Map<string, 1 | -1> {
    const l = t.line(id);
    const out = new Map<string, 1 | -1>(l ? [[id, 1]] : []);
    if (!l || l.ghost) return out;
    const hosts = planeAliases(t, l.host, band);
    const p = new Vector3(...l.point), d = new Vector3(...l.direction);
    const cos = Math.cos(toleranceContext.angular);
    for (const c of t.carriers.values()) {
        if (c.kind !== 'line' || c.ghost || c.id === id || !hosts.has(c.host)) continue;
        const e = new Vector3(...c.direction);
        if (Math.abs(e.dot(d)) < cos) continue;
        const v = new Vector3(...c.point).sub(p);
        if (v.sub(d.clone().multiplyScalar(v.dot(d))).length() <= band) out.set(c.id, 1);
    }
    return out;
}

/** {@link planeAliases} or {@link lineAliases}, by the carrier's kind. */
function aliasesOf(t: CarrierTable, id: string, band: number): Map<string, 1 | -1> {
    return t.carriers.get(id)?.kind === 'line' ? lineAliases(t, id, band) : planeAliases(t, id, band);
}

// --- Sides ---------------------------------------------------------------

/** Which side of carrier `id` every point lies on: `1`, `-1`, or `0` when they straddle it or all lie on it. */
function sideOfPoints(t: CarrierTable, id: string, points: readonly Vector3[], band: number): -1 | 0 | 1 {
    let front = false, back = false;
    for (const p of points) {
        const s = carrierSignedDistance(t, id, p);
        if (s === null) return 0;
        if (s > band) front = true;
        else if (s < -band) back = true;
        if (front && back) return 0;
    }
    return front ? 1 : back ? -1 : 0;
}

/** Whether `points` all lie on the `side` side of `id`, none past the band on the other. */
function whollyOn(t: CarrierTable, id: string, points: readonly Vector3[], side: 1 | -1, band: number): boolean {
    return sideOfPoints(t, id, points, band) === side;
}

/**
 * Keep the part of a convex polygon where every function in `fs` is above
 * `band` (Sutherland–Hodgman clipping, one half-space at a time).
 */
function clipPolygon(poly: Vector3[], fs: ReadonlyArray<(p: Vector3) => number>, band: number): Vector3[] {
    let out = poly;
    for (const f of fs) {
        if (out.length === 0) break;
        const next: Vector3[] = [];
        for (let i = 0; i < out.length; i++) {
            const a = out[i], b = out[(i + 1) % out.length];
            const fa = f(a) - band, fb = f(b) - band;
            if (fa >= 0) next.push(a);
            if ((fa >= 0) !== (fb >= 0)) next.push(a.clone().lerp(b, fa / (fa - fb)));
        }
        out = next;
    }
    return out;
}

function polygonArea(poly: readonly Vector3[]): number {
    if (poly.length < 3) return 0;
    const n = new Vector3();
    for (let i = 1; i + 1 < poly.length; i++) n.add(poly[i].clone().sub(poly[0]).cross(poly[i + 1].clone().sub(poly[0])));
    return n.length() / 2;
}

/** The functions a name's sides ask to be positive, or `null` when one names a carrier the table does not hold. */
function sideFunctions(t: CarrierTable, sides: readonly CarrierSide[]): Array<(p: Vector3) => number> | null {
    const fs: Array<(p: Vector3) => number> = [];
    for (const s of sides) {
        if (!t.carriers.has(s.carrier)) return null;
        fs.push((p) => (carrierSignedDistance(t, s.carrier, p) ?? -Infinity) * s.side);
    }
    return fs;
}

// --- Faces -----------------------------------------------------------

/** Whether the face of `r` faces the way the plane carrier `on` faces, as read through its merges. */
function facesAlong(t: CarrierTable, on: string, r: FlatFaceReading): boolean {
    const s = settledPlane(t, on);
    if (!s) return false;
    const [nx, ny, nz] = s.plane.normal;
    const dot = nx * r.normal.x + ny * r.normal.y + nz * r.normal.z;
    return s.flip ? dot < 0 : dot > 0;
}

/** The faces on `on`'s carrier or an alias of it, facing its way, in the model's order. */
function facesOnCarrier(mesh: HalfEdgeMesh, on: string, band: number): FlatFaceReading[] {
    const t = mesh.records.carriers;
    const aliases = planeAliases(t, on, band);
    const out: FlatFaceReading[] = [];
    for (const f of mesh.faces.values()) {
        const c = t.ofFace.get(f.id);
        if (c === undefined || !aliases.has(c)) continue;
        const r = readFlatFace(mesh, f);
        if (r && facesAlong(t, on, r)) out.push(r);
    }
    return out;
}

/** Whether the face shares area with the region `fs` cut out. */
function faceMeets(mesh: HalfEdgeMesh, r: FlatFaceReading, fs: ReadonlyArray<(p: Vector3) => number>, band: number): boolean {
    if (fs.length === 0) return true;
    const tris = faceFillTriangles(mesh, r.face);
    if (!tris) return false;
    const floor = band * band;
    for (let i = 0; i + 8 < tris.length; i += 9) {
        const poly = [
            new Vector3(tris[i], tris[i + 1], tris[i + 2]),
            new Vector3(tris[i + 3], tris[i + 4], tris[i + 5]),
            new Vector3(tris[i + 6], tris[i + 7], tris[i + 8]),
        ];
        if (polygonArea(clipPolygon(poly, fs, band)) > floor) return true;
    }
    return false;
}

/**
 * Every flat face of `mesh` the name `name` fits: on its carrier or an
 * alias, facing its way, sharing area with the region its sides cut out.
 * Face ids, in the model's order.
 * @internal
 */
export function resolveFaceName(mesh: HalfEdgeMesh, name: FaceName): string[] {
    const t = mesh.records.carriers;
    const band = carrierBand();
    const fs = sideFunctions(t, name.sides);
    if (!fs || !t.plane(name.on)) return [];
    return facesOnCarrier(mesh, name.on, band).filter((r) => faceMeets(mesh, r, fs, band)).map((r) => r.face.id);
}

/** The faces and line carriers round `vertices`: each vertex's ring of outgoing half-edges. */
function aroundVertices(t: CarrierTable, vertices: ReadonlySet<Vertex>): { faces: Set<string>; lines: Set<string> } {
    const faces = new Set<string>(), lines = new Set<string>();
    for (const v of vertices) {
        const start = v.halfEdge;
        let h = start;
        for (let i = 0; h && i < RING_WALK_CAP; i++) {
            for (const x of [h, h.twin]) {
                if (!x) continue;
                if (x.face) faces.add(x.face.id);
                const l = t.ofHalfEdge.get(x.id);
                if (l !== undefined) lines.add(l);
            }
            h = ringNext(h);
            if (h === start) break;
        }
    }
    return { faces, lines };
}

/** The corners of a face's loops. */
function cornersOf(mesh: HalfEdgeMesh, faceId: string): Vertex[] {
    const f = mesh.faces.get(faceId);
    return f ? mesh.getFaceVertices(f, 'all') : [];
}

/** Carriers that may bound or part the faces in `faces`: the planes of the faces round their corners, and the lines there. */
function nearbyCarriers(mesh: HalfEdgeMesh, faces: readonly string[]): string[] {
    const t = mesh.records.carriers;
    const corners = new Set<Vertex>();
    for (const f of faces) for (const v of cornersOf(mesh, f)) corners.add(v);
    return carriersRound(t, corners);
}

/** The plane carriers of the faces round `corners` and the line carriers there, sorted. */
function carriersRound(t: CarrierTable, corners: ReadonlySet<Vertex>): string[] {
    const { faces, lines } = aroundVertices(t, corners);
    const out = new Set<string>(lines);
    for (const f of faces) {
        const c = t.ofFace.get(f);
        if (c !== undefined) out.add(c);
    }
    return [...out].sort();
}

/** Greedy set cover: pick candidates that cover the most of `left` until it is empty or nothing covers more. */
function greedyCover<K>(candidates: readonly CarrierSide[], left: Set<K>, covers: (c: CarrierSide, k: K) => boolean): CarrierSide[] {
    const chosen: CarrierSide[] = [];
    while (left.size > 0) {
        let best: CarrierSide | null = null, bestCount = 0;
        for (const c of candidates) {
            let n = 0;
            for (const k of left) if (covers(c, k)) n++;
            if (n > bestCount) { best = c; bestCount = n; }
        }
        if (!best) break;
        chosen.push(best);
        for (const k of [...left]) if (covers(best, k)) left.delete(k);
    }
    return chosen;
}

const bySide = (a: CarrierSide, b: CarrierSide) => (a.carrier < b.carrier ? -1 : a.carrier > b.carrier ? 1 : a.side - b.side);

/** An interior point of a face: the centroid of its largest fill triangle. */
function interiorPoint(mesh: HalfEdgeMesh, r: FlatFaceReading): Vector3 | null {
    const tris = faceFillTriangles(mesh, r.face);
    if (!tris) return null;
    let best: Vector3 | null = null, bestArea = 0;
    for (let i = 0; i + 8 < tris.length; i += 9) {
        const a = new Vector3(tris[i], tris[i + 1], tris[i + 2]);
        const b = new Vector3(tris[i + 3], tris[i + 4], tris[i + 5]);
        const c = new Vector3(tris[i + 6], tris[i + 7], tris[i + 8]);
        const area = polygonArea([a, b, c]);
        if (area > bestArea) { bestArea = area; best = a.add(b).add(c).divideScalar(3); }
    }
    return best;
}

/**
 * A short name for the flat face `faceId`, or `null` when it is not a
 * flat face on a carrier (a curved face, a face the sync has not seen).
 * The name resolves to this face alone unless no carrier near it parts it
 * from another face on its plane (a face inside another's convex hull
 * with no carrier between: then it resolves to both).
 * @internal
 */
export function describeFaceName(mesh: HalfEdgeMesh, faceId: string): FaceName | null {
    const t = mesh.records.carriers;
    const on = t.ofFace.get(faceId);
    const face = mesh.faces.get(faceId);
    if (on === undefined || !face) return null;
    const self = readFlatFace(mesh, face);
    if (!self) return null;
    const band = carrierBand();
    const others = facesOnCarrier(mesh, on, band).filter((r) => r.face.id !== faceId);
    if (others.length === 0) return { on, sides: [] };
    const own = planeAliases(t, on, band);
    const candidates = nearbyCarriers(mesh, [faceId, ...others.map((r) => r.face.id)]).filter((c) => !own.has(c));
    // Sides the whole face lies on: a name made of these matches every piece cut from it.
    const holding: CarrierSide[] = [];
    for (const c of candidates) {
        const side = sideOfPoints(t, c, self.points, band);
        if (side !== 0) holding.push({ carrier: c, side });
    }
    const left = new Set(others);
    const chosen = greedyCover(holding, left, (c, g) => whollyOn(t, c.carrier, g.points, -c.side as 1 | -1, band));
    if (left.size > 0) {
        // Faces no such side parts from this one (one in its convex hull):
        // sides through it, at a point inside it.
        const p = interiorPoint(mesh, self);
        if (p) {
            const cutting: CarrierSide[] = [];
            for (const c of candidates) {
                const s = carrierSignedDistance(t, c, p);
                if (s !== null && Math.abs(s) > band && !holding.some((h) => h.carrier === c)) cutting.push({ carrier: c, side: s > 0 ? 1 : -1 });
            }
            chosen.push(...greedyCover(cutting, left, (c, g) => whollyOn(t, c.carrier, g.points, -c.side as 1 | -1, band)));
        }
    }
    return { on, sides: chosen.sort(bySide) };
}

// --- Edges -----------------------------------------------------------

interface EdgeReading {
    readonly h: HalfEdge;
    readonly on: readonly [string, string];
    readonly ends: readonly [Vector3, Vector3];
}

/** The carriers a straight edge lies on, or `null` (a curved edge, a wire, an edge beside a curved face). */
function readEdge(t: CarrierTable, h: HalfEdge): EdgeReading | null {
    if (h.curve.type !== 'line') return null;
    const a = (h.twin?.vertex ?? h.prev?.vertex)?.position;
    if (!a) return null;
    const ends: [Vector3, Vector3] = [a, h.vertex.position];
    const line = t.ofHalfEdge.get(h.id);
    const fa = h.face ? t.ofFace.get(h.face.id) : undefined;
    const fb = h.twin?.face ? t.ofFace.get(h.twin.face.id) : undefined;
    if (line !== undefined) {
        const plane = fa ?? fb;
        return plane === undefined ? null : { h, on: [plane, line], ends };
    }
    if (fa === undefined || fb === undefined || fa === fb) return null;
    return { h, on: [fa, fb], ends };
}

function edgeReadings(mesh: HalfEdgeMesh): EdgeReading[] {
    const t = mesh.records.carriers;
    const out: EdgeReading[] = [];
    const seen = new Set<HalfEdge>();
    for (const h of mesh.halfEdges.values()) {
        const e = edgeOf(h);
        if (seen.has(e)) continue;
        seen.add(e);
        const r = readEdge(t, e);
        if (r) out.push(r);
    }
    return out;
}

/**
 * Whether edge `r` lies on the carrier pair `on`, either way round, alias
 * for alias, each facing the way the name's does: the edges of two solids
 * that touch along one line are told apart by the way their faces face.
 */
function edgeOnPair(r: EdgeReading, aliases: readonly [ReadonlyMap<string, 1 | -1>, ReadonlyMap<string, 1 | -1>]): boolean {
    const [x, y] = r.on;
    return (aliases[0].get(x) === 1 && aliases[1].get(y) === 1) || (aliases[0].get(y) === 1 && aliases[1].get(x) === 1);
}

/** Whether the segment keeps a stretch longer than the band inside the region `fs` cut out. */
function segmentMeets(ends: readonly [Vector3, Vector3], fs: ReadonlyArray<(p: Vector3) => number>, band: number): boolean {
    let lo = 0, hi = 1;
    for (const f of fs) {
        const a = f(ends[0]) - band, b = f(ends[1]) - band;
        if (a < 0 && b < 0) return false;
        if (a < 0) lo = Math.max(lo, a / (a - b));
        else if (b < 0) hi = Math.min(hi, a / (a - b));
    }
    return (hi - lo) * ends[0].distanceTo(ends[1]) > band;
}

/**
 * Every straight edge the name `name` fits: on its two carriers or their
 * aliases, with a stretch inside the region its sides cut out. Edge ids
 * (each edge's canonical half-edge, `edgeOf`), in the model's order.
 * @internal
 */
export function resolveEdgeName(mesh: HalfEdgeMesh, name: EdgeName): string[] {
    const t = mesh.records.carriers;
    const band = carrierBand();
    const fs = sideFunctions(t, name.sides);
    if (!fs || !t.carriers.has(name.on[0]) || !t.carriers.has(name.on[1])) return [];
    const aliases = [aliasesOf(t, name.on[0], band), aliasesOf(t, name.on[1], band)] as const;
    return edgeReadings(mesh).filter((r) => edgeOnPair(r, aliases) && segmentMeets(r.ends, fs, band)).map((r) => r.h.id);
}

/**
 * A short name for the straight edge with half-edge `halfEdgeId` (either
 * half), or `null` when it has no two carriers (curved, a wire, beside a
 * curved face).
 * @internal
 */
export function describeEdgeName(mesh: HalfEdgeMesh, halfEdgeId: string): EdgeName | null {
    const t = mesh.records.carriers;
    const h = mesh.halfEdges.get(halfEdgeId);
    if (!h) return null;
    const self = readEdge(t, edgeOf(h));
    if (!self) return null;
    const band = carrierBand();
    const on = [...self.on].sort() as [string, string];
    const aliases = [aliasesOf(t, on[0], band), aliasesOf(t, on[1], band)] as const;
    const others = edgeReadings(mesh).filter((r) => r.h !== self.h && edgeOnPair(r, aliases));
    if (others.length === 0) return { on, sides: [] };
    const corners = new Set<Vertex>();
    for (const r of [self, ...others]) {
        corners.add(r.h.vertex);
        const o = r.h.twin?.vertex ?? r.h.prev?.vertex;
        if (o) corners.add(o);
    }
    const near = carriersRound(t, corners);
    const own = new Set([...aliases[0].keys(), ...aliases[1].keys()]);
    const holding: CarrierSide[] = [];
    for (const c of near) {
        if (own.has(c)) continue;
        const side = sideOfPoints(t, c, self.ends, band);
        if (side !== 0) holding.push({ carrier: c, side });
    }
    const left = new Set(others);
    const chosen = greedyCover(holding, left, (c, g) => whollyOn(t, c.carrier, g.ends, -c.side as 1 | -1, band));
    return { on, sides: chosen.sort(bySide) };
}
