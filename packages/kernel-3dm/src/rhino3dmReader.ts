/**
 * Rhino `.3dm` → ImportIR through rhino3dm (MIT; McNeel's openNURBS
 * bindings, github.com/mcneel/rhino3dm). ADR-067, amended 2026-10-17:
 * import now, export deferred.
 *
 * rhino3dm is a reviewed dependency, so it runs in the page
 * rather than in the QuickJS sandbox, and its output goes through the
 * oracle and the kernel builder like any reader's.
 *
 * What becomes a face:
 * - A planar Brep face is held exactly: one IR face with its holes, its
 *   boundary the face's own edges. A curved edge comes in as straight
 *   segments (ImportIR carries polygons).
 * - A curved face is held exactly when it is an untrimmed NURBS face of
 *   degree 3 or less (raised to 3 × 3, exactly), with no side collapsed
 *   to a pole (ADR-035 Phase 5), and so is every other curved face of its
 *   Brep. A Brep of one open such face goes into the IR as an
 *   `ImportSurfaceFace`, standing free; any other such Brep as an
 *   `ImportShell` ("Sew and trim";
 *   `brepShell.ts`): its faces on its own edges, each NURBS face's
 *   edges its surface's boundary, a surface closed on itself cut in two
 *   along the middle. The kernel builds it as one shell (`buildBrepShell`).
 * - Every other curved Brep face is tessellated, and the stats say why it
 *   was not held exactly (`ExactRefusal`); so is every face of its Brep,
 *   never half of one. The facets come from the
 *   render mesh Rhino saved with the face when there is one, and
 *   otherwise from sampling the surface over its trim here (rhino3dm has
 *   no Brep mesher, and does not expose the trim's uv curves: the edges
 *   are pulled back onto the surface).
 * - A Mesh object comes in as its triangles (each quad split in two).
 *
 * Neighboring faces share their edge's samples exactly (the render
 * meshes' own points on the edge where a face beside it has one), so a
 * closed Brep comes in closed.
 *
 * Each Rhino object becomes a definition placed once; a block definition
 * becomes one definition holding its members, and every placement of it,
 * at any depth, becomes one IR instance with its composed transform.
 *
 * Coordinates stay in the unit the file states (`ModelUnitSystem`), or
 * the nearest unit ImportIR has, scaled; a file with no unit is read as
 * millimeters and says so.
 * @internal
 */


import type { UvPoint } from '@commonplace-technologies/kernel/internal';
import type { AdapterLedgerEntry } from '@commonplace-technologies/kernel/internal';
import { say, sentences, weldPoints } from '@commonplace-technologies/kernel/internal';
import { type ImportNurbsCurve } from '@commonplace-technologies/kernel/internal';
import { assembleShell, type ShellEdgeCurve } from '@commonplace-technologies/kernel/internal';
import { loadRhino3dm } from './rhino3dmLoad';
import { damagedChunkAt, readMemoryCap, withMemoryCap } from './rhino3dmGuard';
import { modernModule } from './rhino3dmModern';
import { readOnBrepTrimTable, type OnBrepTrimTable } from './openNurbsBrepTrims';
import type { ImportDefinition, ImportShell, ImportSurfaceFace, ImportFace, ImportInstance, ImportIR, ImportLengthUnit, Vec3 } from '@commonplace-technologies/kernel/internal';
import { APPROXIMATION_REL, PARAM_RESOLUTION } from '@commonplace-technologies/kernel/internal';
import { IO_LENGTH_FLOOR, RHINO_DEFAULT_ABSOLUTE_TOLERANCE, RHINO_RENDER_MESH_ON_EDGE_REL } from '@commonplace-technologies/kernel/internal';
import { UNITS, deleteQuietly, dist, dot, listOf, norm, readLayers, segmentDistance, sub, v3 } from './rhino3dmTypes';
import type { FaceLoop, LoopPoint, RAttributes, RBrep, RCurve, RGeometry, RInstanceDefinition, RMesh, RNurbsCurve, RSurface, Rhino3dmModule, RhinoFile3dm } from './rhino3dmTypes';
import { exactFace, freeSurface } from './rhino3dmExactFace';
import type { ExactFace } from './rhino3dmExactFace';
import { gridFacets, placeOnSurface } from './rhino3dmSampledFace';
import type { Placed } from './rhino3dmSampledFace';

// ── reading one Brep ────────────────────────────────────────────────────

/**
 * Counts of how the faces came in.
 * @internal
 */
export interface ThreeDmCounts {
    /** Brep faces in the objects read (extrusions and surfaces included). */
    readonly brepFaces: number;
    /** Planar faces held exactly. */
    readonly planarFaces: number;
    /** Curved faces from the file's own render mesh. */
    readonly curvedFromMesh: number;
    /** Curved faces with no render mesh, sampled here. */
    readonly curvedSampled: number;
    /** Curved faces that could not be sampled, left out. */
    readonly curvedLeftOut: number;
    /** Mesh-object faces (triangles and quads) read. */
    readonly meshFaces: number;
    /** IR facets written for curved faces and meshes. */
    readonly facets: number;
    /** Facets narrower than the tolerance, collapsed. */
    readonly collapsedFacets: number;
    /** Curved edges bounding a planar face, written as straight segments. */
    readonly curvedEdgesOnPlanarFaces: number;
    /** Curved faces held exactly, as NURBS faces (ADR-035 Phase 5). */
    readonly exactNurbs: number;
    /** Of those, faces of Breps that came in as one shell of exact faces (flat ones included in `planarFaces`). */
    readonly shellNurbs: number;
    /** Breps that came in as one exact shell. */
    readonly shells: number;
    /** Faces whose surface closes on itself, cut in two (or four) to come in exact. */
    readonly cutClosed: number;
    /** Of the exact faces, trimmed ones, bounded by their trim curves ("Sew and trim", part 2). */
    readonly trimmedNurbs: number;
    /** Curved faces not held exactly, by the first reason that ruled it out. */
    readonly notExact: Readonly<Record<'degree' | 'trimmed' | 'pole' | 'periodic' | 'inexact' | 'trim-curve' | 'neighbor' | 'unjoined', number>>;
}

/**
 * {@link ThreeDmCounts} as the reader fills them in.
 * @internal
 */
export type ThreeDmStats = { -readonly [K in keyof ThreeDmCounts]: K extends 'notExact' ? Record<ExactRefusal, number> : ThreeDmCounts[K] };

