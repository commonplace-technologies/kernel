/**
 * Kernel bodies written as a Rhino `.3dm` file: each model one Brep (or
 * one mesh, for a triangle mesh read in), on the surfaces and curves the
 * STEP writer writes (`BrepGeometry`), with each face's boundary drawn
 * again in its surface's own parameters, the trims openNURBS needs.
 *
 * A flat face is written on a degree-1 NURBS plane whose parameters are
 * lengths along two axes in the plane, so a trim is its edge's curve
 * projected onto those axes: exactly, since NURBS are affine-invariant.
 * On a curved face a trim is its edge's points found again on the
 * surface by Newton–Raphson point inversion, fitted as a cubic B-spline
 * (or written as the straight line it is, along a surface parameter), and
 * the edge records how far it lies from its trims.
 * @internal
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- rhino3dm's runtime objects */
import { Matrix4, Vector3 } from '@commonplace-technologies/kernel/internal';
import { BrepGeometry, type SurfaceGeom } from '@commonplace-technologies/kernel/internal';
import { transformNurbs, reverseNurbs, evalNurbs, fitCurve, type Nurbs } from '@commonplace-technologies/kernel/internal';
import { halfEdgesOfEdge } from '@commonplace-technologies/kernel/internal';
import type { Face, FaceSource, HalfEdge, HalfEdgeMesh } from '@commonplace-technologies/kernel/internal';
import { METERS_PER_UNIT } from '@commonplace-technologies/kernel/internal';
import type { LengthUnit } from '@commonplace-technologies/kernel/internal';
import type { PlacedModel } from '@commonplace-technologies/kernel/internal';
import { placedMesh } from '@commonplace-technologies/kernel/internal';
import { halfEdgeToMeshGL, type MeshGLGridReport } from '@commonplace-technologies/kernel/internal';
import { APPROXIMATION_REL, PARAM_RESOLUTION, RESOLUTION_REL, RHINO_WRITE_CLOSED_NET_REL, RHINO_WRITE_POLE_SPEED_SQ, RHINO_WRITE_STALLED_STEP_REL, UNIT_ZERO } from '@commonplace-technologies/kernel/internal';
import type { LedgerEntry } from '@commonplace-technologies/kernel/internal';
import { writeEntry as entry } from '@commonplace-technologies/kernel/internal';
import { say, sentences } from '@commonplace-technologies/kernel/internal';
import { STEP_EXPORT_TOLERANCE_REL, STEP_EXPORT_TOLERANCE_FLOOR } from '@commonplace-technologies/kernel/internal';
import { loadRhino3dm } from './rhino3dmLoad';
import { flipSlivers } from './sliverFlips';

/** @internal */
export interface ThreeDmWriteOptions {
    /** The unit the file's lengths are in. Millimeters when left out. */
    readonly units?: LengthUnit;
}

/** @internal */
export interface ThreeDmWriteResult {
    /** The file was written. A `.3dm` write always is. */
    readonly ok: true;
    /** The `.3dm` file. */
    readonly bytes: Uint8Array;
    /** What went into the file exactly, what changed on the way out, and what was left out. */
    readonly ledger: readonly LedgerEntry[];
}

/**
 * What a write did, counted for its ledger.
 * @internal

 */
export interface ThreeDmWriteSummary {
    units: LengthUnit;
    /** The tolerance the file states, in its unit. */
    tolerance: number;
    breps: number;
    faces: { exact: number; fitted: number; skipped: number };
    edges: { exact: number; fitted: number; sampled: number };
    /** Largest error of a fitted surface or curve, in the file's unit. */
    worstFit: number;
    /** Largest distance from an edge to its trims on the faces it bounds, in the file's unit. */
    worstTrim: number;
    /** Breps openNURBS would not take, and why, in the order met. */
    refused: { faces: number; why: string; log?: string }[];
    /** Edges no face holds (wires), left out. */
    wires: number;
    /** Faces and edges that came from a triangle mesh (fitted to it, or its facets), as the STEP writer counts them. */
    sourced: { fitted: number; fittedGap: number; faceted: number; edges: number };
    /** Bent flat faces cut into flat triangles. */
    split: number;
    /** Mesh objects written, and the facets in them. */
    meshes: number;
    meshFaces: number;
    /** Flat faces whose corners are off their plane by more than the tolerance, written with tolerant edges. */
    bent: number;
}

const RHINO_UNITS: Record<LengthUnit, string> = { mm: 'Millimeters', cm: 'Centimeters', m: 'Meters', in: 'Inches', ft: 'Feet' };

/** How finely a trim's edge is sampled before its points are found on the surface. */
const TRIM_SAMPLES_PER_SPAN = 12;
const TRIM_SAMPLES_MIN = 24;
/** A step between a trim's samples longer than this share of the domain is walked in halves, at most this deep. */
const TRIM_JUMP_REL = 0.05;
/** The widest edge gap a file's tolerance must cover, in tolerances. */
const EDGE_GAP_TOLERANCES = 10;
const TRIM_WALK_DEPTH = 8;
/** Newton–Raphson steps for one point inversion. */
const INVERSION_STEPS = 40;
/** Halvings of a Newton–Raphson step before it is given up as bringing the point no nearer. */
const INVERSION_HALVINGS = 30;
/** The longest Newton–Raphson step, as a share of the domain in each direction. */
const INVERSION_STEP_REL = 0.25;
/** Grid of starting guesses, per direction: at least this many cells, four per span, at most the cap. */
const INVERSION_GRID = 24;
const INVERSION_GRID_MAX = 400;
/** A point found this many file tolerances off the surface was found on the wrong turn or side: start again from the grid. */
const INVERSION_LOST_REL = 10;
/** Grid points nearest a point tried as starts, besides the domain's corners. */
const INVERSION_STARTS = 6;
/** A parameter direction this much slower than the other (squared) is a pole's. */
const POLE_REL = RHINO_WRITE_POLE_SPEED_SQ;

type V2 = [number, number];
type Pole = { side: 'u0' | 'u1' | 'v0' | 'v1'; at: Vector3 };

/** A face's surface as written: `uv(p)` finds a world point's parameters, `at(u, v)` evaluates. */
interface SurfaceOut {
    index: number;
    plane: boolean;
    fitted: boolean;
    dom: { u0: number; u1: number; v0: number; v1: number };
    closedU: boolean;
    closedV: boolean;
    /** The sides of the domain the surface draws to one point. */
    poles: Pole[];
    at(u: number, v: number): Vector3;
    /** The parameters of the surface point nearest `p`, starting from `from`. */
    /** Where `p` is found on the surface, from `from` when given; `expect`: how far off the surface the points near it lie. */
    invert(p: Vector3, from: V2 | null, expect?: number): V2;
    /** The world NURBS of an edge as a 2D NURBS in the parameters, when exact (a plane). */
    project?(n: Nurbs): Nurbs;
}

