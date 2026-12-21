/**
 * ADR-108 Layer 4 — the flat faces of a self-crossing shell, resolved in
 * their planes (limitation "a closed result whose faces overlap or fold is
 * named, not resolved").
 *
 * `SelfUnion.selfUnionShell` cuts each face along the curves where it
 * crosses the others, and keeps a piece when the shell's winding number
 * is non-zero on exactly one side of it. Two faces in one plane that
 * overlap across an area have no curve to cut along, and a face whose
 * outline crosses itself (a bow tie: a sweep round a U-turn narrower than
 * its profile, a loft whose corners pair the wrong way round) cannot be
 * cut against itself. Both are flat, so they are resolved as a drawing in
 * their plane:
 *
 * 1. **Group** ({@link flatGroups}). Every face whose boundary lies in one
 *    plane (straight edges, and arcs and Béziers in the plane) joins the
 *    group of that plane, starting from the faces that overlap or fold
 *    (they must be flat). Every other flat face whose crossings are
 *    drawable in its plane is drawn too: the drawing makes the cuts where
 *    one crossing meets another, which a face imprinted with several
 *    crossing curves at once does not. Curved faces are cut by the
 *    imprint, as before.
 * 2. **Draw** ({@link planeCells}). Every edge of the group's faces, and
 *    every curve where another face crosses one of them, is drawn in the
 *    plane; the regions they bound are traced, a region inside another
 *    component's becoming its hole, by the kernel's planar arrangement
 *    (`arrangement/Arrangement2D.ts`). Each region lies wholly on one
 *    side of every other face of the shell.
 * 3. The caller classifies each region as it does a piece of a face (the
 *    winding number a step to each side, where a flat face counts as the
 *    chain its outline bounds: {@link outlineFan}); regions read alike are
 *    drawn again as one ({@link edgesBetween}) and the kept ones built as
 *    planar faces ({@link cellSheet}).
 *
 * Nothing here changes the mesh it reads.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { HalfEdgeMesh as Mesh } from './HalfEdgeMesh';
import { LINE_CURVE, type ArcCurve, type EdgeCurve } from './EdgeCurve';
import { arcFromThreePoints } from '../math/ArcMath';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';
import { newEntityId } from './EntityId';
import { newFace, newHalfEdge } from './KernelJournal';
import { writeRingFromThreading } from './VertexRing';
import { claimHalfEdges, linkNext, linkTwins, setOutgoing } from './LinkSplice';
import { storeSelfLoopSense } from './SelfLoopSense';
import type { ImprintCurve } from './Imprint';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { Arrangement2D, type CellPiece } from '../arrangement/Arrangement2D';
import { curvePoint, reverseCurve, type Curve2D } from '../arrangement/Curve2D';
import { curveTo2D, liftCurve } from '../arrangement/CurveFrame';
import type { Pt } from '../arrangement/predicates';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * A plane: a point on it, its unit normal, and two unit axes in it (`u × v = normal`).
 * @internal
 */
export interface FlatPlane {
    origin: Vector3;
    normal: Vector3;
    u: Vector3;
    v: Vector3;
}

/**
 * The faces of one plane.
 * @internal
 */
export interface FlatGroup {
    plane: FlatPlane;
    faces: Face[];
}

/**
 * One thing drawn in a plane: a line, or an arc or Bézier lying in it, from `a` to `b`.
 * @internal
 */
export interface PlaneItem {
    a: Vector3;
    b: Vector3;
    curve: EdgeCurve;
}

/**
 * One edge of a region's boundary, walked with the region on its left.
 * @internal
 */
export interface CellEdge {
    a: Vector3;
    b: Vector3;
    /** Its 3D curve, oriented `a → b` (a line, an arc or a Bézier). */
    curve: EdgeCurve;
    /** The same edge from either side (its ends and its middle, in the plane). */
    key: string;
    /** In the plane: its ends and its curve (`null` when straight), oriented `a → b`. */
    a2: Pt;
    b2: Pt;
    c2: Curve2D | null;
}

/**
 * A region of a plane's drawing: its outline counter-clockwise about the
 * plane's normal, its holes clockwise, as edges; and the same as dense
 * point rings in the plane, for sampling.
 * @internal
 */