/**
 * Why a curved face was not held exactly as a NURBS face. The first four
 * are the face's own, in the order they are tested; the last two are its
 * Brep's (a Brep comes in whole, all exact or all facets, never half-sewn):
 * - `degree`: its surface is of degree above 11 in a direction (or has no
 *   NURBS form); one of degree 3 or less is raised to 3 × 3, exactly, and
 *   one above 3 is held at its own degrees, by its trims (ADR-127);
 * - `trimmed`: it is trimmed (its boundary not the surface's own, or it
 *   has holes) on a surface closed in both directions (a torus); a
 *   trimmed face on an open surface is held, with its trim curves ("Sew
 *   and trim", part 2), and one on a surface closed in one direction is
 *   cut across it into two (`rhino3dmSeamCut.ts`);
 * - `pole`: a `u`-side of its surface is one point (a pole on a `v`-side
 *   is held: the face comes in by its trims, the pole a vertex between
 *   two of them), or a pole's controls are not one point;
 * - `periodic`: its surface could not be clamped to the kernel's knots;
 * - `inexact`: its NURBS form strays from the surface itself;
 * - `trim-curve`: it is trimmed, and a trim curve was not read exactly
 *   (a loop or trim of a kind not read, a curve of degree above 3, or a
 *   trim off the parameter lines of a surface whose NURBS form is not an
 *   affine map of its parameters in each direction);
 * - `neighbor`: it could be exact, but another face of its Brep could
 *   not, and a NURBS face is not joined to facets;
 * - `unjoined`: every face of its Brep could be exact, but the Brep did
 *   not read as one oriented shell of them (`assembleShell`).
 * A surface closed on itself is no longer a refusal: its face is cut
 * along the middle of each closed direction into faces that are not.
 * @internal
 */
export type ExactRefusal = 'degree' | 'trimmed' | 'pole' | 'periodic' | 'inexact' | 'trim-curve' | 'neighbor' | 'unjoined';

const EXACT_REFUSALS: ExactRefusal[] = ['degree', 'trimmed', 'pole', 'periodic', 'inexact', 'trim-curve', 'neighbor', 'unjoined'];

function newStats(): ThreeDmStats {
    return {
        brepFaces: 0, planarFaces: 0, curvedFromMesh: 0, curvedSampled: 0, curvedLeftOut: 0,
        meshFaces: 0, facets: 0, collapsedFacets: 0, curvedEdgesOnPlanarFaces: 0,
        exactNurbs: 0, shellNurbs: 0, shells: 0, cutClosed: 0, trimmedNurbs: 0,
        notExact: Object.fromEntries(EXACT_REFUSALS.map((r) => [r, 0])) as Record<ExactRefusal, number>,
    };
}

interface Ctx {
    rh: Rhino3dmModule;
    /** The file's absolute tolerance, in file units. */
    tol: number;
    /** File units → IR units. */
    k: number;
    stats: ThreeDmStats;
    /** Faces that are facets of a tessellation (not a Rhino face of their own). */
    facets: Set<ImportFace>;
}

/** What one Brep or mesh comes in as, in file units. */
interface ReadFaces { faces: ImportFace[]; surfaces: ImportSurfaceFace[]; shells: ImportShell[] }

/** A point of a face's loop: its edge, and its index among that edge's samples (edge direction). */