/** One use of an edge by a face loop: the half-edge, and its trim in the face's parameters. */
interface TrimOut {
    he: HalfEdge;
    /** The 2D curve, as the half-edge walks it. */
    curve: Nurbs;
    /** Samples of it, as the half-edge walks it. */
    samples: V2[];
    /** Largest distance from the edge to the surface along the trim, world. */
    gap: number;
    /** Largest parameter-space error of the fit, in u and in v. */
    tolU: number;
    tolV: number;
}

/** @internal */
export async function writeThreeDmBodies(bodies: readonly PlacedModel[], options: ThreeDmWriteOptions = {}): Promise<ThreeDmWriteResult> {
    const rh: any = await loadRhino3dm();
    const units = options.units ?? 'mm';
    const toFile = 1 / METERS_PER_UNIT[units];
    const placements = bodies.map((b) => ({
        mesh: placedMesh(b),
        world: new Matrix4().makeScale(toFile, toFile, toFile).multiply(b.matrix ? new Matrix4().fromArray(b.matrix) : new Matrix4()),
    }));
    const tolerance = fileTolerance(placements) ;
    const summary: ThreeDmWriteSummary = {
        units, tolerance, breps: 0, faces: { exact: 0, fitted: 0, skipped: 0 }, edges: { exact: 0, fitted: 0, sampled: 0 },
        worstFit: 0, worstTrim: 0, refused: [], wires: 0, bent: 0, split: 0, meshes: 0, meshFaces: 0,
        sourced: { fitted: 0, fittedGap: 0, faceted: 0, edges: 0 },
    };
    const file = new rh.File3dm();
    try {
        file.settings.modelUnitSystem = rh.UnitSystem[RHINO_UNITS[units]];
        file.settings.modelAbsoluteTolerance = tolerance;
        for (const placed of placements) {
            // Flat faces bent off their plane by an import, with more than four straight sides, are cut into
            // the flat triangles their corners span (on a copy: the model is not changed).
            const split = splitBentFaces(placed.mesh, placed.world, tolerance);
            summary.split += split.faces;
            const p = { mesh: split.mesh, world: placed.world };
            const geom = new BrepGeometry(p.mesh, p.world, tolerance);
            // One object per model, as the readers give one body per object: a mesh read in (every face one of its
            // facets) goes back out as a mesh, anything else as one Brep, however many pieces it has.
            const faces = [...p.mesh.faces.values()];
            if (faces.length && faces.every((f) => f.source?.kind === 'faceted')) {
                const m = rhinoMesh(rh, p.mesh, faces, p.world);
                try {
                    file.objects.addMesh(m, null);
                    summary.meshes++;
                    summary.meshFaces += faces.length;
                } finally {
                    m.delete();
                }
            } else if (faces.length) {
                const builder = new BrepBuilder(rh, geom, summary);
                const brep = builder.build(faces);
                builder.dispose();
                if (brep) {
                    try {
                        file.objects.addBrep(brep, null);
                        summary.breps++;
                    } finally {
                        brep.delete();
                    }
                }
            }
            summary.worstFit = Math.max(summary.worstFit, geom.worstFit);
            for (const h of p.mesh.halfEdges.values()) if (!h.face && !h.twin?.face && h.id < (h.twin?.id ?? '')) summary.wires++;
        }
        // A reader joins a Brep's faces within some multiple of the file's tolerance (openNURBS' own `JoinEdges` within ten):
        // the file's tolerance is at least a tenth of the widest gap left between an edge and its faces.
        file.settings.modelAbsoluteTolerance = Math.max(tolerance, summary.worstTrim / EDGE_GAP_TOLERANCES);
        const bytes: Uint8Array = file.toByteArray();
        return { ok: true, bytes: new Uint8Array(bytes), ledger: threeDmWriteLedger(summary) };
    } finally {
        file.delete();
    }
}

/** ADR-114 D4's export tolerance, as the STEP writer takes it: `1e-7 ×` the size written, never under 1e-9 m. */
function fileTolerance(placements: readonly { mesh: HalfEdgeMesh; world: Matrix4 }[]): number {
    let lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    let scale = 1;
    for (const p of placements) {
        scale = p.world.getMaxScaleOnAxis();
        for (const v of p.mesh.vertices.values()) {
            const q = v.position.clone().applyMatrix4(p.world);
            lo = lo.min(q); hi = hi.max(q);
        }
    }
    const size = Number.isFinite(lo.x) ? hi.distanceTo(lo) : 1;
    return Math.max(STEP_EXPORT_TOLERANCE_REL * size, STEP_EXPORT_TOLERANCE_FLOOR * scale);
}

/**
 * Each flat face of `mesh` whose corners lie farther than `tolerance` (world) off one plane, bounded by
 * more than four straight sides and no hole, cut by ear clipping (in the plane of its Newell normal) into
 * triangles: each flat exactly, on the face's own edges and vertices. `mesh` itself is left as it is; a
 * copy is cut when any face needs it.
 */
function splitBentFaces(mesh: HalfEdgeMesh, world: Matrix4, tolerance: number): { mesh: HalfEdgeMesh; faces: number } {
    const bent = (m: HalfEdgeMesh): Face[] => [...m.faces.values()].filter((f) => {
        if (f.surface.kind !== 'planar' || f.source?.kind === 'faceted' || f.innerLoops.length || !f.outerLoop) return false;
        const hs = loopOf(f.outerLoop);
        if (hs.length <= 4 || hs.some((h) => h.curve.type !== 'line')) return false;
        const pts = hs.map((h) => h.vertex.position.clone().applyMatrix4(world));
        const n = newellNormal(pts);
        if (!(n.lengthSq() > 0)) return false;
        const c = pts.reduce((a, p) => a.add(p), new Vector3()).divideScalar(pts.length);
        return pts.some((p) => Math.abs(p.clone().sub(c).dot(n)) > tolerance);
    });
    if (bent(mesh).length === 0) return { mesh, faces: 0 };
    const copy = mesh.clone();
    const faces = bent(copy);
    for (const f of faces) {
        const ring = loopOf(f.outerLoop!).map((h) => h.vertex);
        const n = newellNormal(ring.map((v) => v.position));
        for (const [a, b] of earDiagonals(ring.map((v) => v.position), n)) {
            const host = [...copy.faces.values()].find((g) => g.outerLoop && !g.innerLoops.length
                && loopOf(g.outerLoop).some((h) => h.vertex === ring[a]) && loopOf(g.outerLoop).some((h) => h.vertex === ring[b]));
            if (host) copy.splitFace(host, ring[a], ring[b]);
        }
    }
    return { mesh: copy, faces: faces.length };
}

function newellNormal(pts: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n.lengthSq() > 0 ? n.normalize() : n;
}

