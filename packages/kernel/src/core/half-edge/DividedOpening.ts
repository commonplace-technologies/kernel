/**
 * An opening that several faces of a solid's side share, divided by a
 * line: every part of it fills (ruled 2026-12-24).
 *
 * A line across an opening of ONE flat face (a tunnel's mouth, an L's
 * notch) divides the opening and fills neither part (ADR-108 K9 row 2).
 * With lines from the opening's corners to the face's outline (the joints
 * of a window frame) the opening belongs to no one face, and a line across
 * it closes a loop on each side: both become faces, joined to the solid's
 * edges as sheets are (`SheetOnSharedEdge.ts`). It is the same whichever
 * was drawn first, the line across or the joints, so this looks after each
 * draw: at the drawn line, and, where the drawn line divided a face, at
 * the lines already across an opening beside the two parts.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { flatFaceNormal, rebuildFaceRegion } from './FaceRegion';
import { linkEdgePairAtVertex } from './VertexFanSort';
import { collectVertexFans, facesAroundEdge, halfEdgesOfEdge } from './RadialRingCore';
import { clearRingEntries, clearThreading, setHalfEdgeFace, setOutgoing } from './LinkSplice';
import { isDetachedWire } from './VertexRing';
import { bridgedHoleLoops, slitLoop, unbridgeLoops, unthreadSlit } from './HoleBridge';
import { sheetOnLoop, type SheetOptions } from './SheetOnSharedEdge';
import { faceMeetsSheetInside, loopPolygon } from './SheetCrossesFace';
import { atan2 } from '../math/fdlibm';
import { TOLERANCES } from '../math/KernelTolerances';
import { activeWeldTolerance } from './Cutter';

const SITE = 'fillDividedOpenings';
const PAR = TOLERANCES.sheetParallel;

/** A flat face's plane, with the face's normal. */
interface Plane { p: Vector3; n: Vector3; band: number }

const origin = (h: HalfEdge): Vertex => h.twin!.vertex;
const isLine = (h: HalfEdge): boolean => h.curve.type === 'line' && !!h.twin;
/** A line across an opening of one face: the face is on both its sides. */
const isBridge = (h: HalfEdge): boolean => h.face !== null && h.face === h.twin?.face;

/**
 * Fill the parts of each opening that `drawn` divides, or that a line
 * beside a face `drawn` divided does, when two or more faces share the
 * opening's rim.
 * @internal
 */
export function fillDividedOpenings(mesh: HalfEdgeMesh, drawn: readonly HalfEdge[], opts: SheetOptions = {}): void {
    for (const d of drawn) {
        if (mesh.halfEdges.get(d.id) !== d || !isLine(d)) continue;
        for (const line of linesToRead(mesh, d)) {
            if (mesh.halfEdges.get(line.id) !== line) continue;
            for (const pl of planesAt(mesh, line)) if (fillAround(mesh, line, pl, opts)) break;
        }
    }
}

/** `d`, or the lines across openings at the two faces it divides. */
function linesToRead(mesh: HalfEdgeMesh, d: HalfEdge): HalfEdge[] {
    const a = d.face, b = d.twin!.face;
    if (!a || !b || a === b) return [d];
    const n = flatFaceNormal(mesh, a), m = flatFaceNormal(mesh, b);
    if (!n || !m || n.dot(m) <= 1 - PAR) return [d];
    const out = new Set<HalfEdge>();
    const at = new Set<Vertex>();
    for (const f of [a, b]) {
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            if (isBridge(h) && !out.has(h.twin!)) out.add(h);
            at.add(h.vertex);
        }
    }
    for (const v of at) {
        for (const h of collectVertexFans(v, mesh.loopWalkBound(), SITE).flat()) {
            if (isDetachedWire(h) && !out.has(h.twin!)) out.add(h);
        }
    }
    return [...out];
}

/** The planes of the flat faces at one end of `line` that hold it, one of each. */
function planesAt(mesh: HalfEdgeMesh, line: HalfEdge): Plane[] {
    const a = origin(line).position, b = line.vertex.position;
    const reach = Math.max(1, ...[a, b].flatMap((p) => [Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)]));
    const band = Math.max(activeWeldTolerance(), PAR * reach);
    const out: Plane[] = [];
    for (const f of new Set(collectVertexFans(origin(line), mesh.loopWalkBound(), SITE).flat().flatMap(facesAroundEdge))) {
        const n = flatFaceNormal(mesh, f);
        if (!n || Math.abs(b.clone().sub(a).dot(n)) > band || out.some((q) => Math.abs(q.n.dot(n)) > 1 - PAR)) continue;
        out.push({ p: a.clone(), n: n.clone(), band });
    }
    return out;
}

