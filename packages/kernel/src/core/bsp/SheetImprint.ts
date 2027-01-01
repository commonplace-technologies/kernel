/**
 * ADR-110 Q6 (with ADR-108 D8) — a Boolean on a solid that carries a sheet
 * (a fin, a flange, an inner wall) runs on the closed shells; the sheet is
 * carried onto the result as open geometry and IMPRINTED on it:
 *
 * 1. **Cut by the other operand.** Each sheet face is cut where the other
 *    operand's surface crosses it (`intersectAndImprint`, K3 / K7; only the
 *    sheet keeps the cut). A piece inside the other operand goes: a union
 *    fills that volume and a difference cuts it away; an intersection
 *    keeps only that volume, so there a piece OUTSIDE it goes. A piece on
 *    the other operand's surface is kept. Solidify cuts a solid's sheets by
 *    its voids and by the Context's other solids the same way.
 * 2. **Imprinted on the result.** Each cut lies on the other operand's
 *    surface; where that surface is now the result's, the result's face is
 *    cut along each sheet edge that runs across it from one side to
 *    another (`imprint`). An edge that stops inside a face would leave only
 *    a wire there, and is left out.
 * 3. **Joined.** Each sheet edge with a free side that lies along a result
 *    edge is joined to it as a new use over the stretch they share
 *    (`RadialEdgeOps.joinOverlap`: both are split where the stretch ends
 *    inside them; lines along lines, arcs along arcs of one circle). A sheet
 *    edge of another curve is joined where a result edge has its ends and
 *    its curve. An edge the sheet had free before (never attached) is not
 *    joined.
 *
 * What was attached and is left free (the Boolean cut the solid away
 * under it) stays the sheet's own edge: `loose` counts those stretches.
 * Never refuses.
 *
 * Needs the radial-edge operations (`loadRadialRing`) and the commit
 * imprint with its face-face solver (`loadCommitImprint`, lazy); before
 * that has loaded no face is cut, and the sheet is carried as the join
 * step finds it.
 *
 * @module
 */
import { Vector3 } from '../math/linear';
import { newEntityId } from '../half-edge/EntityId';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { requireRadialEdgeOps } from '../half-edge/RadialRingCore';
import type { AttachedSheetSplit } from '../half-edge/RadialEdgeOps';
import { findSolidShells, meshUnionOfParts } from '../half-edge/DisjointShells';
import { commitImprintImplOrNull } from '../half-edge/CommitImprintCore';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from '../half-edge/FaceBounds';
import { meshEffectiveHoleCount } from '../half-edge/FaceRegion';
import { faceFillTriangles } from '../half-edge/FaceFillTriangles';
import { TOLERANCES } from '../math/KernelTolerances';
import { tessellateMeshForBsp } from './TessellationGateway';
import { buildBspTree, classifyPointAgainstBspTree, type BspNode } from './BspTree';
import { edgeRunsInFace, sheetFacesOnNewWall, sheetFacesOnResult } from './SheetFaceOnResult';

/**
 * What cuts a part's sheets before they are carried: the solids inside
 * which a piece is removed (`removeInside`) and those outside which a
 * piece is removed (`keepInside`); or a solid `before` and `after` an edit,
 * where a piece inside one of the two and outside the other is removed.
 * @internal
 */
export interface SheetCut {
    removeInside?: readonly HalfEdgeMesh[];
    keepInside?: readonly HalfEdgeMesh[];
    changed?: { before: HalfEdgeMesh; after: HalfEdgeMesh };
}

/**
 * One operand's (or one Context's) attached sheets, and what cuts them.
 * @internal
 */
export interface CarriedSheets {
    split: AttachedSheetSplit;
    cut?: SheetCut;
    /** The sheets already cut ({@link cutSheets}), in place of `cut`. */
    pieces?: HalfEdgeMesh;
}

/**
 * How {@link carrySheetsOntoResult} joins sheets to the result.
 * @internal
 */