/** Ear clipping of a simple polygon seen along `n`: the diagonals that cut it into triangles, as corner indices. */
function earDiagonals(pts: readonly Vector3[], n: Vector3): [number, number][] {
    const x = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const u = x.sub(n.clone().multiplyScalar(x.dot(n))).normalize();
    const v = n.clone().cross(u);
    const p = pts.map((q) => [q.dot(u), q.dot(v)] as const);
    const cross = (a: number, b: number, c: number) => (p[b][0] - p[a][0]) * (p[c][1] - p[a][1]) - (p[b][1] - p[a][1]) * (p[c][0] - p[a][0]);
    const inside = (q: number, a: number, b: number, c: number) => cross(a, b, q) > 0 && cross(b, c, q) > 0 && cross(c, a, q) > 0;
    const idx = pts.map((_, i) => i);
    const out: [number, number][] = [];
    let guard = 0;
    while (idx.length > 3 && guard++ < 10 * pts.length * pts.length) {
        let cut = false;
        for (let k = 0; k < idx.length; k++) {
            const a = idx[(k + idx.length - 1) % idx.length], b = idx[k], c = idx[(k + 1) % idx.length];
            if (cross(a, b, c) <= 0) continue;
            if (idx.some((q) => q !== a && q !== b && q !== c && inside(q, a, b, c))) continue;
            out.push([a, c]);
            idx.splice(k, 1);
            cut = true;
            break;
        }
        if (!cut) break;
    }
    return out;
}

/** The faces of a triangle mesh read in, as a Rhino mesh: the kernel's own triangles of them, placed. */
function rhinoMesh(rh: any, mesh: HalfEdgeMesh, faces: readonly Face[], world: Matrix4): any {
    const ids = new Set(faces.map((f) => f.id));
    const report = { gridFaceIds: new Set<string>() } as MeshGLGridReport;
    const soup = halfEdgeToMeshGL(mesh, 0, ids, new Map(faces.map((f, i) => [f.id, i])), report);
    const pos = report.positions ?? Array.from(soup.vertProperties);
    // No slivers: two of neighboring faces can lie back to back, and a reader leaves both out.
    const t = Array.from(soup.triVerts);
    flipSlivers(t, pos, soup.faceID!);
    const out = new rh.Mesh();
    const q = new Vector3();
    // One vertex where the triangles of two faces meet at one point, so a closed mesh is written closed.
    const index = new Map<string, number>();
    const at: number[] = [];
    for (let i = 0; i < pos.length; i += 3) {
        const key = `${pos[i]},${pos[i + 1]},${pos[i + 2]}`;
        let k = index.get(key);
        if (k === undefined) {
            k = index.size;
            index.set(key, k);
            q.set(pos[i], pos[i + 1], pos[i + 2]).applyMatrix4(world);
            out.vertices.add(q.x, q.y, q.z);
        }
        at.push(k);
    }
    // A placement that mirrors turns each triangle inside out: its corners are written the other way round.
    const mirrors = world.determinant() < 0;
    for (let i = 0; i < t.length; i += 3) {
        const a = at[t[i]], b = at[t[i + 1]], c = at[t[i + 2]];
        if (a === b || b === c || c === a) continue;
        if (mirrors) out.faces.addFace(a, c, b);
        else out.faces.addFace(a, b, c);
    }
    out.normals.computeNormals();
    out.compact();
    return out;
}

/** Every half-edge of `h`'s edge (ADR-110: an edge more than two faces share). */
function usesOf(h: HalfEdge): HalfEdge[] {
    let halves: HalfEdge[];
    try { halves = halfEdgesOfEdge(h); } catch { halves = [h, h.twin!]; }
    if (!halves.includes(h)) halves.push(h);
    if (h.twin && !halves.includes(h.twin)) halves.push(h.twin);
    return halves;
}

function loopOf(start: HalfEdge): HalfEdge[] {
    const hs: HalfEdge[] = [];
    let h = start;
    do {
        hs.push(h);
        h = h.next!;
        if (hs.length > 1_000_000) throw new Error('3DM export: a face loop does not close');
    } while (h !== start);
    return hs;
}

class BrepBuilder {
    private readonly brep: any;
    private readonly vertices = new Map<string, any>();
    /** Each edge's Rhino edge, its world curve and the half-edge it runs with. */
    private readonly edges = new Map<HalfEdge, { edge: any; curve: Nurbs; runsWith: HalfEdge; exact: boolean }>();

    private readonly rh: any;
    private readonly geom: BrepGeometry;
    private readonly summary: ThreeDmWriteSummary;

    constructor(rh: any, geom: BrepGeometry, summary: ThreeDmWriteSummary) {
        this.rh = rh;
        this.geom = geom;
        this.summary = summary;
        this.brep = new rh.Brep();
    }

    /** The Brep of `faces`, or `null` when none could be written or openNURBS refuses it. */
    build(faces: readonly Face[]): any {
        const counts = { exact: 0, fitted: 0 };
        const sources: FaceSource[] = [];
        // First every face's surface and trims, so each edge and vertex is written with the largest gap any face
        // it bounds leaves (openNURBS cannot change a tolerance once written).
        const prepared: { face: Face; surf: SurfaceOut; trims: TrimOut[][] }[] = [];
        for (const f of faces) {
            let g = this.geom.surface(f, () => {});
            if (!g) { this.summary.faces.skipped++; continue; }
            if (g.kind === 'plane' && this.offPlane(f, g) > this.summary.tolerance) {
                // A flat face whose corners are not in one plane (a facet bent by an import):
                // four straight sides span a bilinear patch exactly; any other keeps its plane, its edges tolerant.
                const quad = bilinearQuad(f);
                if (quad) g = quad;
                else this.summary.bent++;
            }
            const surf = this.surface(f, g);
            const trims = [f.outerLoop!, ...f.innerLoops].map((l) => this.loopTrims(loopOf(l), surf));
            prepared.push({ face: f, surf, trims });
            counts[g.fitted ? 'fitted' : 'exact']++;
            if (!g.fitted && f.source) sources.push(f.source);
            for (const loop of trims) for (const t of loop) for (const x of usesOf(t.he)) {
                this.edgeGaps.set(x, Math.max(this.edgeGaps.get(x) ?? 0, t.gap));
                for (const v of [x.vertex, x.twin!.vertex]) this.vertexGaps.set(v.id, Math.max(this.vertexGaps.get(v.id) ?? 0, t.gap));
            }
        }
        if (prepared.length === 0) { this.brep.delete(); return null; }
        for (const p of prepared) this.face(p.surf, p.trims);
        // Lazily, keeping the tolerances set here: openNURBS alone cannot measure an edge against its trims
        // (that is Rhino's), and would leave them unset.
        this.brep.setTolerancesBoxesAndFlags(true, false, false, false, true, true, true, true);
        const [ok, log] = validity(this.brep);
        if (!ok) {
            this.summary.refused.push({ faces: prepared.length, why: log.split("\n")[0], log });
            this.summary.faces.skipped += prepared.length;
            this.brep.delete();
            return null;
        }
        this.summary.faces.exact += counts.exact;
        this.summary.faces.fitted += counts.fitted;
        const scale = this.geom.scale ?? this.geom.m.getMaxScaleOnAxis();
        for (const src of sources) {
            const c = this.summary.sourced;
            if (src.kind === 'faceted') c.faceted++;
            else { c.fitted++; if (src.gap !== undefined) c.fittedGap = Math.max(c.fittedGap, src.gap * scale); }
        }
        for (const e of new Set(this.edges.values())) if (e.exact && usesOf(e.runsWith).some((x) => x.face?.source)) this.summary.sourced.edges++;
        for (const g of this.edgeGaps.values()) this.summary.worstTrim = Math.max(this.summary.worstTrim, g);
        return this.brep;
    }