export interface PlaneCell {
    outer: CellEdge[];
    holes: CellEdge[][];
    ring2: Pt[];
    holes2: Pt[][];
}

/** Samples read along an edge that is not a line (flatness, the winding fan, straightness). */
const EDGE_SAMPLES = 17;

/**
 * Every loop of a face, outer first, as its half-edges.
 * @internal
 */
export function faceLoops(mesh: HalfEdgeMesh, face: Face): HalfEdge[][] {
    const loops = [mesh.getFaceHalfEdges(face, 'outer')];
    for (let i = 0; i < face.innerLoops.length; i++) loops.push(mesh.getFaceHalfEdges(face, i));
    return loops;
}

/** Points along a half-edge, origin to destination (its ends alone when it is a line). */
function alongEdge(h: HalfEdge, mesh?: HalfEdgeMesh): Vector3[] {
    if (h.curve.type === 'line') return [h.twin!.vertex.position.clone(), h.vertex.position.clone()];
    return sampleHalfEdgeUniform(h, EDGE_SAMPLES, mesh);
}

/** Points along each loop of a face, closed (the first point not repeated). */
function loopPoints(mesh: HalfEdgeMesh, face: Face): Vector3[][] {
    return faceLoops(mesh, face).map((loop) => loop.flatMap((h) => alongEdge(h, mesh).slice(1)));
}

function onPlane(plane: FlatPlane, p: Vector3, tol: number): boolean {
    return Math.abs(p.clone().sub(plane.origin).dot(plane.normal)) <= tol;
}

/** The plane through `pts` when every one lies within `tol` of it; `null` otherwise. */
function planeThrough(pts: readonly Vector3[], tol: number): FlatPlane | null {
    if (pts.length < 3) return null;
    const p0 = pts[0];
    let p1 = p0, far = 0;
    for (const p of pts) { const d = p.distanceTo(p0); if (d > far) { far = d; p1 = p; } }
    if (!(far > tol)) return null;
    const dir = p1.clone().sub(p0).normalize();
    let p2 = p0;
    far = 0;
    for (const p of pts) {
        const q = p.clone().sub(p0);
        const d = q.sub(dir.clone().multiplyScalar(q.dot(dir))).length();
        if (d > far) { far = d; p2 = p; }
    }
    if (!(far > tol)) return null;
    const normal = dir.clone().cross(p2.clone().sub(p0)).normalize();
    const comps = [normal.x, normal.y, normal.z];
    const k = comps.map(Math.abs).reduce((best, x, i, a) => (x > a[best] ? i : best), 0);
    if (comps[k] < 0) normal.negate();
    const plane: FlatPlane = { origin: p0.clone(), normal, u: new Vector3(), v: new Vector3() };
    if (pts.some((p) => !onPlane(plane, p, tol))) return null;
    const ax = [Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z)];
    const least = ax.indexOf(Math.min(...ax));
    const u = new Vector3(least === 0 ? 1 : 0, least === 1 ? 1 : 0, least === 2 ? 1 : 0);
    u.sub(normal.clone().multiplyScalar(u.dot(normal))).normalize();
    plane.u = u;
    plane.v = normal.clone().cross(u);
    return plane;
}

/** Whether `curve` from `a` to `b` can be drawn in `plane`: a line, or an arc or Bézier lying in it. */
function drawable(plane: FlatPlane, curve: EdgeCurve, a: Vector3, b: Vector3, tol: number): boolean {
    if (!onPlane(plane, a, tol) || !onPlane(plane, b, tol)) return false;
    return curve.type === 'line' || curveTo2D(curve, a, b, plane, tol) !== null;
}

/**
 * Whether a face's corners and edges all lie on one line, within `tol`:
 * it bounds no area, so it adds nothing to what the shell winds round (a
 * sweep that turns its profile edge-on at a tight corner leaves one).
 * @internal
 */
export function boundsNoArea(mesh: HalfEdgeMesh, face: Face, tol: number): boolean {
    const pts = loopPoints(mesh, face).flat();
    if (pts.length === 0) return false;
    const p0 = pts[0];
    let p1 = p0, far = 0;
    for (const p of pts) { const d = p.distanceTo(p0); if (d > far) { far = d; p1 = p; } }
    if (!(far > tol)) return true;
    const dir = p1.clone().sub(p0).normalize();
    return pts.every((p) => { const q = p.clone().sub(p0); return q.sub(dir.clone().multiplyScalar(q.dot(dir))).length() <= tol; });
}