const holds = (pl: Plane, q: Vector3): boolean => Math.abs(q.clone().sub(pl.p).dot(pl.n)) <= pl.band;

/** Is `f` flat and parallel to `pl`? */
function inPlane(mesh: HalfEdgeMesh, f: Face, pl: Plane): boolean {
    const n = flatFaceNormal(mesh, f);
    return !!n && Math.abs(n.dot(pl.n)) > 1 - PAR;
}

/** Do the parts of the opening round `line` in `pl` fill? Fills them. */
function fillAround(mesh: HalfEdgeMesh, line: HalfEdge, pl: Plane, opts: SheetOptions): boolean {
    const parts: HalfEdge[][] = [];
    const rim = new Set<Face>();
    const seen = new Set<string>();
    const key = (h: HalfEdge) => `${origin(h).id} ${h.vertex.id}`;
    const queue: HalfEdge[] = [line, line.twin!];
    // The line may have its first face already, from its own draw. The lines
    // drawn before it that bound that face are lines across the opening too.
    const panes = isBridge(line) ? [] : facesAroundEdge(line).filter((f) => inPlane(mesh, f, pl));
    const across = (h: HalfEdge): boolean => h === line || h === line.twin
        || ((!h.face || !h.twin!.face) && facesAroundEdge(h).some((f) => panes.includes(f)));
    while (queue.length > 0) {
        const start = queue.pop()!;
        if (seen.has(key(start))) continue;
        const loop = partFrom(mesh, start, pl, across);
        if (!loop) {
            // The part has a face already, or is no opening.
            if (start !== line && start !== line.twin) return false;
            for (const f of facesRound(mesh, start, pl)) rim.add(f);
            continue;
        }
        for (const h of loop) {
            seen.add(key(h));
            if (across(h)) continue;
            const beside = facesBeside(mesh, h, pl);
            if (beside.kind === 'rim') rim.add(beside.face);
            else queue.push(h.twin!);
        }
        parts.push(loop);
    }
    if (parts.length === 0 || rim.size < 2) return false;
    // The lines that one face took in are wires again, for the sheets.
    const regionToRebuild = new Set<Face>();
    for (const h of new Set(parts.flat())) {
        const f = h.face;
        if (!f || !isBridge(h)) continue;
        const loops = bridgedHoleLoops(mesh, f, h);
        // A second line between the same two loops is a slit once the
        // first joined them (two sides of a rectangle across an opening,
        // kernel issue 1795): it comes out of the one loop.
        const slit = loops ? null : slitLoop(mesh, f, h);
        if (!loops && slit === null) return false;
        const twin = h.twin!;
        const a = origin(h), b = h.vertex;
        // (At the dead end of a slit the next half is the twin: the corner
        // keeps another of its edges.)
        const other = (v: Vertex, x: HalfEdge | null): HalfEdge | null => x && x !== h && x !== twin
            ? x : collectVertexFans(v, mesh.loopWalkBound(), SITE).flat().find((y) => y !== h && y !== twin) ?? null;
        if (a.halfEdge === h) setOutgoing(a, other(a, twin.next));
        if (b.halfEdge === twin) setOutgoing(b, other(b, h.next));
        if (loops) unbridgeLoops(mesh, f, h, loops);
        else if (unthreadSlit(f, h, slit!) !== null) regionToRebuild.add(f);
        setHalfEdgeFace([h, twin], null);
        clearThreading([h, twin]);
        clearRingEntries(h);
        clearRingEntries(twin);
        linkEdgePairAtVertex(mesh, a, h, twin, true);
        linkEdgePairAtVertex(mesh, b, twin, h, true);
        mesh.indexFace(f);
    }
    // An island a slit reached is a loop again: the region places it.
    for (const f of regionToRebuild) {
        rebuildFaceRegion(mesh, f);
        mesh.indexFace(f);
    }
    for (const loop of parts) sheetOnLoop(mesh, loop, opts);
    return true;
}