    private readonly edgeGaps = new Map<HalfEdge, number>();
    private readonly vertexGaps = new Map<string, number>();

    /** The farthest a flat face's vertices lie from its plane, world. */
    private offPlane(face: Face, g: Extract<SurfaceGeom, { kind: 'plane' }>): number {
        const O = g.origin.clone().applyMatrix4(this.geom.m);
        const Z = g.z.clone().normalize();
        let d = 0;
        for (const l of [face.outerLoop!, ...face.innerLoops]) for (const h of loopOf(l)) {
            d = Math.max(d, Math.abs(h.vertex.position.clone().applyMatrix4(this.geom.m).sub(O).dot(Z)));
        }
        return d;
    }

    private vertex(v: { id: string; position: Vector3 }): any {
        let out = this.vertices.get(v.id);
        if (!out) {
            const p = v.position.clone().applyMatrix4(this.geom.m);
            out = this.brep.vertices.add({ X: p.x, Y: p.y, Z: p.z }, this.vertexGaps.get(v.id) ?? 0);
            this.vertices.set(v.id, out);
        }
        return out;
    }

    /** The edge of `he`, written once for every use. */
    private edgeOf(he: HalfEdge): { edge: any; curve: Nurbs; runsWith: HalfEdge } {
        const hit = this.edges.get(he);
        if (hit) return hit;
        const gap = this.edgeGaps.get(he) ?? 0;
        const e = this.geom.edge(he);
        this.summary.edges[e.kind]++;
        // The curve in world space, running the way `he` walks.
        const world = transformNurbs(e.forward ? e.nurbs : reverseNurbs(e.nurbs), this.geom.m);
        const c3 = nurbsCurve(this.rh, world, 3);
        const ci = this.brep.addEdgeCurve(c3);
        c3.delete();
        const start = this.vertex(he.twin!.vertex), end = this.vertex(he.vertex);
        const edge = this.brep.edges.add(start, end, ci, Math.max(gap, this.geom.localTolerance * APPROXIMATION_REL));
        const out = { edge, curve: world, runsWith: he, exact: e.kind === 'exact' };
        for (const x of usesOf(he)) this.edges.set(x, out);
        return out;
    }

    /** Write a face, its loops and trims (each half-edge's trim, in the half-edge's walk). */
    private face(surf: SurfaceOut, trims: readonly TrimOut[][]): void {
        // openNURBS wants the outer loop counterclockwise in (u, v), material on its left.
        const outerArea = signedArea(trims[0]);
        const flip = outerArea < 0;
        const rFace = this.brep.faces.add(surf.index);
        // The face's outward normal runs with S_u × S_v when the loop the kernel walks counterclockwise about it
        // turns counterclockwise in (u, v); a mirror turns the loop the other way about the normal.
        rFace.orientationIsReversed = flip !== this.geom.mirror;
        trims.forEach((loopTrims, k) => {
            const type = k === 0 ? this.rh.BrepLoopType.Outer : this.rh.BrepLoopType.Inner;
            const loop = this.brep.loops.add(type, rFace);
            const ordered = flip ? [...loopTrims].reverse() : loopTrims;
            let prevEnd: V2 | null = null;
            const first = flip ? reverse2(ordered[0].curve) : ordered[0].curve;
            const firstStart = point2(first, 0);
            ordered.forEach((t, i) => {
                const curve = flip ? reverse2(t.curve) : t.curve;
                const a = point2(curve, 0);
                if (prevEnd) this.singular(prevEnd, a, surf, loop, flip ? t.he.vertex : t.he.twin!.vertex);
                const e = this.edgeOf(t.he);
                // The trim runs the way its half-edge walks, or against it when the loop is flipped.
                const withEdge = (e.runsWith === t.he || this.sameWay(e.runsWith, t.he)) !== flip;
                const c2 = nurbsCurve(this.rh, curve, 2);
                const ci = this.brep.addTrimCurve(c2);
                c2.delete();
                const trim = this.brep.trims.add(e.edge, !withEdge, loop, ci);
                trim.setTolerances(t.tolU, t.tolV);
                prevEnd = point2(curve, 1);
                if (i === ordered.length - 1) this.singular(prevEnd, firstStart, surf, loop, flip ? ordered[0].he.vertex : ordered[0].he.twin!.vertex);
            });
        });
    }

    /** Do two uses of one edge walk it the same way? */
    private sameWay(a: HalfEdge, b: HalfEdge): boolean {
        if (a.twin === b) return false;
        const ao = a.twin!.vertex, bo = b.twin!.vertex;
        if (ao !== a.vertex) return ao === bo;
        // A closed edge: compare the first steps.
        const ea = this.geom.edge(a), eb = this.geom.edge(b);
        return ea.forward === eb.forward;
    }

    /** A singular trim where a loop's trims leave a gap in (u, v) at one point of the surface (a pole). */
    private singular(from: V2, to: V2, surf: SurfaceOut, loop: any, at: { id: string; position: Vector3 }): void {
        const du = Math.abs(to[0] - from[0]), dv = Math.abs(to[1] - from[1]);
        const span = Math.max(surf.dom.u1 - surf.dom.u0, surf.dom.v1 - surf.dom.v0);
        if (du + dv <= PARAM_RESOLUTION * span || !samePole(from, to, surf)) return;
        const line: Nurbs = { degree: 1, knots: [0, 0, 1, 1], controls: [new Vector3(from[0], from[1], 0), new Vector3(to[0], to[1], 0)], weights: null };
        const c2 = nurbsCurve(this.rh, line, 2);
        const ci = this.brep.addTrimCurve(c2);
        c2.delete();
        const eps = PARAM_RESOLUTION * span;
        const iso = Math.abs(from[0] - surf.dom.u0) <= eps && du <= eps ? this.rh.IsoStatus.West
            : Math.abs(from[0] - surf.dom.u1) <= eps && du <= eps ? this.rh.IsoStatus.East
            : Math.abs(from[1] - surf.dom.v0) <= eps && dv <= eps ? this.rh.IsoStatus.South
            : this.rh.IsoStatus.North;
        this.brep.trims.addSingularTrim(this.vertex(at), loop, iso, ci);
    }