export interface CarryOptions {
    /**
     * The farthest a sheet edge is moved to join a result edge, under the
     * Boolean's chord (which stays the limit when this is larger). A push
     * that carves its solid passes less than its distance: a result edge
     * the push moved off a sheet's edge is not the edge the sheet stood on.
     */
    joinWithin?: number;
    /** The solids before the edit: a sheet piece that lies on a wall the edit made goes ({@link sheetFacesOnNewWall}). */
    before?: HalfEdgeMesh;
    /**
     * The joins to leave out, by their ends ({@link joinKey}). Given, each
     * join is read once made (validator rule 30), and the first that leaves
     * the cells not counting is named in the report's `wrong`, the rest unmade.
     */
    leaveOut?: ReadonlySet<string>;
}

/** A join by its ends: the sheet edge's, then the result edge's. */
const joinKey = (c: HalfEdge, t: HalfEdge): string => [c, t].flatMap((h) => [h.twin!.vertex, h.vertex]).map((v) => v.position.toArray().join()).join('|');

/**
 * What {@link carrySheetsOntoResult} did.
 * @internal
 */
export interface CarriedSheetReport {
    mesh: HalfEdgeMesh;
    /** Sheet edges joined to a result edge (each a new use). */
    attached: number;
    /** Stretches of edges that were attached and are left free. */
    loose: number;
    /** Sheet faces removed with the volume the Boolean removed. */
    removed: number;
    /** The join the cells do not count with ({@link CarryOptions.leaveOut}). */
    wrong?: string;
}

/** A copy of `mesh` with fresh ids throughout (the caller's ids never collide with it). */
function freshCopy(mesh: HalfEdgeMesh): HalfEdgeMesh {
    const j = mesh.toJSON() as unknown as { vertices: Array<{ id: string }>; halfEdges: Array<{ id: string }>; faces: Array<{ id: string }> };
    const map = new Map<string, string>();
    for (const e of [...j.vertices, ...j.halfEdges, ...j.faces]) map.set(e.id, newEntityId());
    const remap = (v: unknown): unknown => {
        if (typeof v === 'string') return map.get(v) ?? v;
        if (Array.isArray(v)) return v.map(remap);
        if (v && typeof v === 'object') {
            const o: Record<string, unknown> = {};
            for (const [k, x] of Object.entries(v)) o[k] = remap(x);
            return o;
        }
        return v;
    };
    const out = new HalfEdgeMesh();
    out.fromJSON(remap(j) as ReturnType<HalfEdgeMesh['toJSON']>);
    return out;
}

function copyOf(mesh: HalfEdgeMesh): HalfEdgeMesh {
    const out = new HalfEdgeMesh();
    out.fromJSON(mesh.toJSON());
    return out;
}

/** A box round a face, from its bounding sphere. */
function boundsOf(face: Face, mesh: HalfEdgeMesh): { c: Vector3; r: number } | null {
    const s: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
    computeFaceBoundingSphere(face, mesh.getFaceVertices(face), s);
    const r = Math.sqrt(s.maxRsq);
    if (!Number.isFinite(r) || !Number.isFinite(s.cx + s.cy + s.cz)) return null;
    return { c: new Vector3(s.cx, s.cy, s.cz), r };
}

function near(a: { c: Vector3; r: number } | null, b: { c: Vector3; r: number } | null): boolean {
    if (!a || !b) return true;
    const pad = TOLERANCES.booleanTessellationChord * Math.max(1, a.c.length(), b.c.length());
    return a.c.distanceTo(b.c) <= a.r + b.r + pad;
}

/**
 * Cut each face of `subject` (ids, re-read as they are divided) against
 * each face of `others`, with `intersectAndImprint` (through the commit
 * imprint's lazy module; nothing is cut before it has loaded). Both faces of a pair
 * are cut; the caller keeps what it wants of `others`. Rejections (the
 * faces do not cross, or cross only along an edge they both have) are
 * skipped. Returns the subject's faces afterwards.
 */