/**
 * A crossing curve as something `plane` can draw: a line in it, an arc or
 * a Bézier lying in it, or a curve of another kind whose samples all lie
 * on its chord (a plane's section of a flat ruled face), drawn as that
 * line, or on the circle through its ends and middle (where a curved
 * face's circular rim crosses a face of the plane: the end of a sweep
 * round a tight turn running through the cap at its other end), drawn
 * as that arc. `null` when it is none of these.
 * @internal
 */
export function crossingItem(plane: FlatPlane, c: ImprintCurve, tol: number): PlaneItem | null {
    if (drawable(plane, c.curve, c.start, c.end, tol)) return { a: c.start, b: c.end, curve: c.curve };
    if (!onPlane(plane, c.start, tol) || !onPlane(plane, c.end, tol)) return null;
    const probe = {
        id: '', vertex: { position: c.end }, curve: c.curve, face: null, next: null, prev: null, rotationNext: null, radialNext: null,
        twin: { id: '', vertex: { position: c.start }, curve: c.curve, face: null, next: null, prev: null, rotationNext: null, radialNext: null, twin: null },
    } as unknown as HalfEdge;
    const pts = sampleHalfEdgeUniform(probe, EDGE_SAMPLES);
    const ab = c.end.clone().sub(c.start);
    const len2 = ab.lengthSq();
    if (!(len2 > 0)) return null;
    const straight = pts.every((p) => {
        if (!onPlane(plane, p, tol)) return false;
        const t = Math.max(0, Math.min(1, p.clone().sub(c.start).dot(ab) / len2));
        return p.distanceTo(c.start.clone().addScaledVector(ab, t)) <= tol;
    });
    if (straight) return { a: c.start, b: c.end, curve: LINE_CURVE };
    const arc = circularThrough(plane, pts, tol);
    return arc ? { a: c.start, b: c.end, curve: arc } : null;
}

/**
 * The arc from the first of `pts` through their middle to the last, when
 * every one of them lies on it within `tol` and it lies in `plane`.
 */
function circularThrough(plane: FlatPlane, pts: readonly Vector3[], tol: number): ArcCurve | null {
    const a = pts[0], m = pts[Math.floor(pts.length / 2)], b = pts[pts.length - 1];
    if (!(a.distanceTo(b) > tol) || !(a.distanceTo(m) > tol) || !(m.distanceTo(b) > tol)) return null;
    let arc: ArcCurve;
    try { arc = arcFromThreePoints(a, m, b); } catch { return null; }
    if (Math.abs(Math.abs(arc.normal.dot(plane.normal)) - 1) > PARAM_RESOLUTION || !onPlane(plane, arc.center, tol)) return null;
    // Each sample at its own angle along the arc: on the circle, and in the stretch the arc sweeps, in order.
    const bin = new Vector3().crossVectors(arc.normal, arc.refAxis);
    const sense = Math.sign(arc.sweepAngle), slack = tol / arc.radius;
    let last = -Infinity;
    for (const p of pts) {
        const q = p.clone().sub(arc.center);
        if (Math.abs(q.length() - arc.radius) > tol) return null;
        let t = sense * libm.atan2(q.dot(bin), q.dot(arc.refAxis));
        if (t < -slack) t += 2 * Math.PI;
        if (t < last - slack || t > Math.abs(arc.sweepAngle) + slack) return null;
        last = t;
    }
    return arc;
}

/**
 * The planes the self-union resolves as drawings, each with every flat
 * face of `faces` lying in it: the plane of each of `seeds` (the faces
 * that overlap or fold), and the plane of every other flat face whose
 * crossings `drawsIn` accepts. A string when a seed is not flat, or is
 * crossed along a curve its plane cannot draw.
 * @internal
 */