    private surface(face: Face, g: SurfaceGeom): SurfaceOut {
        const rh = this.rh;
        if (g.kind === 'plane') {
            const m = this.geom.m;
            const O = g.origin.clone().applyMatrix4(m);
            const Z = g.z.clone().normalize();
            const X = this.geom.worldDir(g.x).normalize();
            X.addScaledVector(Z, -X.dot(Z)).normalize();
            const Y = Z.clone().cross(X);
            // The plane over the face's points, a little larger.
            let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
            for (const l of [face.outerLoop!, ...face.innerLoops]) for (const h of loopOf(l)) {
                const n = this.geom.edge(h).nurbs;
                for (const c of n.controls) {
                    const q = c.clone().applyMatrix4(m).sub(O);
                    const s = q.dot(X), t = q.dot(Y);
                    s0 = Math.min(s0, s); s1 = Math.max(s1, s); t0 = Math.min(t0, t); t1 = Math.max(t1, t);
                }
            }
            const pad = 0.01 * Math.max(s1 - s0, t1 - t0) || 1;
            s0 -= pad; s1 += pad; t0 -= pad; t1 += pad;
            const ns = new rh.NurbsSurface(3, false, 2, 2, 2, 2);
            for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
                const p = O.clone().addScaledVector(X, i ? s1 : s0).addScaledVector(Y, j ? t1 : t0);
                ns.points.setPoint(i, j, { X: p.x, Y: p.y, Z: p.z });
            }
            ns.knotsU.set(0, s0); ns.knotsU.set(1, s1);
            ns.knotsV.set(0, t0); ns.knotsV.set(1, t1);
            const index = this.brep.addSurface(ns);
            ns.delete();
            const uv = (p: Vector3): V2 => { const q = p.clone().sub(O); return [q.dot(X), q.dot(Y)]; };
            return {
                index, plane: true, fitted: false, dom: { u0: s0, u1: s1, v0: t0, v1: t1 }, closedU: false, closedV: false, poles: [],
                at: (u, v) => O.clone().addScaledVector(X, u).addScaledVector(Y, v),
                invert: (p) => uv(p),
                project: (n) => ({ ...n, controls: n.controls.map((c) => { const [u, v] = uv(c); return new Vector3(u, v, 0); }), weights: n.weights ? [...n.weights] : null }),
            };
        }
        const nu = g.rows.length, nv = g.rows[0].length;
        const rational = !!g.weights && g.weights.some((row) => row.some((w) => w !== 1));
        const ns = new rh.NurbsSurface(3, rational, g.du + 1, g.dv + 1, nu, nv);
        const m = this.geom.m;
        for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
            const p = g.rows[i][j].clone().applyMatrix4(m);
            const w = g.weights ? g.weights[i][j] : 1;
            if (rational) ns.points.setPoint(i, j, { X: p.x * w, Y: p.y * w, Z: p.z * w, W: w });
            else ns.points.setPoint(i, j, { X: p.x, Y: p.y, Z: p.z });
        }
        // openNURBS knots leave out the first and last of a full clamped vector.
        for (let k = 1; k < g.ku.length - 1; k++) ns.knotsU.set(k - 1, g.ku[k]);
        for (let k = 1; k < g.kv.length - 1; k++) ns.knotsV.set(k - 1, g.kv[k]);
        const index = this.brep.addSurface(ns);
        const dom = { u0: g.ku[0], u1: g.ku[g.ku.length - 1], v0: g.kv[0], v1: g.kv[g.kv.length - 1] };
        const near = (a: Vector3, b: Vector3) => a.distanceTo(b) <= this.geom.localTolerance * RHINO_WRITE_CLOSED_NET_REL * (this.geom.scale ?? 1) + UNIT_ZERO;
        const closedU = g.rows[0].every((p, j) => near(p, g.rows[nu - 1][j]));
        const closedV = g.rows.every((r) => near(r[0], r[nv - 1]));
        const at = (u: number, v: number): Vector3 => { const q = ns.pointAt(u, v); return new Vector3(q.X, q.Y, q.Z); };
        const d1 = (u: number, v: number): [Vector3, Vector3, Vector3] => {
            const [, q, ds] = ns.evaluate(u, v, 1);
            return [new Vector3(q.X, q.Y, q.Z), new Vector3(ds[0].X, ds[0].Y, ds[0].Z), new Vector3(ds[1].X, ds[1].Y, ds[1].Z)];
        };
        const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
        // Newton–Raphson (Gauss–Newton on the distance), each step halved until it brings the point nearer: from far off a full step can leap a whole turn of a long sweep.
        const newton = (p: Vector3, start: V2): { uv: V2; d: number } => {
            let [u, v] = start;
            let d = at(u, v).distanceToSquared(p);
            for (let k = 0; k < INVERSION_STEPS; k++) {
                const [q, su, sv] = d1(u, v);
                const r = p.clone().sub(q);
                const a = su.dot(su), b = su.dot(sv), c = sv.dot(sv);
                const ru = su.dot(r), rv = sv.dot(r);
                const det = a * c - b * b;
                let du: number, dv: number;
                // At a pole one direction has no length: step along the other alone.
                if (a <= POLE_REL * c) { du = 0; dv = c > 0 ? rv / c : 0; }
                else if (c <= POLE_REL * a) { dv = 0; du = a > 0 ? ru / a : 0; }
                else if (Math.abs(det) > 0) { du = (c * ru - b * rv) / det; dv = (a * rv - b * ru) / det; }
                else break;
                // A step at most a quarter of the domain each way: Newton–Raphson's model of the surface is local.
                const cap = Math.max(Math.abs(du) / (INVERSION_STEP_REL * (dom.u1 - dom.u0)), Math.abs(dv) / (INVERSION_STEP_REL * (dom.v1 - dom.v0)), 1);
                du /= cap; dv /= cap;
                let moved = false;
                for (let h = 0; h < INVERSION_HALVINGS; h++, du /= 2, dv /= 2) {
                    const nu2 = clamp(u + du, dom.u0, dom.u1), nv2 = clamp(v + dv, dom.v0, dom.v1);
                    const nd = at(nu2, nv2).distanceToSquared(p);
                    if (nd <= d) {
                        moved = Math.abs(nu2 - u) > RHINO_WRITE_STALLED_STEP_REL * (dom.u1 - dom.u0) || Math.abs(nv2 - v) > RHINO_WRITE_STALLED_STEP_REL * (dom.v1 - dom.v0);
                        u = nu2; v = nv2; d = nd;
                        break;
                    }
                }
                if (!moved) break;
            }
            return { uv: [u, v], d: Math.sqrt(d) };
        };
        // A grid as fine as the surface's spans, so that a start lies on the right turn of a long sweep.
        const gridU = Math.min(INVERSION_GRID_MAX, Math.max(INVERSION_GRID, 4 * (nu - g.du))), gridV = Math.min(INVERSION_GRID_MAX, Math.max(INVERSION_GRID, 4 * (nv - g.dv)));
        const lost = this.summary.tolerance * INVERSION_LOST_REL;
        const fromGrid = (p: Vector3): { uv: V2; d: number } => {
            let best: { uv: V2; d: number } | null = null;
            for (const start of gridStarts(at, dom, p, gridU, gridV)) {
                const t = newton(p, start);
                if (!best || t.d < best.d) best = t;
            }
            return best!;
        };
        const invert = (p: Vector3, from: V2 | null, expect = 0): V2 => {
            if (!from) return fromGrid(p).uv;
            const first = newton(p, from);
            if (first.d <= Math.max(lost, INVERSION_LOST_REL * expect)) return first.uv;
            // Stuck away from the point (at a pole, where every direction looks the same, on a side, or a turn away): start again from the grid, and keep the nearer.
            const again = fromGrid(p);
            return again.d < first.d ? again.uv : first.uv;
        };
        const out: SurfaceOut = { index, plane: false, fitted: g.fitted, dom, closedU, closedV, poles: polesOf(at, dom), at, invert };
        // Freed with the brep's other pieces: the evaluator above still reads it.
        this.cleanup.push(() => ns.delete());
        return out;
    }

    readonly cleanup: (() => void)[] = [];

    /** The trims of one loop, each as its half-edge walks; `null` when a trim cannot be found. */
    private loopTrims(hs: readonly HalfEdge[], surf: SurfaceOut): TrimOut[] {
        const curves = hs.map((h) => {
            const e = this.geom.edge(h);
            return transformNurbs(e.forward ? e.nurbs : reverseNurbs(e.nurbs), this.geom.m);
        });
        if (surf.project) {
            const out = hs.map((he, i) => {
                const c = surf.project!(curves[i]);
                return { he, curve: c, samples: [point2(c, 0), point2(c, 1)], gap: planeGap(curves[i], surf), tolU: 0, tolV: 0 };
            });
            // Each trim starts where the one before it ends (an edge's ends sit on its vertices within the tolerance).
            for (let i = 0; i < out.length; i++) {
                const prev = out[(i + out.length - 1) % out.length].curve;
                const end = prev.controls[prev.controls.length - 1];
                out[i].curve.controls[0] = new Vector3(end.x, end.y, 0);
            }
            return out;
        }
        // Points of each edge found on the surface, one after another round the loop so that on a closed surface
        // each lands on the side of the seam its neighbors are on. Start from an edge away from any seam.
        const samples: V2[][] = new Array(hs.length);
        const world: Vector3[][] = curves.map((c) => {
            const n = Math.max(TRIM_SAMPLES_MIN, TRIM_SAMPLES_PER_SPAN * (c.controls.length - c.degree) * c.degree);
            return Array.from({ length: n + 1 }, (_, k) => evalNurbs(c, k / n));
        });
        const start = this.seamFreeStart(world, surf);
        let prev: V2 | null = null;
        // A point found far across the domain from the one before it may be on another sheet of a surface that touches
        // itself: walk to it along the edge in halves, each found from the last, so the trim stays on its own sheet.
        const jumpU = TRIM_JUMP_REL * (surf.dom.u1 - surf.dom.u0), jumpV = TRIM_JUMP_REL * (surf.dom.v1 - surf.dom.v0);
        const walk = (c: Nurbs, t0: number, t1: number, from: V2, expect: number, depth: number): V2 => {
            const q = unwrap(surf.invert(evalNurbs(c, t1), from, expect), from, surf);
            if (depth >= TRIM_WALK_DEPTH || (Math.abs(q[0] - from[0]) <= jumpU && Math.abs(q[1] - from[1]) <= jumpV)) return q;
            const mid = walk(c, t0, (t0 + t1) / 2, from, expect, depth + 1);
            return walk(c, (t0 + t1) / 2, t1, mid, expect, depth + 1);
        };
        // How far off the surface each sample was found: the edge's own gap, which the next point may share.
        const off: number[][] = new Array(hs.length);
        let prevOff = 0;
        for (let s = 0; s < hs.length; s++) {
            const i = (start + s) % hs.length;
            const pts: V2[] = [];
            off[i] = [];
            const n = world[i].length - 1;
            world[i].forEach((p, k) => {
                const q = prev && k > 0 ? walk(curves[i], (k - 1) / n, k / n, prev, prevOff, 0) : unwrap(surf.invert(p, prev, prevOff), prev, surf);
                pts.push(q);
                prev = q;
                prevOff = surf.at(q[0], q[1]).distanceTo(p);
                off[i].push(prevOff);
            });
            samples[i] = pts;
        }
        fixPoles(samples, world, surf);
        // Each trim starts where the one before it ends, but at a pole, where a singular trim joins them.
        for (let i = 0; i < hs.length; i++) {
            const prev = samples[(i + hs.length - 1) % hs.length];
            const end = prev[prev.length - 1], start = samples[i][0];
            if (!samePole(end, start, surf)) samples[i][0] = [end[0], end[1]];
        }
        const out: TrimOut[] = [];
        for (let i = 0; i < hs.length; i++) {
            const pts = samples[i];
            const iso = isoLine(pts, surf);
            let curve: Nurbs;
            if (iso) {
                curve = iso;
            } else {
                const n = pts.length - 1;
                const at = (t: number): Vector3 => {
                    const k = Math.min(n - 1, Math.floor(t * n));
                    const f = t * n - k;
                    // Between samples: found on the surface from the nearer one.
                    if (f <= UNIT_ZERO) return new Vector3(pts[k][0], pts[k][1], 0);
                    if (f >= 1 - UNIT_ZERO) return new Vector3(pts[k + 1][0], pts[k + 1][1], 0);
                    const near = f < 0.5 ? k : k + 1;
                    const q = unwrap(surf.invert(evalNurbs(curves[i], t), pts[near], off[i][near]), pts[near], surf);
                    return new Vector3(q[0], q[1], 0);
                };
                const uvTol = this.uvTolerance(surf, pts);
                curve = fitCurve(at, uvTol).nurbs;
                curve.controls[0] = new Vector3(pts[0][0], pts[0][1], 0);
                curve.controls[curve.controls.length - 1] = new Vector3(pts[n][0], pts[n][1], 0);
                // A fit through points at the domain's side can overshoot it (an edge that strays from its face
                // near a corner: its points are found on the side). A trim must lie in the domain: its control
                // points put back in it (across an open direction) keep it there, the curve moved by no more
                // than they are.
                const { u0, u1, v0, v1 } = surf.dom;
                for (const c of curve.controls) {
                    if (!surf.closedU) c.x = Math.min(u1, Math.max(u0, c.x));
                    if (!surf.closedV) c.y = Math.min(v1, Math.max(v0, c.y));
                }
            }
            // How far the edge lies from the surface along this trim.
            let gap = 0, tolU = 0, tolV = 0;
            const m = pts.length - 1;
            for (let k = 0; k <= 2 * m; k++) {
                const t = k / (2 * m);
                const q = evalNurbs(curve, t);
                gap = Math.max(gap, surf.at(q.x, q.y).distanceTo(evalNurbs(curves[i], t)));
                if (k % 2 === 0) { tolU = Math.max(tolU, Math.abs(q.x - pts[k / 2][0])); tolV = Math.max(tolV, Math.abs(q.y - pts[k / 2][1])); }
            }
            out.push({ he: hs[i], curve, samples: pts, gap, tolU, tolV });
        }
        return out;
    }

    /** A loop's first edge to find on the surface: one whose middle is not on a seam. */
    private seamFreeStart(world: Vector3[][], surf: SurfaceOut): number {
        if (!surf.closedU && !surf.closedV) return 0;
        const { u0, u1, v0, v1 } = surf.dom;
        const eu = APPROXIMATION_REL * (u1 - u0), ev = APPROXIMATION_REL * (v1 - v0);
        for (let i = 0; i < world.length; i++) {
            const mid = world[i][world[i].length >> 1];
            const [u, v] = surf.invert(mid, null);
            const onU = surf.closedU && (u - u0 <= eu || u1 - u <= eu);
            const onV = surf.closedV && (v - v0 <= ev || v1 - v <= ev);
            if (!onU && !onV) return i;
        }
        return 0;
    }

    /** A parameter tolerance that keeps a trim within the file's tolerance of its edge, from the surface's speed. */
    private uvTolerance(surf: SurfaceOut, pts: readonly V2[]): number {
        let speed = 0;
        const h = APPROXIMATION_REL * Math.max(surf.dom.u1 - surf.dom.u0, surf.dom.v1 - surf.dom.v0);
        for (const [u, v] of [pts[0], pts[pts.length >> 1], pts[pts.length - 1]]) {
            const uu = Math.min(surf.dom.u1 - h, Math.max(surf.dom.u0, u)), vv = Math.min(surf.dom.v1 - h, Math.max(surf.dom.v0, v));
            const p = surf.at(uu, vv);
            speed = Math.max(speed, surf.at(uu + h, vv).distanceTo(p) / h, surf.at(uu, vv + h).distanceTo(p) / h);
        }
        const tol = this.summary.tolerance;
        return speed > 0 ? tol / (4 * speed) : tol;
    }

    dispose(): void {
        for (const f of this.cleanup) f();
    }
}