function imprintFaces(mesh: HalfEdgeMesh, subject: readonly Face[], others: () => Face[]): Face[] {
    const out = new Set<Face>(subject);
    const impl = commitImprintImplOrNull();
    if (!impl) return [...out];
    const queue = [...subject];
    const done = new Set<string>();
    for (let guard = 0; queue.length > 0 && guard < 10_000; guard++) {
        const s = queue.shift()!;
        if (mesh.faces.get(s.id) !== s) continue;
        const sb = boundsOf(s, mesh);
        for (const o of others()) {
            if (mesh.faces.get(s.id) !== s) break;
            if (mesh.faces.get(o.id) !== o || out.has(o) || done.has(`${s.id}|${o.id}`)) continue;
            if (!near(sb, boundsOf(o, mesh))) continue;
            done.add(`${s.id}|${o.id}`);
            const cut = impl.cutFaces(mesh, s, o);
            if (!cut) continue;
            const pieces = (cut.find((c) => c.faceId === s.id)?.pieces ?? [s]).filter((p) => mesh.faces.get(p.id) === p);
            const oPieces = (cut.find((c) => c.faceId === o.id)?.pieces ?? [o]).filter((p) => mesh.faces.get(p.id) === p);
            for (const p of pieces) for (const q of oPieces) done.add(`${p.id}|${q.id}`);
            if (pieces.length > 1 || pieces[0] !== s) {
                out.delete(s);
                for (const p of pieces) { out.add(p); queue.push(p); }
                break;
            }
        }
    }
    return [...out].filter((f) => mesh.faces.get(f.id) === f);
}

/** A point inside `face`: the centroid of the largest triangle of its fill. */
function pointInside(mesh: HalfEdgeMesh, face: Face): Vector3 | null {
    const tris = faceFillTriangles(mesh, face);
    if (!tris || tris.length < 9) return null;
    let best = -1;
    const p = new Vector3();
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    for (let i = 0; i + 8 < tris.length; i += 9) {
        a.set(tris[i], tris[i + 1], tris[i + 2]);
        b.set(tris[i + 3], tris[i + 4], tris[i + 5]);
        c.set(tris[i + 6], tris[i + 7], tris[i + 8]);
        const area = b.clone().sub(a).cross(c.clone().sub(a)).length();
        if (area > best) {
            best = area;
            p.copy(a).add(b).add(c).divideScalar(3);
        }
    }
    return best > 0 ? p : null;
}

/**
 * Remove `faces` from `mesh`, and every edge and vertex left with no face
 * of the mesh beside it.
 */
function removeFaces(mesh: HalfEdgeMesh, faces: readonly Face[]): void {
    if (faces.length === 0) return;
    const dead = new Set<Face>(faces);
    const ids = new Set<string>(faces.map((f) => f.id));
    for (const h of mesh.halfEdges.values()) {
        const t = h.twin;
        const gone = (x: HalfEdge | null): boolean => !x || !x.face || dead.has(x.face);
        if (gone(h) && gone(t)) { ids.add(h.id); if (t) ids.add(t.id); }
    }
    const kept = new Set<string>();
    for (const h of mesh.halfEdges.values()) {
        if (ids.has(h.id)) continue;
        kept.add(h.vertex.id);
        if (h.twin) kept.add(h.twin.vertex.id);
    }
    for (const h of mesh.halfEdges.values()) {
        if (!ids.has(h.id)) continue;
        if (!kept.has(h.vertex.id)) ids.add(h.vertex.id);
    }
    mesh.deleteEntities(ids);
}

/** A straight segment, for the "already free" and "was attached" tests. */
interface Segment { a: Vector3; b: Vector3 }

function onSegment(s: Segment, p: Vector3, tol: number): boolean {
    const ab = s.b.clone().sub(s.a);
    const len = ab.length();
    if (!(len > 0)) return p.distanceTo(s.a) <= tol;
    ab.divideScalar(len);
    const ap = p.clone().sub(s.a);
    const t = ap.dot(ab);
    return t >= -tol && t <= len + tol && ap.addScaledVector(ab, -t).length() <= tol;
}