export function flatGroups(
    mesh: HalfEdgeMesh, faces: readonly Face[], seeds: ReadonlySet<Face>, tol: number,
    drawsIn: (f: Face, plane: FlatPlane) => boolean,
): FlatGroup[] | string {
    const groups: FlatGroup[] = [];
    const inPlane = (pts: readonly Vector3[]) => groups.find((x) => pts.every((p) => onPlane(x.plane, p, tol)));
    const flatOf = new Map<Face, { pts: Vector3[]; plane: FlatPlane } | null>();
    for (const f of faces) {
        const pts = loopPoints(mesh, f).flat();
        const plane = planeThrough(pts, tol);
        const edges = faceLoops(mesh, f).flat();
        const ok = plane && edges.every((h) => drawable(plane, h.curve, h.twin!.vertex.position, h.vertex.position, tol));
        flatOf.set(f, ok ? { pts, plane } : null);
    }
    for (const f of faces) {
        if (!seeds.has(f)) continue;
        const flat = flatOf.get(f);
        if (!flat) return `Face ${f.id} overlaps or folds, and is not flat.`;
        const g = inPlane(flat.pts);
        if (!drawsIn(f, g?.plane ?? flat.plane)) return `Face ${f.id} overlaps or folds, and is crossed along a curve its plane cannot draw.`;
        if (g) g.faces.push(f); else groups.push({ plane: flat.plane, faces: [f] });
    }
    for (const f of faces) {
        if (seeds.has(f)) continue;
        const flat = flatOf.get(f);
        if (!flat) continue;
        const g = inPlane(flat.pts);
        if (g) {
            if (!drawsIn(f, g.plane)) return `Face ${f.id} lies in a plane the shell overlaps in, and is crossed along a curve it cannot draw.`;
            g.faces.push(f);
        } else if (drawsIn(f, flat.plane)) {
            groups.push({ plane: flat.plane, faces: [f] });
        }
    }
    return groups;
}

/**
 * What to draw in a group's plane: every edge of its faces, and every
 * curve in `curvesOf` where another face crosses one of them.
 * @internal
 */
export function groupItems(
    mesh: HalfEdgeMesh, group: FlatGroup, curvesOf: ReadonlyMap<Face, readonly ImprintCurve[]>, tol: number,
): PlaneItem[] {
    const out: PlaneItem[] = [];
    for (const f of group.faces) {
        for (const loop of faceLoops(mesh, f)) for (const h of loop) out.push({ a: h.twin!.vertex.position, b: h.vertex.position, curve: h.curve });
        for (const c of curvesOf.get(f) ?? []) {
            const item = crossingItem(group.plane, c, tol);
            if (item) out.push(item);
        }
    }
    return out;
}

/**
 * `p` in the plane's coordinates.
 * @internal
 */
export function to2(plane: FlatPlane, p: Vector3): Pt {
    const q = p.clone().sub(plane.origin);
    return { x: q.dot(plane.u), y: q.dot(plane.v) };
}

/**
 * The plane's point at `p`.
 * @internal
 */
export function to3(plane: FlatPlane, p: Pt): Vector3 {
    return plane.origin.clone().addScaledVector(plane.u, p.x).addScaledVector(plane.v, p.y);
}

const sub2 = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
const cross2 = (a: Pt, b: Pt): number => a.x * b.y - a.y * b.x;
const dist2 = (a: Pt, b: Pt): number => hypot2(a.x - b.x, a.y - b.y);

/** The distance from `p` to segment `ab`, and the parameter of its foot. */
function footOn(p: Pt, a: Pt, b: Pt): { d: number; t: number } {
    const ab = sub2(b, a);
    const len = ab.x * ab.x + ab.y * ab.y;
    const t = len > 0 ? ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / len : 0;
    const c = Math.max(0, Math.min(1, t));
    return { d: dist2(p, { x: a.x + ab.x * c, y: a.y + ab.y * c }), t };
}

/**
 * The winding number of the closed polygon `poly` round `p`.
 * @internal
 */
export function winding2(poly: readonly Pt[], p: Pt): number {
    let w = 0;
    for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        if (a.y <= p.y) {
            if (b.y > p.y && cross2(sub2(b, a), sub2(p, a)) > 0) w++;
        } else if (b.y <= p.y && cross2(sub2(b, a), sub2(p, a)) < 0) w--;
    }
    return w;
}