/**
 * Four straight sides as the bilinear patch they bound, `(0, 0)` at the
 * loop's first corner, `u` along its first side: every side is an
 * iso line of the patch, exactly.
 */
function bilinearQuad(face: Face): SurfaceGeom | null {
    if (face.innerLoops.length) return null;
    const hs = loopOf(face.outerLoop!);
    if (hs.length !== 4 || hs.some((h) => h.curve.type !== 'line')) return null;
    const [a, b, c, d] = hs.map((h) => h.twin!.vertex.position.clone());
    return { kind: 'nurbs', sense: true, fitted: false, rows: [[a, d], [b, c]], weights: null, du: 1, dv: 1, ku: [0, 0, 1, 1], kv: [0, 0, 1, 1] };
}

/**
 * Starts for Newton–Raphson: the domain's corners, and the grid points nearest `p`, cell centers
 * (never a side: a side may be a pole, where Newton–Raphson cannot turn).
 */
function gridStarts(at: (u: number, v: number) => Vector3, d: { u0: number; u1: number; v0: number; v1: number }, p: Vector3, nu: number, nv: number): V2[] {
    const near: { uv: V2; d: number }[] = [];
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const u = d.u0 + ((d.u1 - d.u0) * (i + 0.5)) / nu, v = d.v0 + ((d.v1 - d.v0) * (j + 0.5)) / nv;
        const dd = at(u, v).distanceToSquared(p);
        if (near.length < INVERSION_STARTS || dd < near[near.length - 1].d) {
            near.push({ uv: [u, v], d: dd });
            near.sort((x, y) => x.d - y.d);
            if (near.length > INVERSION_STARTS) near.pop();
        }
    }
    return [[d.u0, d.v0], [d.u1, d.v0], [d.u0, d.v1], [d.u1, d.v1], ...near.map((n) => n.uv)];
}