const within = (segs: readonly Segment[], h: HalfEdge, tol: number): boolean =>
    segs.some((s) => onSegment(s, h.twin!.vertex.position, tol) && onSegment(s, h.vertex.position, tol));

/** Whether `p` lies within `tol` of an edge of `face`'s loops. */
function onBoundary(mesh: HalfEdgeMesh, face: Face, p: Vector3, tol: number): boolean {
    const loops = [mesh.getFaceHalfEdges(face, 'outer'), ...face.innerLoops.map((_, i) => mesh.getFaceHalfEdges(face, i))];
    for (const loop of loops) {
        for (const h of loop) {
            const pts = h.curve.type === 'line' ? [h.twin!.vertex.position, h.vertex.position] : tessellateHalfEdge(h, undefined, mesh);
            for (let i = 0; i + 1 < pts.length; i++) if (onSegment({ a: pts[i], b: pts[i + 1] }, p, tol)) return true;
        }
    }
    return false;
}

/**
 * Whether joining the straight sheet edge `c` along the result edge `t`
 * (`RadialEdgeOps.joinOverlap`, which moves the sheet edge's ends onto
 * `t`) would move an end of `c` that is already a corner of the result:
 * one an earlier join gave the sheet. Moved, it bends the result's faces
 * at that corner out of their planes. Two sheet edges joined in a chain
 * did that: the first carried a sheet corner onto a push's new floor,
 * 1.5e-6 above where it stood, and the second, along an edge of the solid
 * beside it at the old height, pulled that floor corner back down
 * (fuzz hunt 472692e461).
 */
function movesResultCorner(c: HalfEdge, t: HalfEdge, corners: ReadonlySet<Vertex>, tol: number, still: number): boolean {
    const a = t.twin!.vertex.position, b = t.vertex.position;
    for (const v of [c.twin!.vertex, c.vertex]) {
        if (!corners.has(v)) continue;
        const moved = closestOnSegment(v.position, a, b).distanceTo(v.position);
        if (moved > still && moved <= tol) return true;
    }
    return false;
}

/** The point of the segment `a`–`b` nearest `p`. */
function closestOnSegment(p: Vector3, a: Vector3, b: Vector3): Vector3 {
    const d = b.clone().sub(a);
    const len2 = d.lengthSq();
    const s = len2 > 0 ? Math.min(1, Math.max(0, p.clone().sub(a).dot(d) / len2)) : 0;
    return a.clone().addScaledVector(d, s);
}

/**
 * The edges of `faces` with a face on one half only and no other use (not
 * joined to anything), one half each (the one with the face).
 */
function freeSidedEdges(mesh: HalfEdgeMesh, faces: ReadonlySet<Face>): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (!h.face || !faces.has(h.face) || !h.twin || h.twin.face) continue;
        if (h.radialNext || h.twin.radialNext) continue;
        out.push(h);
    }
    return out;
}

function classifierOf(solid: HalfEdgeMesh): BspNode | null {
    try {
        return buildBspTree(tessellateMeshForBsp(solid, 'B'));
    } catch {
        return null;
    }
}

/**
 * Cut `sheets` (open geometry, ids its own) by the solids of `cut`, and
 * remove the pieces the Boolean removes. Returns how many faces went.
 * @internal
 */