/** A key for an edge, the same from either side: its ends and its middle, rounded to `tol`. */
function edgeKey(a: Pt, b: Pt, mid: Pt, tol: number): string {
    const r = (p: Pt) => `${Math.round(p.x / tol)},${Math.round(p.y / tol)}`;
    const [x, y] = [r(a), r(b)].sort();
    return `${x}|${y}|${r(mid)}`;
}

function straightEdge(a2: Pt, b2: Pt, a: Vector3, b: Vector3, tol: number): CellEdge {
    return { a, b, curve: LINE_CURVE, a2, b2, c2: null, key: edgeKey(a2, b2, { x: (a2.x + b2.x) / 2, y: (a2.y + b2.y) / 2 }, tol) };
}

/**
 * The regions `items` bound in `plane` (see the module doc), or a string
 * when the drawing cannot be traced, by the kernel's planar arrangement
 * (`arrangement/Arrangement2D.ts`: a doubly connected edge list whose
 * turn and crossing decisions use Shewchuk's adaptive-precision
 * `orient2d`). The arrangement welds at a far finer tolerance than a
 * crossing curve's ends are solved to, so the drawing is first welded at
 * `tol`: ends within `tol` of one another become one point, and a line
 * with another item's end within `tol` of its interior is split there.
 * A region's corner at an item's end keeps that end's own position.
 * @internal
 */
export function planeCells(plane: FlatPlane, items: readonly PlaneItem[], tol: number): PlaneCell[] | string {
    const reps: Array<{ p: Pt; p3: Vector3 }> = [];
    const weld = (p3: Vector3): Pt => {
        const p = to2(plane, p3);
        const r = reps.find((q) => dist2(q.p, p) <= tol);
        if (r) return r.p;
        reps.push({ p, p3 });
        return p;
    };
    const ends = items.map((it) => [weld(it.a), weld(it.b)] as const);
    const arr = new Arrangement2D();
    for (let k = 0; k < items.length; k++) {
        const it = items[k];
        const [a, b] = ends[k];
        if (it.curve.type === 'line') {
            const len = dist2(a, b);
            if (len <= tol) continue;
            // Another item's end on this line splits it.
            const stops = reps.map(({ p }) => ({ p, f: footOn(p, a, b) }))
                .filter(({ f }) => f.d <= tol && f.t * len > tol && (1 - f.t) * len > tol)
                .sort((x, y) => x.f.t - y.f.t)
                .map(({ p }) => p);
            const run = [a, ...stops, b];
            for (let m = 1; m < run.length; m++) arr.insertSegment(run[m - 1], run[m]);
            continue;
        }
        const c = curveTo2D(it.curve, it.a, it.b, plane, tol);
        if (!c) return 'A curve could not be drawn in its plane.';
        const closed = it.a.distanceTo(it.b) <= tol;
        arr.insertCurve(c, closed ? undefined : [a, b]);
    }
    if (arr.failure) return `The plane drawing could not be made: ${arr.failure}`;
    const own = new Map(reps.map(({ p, p3 }) => [`${p.x},${p.y}`, p3]));
    const lift = (p: Pt): Vector3 => own.get(`${p.x},${p.y}`)?.clone() ?? to3(plane, p);
    const out: PlaneCell[] = [];
    for (const cell of arr.cells()) {
        const piecesOf = (ring: readonly Pt[], pieces: readonly CellPiece[] | undefined): CellEdge[] => {
            if (!pieces) {
                return ring.map((p, i) => {
                    const q = ring[(i + 1) % ring.length];
                    return straightEdge(p, q, lift(p), lift(q), tol);
                });
            }
            return pieces.map((pc) => {
                const a = lift(pc.from), b = lift(pc.to);
                if (!pc.curve) return straightEdge(pc.from, pc.to, a, b, tol);
                const c2 = pc.forward ? pc.curve : reverseCurve(pc.curve);
                return { a, b, curve: liftCurve(c2, plane), a2: pc.from, b2: pc.to, c2, key: edgeKey(pc.from, pc.to, curvePoint(c2, 0.5), tol) };
            });
        };
        // A boundary with no spur keeps the arrangement's ring (its curves sampled).
        const loops = [cell.outer, ...cell.holes].map((ring, k) => {
            const edges = piecesOf(ring, k === 0 ? cell.pieces?.outer : cell.pieces?.holes[k - 1]);
            const kept = withoutSpurs(edges);
            return { edges: kept, ring2: kept.length === edges.length ? ring : ringOf(kept) };
        });
        const [outer, ...holes] = loops;
        if (outer.edges.length === 0) continue;
        const open = holes.filter((h) => h.edges.length > 0);
        out.push({ outer: outer.edges, holes: open.map((h) => h.edges), ring2: outer.ring2, holes2: open.map((h) => h.ring2) });
    }
    return out;
}