/** The faces of one Brep, in file units (scaled at the end). */
function readBrep(brep: RBrep, ctx: Ctx): ReadFaces {
    const { rh, tol } = ctx;
    const faces = listOf(brep.faces());
    const edges = listOf(brep.edges());
    const verts = listOf(brep.vertices()).map((v) => v3(v.location));
    const OUTER = rh.BrepLoopType.Outer.value, INNER = rh.BrepLoopType.Inner.value;

    let extent = 0;
    for (const p of verts) extent = Math.max(extent, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));

    const info = faces.map((f) => {
        const srf = f.underlyingSurface();
        let meshPts: Vec3[] | null = null, meshTris: number[][] | null = null;
        const mesh = f.getMesh(rh.MeshType.Render);
        if (mesh) {
            const vs = mesh.vertices();
            meshPts = [];
            for (let i = 0; i < vs.count; i++) meshPts.push(v3(vs.point3dAt(i)));
            meshTris = [];
            for (const q of listOf(mesh.faces())) {
                meshTris.push([q[0], q[1], q[2]]);
                if (q[3] !== q[2]) meshTris.push([q[0], q[2], q[3]]);
            }
            if (meshTris.length === 0) { meshPts = null; meshTris = null; }
            for (const p of meshPts ?? []) extent = Math.max(extent, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
        }
        const loops = listOf(f.loops)
            .filter((l) => l.loopType.value === OUTER || l.loopType.value === INNER)
            .map((l) => ({ outer: l.loopType.value === OUTER, trims: listOf(l.trims).map((t) => ({ edge: t.edgeIndex, rev: t.isReversed, sv: t.startVertexIndex, ev: t.endVertexIndex })) }));
        let planar = false;
        try { planar = srf.isPlanar(tol); } catch { planar = false; }
        return { reversed: f.orientationIsReversed, srf, meshPts, meshTris, loops, planar };
    });

    // A render mesh is float: a point of it on an edge is within float precision, not within the file's tolerance.
    const floatTol = extent * RHINO_RENDER_MESH_ON_EDGE_REL;
    const onTol = Math.max(tol, floatTol);

    // Which faces each edge and vertex bounds; each edge's own direction.
    const edgeFaces = edges.map(() => new Set<number>());
    const vertexFaces = verts.map(() => new Set<number>());
    const edgeEnds: ([number, number] | null)[] = edges.map(() => null);
    info.forEach((fi, i) => {
        for (const l of fi.loops) for (const t of l.trims) {
            if (t.sv >= 0) vertexFaces[t.sv]?.add(i);
            if (t.edge < 0) continue;
            edgeFaces[t.edge]?.add(i);
            if (!edgeEnds[t.edge]) edgeEnds[t.edge] = t.rev ? [t.ev, t.sv] : [t.sv, t.ev];
        }
    });

    // Each vertex where the render meshes put it, so meshed and exact faces meet on one point.
    const canon: Vec3[] = verts.map((p, vi) => {
        let best: Vec3 | null = null, bestD = onTol;
        for (const fi of vertexFaces[vi]) for (const q of info[fi].meshPts ?? []) {
            const d = dist(p, q);
            if (d <= bestD) { bestD = d; best = q; }
        }
        return best ?? p;
    });

    // Each edge's samples, start to end, shared by the faces on both sides.
    const samples = new Map<number, Vec3[]>();
    const curved = new Set<number>();
    const edgeSamples = (ei: number): Vec3[] => {
        const got = samples.get(ei);
        if (got) return got;
        const e = edges[ei];
        const ends = edgeEnds[ei]!;
        const start = canon[ends[0]] ?? v3(e.pointAt(e.domain[0]));
        const end = canon[ends[1]] ?? v3(e.pointAt(e.domain[1]));
        const [t0, t1] = e.domain;
        const linear = e.isLinear();
        if (!linear) curved.add(ei);
        const N = linear ? 1 : 64;
        const dense: Vec3[] = [];
        for (let i = 0; i <= N; i++) dense.push(v3(e.pointAt(t0 + ((t1 - t0) * i) / N)));
        const meshed = [...edgeFaces[ei]].filter((fi) => info[fi].meshPts);
        let out: Vec3[];
        if (meshed.length) {
            // The render meshes' own points on this edge.
            let sag = 0;
            if (!linear) for (let i = 0; i < N; i++) {
                const mid = e.pointAt(t0 + ((t1 - t0) * (i + 0.5)) / N);
                sag = Math.max(sag, segmentDistance(mid, dense[i], dense[i + 1])[0]);
            }
            const found: { t: number; p: Vec3 }[] = [];
            const seen = new Set<Vec3>();
            for (const fi of meshed) for (const q of info[fi].meshPts!) {
                if (seen.has(q)) continue;
                seen.add(q);
                let best = Infinity, bi = 0, bs = 0;
                for (let i = 0; i < N; i++) {
                    const [d, s] = segmentDistance(q, dense[i], dense[i + 1]);
                    if (d < best) { best = d; bi = i; bs = s; }
                }
                if (best > onTol + 1.5 * sag) continue;
                let t = t0 + ((t1 - t0) * (bi + bs)) / N;
                if (!linear) {
                    // Refine on the curve itself.
                    let a = t0 + ((t1 - t0) * Math.max(0, bi - 1)) / N, b = t0 + ((t1 - t0) * Math.min(N, bi + 2)) / N;
                    for (let it = 0; it < 40; it++) {
                        const m1 = a + (b - a) / 3, m2 = b - (b - a) / 3;
                        if (dist(e.pointAt(m1), q) < dist(e.pointAt(m2), q)) b = m2; else a = m1;
                    }
                    t = (a + b) / 2;
                    if (dist(e.pointAt(t), q) > onTol) continue;
                }
                if (dist(q, start) <= onTol || dist(q, end) <= onTol) continue;
                found.push({ t, p: q });
            }
            found.sort((x, y) => x.t - y.t);
            out = [start];
            for (const f of found) if (dist(f.p, out[out.length - 1]) > onTol) out.push(f.p);
            if (out.length > 1 && dist(out[out.length - 1], end) <= onTol) out.pop();
            out.push(end);
        } else if (linear) {
            out = [start, end];
        } else {
            // Sampled here: one segment per 10 degrees the edge turns.
            let turn = 0;
            for (let i = 1; i < N; i++) {
                const a = sub(dense[i], dense[i - 1]), b = sub(dense[i + 1], dense[i]);
                const la = norm(a), lb = norm(b);
                if (la > 0 && lb > 0) turn += Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (la * lb))));
            }
            const n = Math.max(2, Math.min(256, Math.ceil(turn / (Math.PI / 18))));
            out = [start];
            for (let i = 1; i < n; i++) out.push(v3(e.pointAt(t0 + ((t1 - t0) * i) / n)));
            out.push(end);
        }
        samples.set(ei, out);
        return out;
    };

    // Each face's loops, from the shared edge samples.
    const faceLoops: FaceLoop[][] = info.map((fi) => fi.loops.map((l) => {
        const points: LoopPoint[] = [];
        const curvedEdges: number[] = [];
        l.trims.forEach((t, ti) => {
            if (t.edge < 0 || !edgeEnds[t.edge]) {
                // A singular trim: the surface's pole, one point in space.
                const p = t.sv >= 0 ? canon[t.sv] : points[points.length - 1]?.p;
                if (p) points.push({ p, singular: true, trimStart: true, trim: ti, edge: -1, k: -1, rev: false });
                return;
            }
            const s = edgeSamples(t.edge);
            if (curved.has(t.edge)) curvedEdges.push(t.edge);
            for (let i = 0; i < s.length - 1; i++) {
                const k = t.rev ? s.length - 1 - i : i;
                points.push({ p: s[k], singular: false, trimStart: i === 0, trim: ti, edge: t.edge, k, rev: t.rev });
            }
        });
        return { outer: l.outer, points, curvedEdges };
    }).filter((l) => l.points.length > 0));

    // Which faces are flat, and which curved ones could be held exactly. A face is read flat only where its
    // edges lie in one plane to float precision: edges that stray further from a flat surface, within their
    // own tolerance, keep it as a NURBS plane with tolerant trims. Flattened, it would be bent, and
    // a file's one tolerance can be raised far past a small body's size by another body's loose edges.
    const planarOk = info.map((fi, i) => {
        const loops = faceLoops[i];
        if (!fi.planar || loops.length === 0) return false;
        return !!planarFace(loops, Math.max(0, loops.findIndex((l) => l.outer)), fi.reversed, floatTol);
    });
    const curvedFaces = info.map((_, i) => i).filter((i) => !planarOk[i]);
    // The trim table, read from the Brep's archive the first time a trimmed face asks.
    let table: OnBrepTrimTable | null | undefined;
    const trims = (): OnBrepTrimTable | null => {
        if (table === undefined) {
            table = null;
            try {
                const e = brep.encode?.();
                if (e) table = readOnBrepTrimTable(base64Bytes(e.data), e.archive3dm);
            } catch { table = null; }
        }
        return table;
    };
    const loopKinds = { outer: OUTER, inner: INNER };
    const exact = info.map((fi, i) => (planarOk[i] || faceLoops[i].length === 0 ? null : exactFace(brep, faces[i], i, fi.srf, faces.length === 1, tol, trims, loopKinds)));

    /** The Brep as polygons and facets: flat faces exactly, curved ones from their render mesh or sampled. */
    const facetBrep = (stats: ThreeDmStats): ImportFace[] => {
        // How each face comes in.
        type Mode = { kind: 'planar' } | { kind: 'mesh' } | { kind: 'sample'; placed: Placed } | { kind: 'none' };
        const modes: Mode[] = info.map((fi, i): Mode => {
            const loops = faceLoops[i];
            if (loops.length === 0) return { kind: 'none' };
            if (planarOk[i]) return { kind: 'planar' };
            if (fi.meshPts && fi.meshTris) return { kind: 'mesh' };
            const outerIdx = Math.max(0, loops.findIndex((l) => l.outer));
            const placed = placeOnSurface(fi.srf, loops, outerIdx, tol, onTol);
            return placed ? { kind: 'sample', placed } : { kind: 'none' };
        });

        // Where a sampled face's cell lines cross its boundary, the edge gets a
        // point, for the faces on both sides of it, so they still meet point
        // for point. Keyed by edge and the sample the segment starts at, in the
        // edge's own direction.
        const inserts = new Map<string, { f: number; p: Vec3 }[]>();
        modes.forEach((m, fi) => {
            if (m.kind !== 'sample') return;
            faceLoops[fi].forEach((loop, li) => {
                const uv = m.placed.uvLoops[li];
                for (let i = 0; i < loop.points.length; i++) {
                    const q = loop.points[i];
                    if (q.singular) continue;
                    const a = m.placed.norm(uv[i]), b = m.placed.norm(uv[(i + 1) % uv.length]);
                    const fs: number[] = [];
                    const cross = (pa: number, pb: number, n: number) => {
                        if (pa === pb) return;
                        for (let g = 1; g < n; g++) {
                            const f = (g / n - pa) / (pb - pa);
                            if (f > PARAM_RESOLUTION && f < 1 - PARAM_RESOLUTION) fs.push(f);
                        }
                    };
                    cross(a[0], b[0], m.placed.nu);
                    cross(a[1], b[1], m.placed.nv);
                    if (!fs.length) continue;
                    const s = edgeSamples(q.edge);
                    const lower = q.rev ? q.k - 1 : q.k;
                    if (lower < 0 || lower + 1 >= s.length) continue;
                    const key = `${q.edge}:${lower}`;
                    const list = inserts.get(key) ?? [];
                    for (const f of fs) {
                        const fe = q.rev ? 1 - f : f;
                        if (list.some((x) => Math.abs(x.f - fe) < PARAM_RESOLUTION)) continue;
                        const A = s[lower], B = s[lower + 1];
                        list.push({ f: fe, p: [A[0] + (B[0] - A[0]) * fe, A[1] + (B[1] - A[1]) * fe, A[2] + (B[2] - A[2]) * fe] });
                    }
                    list.sort((x, y) => x.f - y.f);
                    inserts.set(key, list);
                }
            });
        });
        /** A loop with the inserted points, each with its (u, v) when the face was placed. */
        const expand = (loop: FaceLoop, uv?: UvPoint[]): { pts: Vec3[]; uv: UvPoint[] } => {
            const pts: Vec3[] = [], uvOut: UvPoint[] = [];
            loop.points.forEach((q, i) => {
                pts.push(q.p);
                if (uv) uvOut.push(uv[i]);
                if (q.singular) return;
                const list = inserts.get(`${q.edge}:${q.rev ? q.k - 1 : q.k}`);
                if (!list) return;
                const ordered = q.rev ? [...list].reverse() : list;
                for (const x of ordered) {
                    pts.push(x.p);
                    if (uv) {
                        const f = q.rev ? 1 - x.f : x.f, a = uv[i], b = uv[(i + 1) % uv.length];
                        uvOut.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
                    }
                }
            });
            return { pts, uv: uvOut };
        };

        const out: ImportFace[] = [];
        info.forEach((fi, i) => {
            stats.brepFaces++;
            const m = modes[i], loops = faceLoops[i];
            const outerIdx = Math.max(0, loops.findIndex((l) => l.outer));
            if (m.kind === 'planar') {
                const pts = loops.map((l) => expand(l).pts);
                const orient = (l: Vec3[]) => (fi.reversed ? [...l].reverse() : l);
                const holes = pts.filter((l, k) => k !== outerIdx && l.length >= 3).map(orient);
                out.push({ outer: orient(pts[outerIdx]), ...(holes.length ? { holes } : {}) });
                stats.planarFaces++;
                stats.curvedEdgesOnPlanarFaces += new Set(loops.flatMap((l) => l.curvedEdges)).size;
            } else if (m.kind === 'mesh') {
                for (const [a, b, c] of fi.meshTris!) {
                    const f: ImportFace = { outer: [fi.meshPts![a], fi.meshPts![b], fi.meshPts![c]] };
                    ctx.facets.add(f);
                    out.push(f);
                }
                stats.curvedFromMesh++;
            } else if (m.kind === 'sample') {
                const rings = loops.map((l, li) => expand(l, m.placed.uvLoops[li]));
                const tris = gridFacets(m.placed, rings, outerIdx, fi.reversed);
                if (!tris) { stats.curvedLeftOut++; return; }
                for (const t of tris) { const f: ImportFace = { outer: t }; ctx.facets.add(f); out.push(f); }
                stats.curvedSampled++;
            } else {
                stats.curvedLeftOut++;
            }
        });
        return out;
    };

    const capable = curvedFaces.filter((i) => exact[i] && typeof exact[i] !== 'string');
    if (curvedFaces.length && capable.length === curvedFaces.length) {
        const ex = capable.map((i) => exact[i] as ExactFace);
        if (faces.length === 1 && !ex[0].closedU && !ex[0].closedV && !ex[0].trimChains) {
            // One open face: a NURBS face standing free.
            ctx.stats.brepFaces++;
            ctx.stats.exactNurbs++;
            return { faces: [], surfaces: [freeSurface(ex[0], info[0].reversed)], shells: [] };
        }
        const assembled = assembleShell({
            faces: info.map((fi, i) => {
                const e = exact[i];
                const base = { reversed: fi.reversed, loops: fi.loops.map((l) => ({ outer: l.outer, trims: l.trims })) };
                return e && typeof e !== 'string'
                    ? { ...base, nurbs: e.nurbs, closedU: e.closedU, closedV: e.closedV, at: e.at, ...(e.trimChains ? { trimChains: e.trimChains } : {}) }
                    : base;
            }),
            edges: ex.some((e) => e.trimChains) ? withNurbs(edges, info.map((_, i) => !!(exact[i] as ExactFace | null)?.trimChains), info) : edges,
            edgeEnds, vertices: verts, tol, fitTol: Math.max(10 * onTol, 10 * tol),
        });
        if (assembled) {
            const scratch = newStats();
            const fallback = facetBrep(scratch);
            const s = ctx.stats;
            s.brepFaces += faces.length;
            s.planarFaces += faces.length - curvedFaces.length;
            s.exactNurbs += curvedFaces.length;
            s.shellNurbs += curvedFaces.length;
            s.shells++;
            s.cutClosed += ex.filter((e) => e.closedU || e.closedV).length;
            s.trimmedNurbs += ex.filter((e) => e.trimChains).length;
            s.curvedEdgesOnPlanarFaces += assembled.segmentedCurvedEdges;
            return { faces: [], surfaces: [], shells: [{ ...assembled.shell, fallback }] };
        }
        ctx.stats.notExact.unjoined += curvedFaces.length;
    } else {
        for (const i of curvedFaces) {
            const e = exact[i];
            if (e === null) continue;
            ctx.stats.notExact[typeof e === 'string' ? e : 'neighbor']++;
        }
    }
    return { faces: facetBrep(ctx.stats), surfaces: [], shells: [] };
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64 → bytes, decoded here: the kernel's hosts need not have `atob`. */
function base64Bytes(b64: string): Uint8Array {
    const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
    const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
    let bits = 0, n = 0, k = 0;
    for (let i = 0; i < clean.length; i++) {
        bits = (bits << 6) | BASE64.indexOf(clean[i]);
        n += 6;
        if (n >= 8) { n -= 8; out[k++] = (bits >> n) & 0xff; }
    }
    return out.subarray(0, k);
}