export function cutSheets(sheets: HalfEdgeMesh, cut: SheetCut): { mesh: HalfEdgeMesh; removed: number } {
    // A sheet that cannot be cut is not judged piece by piece either: it is
    // carried whole (the imprint's module has not loaded yet).
    if (!commitImprintImplOrNull()) return { mesh: sheets, removed: 0 };
    let work = sheets;
    let removed = 0;
    const solids: Array<{ solid: HalfEdgeMesh; keepInside: boolean; before?: HalfEdgeMesh }> = [
        ...(cut.removeInside ?? []).map((solid) => ({ solid, keepInside: false })),
        ...(cut.keepInside ?? []).map((solid) => ({ solid, keepInside: true })),
        ...(cut.changed ? [{ solid: cut.changed.after, keepInside: false, before: cut.changed.before }] : []),
    ];
    for (const { solid, keepInside, before } of solids) {
        if (solid.faces.size === 0) continue;
        const other = freshCopy(solid);
        const otherIds = new Set(other.faces.keys());
        // The sketch's own points and loose lines stay; a line of a sheet the cut leaves with no face goes.
        const own = new Set(work.vertices.keys());
        for (const h of work.halfEdges.values()) if (!h.face && !h.twin?.face) own.add(h.id);
        const both = meshUnionOfParts(work, [other]);
        const sheetFaces = [...both.faces.values()].filter((f) => !otherIds.has(f.id));
        // Every face of the solid, as the imprint divides it (its pieces are
        // still a closed shell).
        const closedIds = (): Set<string> => {
            const ids = new Set<string>(otherIds);
            for (const shell of findSolidShells(both).solids) for (const id of shell) ids.add(id);
            return ids;
        };
        imprintFaces(both, sheetFaces, () => {
            const ids = closedIds();
            return [...both.faces.values()].filter((f) => ids.has(f.id));
        });
        // The sheets alone again: the solid's faces go, and every edge and
        // vertex of it, with any wire the cuts left in its faces.
        const closed = closedIds();
        const isSheet = (f: Face | null): boolean => !!f && !closed.has(f.id);
        const gone = new Set<string>();
        const keepV = new Set<string>();
        for (const h of both.halfEdges.values()) {
            if (own.has(h.id) || (h.twin && own.has(h.twin.id)) || isSheet(h.face) || isSheet(h.twin?.face ?? null)) {
                keepV.add(h.vertex.id);
                continue;
            }
            gone.add(h.id);
        }
        for (const f of both.faces.values()) if (closed.has(f.id)) gone.add(f.id);
        for (const v of both.vertices.values()) if (!keepV.has(v.id) && !own.has(v.id)) gone.add(v.id);
        both.deleteEntities(gone);
        work = both;
        const tree = classifierOf(solid), was = before ? classifierOf(before) : null;
        if (!tree || (before && !was)) continue;
        const drop: Face[] = [];
        for (const f of work.faces.values()) {
            const p = pointInside(work, f);
            if (!p) continue;
            const side = classifyPointAgainstBspTree(p, tree);
            if (side === 'on') continue;
            const kept = was ? classifyPointAgainstBspTree(p, was) : keepInside ? 'in' : 'out';
            if (kept !== 'on' && side !== kept) drop.push(f);
        }
        removed += drop.length;
        removeFaces(work, drop);
    }
    return { mesh: work, removed };
}

/**
 * The result edges a sheet edge may join, its own seat first: an edge
 * that ends at the sheet edge's two vertices, then one that ends at
 * either, then the rest in their order. A sheet stood on its solid's
 * edge, whose vertices the result keeps; another solid's edge along the
 * same line within the join tolerance (two solids touching there) is
 * not its seat. Joined to that one first, the sheet's corner merged
 * onto the other solid's vertex up to the tolerance away, and moved its
 * own solid's corner with it: a box side twisted off its plane (fuzz
 * hunt 8365c9b4ee).
 */
function* seatsFirst(c: HalfEdge, targets: readonly HalfEdge[], atVertex: ReadonlyMap<string, readonly HalfEdge[]>): Generator<HalfEdge> {
    const a = c.twin!.vertex.id, b = c.vertex.id;
    const near = [...(atVertex.get(a) ?? []), ...(atVertex.get(b) ?? [])];
    const ends = (t: HalfEdge): number => [t.twin!.vertex.id, t.vertex.id].filter((id) => id === a || id === b).length;
    const tried = new Set<HalfEdge>();
    for (const want of [2, 1]) {
        for (const t of near) {
            if (tried.has(t) || ends(t) !== want) continue;
            tried.add(t);
            yield t;
        }
    }
    for (const t of targets) if (!tried.has(t)) yield t;
}