/** Points round a boundary: each edge's start, and points along a curved one. */
function ringOf(edges: readonly CellEdge[]): Pt[] {
    const out: Pt[] = [];
    for (const e of edges) {
        out.push(e.a2);
        if (e.c2) for (let k = 1; k < RING_SAMPLES; k++) out.push(curvePoint(e.c2, k / RING_SAMPLES));
    }
    return out;
}

/** Points per curved edge in a boundary rebuilt without its spurs. */
const RING_SAMPLES = 16;

/**
 * A boundary with its spurs taken out: an edge walked out and straight
 * back (a line with a loose end, which bounds nothing) is two edges in a
 * row with one key.
 */
function withoutSpurs(edges: readonly CellEdge[]): CellEdge[] {
    const out = [...edges];
    for (let i = 0; out.length > 1 && i < out.length;) {
        const j = (i + 1) % out.length;
        if (out[i].key !== out[j].key) { i++; continue; }
        out.splice(Math.max(i, j), 1);
        out.splice(Math.min(i, j), 1);
        i = Math.max(0, Math.min(i, j) - 1);
    }
    return out;
}

/**
 * The edges between regions read differently (`status[i]` for
 * `cells[i]`; a region outside every cell reads `drop`), to draw again:
 * the regions they bound are the regions read alike, merged.
 * @internal
 */
export function edgesBetween(cells: readonly PlaneCell[], status: readonly string[]): PlaneItem[] {
    const side = new Map<string, string[]>();
    cells.forEach((c, i) => {
        for (const e of [...c.outer, ...c.holes.flat()]) {
            if (!side.has(e.key)) side.set(e.key, []);
            side.get(e.key)!.push(status[i]);
        }
    });
    const out: PlaneItem[] = [];
    const seen = new Set<string>();
    for (const c of cells) {
        for (const e of [...c.outer, ...c.holes.flat()]) {
            if (seen.has(e.key)) continue;
            seen.add(e.key);
            const s = side.get(e.key)!;
            if (s[0] !== (s[1] ?? 'drop')) out.push({ a: e.a, b: e.b, curve: e.curve });
        }
    }
    return out;
}

type Arc2D = Extract<Curve2D, { kind: 'arc' }>;

/**
 * A region's boundary with each run of edges that continue one another
 * joined: collinear lines into one line, arcs of one circle into one arc
 * (a whole circle when they close it).
 */
function joinRuns(edges: readonly CellEdge[], plane: FlatPlane, tol: number): CellEdge[] {
    const continues = (p: CellEdge, q: CellEdge): boolean => {
        if (!p.c2 && !q.c2) {
            const f = footOn(p.b2, p.a2, q.b2);
            return f.d <= tol && f.t > 0 && f.t < 1;
        }
        if (p.c2?.kind === 'arc' && q.c2?.kind === 'arc') {
            return hypot2(p.c2.cx - q.c2.cx, p.c2.cy - q.c2.cy) <= tol && Math.abs(p.c2.r - q.c2.r) <= tol
                && Math.sign(p.c2.sweep) === Math.sign(q.c2.sweep);
        }
        return false;
    };
    const join = (p: CellEdge, q: CellEdge): CellEdge => {
        if (!p.c2) return straightEdge(p.a2, q.b2, p.a, q.b, tol);
        const pa = p.c2 as Arc2D, qa = q.c2 as Arc2D;
        const c2: Arc2D = { kind: 'arc', cx: pa.cx, cy: pa.cy, r: pa.r, a0: pa.a0, sweep: pa.sweep + qa.sweep };
        return { a: p.a, b: q.b, curve: liftCurve(c2, plane), a2: p.a2, b2: q.b2, c2, key: edgeKey(p.a2, q.b2, curvePoint(c2, 0.5), tol) };
    };
    const out = [...edges];
    for (let changed = true; changed && out.length > 1;) {
        changed = false;
        for (let i = 0; i < out.length; i++) {
            const j = (i + 1) % out.length;
            if (!continues(out[i], out[j])) continue;
            const joined = join(out[i], out[j]);
            if (j > i) out.splice(i, 2, joined);
            else { out.splice(i, 1, joined); out.splice(0, 1); }
            changed = true;
            break;
        }
    }
    return out;
}