/** An edge's NURBS form, in file units over its own domain; `null` when it has none. */
function edgeNurbs(c: RCurve): ImportNurbsCurve | null {
    let n: RNurbsCurve | null | undefined;
    try { n = c.toNurbsCurve?.(); } catch { n = null; }
    if (!n) return null;
    try {
        const pts = listOf(n.points()), k = listOf(n.knots());
        if (!pts.length || !k.length) return null;
        return {
            degree: n.degree,
            knots: [k[0], ...k, k[k.length - 1]],
            // Homogeneous (w·x, w·y, w·z, w).
            controls: pts.map(([x, y, z, w]) => [x / w, y / w, z / w] as Vec3),
            weights: pts.map((q) => q[3]),
        };
    } catch {
        return null;
    } finally {
        deleteQuietly(n);
    }
}

/** The Brep's edges for the shell, each edge of a trimmed face with its NURBS form. */
function withNurbs(edges: RCurve[], trimmed: boolean[], info: { loops: { trims: { edge: number }[] }[] }[]): ShellEdgeCurve[] {
    const need = new Set<number>();
    info.forEach((fi, i) => { if (trimmed[i]) for (const l of fi.loops) for (const t of l.trims) need.add(t.edge); });
    return edges.map((e, i) => (need.has(i) && !e.isLinear()
        ? { domain: e.domain, pointAt: (t: number) => e.pointAt(t), isLinear: () => false, nurbs: edgeNurbs(e) }
        : e));
}