/**
 * ADR-110 Q6 — carry each part's attached sheets onto `result` (a
 * Boolean's or Solidify's), cut by what removes them, imprinted on the
 * result and joined where they stand on it (see the module docstring).
 * `result` is not modified when no part has a sheet; otherwise the
 * returned mesh is a new one holding both (ids kept).
 *
 * @internal
 */
export function carrySheetsOntoResult(result: HalfEdgeMesh, parts: readonly CarriedSheets[], options: CarryOptions = {}): CarriedSheetReport {
    const withSheets = parts.filter((p) => !!p.split.sheets);
    if (withSheets.length === 0) return { mesh: result, attached: 0, loose: 0, removed: 0 };
    const ops = requireRadialEdgeOps('carrySheetsOntoResult');
    let removed = 0;
    const freeBefore: Segment[] = [];
    const attachedBefore: Segment[] = [];
    const sheetMeshes: HalfEdgeMesh[] = [];
    for (const { split, cut, pieces } of withSheets) {
        let sheets = copyOf(split.sheets!);
        for (const h of sheets.halfEdges.values()) {
            if (!h.face || !h.twin || h.twin.face) continue;
            const seg = { a: h.twin.vertex.position.clone(), b: h.vertex.position.clone() };
            if (split.attached.has(h.id) || split.attached.has(h.twin.id)) attachedBefore.push(seg);
            else freeBefore.push(seg);
        }
        if (cut && (cut.changed || (cut.removeInside?.length ?? 0) + (cut.keepInside?.length ?? 0) > 0)) {
            const c = cutSheets(sheets, cut);
            sheets = c.mesh;
            removed += c.removed;
        }
        if (pieces) sheets = copyOf(pieces);
        if (sheets.faces.size > 0) sheetMeshes.push(sheets);
    }
    const resultFaceIds = new Set(result.faces.keys());
    const mesh = meshUnionOfParts(result, sheetMeshes);
    const sheetSet = new Set([...mesh.faces.values()].filter((f) => !resultFaceIds.has(f.id)));
    const scaleOf = (h: HalfEdge): number => Math.max(1, h.vertex.position.length(), h.twin!.vertex.position.length());
    const chord = (h: HalfEdge): number => TOLERANCES.booleanTessellationChord * scaleOf(h);
    // A sheet face lying on a result face is that face (`SheetFaceOnResult.ts`): the rest of its sheet joins the result there.
    const stacked = sheetFacesOnResult(mesh, sheetSet, (h) => within(attachedBefore, h, chord(h)), chord);
    if (options.before) for (const f of sheetFacesOnNewWall(mesh, sheetSet, options.before, chord)) if (!stacked.includes(f)) stacked.push(f);
    removeFaces(mesh, stacked);
    for (const f of stacked) sheetSet.delete(f);

    // The cuts lie on the other solid's surface: where that surface is the
    // result's, the result's face is cut along each sheet edge that runs
    // across it from boundary to boundary (an edge that stops inside the
    // face would only leave a wire there, which nothing stands on).
    for (const c of freeSidedEdges(mesh, sheetSet)) {
        if (mesh.halfEdges.get(c.id) !== c) continue;
        const tol = TOLERANCES.booleanTessellationChord * scaleOf(c);
        if (within(freeBefore, c, tol)) continue;
        if (!commitImprintImplOrNull()) break;
        const a = c.twin!.vertex.position.clone(), b = c.vertex.position.clone();
        for (const r of [...mesh.faces.values()]) {
            if (sheetSet.has(r) || mesh.faces.get(r.id) !== r) continue;
            const rb = boundsOf(r, mesh);
            if (rb && (a.distanceTo(rb.c) > rb.r + tol || b.distanceTo(rb.c) > rb.r + tol)) continue;
            if (!onBoundary(mesh, r, a, tol) || !onBoundary(mesh, r, b, tol)) continue;
            if (onBoundary(mesh, r, a.clone().lerp(b, 0.5), tol)) continue;
            commitImprintImplOrNull()?.imprintCurve(mesh, c.curve, a, b, r, tol);
        }
    }

    // Join each sheet edge with a free side that lies along a result edge.
    let attached = 0;
    for (let guard = 0; guard < 10_000; guard++) {
        let joined = false, key = '';
        const live = new Set([...sheetSet].filter((f) => mesh.faces.get(f.id) === f));
        const targets = [...mesh.halfEdges.values()].filter((h) => h.face && h.twin?.face
            && !live.has(h.face) && !live.has(h.twin.face));
        // The result's corners: a join moves the sheet onto the result, never the result onto the sheet.
        const corners = new Set([...mesh.halfEdges.values()].filter((h) => h.face && !live.has(h.face)).map((h) => h.vertex));
        const atVertex = new Map<string, HalfEdge[]>();
        for (const t of targets) {
            for (const id of new Set([t.twin!.vertex.id, t.vertex.id])) {
                const list = atVertex.get(id);
                if (list) list.push(t); else atVertex.set(id, [t]);
            }
        }
        for (const c of freeSidedEdges(mesh, live)) {
            const tol = Math.min(TOLERANCES.booleanTessellationChord * scaleOf(c), options.joinWithin ?? Infinity);
            if (within(freeBefore, c, tol)) continue;
            for (const t of seatsFirst(c, targets, atVertex)) {
                // After a stacked face went, its sheet stays off a result edge lying in another face (the result touches itself there).
                if (stacked.length > 0 && edgeRunsInFace(mesh, t, live, tol)) continue;
                const pair = `${c.curve.type}|${t.curve.type}`;
                key = options.leaveOut ? joinKey(c, t) : '';
                if (options.leaveOut?.has(key)) continue;
                if (pair === 'line|line' && movesResultCorner(c, t, corners, tol, TOLERANCES.zeroVectorLength * scaleOf(c))) continue;
                if (pair === 'line|line' || pair === 'arc|arc') {
                    if (ops.joinOverlap(mesh, t, c, tol)) { joined = true; break; }
                    continue;
                }
                if (c.curve.type === 'line' || t.curve.type === 'line') continue;
                const a = c.twin!.vertex.position, b = c.vertex.position;
                const p = t.twin!.vertex.position, q = t.vertex.position;
                const fwd = p.distanceTo(a) <= tol && q.distanceTo(b) <= tol;
                const rev = p.distanceTo(b) <= tol && q.distanceTo(a) <= tol;
                if (!fwd && !rev) continue;
                const still = TOLERANCES.zeroVectorLength * scaleOf(c);
                if ((corners.has(c.twin!.vertex) && a.distanceTo(fwd ? p : q) > still) || (corners.has(c.vertex) && b.distanceTo(fwd ? q : p) > still)) continue;
                const was = [c.twin!.vertex.position.clone(), c.vertex.position.clone()];
                c.twin!.vertex.position.copy(fwd ? p : q);
                c.vertex.position.copy(fwd ? q : p);
                try {
                    ops.addEdgeUse(mesh, t, c);
                    joined = true;
                    break;
                } catch (e) {
                    if (!(e instanceof ops.EdgeUseRejection)) throw e;
                    // A refused join leaves the sheet's ends where they were.
                    c.twin!.vertex.position.copy(was[0]);
                    c.vertex.position.copy(was[1]);
                }
            }
            if (joined) { attached++; break; }
        }
        if (!joined) break;
        if (options.leaveOut && ops.checkRadialCounts(mesh, meshEffectiveHoleCount(mesh), { fans: false }).length > 0) return { mesh, attached, loose: 0, removed, wrong: key };
    }
    // What was attached and is free now.
    let loose = 0;
    const live = new Set([...sheetSet].filter((f) => mesh.faces.get(f.id) === f));
    for (const c of freeSidedEdges(mesh, live)) {
        if (within(attachedBefore, c, TOLERANCES.booleanTessellationChord * scaleOf(c))) loose++;
    }
    return { mesh, attached, loose, removed };
}