/** The plane's faces round the one on the left of `h`, when it has one: a part of the opening that is filled already. */
function facesRound(mesh: HalfEdgeMesh, h: HalfEdge, pl: Plane): Face[] {
    const out: Face[] = [];
    const pane = facesBeside(mesh, h, pl).kind === 'left' ? facesAroundEdge(h).find((f) => inPlane(mesh, f, pl)) : undefined;
    if (!pane) return out;
    for (const x of mesh.getFaceHalfEdges(pane, 'outer')) {
        for (const f of facesAroundEdge(x)) if (f !== pane && inPlane(mesh, f, pl)) out.push(f);
    }
    return out;
}

/** What the plane's faces do beside `h`: a face on its right only (the rim of an opening on its left), on its left, or neither. */
function facesBeside(mesh: HalfEdgeMesh, h: HalfEdge, pl: Plane): { kind: 'rim'; face: Face } | { kind: 'left' | 'line' | 'other' } {
    if (isBridge(h) || isDetachedWire(h)) return { kind: 'line' };
    let right: Face | null = null;
    for (const f of facesAroundEdge(h)) {
        const n = flatFaceNormal(mesh, f);
        if (!n || Math.abs(n.dot(pl.n)) <= 1 - PAR) continue;
        const own = halfEdgesOfEdge(h).find((x) => x.face === f);
        if (!own) continue;
        // The face lies to the left of its own half, about its own normal.
        if ((own.vertex === h.vertex) === (n.dot(pl.n) > 0)) return { kind: 'left' };
        right = f;
    }
    return right ? { kind: 'rim', face: right } : { kind: 'other' };
}

/**
 * The part of the plane on the left of `start`, as its boundary walked
 * counter-clockwise, when it is an opening: every edge of it a line across
 * the opening, or an edge of the solid with a face of the plane on its
 * other side.
 */
function partFrom(mesh: HalfEdgeMesh, start: HalfEdge, pl: Plane, across: (h: HalfEdge) => boolean): HalfEdge[] | null {
    const bound = mesh.loopWalkBound();
    const loop: HalfEdge[] = [];
    const seen = new Set<Vertex>();
    let h = start;
    do {
        if (!isLine(h) || seen.has(h.vertex) || loop.length > bound) return null;
        const beside = facesBeside(mesh, h, pl);
        if (beside.kind === 'left' || beside.kind === 'other') return null;
        // (An edge of an open sheet fills from its plane's arrangement.)
        if (beside.kind === 'rim' && !across(h) && (!h.face || !h.twin!.face)) return null;
        seen.add(h.vertex);
        loop.push(h);
        const next = leftmost(h, pl, bound);
        if (!next) return null;
        h = next;
    } while (h !== start && !(origin(h) === origin(start) && h.vertex === start.vertex));
    if (loop.length < 3) return null;
    const poly = loopPolygon(loop);
    let area = 0;
    for (let i = 1; i + 1 < poly.length; i++) area += poly[i].clone().sub(poly[0]).cross(poly[i + 1].clone().sub(poly[0])).dot(pl.n);
    const scale = Math.max(...poly.map((p) => p.distanceTo(poly[0])));
    if (!(area > pl.band * scale)) return null;
    return faceMeetsSheetInside(mesh, poly, pl.p, pl.n, pl.band, TOLERANCES.sheetInsideProbeRel * scale) ? null : loop;
}

/** The edge of the plane that turns furthest left out of the end of `h`. */
function leftmost(h: HalfEdge, pl: Plane, bound: number): HalfEdge | null {
    const v = h.vertex;
    const back = origin(h).position.clone().sub(v.position).normalize();
    const side = pl.n.clone().cross(back);
    let best: HalfEdge | null = null;
    let bestTurn = Infinity;
    for (const x of collectVertexFans(v, bound, SITE).flat()) {
        if (x.vertex === origin(h) || !holds(pl, x.vertex.position)) continue;
        if (!isLine(x)) return null;
        const d = x.vertex.position.clone().sub(v.position);
        // The turn clockwise from the way back: the smallest is the first edge met.
        const turn = atan2(-d.dot(side), d.dot(back));
        const t = turn > 0 ? turn : turn + 2 * Math.PI;
        if (t < bestTurn || (t === bestTurn && x.face && !best?.face)) {
            bestTurn = t;
            best = x;
        }
    }
    return best;
}