/** A planar face's loops as one IR face, or null when they do not lie in one plane. */
function planarFace(loops: FaceLoop[], outerIdx: number, reversed: boolean, tol: number): ImportFace | null {
    const pts = loops.map((l) => l.points.map((q) => q.p));
    const outer = pts[outerIdx];
    if (outer.length < 3) return null;
    // Newell normal and centroid of the outer loop.
    let nx = 0, ny = 0, nz = 0;
    const c: Vec3 = [0, 0, 0];
    for (let i = 0; i < outer.length; i++) {
        const a = outer[i], b = outer[(i + 1) % outer.length];
        nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]);
        c[0] += a[0] / outer.length; c[1] += a[1] / outer.length; c[2] += a[2] / outer.length;
    }
    const nl = Math.hypot(nx, ny, nz);
    if (nl === 0) return null;
    const n: Vec3 = [nx / nl, ny / nl, nz / nl];
    for (const l of pts) for (const p of l) if (Math.abs(dot(sub(p, c), n)) > tol) return null;
    const orient = (l: Vec3[]) => (reversed ? [...l].reverse() : l);
    const holes = pts.filter((_, i) => i !== outerIdx && pts[i].length >= 3).map(orient);
    return { outer: orient(outer), ...(holes.length ? { holes } : {}) };
}

// ── meshes ──────────────────────────────────────────────────────────────

function readMesh(mesh: RMesh, ctx: Ctx): ReadFaces {
    const vs = mesh.vertices();
    const pts: Vec3[] = [];
    for (let i = 0; i < vs.count; i++) pts.push(v3(vs.point3dAt(i)));
    const out: ImportFace[] = [];
    for (const q of listOf(mesh.faces())) {
        ctx.stats.meshFaces++;
        const tris = q[3] !== q[2] ? [[q[0], q[1], q[2]], [q[0], q[2], q[3]]] : [[q[0], q[1], q[2]]];
        for (const [a, b, c] of tris) {
            if (a === b || b === c || a === c || !pts[a] || !pts[b] || !pts[c]) continue;
            const f: ImportFace = { outer: [pts[a], pts[b], pts[c]] };
            ctx.facets.add(f);
            out.push(f);
        }
    }
    return { faces: out, surfaces: [], shells: [] };
}

// ── the whole file ──────────────────────────────────────────────────────

/** Placement depth past which a block is assumed to contain itself. */
const MAX_DEPTH = 64;

function multiply(a: readonly number[], b: readonly number[]): number[] {
    const r = new Array<number>(16).fill(0);
    for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += a[k * 4 + row] * b[c * 4 + k];
        r[c * 4 + row] = s;
    }
    return r;
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/**
 * Rhino's 4×4 (`m<row><column>`) as a column-major array, its translation
 * scaled from file units to IR units.
 */
function xformToColumnMajor(x: Record<string, number>, k: number): number[] {
    const m = (r: number, c: number) => Number(x[`m${r}${c}`]);
    return [
        m(0, 0), m(1, 0), m(2, 0), m(3, 0),
        m(0, 1), m(1, 1), m(2, 1), m(3, 1),
        m(0, 2), m(1, 2), m(2, 2), m(3, 2),
        m(0, 3) * k, m(1, 3) * k, m(2, 3) * k, m(3, 3),
    ];
}

/**
 * What a `.3dm` read gives the importer: the IR, the tolerance the oracle
 * should judge it by (IR units), and how its faces came in.
 * @internal
 */