/** On a closed surface, the parameters of `q` on the side of the seam `prev` is on. */
function unwrap(q: V2, prev: V2 | null, surf: SurfaceOut): V2 {
    if (!prev) return q;
    const out: V2 = [q[0], q[1]];
    if (surf.closedU) {
        const P = surf.dom.u1 - surf.dom.u0;
        if (out[0] - prev[0] > P / 2) out[0] -= P;
        else if (prev[0] - out[0] > P / 2) out[0] += P;
        out[0] = Math.min(surf.dom.u1, Math.max(surf.dom.u0, out[0]));
    }
    if (surf.closedV) {
        const P = surf.dom.v1 - surf.dom.v0;
        if (out[1] - prev[1] > P / 2) out[1] -= P;
        else if (prev[1] - out[1] > P / 2) out[1] += P;
        out[1] = Math.min(surf.dom.v1, Math.max(surf.dom.v0, out[1]));
    }
    return out;
}

/**
 * At a pole (a side of the domain the surface draws to one point) the
 * parameter along that side means nothing: an edge's end there takes it
 * from the edge's next point in, so the trim runs straight into the pole.
 */
function fixPoles(samples: V2[][], world: Vector3[][], surf: SurfaceOut): void {
    const { u0, u1, v0, v1 } = surf.dom;
    const sides = surf.poles;
    if (!sides.length) return;
    for (let i = 0; i < samples.length; i++) {
        const pts = samples[i], w = world[i];
        const n = pts.length - 1;
        for (const k of [0, n]) {
            for (const { side: s, at: p } of sides) {
                if (w[k].distanceTo(p) > RESOLUTION_REL * (1 + p.length())) continue;
                const inner = pts[k === 0 ? 1 : n - 1];
                if (s === 'u0' || s === 'u1') pts[k] = [s === 'u0' ? u0 : u1, inner[1]];
                else pts[k] = [inner[0], s === 'v0' ? v0 : v1];
            }
        }
    }
}

/** The sides of the domain a surface draws to one point. */
function polesOf(at: (u: number, v: number) => Vector3, d: { u0: number; u1: number; v0: number; v1: number }): Pole[] {
    const out: Pole[] = [];
    for (const side of ['u0', 'u1', 'v0', 'v1'] as const) {
        const pts = [0, 0.5, 1].map((s) => side === 'u0' ? at(d.u0, d.v0 + s * (d.v1 - d.v0)) : side === 'u1' ? at(d.u1, d.v0 + s * (d.v1 - d.v0))
            : side === 'v0' ? at(d.u0 + s * (d.u1 - d.u0), d.v0) : at(d.u0 + s * (d.u1 - d.u0), d.v1));
        const eps = UNIT_ZERO * (1 + pts[0].length());
        if (pts[0].distanceTo(pts[1]) <= eps && pts[0].distanceTo(pts[2]) <= eps) out.push({ side, at: pts[0] });
    }
    return out;
}

/** Are two parameter points both on one pole's side? */
function samePole(a: V2, b: V2, surf: SurfaceOut): boolean {
    const { u0, u1, v0, v1 } = surf.dom;
    const eu = PARAM_RESOLUTION * (u1 - u0), ev = PARAM_RESOLUTION * (v1 - v0);
    return surf.poles.some(({ side }) => side === 'u0' ? Math.abs(a[0] - u0) <= eu && Math.abs(b[0] - u0) <= eu
        : side === 'u1' ? Math.abs(a[0] - u1) <= eu && Math.abs(b[0] - u1) <= eu
        : side === 'v0' ? Math.abs(a[1] - v0) <= ev && Math.abs(b[1] - v0) <= ev
        : Math.abs(a[1] - v1) <= ev && Math.abs(b[1] - v1) <= ev);
}