/**
 * The triangles a flat face counts for in the winding number: a fan from
 * each loop's first point over points along its edges, the chain its
 * outline bounds whatever its outline does (a bow tie's two lobes wound
 * opposite ways), which its tessellation is not.
 * @internal
 */
export function outlineFan(mesh: HalfEdgeMesh, face: Face): Array<[Vector3, Vector3, Vector3]> {
    const out: Array<[Vector3, Vector3, Vector3]> = [];
    for (const p of loopPoints(mesh, face)) {
        for (let i = 1; i + 1 < p.length; i++) out.push([p[0].clone(), p[i].clone(), p[i + 1].clone()]);
    }
    return out;
}

/** A closed ring of half-edges through the edges' starts, each carrying its curve, and the twin ring. */
function ring(mesh: HalfEdgeMesh, edges: readonly CellEdge[]): HalfEdge[] {
    const verts = edges.map((e) => mesh.addVertex(e.a.clone()));
    const n = verts.length;
    const fwd: HalfEdge[] = [];
    const back: HalfEdge[] = [];
    for (let i = 0; i < n; i++) {
        const curve = edges[i].curve;
        const he = newHalfEdge({ id: newEntityId(), vertex: verts[(i + 1) % n], twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve });
        const tw = newHalfEdge({ id: newEntityId(), vertex: verts[i], twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve });
        linkTwins(he, tw);
        fwd.push(he);
        back.push(tw);
        mesh.halfEdges.set(he.id, he);
        mesh.halfEdges.set(tw.id, tw);
        setOutgoing(verts[i], he);
    }
    for (let i = 0; i < n; i++) {
        linkNext(fwd[i], fwd[(i + 1) % n]);
        linkNext(back[i], back[(i - 1 + n) % n]);
    }
    // A whole circle: its loop's half walks it forward (it was oriented so).
    if (n === 1) storeSelfLoopSense(fwd[0], back[0]);
    writeRingFromThreading(fwd);
    return fwd;
}

/** A boundary walked the other way round: each edge reversed, in reverse order. */
function reversed(edges: readonly CellEdge[], plane: FlatPlane): CellEdge[] {
    return [...edges].reverse().map((e) => {
        const c2 = e.c2 ? reverseCurve(e.c2) : null;
        return { a: e.b, b: e.a, curve: c2 ? liftCurve(c2, plane) : e.curve, a2: e.b2, b2: e.a2, c2, key: e.key };
    });
}

/**
 * A one-face planar sheet on `cell`, facing the plane's normal (or away
 * from it when `flip`), with runs of edges that continue one another
 * joined, carrying `like`'s attributes (color, semantic type, provenance).
 * @internal
 */
export function cellSheet(cell: PlaneCell, plane: FlatPlane, flip: boolean, like: Face, tol: number): HalfEdgeMesh {
    const mesh = new Mesh();
    const outer = joinRuns(cell.outer, plane, tol);
    const r = ring(mesh, flip ? reversed(outer, plane) : outer);
    const { id: _id, outerLoop: _o, innerLoops: _i, surface: _s, isSimpleCache: _c, lid: _l, ...attrs } = like;
    const face = newFace({ ...attrs, id: newEntityId(), outerLoop: r[0], innerLoops: [], surface: { kind: 'planar' } });
    claimHalfEdges(r, face);
    mesh.faces.set(face.id, face);
    for (const hole of cell.holes) {
        // A hole runs against its outline.
        const joined = joinRuns(hole, plane, tol);
        const hr = ring(mesh, flip ? reversed(joined, plane) : joined);
        mesh.punchHole(face, hr[0]);
    }
    return mesh;
}