export interface ThreeDmRead {
    ir: ImportIR;
    absoluteTolerance: number;
    stats: ThreeDmStats;
}

/**
 * Read a parsed `.3dm` into an ImportIR. Frees nothing it did not make;
 * the caller owns `file`.
 * @internal
 */
export function rhinoFileToImportIR(file: RhinoFile3dm, rh: Rhino3dmModule): ThreeDmRead {
    const settings = file.settings();
    const typeName = new Map<number, string>();
    for (const [k, v] of Object.entries(rh.ObjectType)) if (v && typeof v.value === 'number') typeName.set(v.value, k);
    let unitName = 'None';
    for (const [k, v] of Object.entries(rh.UnitSystem)) if (v && v.value === settings.modelUnitSystem?.value) unitName = k;
    const mapped = UNITS[unitName];
    const [unit, k] = mapped ?? (['mm', 1] as [ImportLengthUnit, number]);
    const basis = mapped
        ? (mapped[1] === 1 ? `the file states ${mapped[2]}` : `the file states ${mapped[2]}, written as ${unit}`)
        : `the file states no unit (${unitName}); millimeters assumed, Rhino's usual unit`;
    const fileTol = settings.modelAbsoluteTolerance > 0 ? settings.modelAbsoluteTolerance : RHINO_DEFAULT_ABSOLUTE_TOLERANCE;

    const stats = newStats();
    const ctx: Ctx = { rh, tol: fileTol, k, stats, facets: new Set() };
    const counts = { subd: 0, curves: 0, points: 0, text: 0, hatches: 0, lights: 0, other: 0, failed: 0, hidden: 0 };

    /** One object's faces in file units, or null when it is not geometry this reader builds. */
    const facesOf = (g: RGeometry): ReadFaces | null => {
        const t = typeName.get(g.objectType.value) ?? 'None';
        try {
            switch (t) {
                case 'Brep': return readBrep(g as unknown as RBrep, ctx);
                case 'Extrusion': {
                    const b = (g as unknown as { toBrep(split: boolean): RBrep | null }).toBrep(true);
                    if (!b) { counts.failed++; return null; }
                    try { return readBrep(b, ctx); } finally { deleteQuietly(b); }
                }
                case 'Surface': {
                    const b = rh.Brep.createFromSurface(g as unknown as RSurface);
                    if (!b) { counts.failed++; return null; }
                    try { return readBrep(b, ctx); } finally { deleteQuietly(b); }
                }
                case 'Mesh': return readMesh(g as unknown as RMesh, ctx);
                case 'SubD': counts.subd++; return null;
                case 'Curve': counts.curves++; return null;
                case 'Point': case 'PointSet': counts.points++; return null;
                case 'Annotation': case 'TextDot': counts.text++; return null;
                case 'Hatch': counts.hatches++; return null;
                case 'Light': counts.lights++; return null;
                case 'InstanceReference': return null;
                default: counts.other++; return null;
            }
        } catch {
            counts.failed++;
            return null;
        }
    };

    const scale = (faces: ImportFace[]) => {
        if (k === 1) return faces;
        const s = (p: Vec3): Vec3 => [p[0] * k, p[1] * k, p[2] * k];
        // Shared points stay shared: one scaled copy per point.
        const memo = new Map<Vec3, Vec3>();
        const m = (p: Vec3) => { let q = memo.get(p); if (!q) memo.set(p, (q = s(p))); return q; };
        return faces.map((f) => {
            const g: ImportFace = { outer: f.outer.map(m), ...(f.holes ? { holes: f.holes.map((h) => h.map(m)) } : {}) };
            if (ctx.facets.has(f)) ctx.facets.add(g);
            return g;
        });
    };
    const scaleSurfaces = (surfaces: ImportSurfaceFace[]): ImportSurfaceFace[] => {
        if (k === 1) return surfaces;
        const s = (p: Vec3): Vec3 => [p[0] * k, p[1] * k, p[2] * k];
        return surfaces.map((f) => ({
            nurbs: { ...f.nurbs, controls: f.nurbs.controls.map(s) },
            samples: f.samples.map((q) => ({ uv: q.uv, p: s(q.p) })),
        }));
    };
    const scaleShells = (shells: ImportShell[]): ImportShell[] => {
        const s = (p: Vec3): Vec3 => [p[0] * k, p[1] * k, p[2] * k];
        return shells.map((h) => ({
            vertices: h.vertices.map(s),
            edges: h.edges.map((e) => (e.bezier
                ? { from: e.from, to: e.to, bezier: { controls: e.bezier.controls.map(s) as [Vec3, Vec3, Vec3, Vec3], weights: e.bezier.weights } }
                : { from: e.from, to: e.to })),
            faces: h.faces.map((f) => (f.surface
                ? {
                    loops: f.loops, surface: scaleSurfaces([f.surface])[0],
                    // A trim is in (u, v); only its tolerance is a length.
                    ...(f.trims ? { trims: f.trims.map((l) => l.map((t) => ({ pieces: t.pieces, tolerance: t.tolerance * k }))) } : {}),
                    ...(f.probes ? { probes: f.probes } : {}),
                }
                : { loops: f.loops })),
            fallback: scale(h.fallback),
        }));
    };
    /** A definition's faces and, when it has any, its exact surfaces and shells. */
    const content = (r: ReadFaces) => ({
        faces: scale(r.faces),
        ...(r.surfaces.length ? { surfaces: scaleSurfaces(r.surfaces) } : {}),
        ...(r.shells.length ? { shells: scaleShells(r.shells) } : {}),
    });
    const isEmpty = (r: ReadFaces) => r.faces.length === 0 && r.surfaces.length === 0 && r.shells.length === 0;

    // The layer table, as tags (ADR-128 D7): each layer by its index,
    // nested by its parent's id.
    const layers = readLayers(file);
    const layerOf = (attrs: RAttributes): { layer?: string } =>
        attrs.layerIndex !== undefined && layers.some((l) => l.id === `L${attrs.layerIndex}`) ? { layer: `L${attrs.layerIndex}` } : {};

    const definitions: ImportDefinition[] = [];
    const instances: ImportInstance[] = [];
    const objects = file.objects();
    const typeCount = new Map<string, number>();

    // Top-level objects: each its own definition, placed once.
    for (let i = 0; i < objects.count; i++) {
        const obj = objects.get(i);
        const attrs = obj.attributes();
        if (attrs.isInstanceDefinitionObject) continue;
        const g = obj.geometry();
        if (!g) continue;
        const faces = facesOf(g);
        if (!faces) continue;
        if (!attrs.visible) counts.hidden++;
        const t = typeName.get(g.objectType.value) ?? 'Object';
        typeCount.set(t, (typeCount.get(t) ?? 0) + 1);
        if (isEmpty(faces)) continue;
        definitions.push({ id: `o${i}`, name: attrs.name || `${t} ${typeCount.get(t)}`, ...(attrs.id ? { guid: attrs.id } : {}), ...layerOf(attrs), ...content(faces) });
        // A model-space object stands where it is: one placement, as the other readers give every body.
        instances.push({ definition: `o${i}`, transform: [...IDENTITY], ...(attrs.name ? { name: attrs.name } : {}), ...layerOf(attrs) });
    }

    // Blocks: each definition read once, every placement flattened.
    const idefs = new Map<string, RInstanceDefinition>();
    for (const d of listOf(file.instanceDefinitions())) idefs.set(d.id, d);
    const blockRead = new Map<string, { defId: string | null; nested: { id: string; xform: number[] }[] }>();
    let missing = 0, cycles = 0;
    const readBlock = (id: string) => {
        const got = blockRead.get(id);
        if (got) return got;
        const entry = { defId: null as string | null, nested: [] as { id: string; xform: number[] }[] };
        blockRead.set(id, entry);
        const d = idefs.get(id)!;
        const memberIds = d.getObjectIds();
        const faces: ReadFaces = { faces: [], surfaces: [], shells: [] };
        for (const mid of Array.isArray(memberIds) ? memberIds as string[] : []) {
            const obj = objects.findId(mid);
            const g = obj?.geometry();
            if (!g) continue;
            if (typeName.get(g.objectType.value) === 'InstanceReference') {
                const ref = g as unknown as { parentIdefId: string; xform: Record<string, number> };
                entry.nested.push({ id: ref.parentIdefId, xform: xformToColumnMajor(ref.xform, k) });
                continue;
            }
            const got = facesOf(g);
            // Not `push(...xs)`: a large member overflows the call stack.
            for (const f of got?.faces ?? []) faces.faces.push(f);
            for (const f of got?.surfaces ?? []) faces.surfaces.push(f);
            for (const f of got?.shells ?? []) faces.shells.push(f);
        }
        if (!isEmpty(faces)) {
            entry.defId = `b${definitions.length}`;
            definitions.push({ id: entry.defId, name: d.name || 'Block', ...(d.id ? { guid: d.id } : {}), ...content(faces) });
        }
        return entry;
    };
    const used = new Set<string>();
    // A nested placement takes the layer of the placement it is reached
    // through: the block members' own layers are not read.
    const place = (id: string, world: number[], depth: number, name?: string, layer?: { layer?: string }) => {
        if (!idefs.has(id)) { missing++; return; }
        if (depth >= MAX_DEPTH) { cycles++; return; }
        used.add(id);
        const b = readBlock(id);
        if (b.defId) instances.push({ definition: b.defId, transform: world, ...(name ? { name } : {}), ...layer });
        for (const n of b.nested) place(n.id, multiply(world, n.xform), depth + 1, undefined, layer);
    };
    for (let i = 0; i < objects.count; i++) {
        const obj = objects.get(i);
        const attrs = obj.attributes();
        if (attrs.isInstanceDefinitionObject) continue;
        const g = obj.geometry();
        if (!g || typeName.get(g.objectType.value) !== 'InstanceReference') continue;
        const ref = g as unknown as { parentIdefId: string; xform: Record<string, number> };
        if (!attrs.visible) counts.hidden++;
        place(ref.parentIdefId, multiply(IDENTITY, xformToColumnMajor(ref.xform, k)), 0, attrs.name || undefined, layerOf(attrs));
    }

    // Collapse what is narrower than the tolerance the oracle will judge by,
    // the same way everywhere, so no facet is degenerate and no crack opens:
    // points within it of each other are one, transitively (`weldPoints`).
    const absoluteTolerance = fileTol * k;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const facesOfDef = (d: ImportDefinition) => [...d.faces, ...(d.shells ?? []).flatMap((h) => h.fallback)];
    for (const d of definitions) for (const f of facesOfDef(d)) for (const p of f.outer) for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]);
    }
    const diag = definitions.length ? Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
    const keyTol = Math.max(diag * APPROXIMATION_REL, absoluteTolerance, IO_LENGTH_FLOOR);
    for (const d of definitions) {
        const pts = facesOfDef(d).flatMap((f) => [f.outer, ...(f.holes ?? [])].flat());
        const { rep } = weldPoints(pts.flat(), keyTol);
        const to = new Map<Vec3, Vec3>();
        pts.forEach((p, i) => { if (!to.has(p)) to.set(p, pts[rep[i]]); });
        const snap = (p: Vec3) => to.get(p) ?? p;
        // A shell's fallback is snapped with the definition's faces: built instead of the shell, it joins them.
        const clean = (faces: ImportFace[], count: boolean): ImportFace[] => {
            const kept: ImportFace[] = [];
            for (const f of faces) {
                const isFacet = ctx.facets.has(f);
                const cleanLoop = (l: Vec3[]) => {
                    const sn = l.map(snap);
                    return sn.filter((p, i) => p !== sn[(i + 1) % sn.length]);
                };
                const outer = cleanLoop(f.outer);
                if (isFacet) {
                    if (outer.length < 3) { if (count) stats.collapsedFacets++; continue; }
                    if (count) stats.facets++;
                    // A facet of a tessellation (a mesh object, or a face's render mesh): the builder marks
                    // the faces it makes as a mesh's facets, so a writer does not call them exact.
                    kept.push({ outer, sampled: true });
                    continue;
                }
                const holes = (f.holes ?? []).map(cleanLoop).filter((h) => h.length >= 3);
                kept.push({ outer, ...(holes.length ? { holes } : {}) });
            }
            return kept;
        };
        d.faces = clean(d.faces, true);
        for (const h of d.shells ?? []) h.fallback = clean(h.fallback, false);
    }
    const nonEmpty = definitions.filter((d) => d.faces.length > 0 || (d.surfaces?.length ?? 0) > 0 || (d.shells?.length ?? 0) > 0);
    const keptIds = new Set(nonEmpty.map((d) => d.id));

    const ledger: AdapterLedgerEntry[] = [];
    if (!mapped) {
        ledger.push({ effect: 'assumed', subject: 'units', reversible: 'exact',
            detail: sentences(say('ledger.read.3dm-units-assumed')) });
    } else if (mapped[1] !== 1) {
        ledger.push({ effect: 'changed', subject: 'units', reversible: 'exact',
            detail: sentences(say('ledger.read.3dm-units-scaled', { named: mapped[2], unit: `term.unit-${unit}`, factor: mapped[1] })) });
    }
    if (stats.planarFaces) {
        ledger.push({ effect: 'kept', subject: 'flat faces', count: stats.planarFaces, reversible: 'exact',
            detail: sentences(say('ledger.read.3dm-flat-exact')) });
    }
    if (stats.curvedEdgesOnPlanarFaces) {
        ledger.push({ effect: 'changed', subject: 'curved edges', count: stats.curvedEdgesOnPlanarFaces, reversible: 'from-source',
            detail: sentences(say('ledger.read.3dm-flat-curved-edges')) });
    }
    const free = stats.exactNurbs - stats.shellNurbs;
    if (free) {
        ledger.push({ effect: 'kept', subject: 'curved faces', count: free, reversible: 'exact',
            detail: sentences(say('ledger.read.3dm-nurbs-free')) });
    }
    if (stats.shellNurbs) {
        ledger.push({ effect: 'kept', subject: 'curved faces', count: stats.shellNurbs, reversible: 'exact',
            detail: sentences(say('ledger.read.3dm-nurbs-joined', { objects: stats.shells })) });
    }
    if (stats.trimmedNurbs) {
        ledger.push({ effect: 'kept', subject: 'curved faces', count: stats.trimmedNurbs, reversible: 'exact',
            detail: sentences(say('ledger.read.3dm-nurbs-trimmed')) });
    }
    if (stats.cutClosed) {
        ledger.push({ effect: 'changed', subject: 'curved faces', count: stats.cutClosed, reversible: 'exact',
            detail: sentences(say('ledger.read.3dm-closed-cut')) });
    }
    if (stats.curvedFromMesh) {
        ledger.push({ effect: 'changed', subject: 'curved faces', count: stats.curvedFromMesh, reversible: 'from-source',
            detail: sentences(say('ledger.read.3dm-render-mesh')) });
    }
    if (stats.curvedSampled) {
        ledger.push({ effect: 'changed', subject: 'curved faces', count: stats.curvedSampled, reversible: 'from-source',
            detail: sentences(say('ledger.read.3dm-sampled')) });
    }
    for (const r of EXACT_REFUSALS) {
        if (!stats.notExact[r]) continue;
        ledger.push({ effect: 'changed', subject: 'curved faces', count: stats.notExact[r], reversible: 'from-source',
            detail: sentences(say(`ledger.read.3dm-facets#${r}`)) });
    }
    if (stats.meshFaces) {
        ledger.push({ effect: 'changed', subject: 'mesh faces', count: stats.meshFaces, reversible: 'from-source',
            detail: sentences(say('ledger.read.3dm-mesh-quads')) });
    }
    if (stats.collapsedFacets) {
        ledger.push({ effect: 'changed', subject: 'facets', count: stats.collapsedFacets, reversible: 'from-source',
            detail: sentences(say('ledger.read.3dm-collapsed')) });
    }
    ledger.push({ effect: 'changed', subject: 'objects and blocks', reversible: 'from-source',
        detail: sentences(say('ledger.read.3dm-objects')) });
    if (counts.hidden) ledger.push({ effect: 'changed', subject: 'hidden objects', count: counts.hidden, reversible: 'exact', detail: sentences(say('ledger.read.3dm-hidden')) });

    return {
        ir: {
            irVersion: 1,
            units: { unit, basis },
            format: `Rhino 3DM version ${file.archiveVersion} (rhino3dm)`,
            definitions: nonEmpty,
            instances: instances.filter((i) => keptIds.has(i.definition)),
            notLoaded: [
                { what: 'curved faces that could not be sampled', count: stats.curvedLeftOut },
                { what: 'objects that could not be read', count: counts.failed },
                { what: 'placements of blocks missing from the file', count: missing },
                { what: 'placements nested past the depth limit', count: cycles },
                { what: 'block definitions never placed', count: [...idefs.keys()].filter((id) => !used.has(id)).length },
                { what: 'SubD objects', count: counts.subd },
                { what: 'curves', count: counts.curves },
                { what: 'points', count: counts.points },
                { what: 'texts and dimensions', count: counts.text },
                { what: 'hatches', count: counts.hatches },
                { what: 'lights', count: counts.lights },
                { what: 'other objects', count: counts.other },
                { what: 'materials', count: file.materials().count },
            ],
            ledger,
            ...(layers.length ? { layers } : {}),
        },
        absoluteTolerance,
        stats,
    };
}