/** A trim along one surface parameter (a seam, a side, a rim on a surface of revolution) as the straight line it is. */
function isoLine(pts: readonly V2[], surf: SurfaceOut): Nurbs | null {
    const eu = PARAM_RESOLUTION * (surf.dom.u1 - surf.dom.u0), ev = PARAM_RESOLUTION * (surf.dom.v1 - surf.dom.v0);
    const a = pts[0], b = pts[pts.length - 1];
    const constU = pts.every((p) => Math.abs(p[0] - a[0]) <= eu);
    const constV = pts.every((p) => Math.abs(p[1] - a[1]) <= ev);
    if (!constU && !constV) return null;
    // The line must also be the samples' own parameterization, near enough: it is checked against the edge below.
    return { degree: 1, knots: [0, 0, 1, 1], controls: [new Vector3(a[0], a[1], 0), new Vector3(b[0], b[1], 0)], weights: null };
}

function planeGap(c: Nurbs, surf: SurfaceOut): number {
    let gap = 0;
    for (const p of c.controls) {
        const [u, v] = surf.invert(p, null);
        gap = Math.max(gap, surf.at(u, v).distanceTo(p));
    }
    return gap;
}

function point2(n: Nurbs, t: number): V2 {
    const p = evalNurbs(n, t);
    return [p.x, p.y];
}

function reverse2(n: Nurbs): Nurbs {
    return reverseNurbs(n);
}

/**
 * Twice the area a loop's trims enclose in (u, v), counterclockwise positive. The run from one trim's end to the
 * next one's start counts too: across a side of the surface that is one point (a pole) no trim is written there
 * yet, and the loop still turns along it.
 * @internal
 */
export function signedArea(trims: readonly { curve: Nurbs }[]): number {
    let a = 0;
    let prev = point2(trims[trims.length - 1].curve, 1);
    for (const t of trims) {
        const n = Math.max(16, 4 * t.curve.controls.length);
        for (let k = 0; k <= n; k++) {
            const q = point2(t.curve, k / n);
            a += prev[0] * q[1] - q[0] * prev[1];
            prev = q;
        }
    }
    return a;
}

/** A Rhino NURBS curve (3D, or 2D for a trim) from a kernel one: knots without the first and last, homogeneous controls. */
function nurbsCurve(rh: any, n: Nurbs, dimension: 2 | 3): any {
    const rational = !!n.weights && n.weights.some((w) => w !== 1);
    const c = new rh.NurbsCurve(dimension, rational, n.degree + 1, n.controls.length);
    n.controls.forEach((p, i) => {
        const w = n.weights ? n.weights[i] : 1;
        const z = dimension === 3 ? p.z : 0;
        if (rational) c.points.setPoint(i, { X: p.x * w, Y: p.y * w, Z: z * w, W: w });
        else c.points.setPoint(i, { X: p.x, Y: p.y, Z: z });
    });
    for (let k = 1; k < n.knots.length - 1; k++) c.knots.set(k - 1, n.knots[k]);
    return c;
}

function validity(brep: any): [boolean, string] {
    for (const check of ['isValidTopology', 'isValidGeometry', 'isValidTolerancesAndFlags'] as const) {
        const r = brep[check]();
        const [ok, log] = Array.isArray(r) ? r : [r, ''];
        if (!ok) return [false, `${check}: ${log}`];
    }
    return [true, ''];
}

/**

 * The ledger of a `.3dm` write.

 * @internal

 */
export function threeDmWriteLedger(s: ThreeDmWriteSummary): LedgerEntry[] {
    const L: LedgerEntry[] = [];
    // A face fitted to a mesh, or a mesh's facet, is written exactly as the model holds it,
    // but its surface is not the geometry the mesh was made from, so it is not counted as exact.
    const exact = s.faces.exact - s.sourced.fitted - s.sourced.faceted;
    if (exact > 0) L.push(entry({ effect: 'kept', subject: 'faces', count: exact, reversible: 'exact', detail: sentences(say('ledger.write.exact-surfaces')) }));
    if (s.sourced.fitted > 0) {
        L.push(entry({
            effect: 'changed', subject: 'faces', count: s.sourced.fitted, reversible: 'none',
            detail: sentences(s.sourced.fittedGap > 0 ? say('ledger.write.fitted-before', { gap: s.sourced.fittedGap }) : say('ledger.write.fitted-before#no-gap')),
        }));
    }
    if (s.meshFaces > 0) L.push(entry({ effect: 'changed', subject: 'faces', count: s.meshFaces, reversible: 'none', detail: sentences(say('ledger.write.3dm-meshes')) }));
    if (s.sourced.faceted > 0) L.push(entry({ effect: 'changed', subject: 'faces', count: s.sourced.faceted, reversible: 'none', detail: sentences(say('ledger.write.mesh-facets')) }));
    if (s.faces.fitted > 0) {
        L.push(entry({
            effect: 'changed', subject: 'faces', count: s.faces.fitted, reversible: 'from-source',
            detail: sentences(say('ledger.write.fitted-surfaces', { tolerance: s.tolerance, worst: s.worstFit })),
        }));
    }
    if (s.split > 0) L.push(entry({ effect: 'changed', subject: 'faces', count: s.split, reversible: 'none', detail: sentences(say('ledger.write.3dm-bent-split')) }));
    if (s.bent > 0) L.push(entry({ effect: 'changed', subject: 'faces', count: s.bent, reversible: 'none', detail: sentences(say('ledger.write.3dm-bent-faces', { gap: s.worstTrim })) }));
    const refused = s.refused.reduce((n, r) => n + r.faces, 0);
    if (refused > 0) {
        L.push(entry({ effect: 'lost', subject: 'faces', count: refused, reversible: 'from-source', detail: sentences(say('ledger.write.3dm-brep-refused', { why: s.refused[0].why })) }));
    }
    const skipped = s.faces.skipped - refused;
    if (skipped > 0) L.push(entry({ effect: 'lost', subject: 'faces', count: skipped, reversible: 'from-source', detail: sentences(say('ledger.write.faces-left-out')) }));
    const exactEdges = s.edges.exact - s.sourced.edges;
    if (exactEdges > 0) L.push(entry({ effect: 'kept', subject: 'edges', count: exactEdges, reversible: 'exact', detail: sentences(say('ledger.write.exact-curves')) }));
    if (s.sourced.edges > 0) L.push(entry({ effect: 'changed', subject: 'edges', count: s.sourced.edges, reversible: 'none', detail: sentences(say('ledger.write.mesh-edges')) }));
    if (s.edges.fitted > 0) L.push(entry({ effect: 'changed', subject: 'edges', count: s.edges.fitted, reversible: 'from-source', detail: sentences(say('ledger.write.fitted-curves', { tolerance: s.tolerance })) }));
    if (s.edges.sampled > 0) L.push(entry({ effect: 'changed', subject: 'edges', count: s.edges.sampled, reversible: 'from-source', detail: sentences(say('ledger.write.sampled-curves')) }));
    if (s.wires > 0) L.push(entry({ effect: 'lost', subject: 'edges', count: s.wires, reversible: 'from-source', detail: sentences(say('ledger.write.3dm-wires')) }));
    L.push(entry({ effect: 'kept', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.write.units', { unit: `term.unit-${s.units}` })) }));
    return L;
}