/**
 * Read `.3dm` bytes, on a fresh rhino3dm module ({@link loadRhino3dm})
 * dropped afterwards.
 * @internal
 */
export async function readThreeDm(bytes: Uint8Array): Promise<ThreeDmRead> {
    const damaged = damagedChunkAt(bytes);
    if (damaged !== null) throw new ThreeDmDamaged(damaged);
    const rh = modernModule(await loadRhino3dm());
    const cap = readMemoryCap(bytes.length);
    const { value, capped } = withMemoryCap(cap, () => {
        const file = rh.File3dm.fromByteArray(bytes);
        if (!file) return null;
        try {
            return rhinoFileToImportIR(file, rh);
        } catch (e) {
            return e instanceof Error ? e : new Error(String(e));
        } finally {
            deleteQuietly(file);
        }
    });
    if (capped) throw new ThreeDmTooLarge(cap);
    if (value === null) throw new Error('rhino3dm could not parse the file');
    if (value instanceof Error) throw value;
    return value;
}

/**
 * The file's chunks stop fitting together at byte `at` ({@link damagedChunkAt}).
 * @internal
 */
export class ThreeDmDamaged extends Error {
    readonly at: number;
    constructor(at: number) { super(); this.name = 'ThreeDmDamaged'; this.at = at; }
}

/**
 * Reading the file asked rhino3dm for more than `cap` bytes of memory ({@link readMemoryCap}).
 * @internal
 */
export class ThreeDmTooLarge extends Error {
    readonly cap: number;
    constructor(cap: number) { super(); this.name = 'ThreeDmTooLarge'; this.cap = cap; }
}

/**
 * @internal
 */
export type { Rhino3dmModule, RhinoFile3dm } from './rhino3dmTypes';
