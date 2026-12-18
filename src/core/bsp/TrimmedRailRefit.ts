/**
 * ADR-026 §G — re-fit trimmed curved faces onto their source surface
 * after a BSP Boolean.
 *
 * The Boolean runs on tessellated soup, so a curved `ruled` /
 * `developable-bezier` wall comes back as a band of flat facets, and
 * every vertex a cutter made sits on a facet — up to a chord's sagitta
 * inside the true surface. This pass puts each such band back on the
 * surface it came from:
 *
 *  1. **Group** the result's faces by curved source, using the lineage
 *     `assembleBrep` threads through the soup (`SourceFaceRegistry`) and
 *     the rail pair the gateway captured by value on the source tag.
 *  2. **Snap** every boundary vertex of a group onto the source surface
 *     `S`, moving it only WITHIN the planes of the other faces it
 *     belongs to: onto `S ∩ P` (one plane) or `S ∩ P₁ ∩ P₂` (two). A
 *     vertex already on `S` (a rail sample, a point on a ruling) stays.
 *     Where the other face at the cut is a facet of ANOTHER curved
 *     source `S′` (ADR-106 Phase 3), the vertex goes onto the curve the
 *     two surfaces share, `S ∩ S′`, or onto `S ∩ S′ ∩ P` where a flat
 *     face meets it too.
 *  3. **Dissolve** the facets of each connected region into one face.
 *     On a closed band a region that still runs all the way round keeps
 *     one ruling as its seam, the clearest of the rulings the facets
 *     left; the rails are re-origined so `u = 0` is that seam (or, for a
 *     region that does not run round, a ruling it does not cross).
 *  4. **Restore curves.** A run of chords along a rail, or along any
 *     section `v = const` that is a circle, becomes one arc edge (the
 *     cap or cutter face across it gets the same arc); a run along a
 *     ruling becomes one straight edge. A run between two re-fitted
 *     faces of different sources becomes a `surface-intersection` edge:
 *     the curve the two surfaces share, its chart the run's own vertices
 *     (a closed run becomes two such edges). A run between a re-fitted
 *     face and a FLAT face is the section of `S` by that face's plane
 *     (ADR-106 Q4): an ellipse edge (ADR-107) where the wall is a cylinder
 *     or a cone over a conic and the section is an ellipse, otherwise a
 *     `surface-intersection` edge on `S` and the plane standing as flat
 *     rails. A run that none of these fits stays the chain of chords the
 *     Boolean made, its vertices on `S`, and is named in the report.
 *  5. **Describe.** A region that is the whole `[0, 1]²` domain, holes
 *     aside, is the source kind again (`ruled` / `developable-bezier`,
 *     rails on its own loop). Anything else is `trimmed-rail`: the rail
 *     pair by value.
 *
 * **Validate or bail.** A group the pass cannot certify (two other
 * curved surfaces at one cut vertex, surfaces with parallel rulings or
 * that meet almost tangent at the cut, no clear seam, a loop that will
 * not place) is left as the facets it was; the
 * caller validates the whole mesh afterwards and falls back to the
 * un-refitted assembly on any error. The pass only ever swaps a faceted
 * band for a cleaner equivalent.
 *
 * Lazy (the BSP chunk). The `trimmed-rail` consumers are in
 * `half-edge/TrimmedRail.ts`.
 * @internal
 */
import { ringNext, writeRingFromThreading } from '../half-edge/VertexRing';
import { seamOffRegion } from './RefitSeamOffRegion';
import { type RulingStep, seamThroughOpenings } from './RefitSeamThroughOpenings';
import { Vector3 } from '../math/linear';
import { newEntityId } from '../half-edge/EntityId';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { LINE_CURVE, type ArcCurve, type EdgeCurve, type SurfaceIntersectionCurve } from '../half-edge/EdgeCurve';
import { selfLoopArcForward } from '../half-edge/EdgeTessellation';
import { storeSenseAsRead } from '../half-edge/SelfLoopSense';
import { conicThroughEnds } from '../half-edge/ConicCarry';
import { projectPointToRuledUV } from '../half-edge/PointLocation';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { pointOnArc } from '../math/ArcMath';
import { pointOnEllipse } from '../math/EllipseMath';
import { flatRailPair } from '../math/PlaneRailSection';
import { newellPlane, sectionEllipseRun, sharedSectionEllipse } from './SectionEllipseRun';
import {
    type RailCurveValue,
    type RailPairValue,
    cloneRailPair,
    cloneRailValue,
    flipRailPair,
    shiftTrimRim,
    projectToRailPair,
    railPairNormal,
    railPairPoint,
    railPairScale,
    railSectionCurve,
    solvePointOnSurfaces,
    solveRailPairOnPlanes,
} from '../math/RailPairSurface';
import type { UvPoint } from '../math/RuledStripTrim';
import {
    TRIMMED_RAIL_ON_SURFACE_REL,
    loopUV,
    railsAreClosed,
    uvSignedArea,
} from '../half-edge/TrimmedRail';
import type { SourceFaceRegistry } from './FaceRetag';
import {
    type RuledIntersectionBranch, type RuledPair,
    prepareRuledPair, projectToRuledIntersection, projectToRuledIntersectionOnPlane,
    ruledIntersectionMeetingSine, ruledIntersectionRunsPastPatch,
} from '../math/RuledRuledIntersection';
import { evaluateRuledIntersectionSpan } from '../math/RuledIntersectionSpan';
import { sharedCurveCrossing } from './SharedCurveCrossing';
import { solveOnSharedRuling } from './RulingSnap';
import { TOLERANCES } from '../math/KernelTolerances';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { type GridSurfaceValue, gridScale, projectToGrid } from '../math/GridSurface';
import { railPairProjector, solvePointOnProjectors, type SurfaceProjector } from '../math/RailPairSurface';
import { type PatchNewFace, PatchBail, describePatch, gridProjector, refitPatchRegion, restorePatchCurves } from './TrimmedPatchRefit';
import { APPROXIMATION_REL, FLOAT64_EPSILON, TINY } from '../math/tolerances/basis';
import { CUT_VERTEX_SNAP_REL } from '../math/tolerances/other';
import { newFace } from '../half-edge/KernelJournal';
import { collapsePointFaces } from './PointFaceCollapse';
import { rerootLoops, setHalfEdgeFace, setLoopRoot, setOutgoing, threadBetween, threadLoops } from '../half-edge/LinkSplice';
import { setEdgeCurve } from '../half-edge/RadialRingCore';
import type { Writable } from '../math/Writable';
import { emptyRefitReport } from './RefitReportStart';

/** What the pass did, for tests and telemetry.
 * @internal */
export interface TrimmedRailRefitReport {
    /** New faces, by id, and the kind each came back as. */
    readonly refitted: ReadonlyArray<{
        /** The new face's id. */ readonly faceId: string;
        /** The kind of surface the face came back as. */ readonly kind: 'ruled' | 'developable-bezier' | 'trimmed-rail' | 'trimmed-patch'
            | 'rational-bezier-bicubic-patch' | 'nurbs-surface-bicubic';
        /** The curved source the face was re-fitted to. */ readonly source: string;
    }>;
    /** Groups left faceted, with the reason. */
    readonly bailed: ReadonlyArray<{
        /** The curved source of the group. */ readonly source: string;
        /** Why the group was left faceted. */ readonly reason: string }>;
    /** The farthest any vertex was moved to reach its surface. */
    readonly maxSnap: number;
    /** How many faces of the merged result were facets of a curved source before the pass ran ({@link countCurvedFacets}). */
    readonly curvedFacetCount: number;
    /**
     * How many faces of the mesh the Boolean RETURNS are still flat facets
     * of a curved source. Zero means every curved surface that survived
     * the Boolean is carried by a curved face; anything else means the
     * result is faceted there, and {@link bailed} says why. This is the
     * one number a caller that must never facet silently reads (Solidify,
     * ADR-090 ruling 5): `refitted` and `bailed` both empty is what a
     * polyhedral result reports too.
     */
    readonly stillFacetedCount: number;
    /** The earlier name of `curvedFacetCount`, kept until 0.2.0. @deprecated Use `curvedFacetCount`. */ readonly curvedFacets: number;
    /** The earlier name of `stillFacetedCount`, kept until 0.2.0. @deprecated Use `stillFacetedCount`. */ readonly leftFaceted: number;
    /**
     * Runs of a re-fitted face's boundary that stayed a chain of chords
     * although the face across is flat (ADR-106 Q4: the plane's section
     * of the wall, which should have become one edge), or a rim whose
     * restore bailed (`restore-curves: …`), with the reason. The face is
     * still one curved face; only that rim is chorded. Absent if none.
     */
    readonly chords?: ReadonlyArray<{
        /** The curved source of the face. */ readonly source: string;
        /** Why the run stayed chords. */ readonly reason: string }>;
}

/** A cut vertex may sit a chord's sagitta off the surface; anything
 * farther is not a facet artifact (fraction of the surface's scale). */
const MAX_SNAP_REL = CUT_VERTEX_SNAP_REL;

/** Rounding of a coordinate, per unit of its magnitude, a solved point may keep. */
const SNAP_ROUNDING = 64 * FLOAT64_EPSILON;

/** Points read along each span of a shared curve, checking it stays by its chord. */
const SPAN_CHECKS = 8;

/** `u` / `v` agreement for "the same ruling" / "the same section". */
const PARAM_EPS = TOLERANCES.railSurfaceParam;

class Bail extends Error {}
const bail = (reason: string): never => { throw new Bail(reason); };

/** Bounded walk of a face loop by pointers. */
function walk(head: HalfEdge, cap: number): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = head;
    for (let i = 0; h; i++) {
        if (i > cap) bail('loop-does-not-close');
        out.push(h);
        h = h.next;
        if (h === head) return out;
    }
    return bail('open-loop');
}

/** Faces around a vertex, from one half-edge that ENDS at it. */
function facesAround(into: HalfEdge, cap: number): Face[] {
    const out: Face[] = [];
    let h: HalfEdge | null = into.next;
    const start = h;
    for (let i = 0; h; i++) {
        if (i > cap) bail('vertex-fan-does-not-close');
        if (h.face) out.push(h.face);
        h = ringNext(h);
        if (h === start) return out;
    }
    return bail('open-vertex-fan');
}

/** A source's carried surface: its rail pair, or (ADR-108 K4) its grid surface. */
type Carried = { rails: RailPairValue } | { patch: GridSurfaceValue };

function carriedOf(tag: { rails?: RailPairValue; patch?: GridSurfaceValue } | undefined): Carried | null {
    if (tag?.rails) return { rails: tag.rails };
    if (tag?.patch) return { patch: tag.patch };
    return null;
}

function carriedFoot(c: Carried, p: Vector3): { dist: number; normal: Vector3; scale: number } {
    if ('rails' in c) {
        const q = projectToRailPair(c.rails, p);
        return { dist: q.dist, normal: railPairNormal(c.rails, q.u, q.v), scale: railPairScale(c.rails) };
    }
    const q = gridProjector(c.patch)(p, undefined);
    return { dist: q.point.distanceTo(p), normal: q.normal, scale: gridScale(c.patch) };
}

/** Is a flat face a facet OF the surface — its centroid within a chord's
 * sagitta of it — rather than a face that merely touches it? */
function liesOnSurface(mesh: HalfEdgeMesh, face: Face, surf: Carried): boolean {
    const verts = mesh.getFaceVertices(face, 'outer');
    if (verts.length === 0) return false;
    const c = new Vector3();
    for (const v of verts) c.add(v.position);
    c.divideScalar(verts.length);
    const f = carriedFoot(surf, c);
    return f.dist <= MAX_SNAP_REL * f.scale;
}

/** Do the surfaces meet at an angle (not tangent, not one surface) where `face` is? */
function crossesAt(mesh: HalfEdgeMesh, face: Face, surfs: readonly Carried[]): boolean {
    const vs = mesh.getFaceVertices(face, 'outer');
    if (vs.length === 0) return false;
    const c = new Vector3();
    for (const v of vs) c.add(v.position);
    c.divideScalar(vs.length);
    const normals = surfs.map((r) => carriedFoot(r, c).normal);
    for (let i = 0; i < normals.length; i++) {
        for (let j = i + 1; j < normals.length; j++) {
            if (new Vector3().crossVectors(normals[i], normals[j]).length()
                < TOLERANCES.ruledIntersectionNearTangentSin) return false;
        }
    }
    return true;
}

/**
 * The point of the ruling `u` of `rails` that lies on the surface `other`,
 * found from `v0` by Newton on its signed distance from `other` (each step
 * reads the foot on `other` and its normal there). `null` when it does not
 * converge to rounding.
 */
function rulingOnSurface(rails: RailPairValue, u: number, v0: number, other: RailPairValue): Vector3 | null {
    const a = railPairPoint(rails, u, 0), b = railPairPoint(rails, u, 1);
    const dir = new Vector3().subVectors(b, a);
    const tol = TOLERANCES.refitSnapResidualRel * railPairScale(other) + SNAP_ROUNDING * a.length();
    let v = v0;
    let near: { u: number; v: number } | undefined;
    for (let it = 0; it < 8; it++) {
        const p = new Vector3().lerpVectors(a, b, v);
        const q = projectToRailPair(other, p, near);
        near = { u: q.u, v: q.v };
        const n = railPairNormal(other, q.u, q.v);
        const g = new Vector3().subVectors(p, railPairPoint(other, q.u, q.v)).dot(n);
        if (Math.abs(g) <= tol) return p;
        const slope = dir.dot(n);
        if (!(Math.abs(slope) > 0)) return null;
        v -= g / slope;
    }
    return null;
}

const cloneRails = cloneRailPair;

/** Rotate a closed rail pair so `u = 0` is the ruling at `shift`. Only
 * full-circle arcs, full ellipses (ADR-107) and trim rims that run all the
 * way round (ADR-108 K4: a whole developed circle, a whole row of a closed
 * host) can be re-origined; `null` otherwise. */
function shiftClosedRails(rails: RailPairValue, shift: number): RailPairValue | null {
    if (shift === 0) return rails;
    const one = (c: RailCurveValue): RailCurveValue | null => {
        if (c.type === 'trim-rim') return shiftTrimRim(c, shift);
        if (c.type !== 'arc' && c.type !== 'ellipse') return null;
        if (!(Math.abs(Math.abs(c.sweepAngle) - 2 * Math.PI) < TOLERANCES.retagFullCircleSweep)) return null;
        return { ...cloneRailValue(c) as typeof c, startAngle: c.startAngle + shift * c.sweepAngle };
    };
    const a = one(rails.railA), b = one(rails.railB);
    return a && b ? { railA: a, railB: b } : null;
}

interface LoopPlan {
    hes: HalfEdge[];
    /** `(u, v)` of each half-edge's DESTINATION, loop-continuous. */
    uv: UvPoint[];
}

interface NewFace {
    face: Face;
    rails: RailPairValue;
    sourceKind: 'ruled' | 'developable-bezier';
    source: string;
    loops: LoopPlan[];
    /** Cut vertices put where the curve this face shares with another crosses itself: a run ends there. */
    crossings: ReadonlySet<Vertex>;
}

/**
 * Re-fit every curved band of an assembled Boolean result onto its
 * source surface. Mutates `mesh`; see the module docstring.
 *
 * @param mesh The assembled, merged and re-tagged result.
 * @param faceSources Result face id → the source ids its triangles came
 *        from (`meshGLToHalfEdge`'s `composedFaceToInputFaceIds`).
 * @param registry Source id → tag, with `rails` where a curved strip's
 *        surface was captured.
 * @param lineage When given, each face this pass makes is added to it
 *        with the source it re-fits (ADR-128: so the face keeps that
 *        source's tags).
 * @internal
 */
export function refitTrimmedCurvedFaces(
    mesh: HalfEdgeMesh,
    faceSources: ReadonlyMap<string, ReadonlySet<number>>,
    registry: SourceFaceRegistry,
    lineage?: Map<string, Set<number>>,
): TrimmedRailRefitReport {
    const report = emptyRefitReport();
    const cap = mesh.halfEdges.size + 8;

    // ── 1. Group ────────────────────────────────────────────────────
    const { curvedFacet, groupOf, ungrouped } = classifyCurvedFacets(mesh, faceSources, registry);
    report.curvedFacetCount = curvedFacet.size;
    report.bailed.push(...ungrouped);
    const bySource = new Map<number, Face[]>();
    // ADR-108 K4 — a source carried as a grid surface (no rail pair).
    const patchOf = (id: number): GridSurfaceValue | undefined => {
        const t = registry.byId.get(id);
        return t && !t.rails ? t.patch : undefined;
    };
    for (const [fid, id] of groupOf) {
        const list = bySource.get(id) ?? [];
        list.push(mesh.faces.get(fid)!);
        bySource.set(id, list);
    }

    /** Faces this pass has already made, by the source they re-fit. */
    const madeBy = new Map<string, number>();
    /** The curved source a facet belongs to, when its surface was carried.
     * A face an earlier region of this pass made counts as its source too:
     * it is that surface, not a plane (ADR-106 Q5 found a second wall's cut
     * vertex, a hair off its own surface after the first wall put it on the
     * curve they share, read the first wall's new face as a flat neighbor). */
    const otherSurface = (f: Face): { id: number; rails: RailPairValue } | null => {
        const id = groupOf.get(f.id) ?? madeBy.get(f.id);
        const rails = id === undefined ? undefined : registry.byId.get(id)?.rails;
        return id !== undefined && rails ? { id, rails } : null;
    };
    /** ADR-108 K4 — any carried curved surface, as a projector. */
    const otherCarried = (f: Face): { id: number; projector: SurfaceProjector; onSurface: (p: Vector3) => boolean } | null => {
        const id = groupOf.get(f.id) ?? madeBy.get(f.id);
        if (id === undefined) return null;
        const t = registry.byId.get(id);
        if (t?.rails) {
            const r = t.rails;
            const tol = 0.1 * TRIMMED_RAIL_ON_SURFACE_REL * railPairScale(r);
            return { id, projector: railPairProjector(r), onSurface: (p) => projectToRailPair(r, p).dist <= tol };
        }
        if (t?.patch) {
            const g = t.patch;
            const tol = 0.1 * TRIMMED_RAIL_ON_SURFACE_REL * gridScale(g);
            return { id, projector: gridProjector(g), onSurface: (p) => projectToGrid(g, p).dist <= tol };
        }
        return null;
    };
    const patchMade: PatchNewFace[] = [];
    const patchFaces = new Set<Face>();

    const created: NewFace[] = [];
    for (const [id, faces] of bySource) {
        const tag = registry.byId.get(id)!;
        const source = `${tag.meshId}|${tag.faceId}`;
        const sourceKind = tag.sourceKind === 'developable-bezier' ? 'developable-bezier' : 'ruled';
        // Connected regions of this source's facets.
        const pool = new Set(faces);
        while (pool.size > 0) {
            const seed = pool.values().next().value as Face;
            const region = new Set<Face>([seed]);
            pool.delete(seed);
            const queue = [seed];
            let ok = true;
            while (queue.length > 0 && ok) {
                const f = queue.pop()!;
                if (!f.outerLoop) { ok = false; break; }
                // Every loop: a facet may enclose an island (the coplanar
                // merge leaves a sliver it would not fuse as a hole in the
                // facet around it).
                for (const head of [f.outerLoop, ...f.innerLoops]) {
                    let h: HalfEdge | null = head;
                    for (let i = 0; h && i <= cap; i++) {
                        const other = h.twin?.face;
                        if (other && pool.has(other)) {
                            pool.delete(other);
                            region.add(other);
                            queue.push(other);
                        }
                        h = h.next;
                        if (h === head) break;
                    }
                }
            }
            try {
                if (!ok) bail('facet-without-loop');
                const grid = patchOf(id);
                if (grid) {
                    const made = refitPatchRegion(mesh, region, grid, source, curvedFacet, cap, report, otherCarried);
                    patchMade.push(made);
                    patchFaces.add(made.face);
                    madeBy.set(made.face.id, id);
                    continue;
                }
                const made = refitRegion(
                    mesh, region, tag.rails!, sourceKind, source, curvedFacet, cap, report, otherSurface,
                    (f) => {
                        const o = otherCarried(f);
                        return o && !otherSurface(f) ? o : null;
                    },
                );
                created.push(made);
                madeBy.set(made.face.id, id);
            } catch (err) {
                if (!(err instanceof Bail) && !(err instanceof PatchBail)) throw err;
                report.bailed.push({ source, reason: err.message });
            }
        }
    }

    // ── 4 + 5. Restore curves (a flat facet the snaps shrank to a point merged away first), then describe ──
    if (created.length + patchMade.length > 0) collapsePointFaces(mesh, cap);
    const byFace = new Map<Face, NewFace>(created.map((nf) => [nf.face, nf]));
    for (const nf of created) {
        try {
            restoreCurves(mesh, nf, cap, byFace, curvedFacet, report, patchFaces);
            describe(nf);
            const kind = nf.face.surface.kind;
            report.refitted.push({
                faceId: nf.face.id,
                kind: kind === 'ruled' || kind === 'developable-bezier' ? kind : 'trimmed-rail',
                source: nf.source,
            });
        } catch (err) {
            if (!(err instanceof Bail)) throw err;
            // Still an exact `trimmed-rail` face; only its rim keeps chords.
            report.refitted.push({ faceId: nf.face.id, kind: 'trimmed-rail', source: nf.source });
            (report.chords ??= []).push({ source: nf.source, reason: `restore-curves: ${err.message}` });
        }
    }
    // ADR-108 K4 — the grid-kind faces: their domain sides restored, then
    // the whole-domain ones described as their source kind.
    for (const pnf of patchMade) {
        try {
            restorePatchCurves(
                mesh, pnf, cap,
                (hes, s, count, curve) => replaceRun(mesh, { face: pnf.face } as NewFace, hes, s, count, curve, cap),
                report,
                (across) => {
                    const rnf = byFace.get(across);
                    if (rnf) return { rails: rnf.rails };
                    const pnf2 = patchMade.find((x) => x.face === across);
                    if (pnf2) return { grid: pnf2.patch };
                    if (curvedFacet.has(across.id)) return null;
                    return across.surface.kind === 'planar' || across.surface.kind === 'ruled' ? 'flat' : null;
                },
            );
            describePatch(pnf);
        } catch (err) {
            if (!(err instanceof Bail) && !(err instanceof PatchBail)) throw err;
        }
        const k = pnf.face.surface.kind;
        report.refitted.push({
            faceId: pnf.face.id,
            kind: k === 'rational-bezier-bicubic-patch' || k === 'nurbs-surface-bicubic' ? k : 'trimmed-patch',
            source: pnf.source,
        });
    }

    // ── Bookkeeping: vertex → half-edge, orphans ────────────────────
    const referenced = new Set<string>();
    for (const he of mesh.halfEdges.values()) referenced.add(he.vertex.id);
    for (const v of [...mesh.vertices.values()]) {
        if (!referenced.has(v.id)) {
            mesh.vertices.delete(v.id);
            mesh.spatialIndex.remove(v.id);
        } else if (!v.halfEdge || !mesh.halfEdges.has(v.halfEdge.id)) {
            setOutgoing(v, null);
        }
    }
    for (const he of mesh.halfEdges.values()) {
        const origin = he.twin ? he.twin.vertex : he.prev?.vertex;
        if (origin && origin.halfEdge === null) setOutgoing(origin, he);
    }
    // A re-fitted region's facets are gone (one new face replaces them);
    // a facet still in the mesh was left as the Boolean made it.
    for (const fid of curvedFacet) if (mesh.faces.has(fid)) report.stillFacetedCount++;
    if (lineage) for (const [fid, id] of madeBy) if (mesh.faces.has(fid)) lineage.set(fid, new Set([id]));
    return report;
}

/**
 * Which faces of an assembled, merged Boolean result are facets of a
 * curved source, and which source each belongs to.
 *
 * The coplanar merge folds zero-area slivers (T-junction fans) into
 * whatever flat face they lie in, so a face may carry source ids it has
 * nothing to do with: a cap or a cutter face that swallowed a sliver of
 * the wall, a facet of one wall that swallowed a sliver of another. A
 * face belongs to the one curved source whose surface it lies ON, if
 * there is exactly one; a face carrying only that source's id needs no
 * test; a face that lies on none of the curved surfaces it carries ids of
 * is not a facet of anything.
 *
 * `ungrouped` names what cannot be put back and why: a source whose rails
 * were not captured (`source-rails-not-carried`), or a facet lying on
 * several curved surfaces at once (`facet-on-several-surfaces`).
 */
function classifyCurvedFacets(
    mesh: HalfEdgeMesh,
    faceSources: ReadonlyMap<string, ReadonlySet<number>>,
    registry: SourceFaceRegistry,
): {
    /** Faces that are facets of SOME curved source (a plane cannot be
     * read off them as a constraint). */
    curvedFacet: Set<string>;
    /** Facet → the source it is re-fitted to. */
    groupOf: Map<string, number>;
    ungrouped: Array<{ source: string; reason: string }>;
} {
    const curvedFacet = new Set<string>();
    const groupOf = new Map<string, number>();
    const ungrouped = new Map<string, { source: string; reason: string }>();
    const nameOf = (id: number): string => {
        const t = registry.byId.get(id);
        return t ? `${t.meshId}|${t.faceId}` : String(id);
    };
    for (const [fid, ids] of faceSources) {
        const face = mesh.faces.get(fid);
        if (!face) continue;
        const curved: number[] = [];
        for (const id of ids) if (registry.byId.get(id)?.curved) curved.push(id);
        if (curved.length === 0) continue;
        let id: number | null = null;
        let several = false;
        if (ids.size === 1) {
            id = curved[0];
        } else {
            const on = curved.filter((c) => {
                const r = carriedOf(registry.byId.get(c));
                return !!r && liesOnSurface(mesh, face, r);
            });
            if (on.length === 1) id = on[0];
            // ADR-106 — a facet on two surfaces that CROSS there is a
            // sliver along the curve they share (the coplanar merge leaves
            // such slivers). Its vertices are on both, so it can be put
            // back with either; the lower id, for determinism. Two sources
            // of ONE surface (the halves of a digon wall) do not cross,
            // and stay ambiguous.
            else if (on.length > 1 && crossesAt(mesh, face, on.map((c) => carriedOf(registry.byId.get(c))!))) {
                id = Math.min(...on);
            }
            else if (on.length === 0 && curved.every((c) => carriedOf(registry.byId.get(c)))) continue;
            else several = on.length > 1;
        }
        const carried = id !== null ? carriedOf(registry.byId.get(id)) : null;
        curvedFacet.add(fid);
        if (carried && id !== null) {
            groupOf.set(fid, id);
            continue;
        }
        const reason = several ? 'facet-on-several-surfaces' : 'source-rails-not-carried';
        for (const c of id !== null ? [id] : curved) {
            if (!several && carriedOf(registry.byId.get(c))) continue;
            const source = nameOf(c);
            ungrouped.set(`${source}#${reason}`, { source, reason });
        }
    }
    return { curvedFacet, groupOf, ungrouped: [...ungrouped.values()] };
}

/**
 * How many faces of an assembled, merged Boolean result are flat facets
 * of a curved source: what a result that is NOT re-fitted leaves faceted.
 * @internal
 */
export function countCurvedFacets(
    mesh: HalfEdgeMesh,
    faceSources: ReadonlyMap<string, ReadonlySet<number>>,
    registry: SourceFaceRegistry,
): number {
    return classifyCurvedFacets(mesh, faceSources, registry).curvedFacet.size;
}

/**
 * Steps 2 and 3 for one connected region: snap its boundary onto `S`,
 * dissolve its facets, and wire the one face that replaces them (as a
 * chord-bounded `trimmed-rail` region; step 4 restores the curves).
 * Throws {@link Bail} BEFORE mutating anything.
 */
function refitRegion(
    mesh: HalfEdgeMesh,
    region: ReadonlySet<Face>,
    sourceRails: RailPairValue,
    sourceKind: 'ruled' | 'developable-bezier',
    source: string,
    curvedFacet: ReadonlySet<string>,
    cap: number,
    report: Writable<TrimmedRailRefitReport>,
    otherSurface: (f: Face) => { id: number; rails: RailPairValue } | null,
    otherPatch: (f: Face) => { id: number; projector: SurfaceProjector; onSurface: (p: Vector3) => boolean } | null = () => null,
): NewFace {
    let rails = sourceRails;
    const scale = railPairScale(rails);
    const onTol = 0.1 * TRIMMED_RAIL_ON_SURFACE_REL * scale;
    // A flat neighbor's corners may stand off its plane by up to the
    // Boolean's weld, which moved them (fuzz hunt fb9ff3ce53: 3e-7 against
    // 2.1e-7, in one frame and not another): such a face is flat.
    const planeTol = Math.max(TOLERANCES.refitNeighborPlaneRel * scale, activeWeldTolerance());
    const inRegion = (f: Face | null | undefined): boolean => !!f && region.has(f);

    // ── Boundary ────────────────────────────────────────────────────
    const all: HalfEdge[] = [];
    for (const f of region) {
        all.push(...walk(f.outerLoop!, cap));
        for (const inner of f.innerLoops) all.push(...walk(inner, cap));
    }
    const boundary = new Set<HalfEdge>();
    for (const h of all) {
        if (!h.twin) bail('open-edge');
        if (!inRegion(h.twin!.face)) boundary.add(h);
    }
    if (boundary.size === 0) bail('no-boundary');

    // ── 2. Snap (planned, not applied) ──────────────────────────────
    const snapped = new Map<Vertex, Vector3>();
    /** This region's surface paired with another source's, prepared once. */
    const pairs = new Map<number, RuledPair>();
    const pairWith = (id: number, other: RailPairValue): RuledPair => {
        let pair = pairs.get(id);
        if (!pair) {
            pair = prepareRuledPair(rails, other);
            pairs.set(id, pair);
        }
        return pair;
    };
    /** Cut vertices whose own curve point lies past a rim (ADR-106). */
    const pending = new Map<Vertex, RuledPair>();
    /** Cut vertices put on the curve this surface shares with another (ADR-106). */
    const alongShared = new Map<Vertex, RuledPair>();
    /** Cut vertices put on this surface's section by ONE flat face's plane. */
    const onPlaneCut = new Map<Vertex, { normal: Vector3; point: Vector3 }>();
    const positionOf = (v: Vertex): Vector3 => snapped.get(v) ?? v.position;
    /** This region's own source, as {@link otherSurface} names it. */
    const selfId = otherSurface(region.values().next().value as Face)?.id;
    const crossings = new Set<Vertex>();
    /** Every half-edge leaving a vertex, over all its fans (read once, when first asked). */
    let outgoing: Map<Vertex, HalfEdge[]> | null = null;
    const outgoingOf = (v: Vertex): HalfEdge[] => {
        if (!outgoing) {
            outgoing = new Map();
            for (const h of mesh.halfEdges.values()) {
                const from = h.twin?.vertex;
                if (!from) continue;
                const list = outgoing.get(from);
                if (list) list.push(h); else outgoing.set(from, [h]);
            }
        }
        return outgoing.get(v) ?? [];
    };
    const seen = new Set<Vertex>();
    for (const h of boundary) {
        const v = h.vertex;
        if (seen.has(v)) continue;
        seen.add(v);
        const around = facesAround(h, cap);
        // Facets of OTHER curved sources at this vertex (ADR-106).
        const others = new Map<number, RailPairValue>();
        // ADR-108 K4 — facets (or a re-fitted face) of a grid surface.
        const patchOthers = new Map<number, { projector: SurfaceProjector; onSurface: (p: Vector3) => boolean }>();
        let unknownCurved = false;
        for (const f of around) {
            if (region.has(f)) continue;
            const o = otherSurface(f);
            if (o) { others.set(o.id, o.rails); continue; }
            const g = otherPatch(f);
            if (g) patchOthers.set(g.id, g);
            else if (curvedFacet.has(f.id)) unknownCurved = true;
        }
        const proj = projectToRailPair(rails, v.position);
        const crossing = sharedCurveCrossing(v, around, outgoingOf, region, selfId, otherSurface, pairWith, proj.u, scale);
        if (crossing) {
            crossings.add(v);
            if (crossing.distanceTo(v.position) > 0) snapped.set(v, crossing);
            continue;
        }
        if (patchOthers.size > 0) {
            // A rail wall and a grid surface (and whatever else) at one
            // vertex: the point on every surface and flat face at it.
            if (proj.dist <= onTol && [...others.values()].every((r) =>
                projectToRailPair(r, v.position).dist <= 0.1 * TRIMMED_RAIL_ON_SURFACE_REL * railPairScale(r))
                && [...patchOthers.values()].every((g) => g.onSurface(v.position))) continue;
            if (unknownCurved) bail('curved-neighbor-at-cut');
            if (proj.dist > MAX_SNAP_REL * scale) bail('vertex-far-from-surface');
            const flat: Array<{ normal: Vector3; point: Vector3 }> = [];
            for (const f of around) {
                if (region.has(f) || curvedFacet.has(f.id) || otherSurface(f) || otherPatch(f)) continue;
                const plane = newellPlane(mesh.getFaceVertices(f, 'outer').map((x) => x.position));
                if (!plane) bail('neighbor-without-plane');
                if (Math.abs(plane!.normal.dot(new Vector3().subVectors(v.position, plane!.point))) > planeTol) bail('neighbor-not-planar');
                if (!flat.some((p) => Math.abs(p.normal.dot(plane!.normal)) > 1 - TOLERANCES.normalParallelism
                    && Math.abs(p.normal.dot(new Vector3().subVectors(plane!.point, p.point))) < planeTol)) {
                    flat.push({ normal: plane!.normal, point: v.position.clone() });
                }
            }
            const sol = solvePointOnProjectors(
                v.position,
                [railPairProjector(rails), ...[...others.values()].map(railPairProjector), ...[...patchOthers.values()].map((g) => g.projector)],
                flat, TOLERANCES.refitSnapResidualRel * scale + SNAP_ROUNDING * v.position.length(),
                MAX_SNAP_REL * scale, TOLERANCES.ruledIntersectionNearTangentSin,
            );
            if (sol.kind === 'tangent') bail('curved-neighbor-near-tangent');
            if (sol.kind === 'none') bail('cut-vertex-not-on-shared-curve');
            const at = (sol as { point: Vector3 }).point;
            if (at.distanceTo(v.position) > 0) snapped.set(v, at);
            continue;
        }
        // Already where it has to be: on this surface, and on every other
        // curved surface at this vertex whose rails are known (the two
        // halves of one digon wall are such a pair: one surface, two
        // sources). A vertex that needs no move is not inspected further,
        // exactly as before ADR-106.
        const settled = proj.dist <= onTol && [...others.values()].every((r) =>
            projectToRailPair(r, v.position).dist <= 0.1 * TRIMMED_RAIL_ON_SURFACE_REL * railPairScale(r));
        if (settled) {
            // On both surfaces already, but is it a place where they
            // touch? There the curve they share crosses itself and cannot
            // be followed (ADR-106 D6). Two sources of one surface, or
            // walls with parallel rulings, are not that case.
            for (const [oid, r] of others) {
                const pair = pairWith(oid, r);
                if (pair.parallel) continue;
                const q = projectToRailPair(r, v.position);
                const sine = ruledIntersectionMeetingSine(pair, { u: proj.u, v: proj.v, s: q.u, t: q.v });
                if (sine < TOLERANCES.ruledIntersectionNearTangentSin) bail('curved-neighbor-near-tangent');
            }
            // A point of the curve this surface shares with ONE other, with
            // nothing else at it (a sample of an exact shared edge an
            // earlier Boolean wrote): it may still lie past a corner the
            // cut put on that curve beside it (ADR-108 K4, three crossing
            // walls at building scale). Step 2c checks its order.
            if (others.size === 1 && !unknownCurved) {
                const [[oid, r]] = [...others];
                const pair = pairWith(oid, r);
                if (!pair.parallel && around.every((f) => region.has(f) || otherSurface(f)?.id === oid)) {
                    alongShared.set(v, pair);
                }
            }
            continue;
        }
        const curvedCut = unknownCurved || others.size > 0;
        if (proj.dist > MAX_SNAP_REL * scale) bail('vertex-far-from-surface');
        const planes: Array<{ normal: Vector3; point: Vector3 }> = [];
        for (const f of around) {
            if (region.has(f)) continue;
            if (curvedFacet.has(f.id) || otherSurface(f)) {
                // A facet of a curved surface this pass does not carry
                // (a grid kind, rails not captured by value).
                if (unknownCurved) bail('curved-neighbor-at-cut');
                continue;
            }
            const plane = newellPlane(mesh.getFaceVertices(f, 'outer').map((x) => x.position));
            if (!plane) bail('neighbor-without-plane');
            if (Math.abs(plane!.normal.dot(new Vector3().subVectors(v.position, plane!.point))) > planeTol) {
                bail('neighbor-not-planar');
            }
            if (!planes.some((p) => Math.abs(p.normal.dot(plane!.normal)) > 1 - TOLERANCES.normalParallelism
                && Math.abs(p.normal.dot(new Vector3().subVectors(plane!.point, p.point))) < planeTol)) {
                planes.push({ normal: plane!.normal, point: v.position.clone() });
            }
        }
        const generic = curvedCut && (others.size !== 1 || planes.length > 1
            || pairWith(...[...others][0]).parallel);
        if (generic) {
            // ADR-108 K4 — any other meeting of curved surfaces and planes:
            // two walls whose rulings are parallel (they share a straight
            // ruling), three curved walls at one point, or more planes
            // than the curve needs. The vertex goes where every surface at
            // it meets; constraints that disagree there leave the facets.
            const residual = TOLERANCES.refitSnapResidualRel * scale + SNAP_ROUNDING * v.position.length();
            let sol = solvePointOnSurfaces(v.position, [rails, ...others.values()], planes, residual,
                MAX_SNAP_REL * scale, TOLERANCES.ruledIntersectionNearTangentSin);
            if (sol.kind !== 'point') { // two of them may continue one wall along a ruling (`RulingSnap`)
                const q = solveOnSharedRuling(v.position, [rails, ...others.values()], planes, residual, MAX_SNAP_REL * scale);
                if (q) sol = { kind: 'point', point: q };
            }
            if (sol.kind === 'tangent') bail('curved-neighbor-near-tangent');
            if (sol.kind === 'none') {
                bail(others.size + planes.length > 2 ? 'over-constrained-cut-vertex' : 'cut-vertex-not-on-shared-curve');
            }
            const at = (sol as { point: Vector3 }).point;
            if (at.distanceTo(v.position) > 0) snapped.set(v, at);
            continue;
        }
        if (curvedCut) {
            // The vertex is where this surface, one other curved surface
            // and at most one flat face meet: put it on the curve the two
            // surfaces share (and on the plane).
            const [[otherId, otherRails]] = [...others];
            const pair = pairWith(otherId, otherRails);
            const reach = MAX_SNAP_REL * scale;
            const node = planes.length === 1
                ? projectToRuledIntersectionOnPlane(pair, v.position, planes[0], reach)
                : projectToRuledIntersection(pair, v.position, reach);
            if (!node && planes.length === 0 && ruledIntersectionRunsPastPatch(pair, v.position, reach)) {
                // The facets reach a sagitta past the true rim here: this
                // vertex is placed between its neighbors on the curve,
                // once they are known.
                pending.set(v, pair);
                continue;
            }
            if (!node) bail('cut-vertex-not-on-shared-curve');
            if (ruledIntersectionMeetingSine(pair, node!) < TOLERANCES.ruledIntersectionNearTangentSin) {
                bail('curved-neighbor-near-tangent');
            }
            if (node!.point.distanceTo(v.position) > 0) snapped.set(v, node!.point);
            alongShared.set(v, pair);
            continue;
        }
        if (planes.length === 0) bail('over-constrained-cut-vertex');
        if (planes.length > 2) {
            // ADR-108 K4 — three or more flat faces at a vertex of the
            // surface: their corner, when it lies on the surface.
            const sol = solvePointOnSurfaces(
                v.position, [rails], planes,
                TOLERANCES.refitSnapResidualRel * scale + SNAP_ROUNDING * v.position.length(),
                MAX_SNAP_REL * scale, TOLERANCES.ruledIntersectionNearTangentSin,
            );
            if (sol.kind !== 'point') bail('over-constrained-cut-vertex');
            const at = (sol as { point: Vector3 }).point;
            if (at.distanceTo(v.position) > 0) snapped.set(v, at);
            continue;
        }
        const sol = solveRailPairOnPlanes(rails, planes, proj.u, proj.v, TOLERANCES.refitSnapResidualRel * scale, APPROXIMATION_REL * scale);
        if (!sol) bail('cut-vertex-did-not-converge');
        const p = railPairPoint(rails, sol!.u, sol!.v);
        const moved = p.distanceTo(v.position);
        if (moved > MAX_SNAP_REL * scale) bail('cut-vertex-moved-too-far');
        snapped.set(v, p);
        if (planes.length === 1) onPlaneCut.set(v, planes[0]);
    }

    // ── 3a. Loops, and the seam of a band that runs all the way round ──
    const trace = (bset: ReadonlySet<HalfEdge>): HalfEdge[][] => {
        const loops: HalfEdge[][] = [];
        const done = new Set<HalfEdge>();
        for (const start of bset) {
            if (done.has(start)) continue;
            const loop: HalfEdge[] = [];
            let h = start;
            for (let i = 0; ; i++) {
                if (i > cap) bail('boundary-does-not-close');
                done.add(h);
                loop.push(h);
                let c = h.next!;
                for (let k = 0; !bset.has(c); k++) {
                    const around = ringNext(c);
                    if (k > cap || !around) bail('boundary-fan-does-not-close');
                    c = around!;
                }
                h = c;
                if (h === start) break;
            }
            loops.push(loop);
        }
        return loops;
    };
    let loops = trace(boundary);

    // ── 2b. Vertices past a rim: spread between their neighbors ────
    if (pending.size > 0) {
        for (const loop of loops) {
            const n = loop.length;
            const at = (i: number): Vertex => loop[((i % n) + n) % n].vertex;
            for (let i = 0; i < n; i++) {
                if (!pending.has(at(i)) || pending.has(at(i - 1))) continue;
                // A run of pending vertices starts at `i`.
                let count = 1;
                while (count < n && pending.has(at(i + count))) count++;
                if (count >= n) bail('cut-vertex-not-on-shared-curve');
                const pair = pending.get(at(i))!;
                const tol = TRIMMED_RAIL_ON_SURFACE_REL * pair.scale;
                const anchor = (v: Vertex): { u: number; v: number; s: number; t: number; point: Vector3 } => {
                    const p = positionOf(v);
                    const a = projectToRailPair(pair.s1, p), b = projectToRailPair(pair.s2, p);
                    if (a.dist > tol || b.dist > tol) bail('cut-vertex-not-on-shared-curve');
                    return { u: a.u, v: a.v, s: b.u, t: b.v, point: p };
                };
                const from = anchor(at(i - 1)), to = anchor(at(i + count));
                const first: 'u' | 's' = Math.abs(to.u - from.u) >= Math.abs(to.s - from.s) ? 'u' : 's';
                for (let k = 0; k < count; k++) {
                    let placed: Vector3 | null = null;
                    for (const hold of [first, first === 'u' ? 's' : 'u'] as const) {
                        const node = evaluateRuledIntersectionSpan(pair, {
                            kind: 'curve', nodes: [from, to], hold: [hold], closed: false, ends: null,
                        }, 0, (k + 1) / (count + 1));
                        if (node) { placed = node.point; break; }
                    }
                    if (!placed) bail('cut-vertex-not-on-shared-curve');
                    if (placed!.distanceTo(at(i + k).position) > MAX_SNAP_REL * scale) bail('cut-vertex-moved-too-far');
                    snapped.set(at(i + k), placed!);
                }
            }
        }
    }
    // ── 2c. A vertex that steps back along its curve ────────────────
    // Two cut vertices the Boolean left a hair apart along a shared curve
    // can come out of their separate projections in the wrong order (the
    // facets put each a sagitta off the curve, and the projection moves it
    // along the curve by a second-order amount). The loop would then turn
    // back on itself (ADR-108 K4: three crossing walls in a turned frame).
    // Such a vertex is put on the curve half-way between its neighbors.
    // Only where both loop edges have one other surface across: where the loop
    // leaves the curve, its end is a corner, not a step back (fuzz hunt d51db0e2ea).
    const across = (h: HalfEdge): number | undefined => (h.twin?.face ? otherSurface(h.twin.face)?.id : undefined);
    if (alongShared.size > 0) {
        for (const loop of loops) {
            const n = loop.length;
            if (n < 3) continue;
            const at = (i: number): Vertex => loop[((i % n) + n) % n].vertex;
            for (let i = 0; i < n; i++) {
                const v = at(i);
                const pair = alongShared.get(v);
                if (!pair) continue;
                if (across(loop[i]) === undefined || across(loop[i]) !== across(loop[(i + 1) % n])) continue;
                const a = at(i - 1), b = at(i + 1);
                const pa = positionOf(a), pv = positionOf(v), pb = positionOf(b);
                const back = new Vector3().subVectors(pv, pa).dot(new Vector3().subVectors(pb, pv));
                if (!(back < 0)) continue;
                const tol = TRIMMED_RAIL_ON_SURFACE_REL * pair.scale;
                const anchor = (p: Vector3) => {
                    const x = projectToRailPair(pair.s1, p), y = projectToRailPair(pair.s2, p);
                    return x.dist <= tol && y.dist <= tol ? { u: x.u, v: x.v, s: y.u, t: y.v, point: p } : null;
                };
                const from = anchor(pa), to = anchor(pb);
                if (!from || !to) continue;
                const first: 'u' | 's' = Math.abs(to.u - from.u) >= Math.abs(to.s - from.s) ? 'u' : 's';
                let placed: Vector3 | null = null;
                for (const hold of [first, first === 'u' ? 's' : 'u'] as const) {
                    const node = evaluateRuledIntersectionSpan(pair, {
                        kind: 'curve', nodes: [from, to], hold: [hold], closed: false, ends: null,
                    }, 0, 0.5);
                    if (node) { placed = node.point; break; }
                }
                if (!placed || placed.distanceTo(v.position) > MAX_SNAP_REL * scale) continue;
                snapped.set(v, placed);
            }
        }
    }
    // ── 2d. A vertex that steps back along a plane's cut ────────────
    // Each cut vertex slides onto `S ∩ P` along a ruling or a section, not
    // square to the cut, so two the Boolean left a hair apart along it can
    // come out in the wrong order (ADR-108 K4: a tower through a tangent
    // developable). Such a vertex goes onto the cut between its neighbors,
    // next to the one it stepped past (half-way when that is within reach).
    if (onPlaneCut.size > 0) {
        const planeTolCut = TOLERANCES.refitNeighborPlaneRel * scale;
        for (const loop of loops) {
            const n = loop.length;
            if (n < 3) continue;
            const at = (i: number): Vertex => loop[((i % n) + n) % n].vertex;
            for (let i = 0; i < n; i++) {
                const v = at(i);
                const plane = onPlaneCut.get(v);
                if (!plane) continue;
                const pa = positionOf(at(i - 1)), pv = positionOf(v), pb = positionOf(at(i + 1));
                if (!(new Vector3().subVectors(pv, pa).dot(new Vector3().subVectors(pb, pv)) < 0)) continue;
                const off = (q: Vector3) => Math.abs(plane.normal.dot(new Vector3().subVectors(q, plane.point)));
                if (off(pa) > planeTolCut || off(pb) > planeTolCut) continue;
                const near = pa.distanceTo(pv) <= pb.distanceTo(pv) ? pa : pb;
                const far = near === pa ? pb : pa;
                const reachCut = MAX_SNAP_REL * scale;
                const mid = near.clone().lerp(far, Math.min(0.5, reachCut / (2 * Math.max(near.distanceTo(far), TINY))));
                const seed = projectToRailPair(rails, mid);
                const sol = solveRailPairOnPlanes(rails, [plane], seed.u, seed.v, TOLERANCES.refitSnapResidualRel * scale);
                if (!sol) continue;
                const q = railPairPoint(rails, sol.u, sol.v);
                if (q.distanceTo(v.position) > MAX_SNAP_REL * scale) continue;
                snapped.set(v, q);
            }
        }
    }
    const closed = railsAreClosed(rails);
    const rawUMemo = new Map<Vertex, number>();
    const sourceRailsForU = rails;
    const rawU = (v: Vertex): number => {
        let u = rawUMemo.get(v);
        if (u === undefined) {
            u = projectToRailPair(sourceRailsForU, positionOf(v)).u;
            rawUMemo.set(v, u);
        }
        return u;
    };
    const circ = (a: number, b: number): number => {
        const d = Math.abs(a - b) % 1;
        return Math.min(d, 1 - d);
    };
    if (closed) {
        const winding = loops.map((loop) => {
            let sum = 0;
            let prev = rawU(loop[loop.length - 1].vertex);
            for (const h of loop) {
                const u = rawU(h.vertex);
                let d = u - prev;
                d -= Math.round(d);
                sum += d;
                prev = u;
            }
            return Math.round(sum);
        });
        const wrapping = loops.filter((_, i) => winding[i] !== 0);
        if (wrapping.length === 2) {
            // A ruling the facets left, from one wrapping loop to the
            // other, as far as possible from every cut.
            const onLoop = new Map<Vertex, HalfEdge[]>();
            for (const loop of loops) for (const h of loop) onLoop.set(h.vertex, loop);
            const obstacles: Array<{ u: number; at: Vertex }> = [];
            for (let i = 0; i < loops.length; i++) {
                for (const h of loops[i]) {
                    if (winding[i] === 0 || snapped.has(h.vertex)) obstacles.push({ u: rawU(h.vertex), at: h.vertex });
                }
            }
            // Interior half-edges leaving where `into` arrives, along the ruling `u0`.
            const alongRuling: RulingStep = (into, u0, visited) => {
                let h: HalfEdge | null = into.next;
                const first = h;
                for (let k = 0; h && k <= cap; k++) {
                    if (inRegion(h.face) && inRegion(h.twin?.face) && !visited.has(h.vertex)
                        && circ(rawU(h.vertex), u0) <= TOLERANCES.refitSameRuling) return h;
                    h = ringNext(h);
                    if (h === first) break;
                }
                return null;
            };
            let best: { u: number; path: HalfEdge[]; score: number } | null = null;
            for (const start of wrapping[0]) {
                const u0 = rawU(start.vertex);
                const path: HalfEdge[] = [];
                let cur = start.vertex;
                let into: HalfEdge = start;
                const visited = new Set<Vertex>([cur]);
                let end: Vertex | null = null;
                for (let step = 0; step <= cap; step++) {
                    const next = alongRuling(into, u0, visited);
                    if (!next) break;
                    path.push(next);
                    cur = next.vertex;
                    visited.add(cur);
                    into = next;
                    if (onLoop.has(cur)) { end = cur; break; }
                }
                if (!end || onLoop.get(end) !== wrapping[1] || path.length === 0) continue;
                let score = obstacles.length === 0 ? 1 - circ(u0, 0) : Infinity;
                // The path's own ends are not in its way (ADR-108 K4: a
                // path ending on a cut vertex, which the seam is then
                // aligned to below).
                for (const o of obstacles) {
                    if (o.at === start.vertex || o.at === end) continue;
                    score = Math.min(score, circ(o.u, u0));
                }
                if (!best || score > best.score) best = { u: u0, path, score };
            }
            if (!best || !(best.score > TOLERANCES.refitSeamClearance)) {
                // Every ruling meets an opening: the seam runs through them.
                const holes = loops.filter((_, i) => winding[i] === 0);
                const through = seamThroughOpenings(wrapping[0], wrapping[1], holes, rawU,
                    (a, b) => circ(a, b) <= TOLERANCES.refitSameRuling, circ, alongRuling, cap);
                if (through && through.score > TOLERANCES.refitSeamClearance) best = through;
            }
            if (!best || !(best.score > TOLERANCES.refitSeamClearance)) bail('no-clear-seam');
            // ADR-108 K4 — the path ends on a cut vertex (a wrapping loop
            // the cuts made, not a rim): that vertex was put on the curve
            // it shares with another surface, which moves it off the
            // grid ruling by up to `refitSameRuling`. The seam is that
            // vertex's ruling, and the rest of the path (vertices of this
            // region only, and its start on a rim) goes onto it exactly;
            // otherwise the loop would cross the seam at the cut.
            const pathVerts = [best!.path[0].twin!.vertex, ...best!.path.map((h) => h.vertex)];
            const vOf = (x: Vertex): number => projectToRailPair(sourceRailsForU, positionOf(x)).v;
            const onRim = (x: Vertex): boolean => {
                const vv = vOf(x);
                return vv <= PARAM_EPS || vv >= 1 - PARAM_EPS;
            };
            const head = pathVerts[0], tail = pathVerts[pathVerts.length - 1];
            const cutEnd = !onRim(tail) && onRim(head) ? tail : !onRim(head) && onRim(tail) ? head : null;
            const uSeam = cutEnd ? rawU(cutEnd) : best!.u;
            for (const w of pathVerts) {
                // A cut vertex stays on its curve.
                if (w === cutEnd || ((w === head || w === tail) && !onRim(w))) continue;
                const at = railPairPoint(sourceRailsForU, uSeam, Math.min(1, Math.max(0, vOf(w))));
                if (at.distanceTo(positionOf(w)) > 0) snapped.set(w, at);
                rawUMemo.set(w, uSeam);
            }
            if (!cutEnd && !onRim(head) && !onRim(tail)) {
                // ADR-106 Q5 — both ends are cut vertices (a tunnel between
                // two cut loops). The seam runs through `head`; `tail` was
                // put on the curve it shares with another surface, up to
                // `refitSameRuling` off that ruling, which leaves its loop
                // reading the far side of the seam. Slide it along that
                // curve onto the seam ruling: the point of the ruling on
                // the other surface.
                // The other surface: the one it was put on here, or (already
                // on both, left where an earlier region put it) the face of
                // another curved source beside it.
                let other: RailPairValue | null = alongShared.get(tail)?.s2 ?? null;
                if (!other) {
                    for (const f of facesAround(best!.path[best!.path.length - 1], cap)) {
                        const o = region.has(f) ? null : otherSurface(f);
                        if (o) { other = o.rails; break; }
                    }
                }
                const onSeam = other ? rulingOnSurface(sourceRailsForU, uSeam, vOf(tail), other) : null;
                if (onSeam && onSeam.distanceTo(positionOf(tail)) <= TOLERANCES.refitSameRuling * scale) {
                    snapped.set(tail, onSeam);
                    rawUMemo.set(tail, uSeam);
                }
            }
            best!.u = uSeam;
            const withSeam = new Set(boundary);
            for (const h of best!.path) { withSeam.add(h); withSeam.add(h.twin!); }
            loops = trace(withSeam);
            const shifted = shiftClosedRails(rails, best!.u);
            if (!shifted) bail('closed-rails-cannot-be-re-origined');
            rails = shifted!;
            for (const h of best!.path) { boundary.add(h); boundary.add(h.twin!); }
        } else if (wrapping.length === 0) {
            // A region that does not run round: put `u = 0` on a ruling
            // no loop crosses (`RefitSeamOffRegion.ts`), if it crosses `u = 0`.
            const straddles = loops.some((loop) => {
                let prev = rawU(loop[loop.length - 1].vertex);
                return loop.some((h) => { const u = rawU(h.vertex); const j = Math.abs(u - prev) > 0.5; prev = u; return j; });
            });
            if (straddles) {
                const seam = seamOffRegion(loops.map((loop) => loop.map((h) => h.vertex)), rawU);
                if (seam === null) bail('region-covers-every-ruling');
                const shifted = shiftClosedRails(rails, seam!);
                if (!shifted) bail('closed-rails-cannot-be-re-origined');
                rails = shifted!;
            }
        } else {
            bail('unsupported-band-topology');
        }
    }

    // ── 3b. Place the loops; orient ─────────────────────────────────
    const place = (r: RailPairValue): UvPoint[][] =>
        loops.map((loop) => loopUV(r, loop.map((h) => positionOf(h.vertex))));
    let rings = place(rails);
    let outer = 0;
    for (let i = 1; i < rings.length; i++) {
        if (Math.abs(uvSignedArea(rings[i])) > Math.abs(uvSignedArea(rings[outer]))) outer = i;
    }
    if (uvSignedArea(rings[outer]) < 0) {
        rails = flipRailPair(rails);
        rings = place(rails);
    }
    if (!(uvSignedArea(rings[outer]) > 0)) bail('degenerate-outer-loop');
    for (let i = 0; i < rings.length; i++) {
        if (i !== outer && !(uvSignedArea(rings[i]) < 0)) bail('inner-loop-not-clockwise');
        if (loops[i].length < 2) bail('degenerate-loop');
    }

    // ── Mutate ──────────────────────────────────────────────────────
    for (const [v, p] of snapped) {
        report.maxSnap = Math.max(report.maxSnap, p.distanceTo(v.position));
        v.position.copy(p);
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
    }
    for (const h of all) {
        if (boundary.has(h)) continue;
        mesh.halfEdges.delete(h.id);
        mesh.spatialIndex.remove(h.id);
    }
    for (const f of region) {
        mesh.faces.delete(f.id);
        mesh.spatialIndex.remove(f.id);
    }
    const face: Face = newFace({
        id: newEntityId(),
        outerLoop: loops[outer][0],
        innerLoops: loops.filter((_, i) => i !== outer).map((l) => l[0]),
        // Its own copy: regions of one source must not share rail objects
        // (a transform moves a by-value surface in place).
        surface: { kind: 'trimmed-rail', rails: cloneRails(rails), sourceKind },
    });
    mesh.faces.set(face.id, face);
    threadLoops(loops, face); // ADR-109 phase 1
    const ordered = [outer, ...loops.map((_, i) => i).filter((i) => i !== outer)];
    return {
        face, rails, sourceKind, source,
        loops: ordered.map((i) => ({ hes: loops[i], uv: rings[i] })),
        crossings,
    };
}

/**
 * Step 4: along each loop, turn every run of chords that follows a rail,
 * a circular section, or a ruling into ONE edge with its true curve. A
 * run is a stretch between vertices something else is attached to; the
 * face across it is one face throughout, which gets the same edge.
 */
function restoreCurves(
    mesh: HalfEdgeMesh,
    nf: NewFace,
    cap: number,
    byFace: ReadonlyMap<Face, NewFace>,
    curvedFacet: ReadonlySet<string>,
    report: Writable<TrimmedRailRefitReport>,
    patchFaces: ReadonlySet<Face> = new Set(),
): void {
    // Another re-fitted face may have replaced a run this face shares
    // with it: read the loops again off the mesh.
    resyncLoops(nf, cap);
    const { rails } = nf;
    const scale = railPairScale(rails);
    const tol = TRIMMED_RAIL_ON_SURFACE_REL * scale;
    /** Faces across a restored edge: their boundary changed under them. */
    const touched = new Set<Face>();
    for (const lp of nf.loops) {
        const n = lp.hes.length;
        // A vertex between two loop edges is plain when it has nothing
        // else attached: the two twins are on ONE other face, and the ring
        // at the vertex is just the two edges (ADR-109: read off the stored
        // ring, so a detached wire there counts as something attached; the
        // face loop across, `b.twin.next`, steps over one).
        const plain = (i: number): boolean => {
            const a = lp.hes[i], b = lp.hes[(i + 1) % n];
            return !!a.twin && !!b.twin && a.twin.face === b.twin.face && a.twin.face !== nf.face
                && ringNext(b) === a.twin && ringNext(a.twin) === b && !nf.crossings.has(a.vertex);
        };
        let first = -1;
        for (let i = 0; i < n; i++) if (!plain(i)) { first = i; break; }
        const closedRun = first < 0;
        // Runs start after a breaker; a wholly plain loop is one closed run.
        const starts: number[] = [];
        if (closedRun) starts.push(0);
        else for (let i = 0; i < n; i++) if (!plain(i)) starts.push((i + 1) % n);
        const replaced: Array<{ at: number; count: number; he: HalfEdge }> = [];
        for (const s of starts) {
            let count = 1;
            if (closedRun) count = n;
            else while (plain((s + count - 1) % n)) count++;
            const idx = (k: number): number => (s + k) % n;
            // A run that already carries a curve was restored from the
            // face across it (ADR-106: two re-fitted faces can share a
            // run). It is not a chain of chords any more: leave it.
            let restored = false;
            for (let k = 0; k < count; k++) if (lp.hes[idx(k)].curve.type !== 'line') restored = true;
            if (restored) continue;
            const uvStart = lp.uv[(s - 1 + n) % n];
            const uvs: UvPoint[] = [uvStart];
            for (let k = 0; k < count; k++) uvs.push(lp.uv[idx(k)]);
            const startV = lp.hes[idx(0)].prev!.vertex;
            const pts: Vector3[] = [startV.position];
            for (let k = 0; k < count; k++) pts.push(lp.hes[idx(k)].vertex.position);
            // A closed run returns to its start: read the end one turn on.
            if (closedRun) uvs[count] = [uvs[0][0] + Math.sign(uvs[1][0] - uvs[0][0] || 1), uvs[0][1]];
            // ADR-106 — a run shared with another re-fitted face of a
            // different source is the curve the two surfaces share. A run
            // that closes on itself becomes two edges (the kind has no
            // self-loop). Tried before the straight-line reading, so a
            // run of one chord between two curved walls (beside a point
            // where three walls meet, ADR-108 K4) is that curve, not the
            // chord. Walls whose rulings are parallel share a straight
            // ruling, which `fitRun` reads.
            const other = byFace.get(lp.hes[idx(0)].twin?.face as Face);
            const tryShared = (): boolean => {
                if (!other || other === nf || prepareRuledPair(nf.rails, other.rails).parallel) return false;
                // Closed here means the run returns to the vertex it left:
                // a wholly plain loop, or a full turn from a seam vertex
                // back to itself.
                const half = Math.floor(count / 2);
                const returns = closedRun || lp.hes[idx(count - 1)].vertex === startV;
                const pieces: Array<[number, number]> = returns
                    ? [[s, half], [(s + half) % n, count - half]]
                    : [[s, count]];
                const made: Array<{ s: number; count: number; curve: EdgeCurve }> = [];
                for (const [ps, pc] of pieces) {
                    const runHes = Array.from({ length: pc }, (_, k) => lp.hes[(ps + k) % n]);
                    if (pc < 1 || runHes.some((h) => h.curve.type !== 'line')) return false;
                    const runPts = [runHes[0].prev!.vertex.position, ...runHes.map((h) => h.vertex.position)];
                    // The curve the two walls share, or (where the march
                    // cannot reach the run's ends: two plane conics
                    // crossing where the walls are tangent) one of them.
                    const fitted = fitIntersectionRun(
                        nf.rails, other.rails,
                        [lp.uv[(ps - 1 + n) % n], ...runHes.map((_, k) => lp.uv[(ps + k) % n])],
                        runPts,
                    ) ?? sharedSectionEllipse(nf.rails, other.rails, runPts, tol);
                    if (!fitted) return false;
                    made.push({ s: ps, count: pc, curve: fitted });
                }
                for (const m of made) {
                    const he = replaceRun(mesh, nf, lp.hes.slice(0), m.s, m.count, m.curve, cap);
                    replaced.push({ at: m.s, count: m.count, he });
                }
                return true;
            };
            if (tryShared()) continue;
            const curve = fitRun(rails, uvs, pts, tol);
            // ADR-106 Q4 — a run the rail, section and ruling readings do
            // not explain, or one chord along neither a ruling nor a
            // section, is the plane's section when the face across is flat.
            const along = Math.abs(uvs[count][0] - uvs[0][0]) <= PARAM_EPS
                || uvs.every((p) => Math.abs(p[1] - uvs[0][1]) <= PARAM_EPS);
            const across = lp.hes[idx(0)].twin?.face ?? null;
            if ((curve === undefined || (count === 1 && curve.type === 'line' && !along))
                && across && across !== nf.face && !byFace.has(across) && !curvedFacet.has(across.id)
                && !patchFaces.has(across)) {
                const returns = closedRun || lp.hes[idx(count - 1)].vertex === startV;
                const cut = fitPlaneCut(mesh, rails, across, lp, s, count, returns, pts, tol);
                if ('reason' in cut) {
                    (report.chords ??= []).push({ source: nf.source, reason: cut.reason });
                    continue;
                }
                for (const m of cut.pieces) {
                    const he = replaceRun(mesh, nf, lp.hes.slice(0), m.s, m.count, m.curve, cap);
                    replaced.push({ at: m.s, count: m.count, he });
                    if (he.twin?.face) touched.add(he.twin.face);
                }
                continue;
            }
            if (curve === undefined) continue;
            if (count === 1 && curve.type === 'line') continue;
            const he = replaceRun(mesh, nf, lp.hes.slice(0), s, count, curve, cap);
            replaced.push({ at: s, count, he });
            if (he.twin?.face) touched.add(he.twin.face);
        }
        if (replaced.length === 0) continue;
        // Rebuild the loop's list and its `(u, v)` from the new wiring.
        const head = replaced[0].he;
        const hes: HalfEdge[] = [];
        let h: HalfEdge = head;
        for (let i = 0; i <= cap; i++) {
            hes.push(h);
            h = h.next!;
            if (h === head) break;
        }
        const uvOf = new Map<HalfEdge, UvPoint>();
        lp.hes.forEach((x, i) => uvOf.set(x, lp.uv[i]));
        for (const r of replaced) uvOf.set(r.he, lp.uv[(r.at + r.count - 1) % n]);
        lp.hes = hes;
        lp.uv = hes.map((x) => uvOf.get(x)!);
        const li = nf.loops.indexOf(lp);
        setLoopRoot(nf.face, li, head);
    }
    // A flat neighbor's descriptor was read off its old loop (ADR-003: a
    // straight-edged quad is `ruled`, its rails two of its edges). Read it
    // again off the loop it has now — a chain may have become one edge, a
    // chord an arc. A flat face with a curved edge is `planar`: it IS one
    // plane, and a `ruled` tag would send it to the curved-grid emitters,
    // whose border samples the wall's rim split would then disagree with.
    for (const f of touched) {
        // A re-fitted face keeps the surface it was given.
        if (byFace.has(f)) continue;
        if (f.surface.kind !== 'planar' && f.surface.kind !== 'ruled') continue;
        if (!f.outerLoop) continue;
        const loop = mesh.getFaceHalfEdges(f, 'outer');
        const straightQuad = f.innerLoops.length === 0 && loop.length === 4
            && loop.every((h) => h.curve.type === 'line');
        f.surface = straightQuad ? makeQuadRuledSurface(loop) : { kind: 'planar' };
    }
}

/**
 * Read a face's loops again off the mesh, keeping each half-edge's
 * `(u, v)`. A half-edge this face has not seen (the far side of a run
 * another face replaced) ends at a vertex it has: that vertex's `(u, v)`.
 */
function resyncLoops(nf: NewFace, cap: number): void {
    const heads = [nf.face.outerLoop, ...nf.face.innerLoops];
    nf.loops.forEach((lp, li) => {
        const head = heads[li];
        if (!head) return;
        const hes: HalfEdge[] = [];
        let h: HalfEdge = head;
        for (let i = 0; i <= cap; i++) {
            hes.push(h);
            h = h.next!;
            if (h === head) break;
        }
        if (hes.length === lp.hes.length && hes.every((x, i) => x === lp.hes[i])) return;
        const ofHe = new Map<HalfEdge, UvPoint>();
        const ofVertex = new Map<Vertex, UvPoint>();
        lp.hes.forEach((x, i) => {
            ofHe.set(x, lp.uv[i]);
            if (!ofVertex.has(x.vertex)) ofVertex.set(x.vertex, lp.uv[i]);
        });
        const uv = hes.map((x) => ofHe.get(x) ?? ofVertex.get(x.vertex));
        if (uv.some((p) => !p)) bail('loop-changed-under-face');
        lp.hes = hes;
        lp.uv = uv as UvPoint[];
    });
}

/**
 * ADR-106 — the `surface-intersection` edge for a run of chords between
 * two re-fitted faces: its chart is the run's own vertices, with their
 * `(u, v)` on this face's surface (`uvs`) and their projection onto the
 * other's. `undefined` when a vertex is not on both surfaces, or a span
 * of the chart cannot be followed.
 */
function fitIntersectionRun(
    mine: RailPairValue,
    theirs: RailPairValue,
    uvs: readonly UvPoint[],
    pts: readonly Vector3[],
): SurfaceIntersectionCurve | undefined {
    const pair: RuledPair = prepareRuledPair(mine, theirs);
    if (pair.parallel) return undefined;
    const tol = TRIMMED_RAIL_ON_SURFACE_REL * pair.scale;
    const clamp = (x: number): number => Math.min(1, Math.max(0, x));
    const nodes: Array<[number, number, number, number]> = [];
    let near: { u: number; v: number } | undefined;
    for (let i = 0; i < pts.length; i++) {
        const u = clamp(uvs[i][0]), v = clamp(uvs[i][1]);
        if (Math.abs(u - uvs[i][0]) > PARAM_EPS || Math.abs(v - uvs[i][1]) > PARAM_EPS) return undefined;
        if (railPairPoint(mine, u, v).distanceTo(pts[i]) > tol) return undefined;
        const q = projectToRailPair(theirs, pts[i], near);
        if (q.dist > tol) return undefined;
        nodes.push([u, v, q.u, q.v]);
        near = { u: q.u, v: q.v };
    }
    if (nodes.length < 2) return undefined;
    // The first point had nothing before it to read from. On a closed
    // band a point on the seam ruling is both `u = 0` and `u = 1`: take
    // the reading that continues toward the second point.
    const q0 = projectToRailPair(theirs, pts[0], { u: nodes[1][2], v: nodes[1][3] });
    if (q0.dist <= tol) { nodes[0][2] = q0.u; nodes[0][3] = q0.v; }
    const branch: RuledIntersectionBranch = {
        kind: 'curve',
        nodes: nodes.map(([u, v, s, t], i) => ({ u, v, s, t, point: pts[i] })),
        hold: [],
        closed: false,
        ends: null,
    };
    // Each span is followed by the ruling parameter that moves more; if
    // that will not solve at the span's middle, by the other.
    for (let k = 0; k + 1 < nodes.length; k++) {
        const first: 'u' | 's' =
            Math.abs(nodes[k + 1][0] - nodes[k][0]) >= Math.abs(nodes[k + 1][2] - nodes[k][2]) ? 'u' : 's';
        let chosen: 'u' | 's' | null = null;
        // The span must stay by its chord: a curve that leaves it by more
        // than a facet's reach has jumped to another branch of the curve
        // (ADR-108 K4: three crossing walls in a turned frame).
        const reach = MAX_SNAP_REL * pair.scale;
        // Prefer the reading that also runs forward along the chord (a
        // reading that turns back near a span's end makes the loop cross
        // itself at a corner where three walls meet).
        const along = new Vector3().subVectors(pts[k + 1], pts[k]);
        const slack = tol * along.length();
        const follows = (forward: boolean): boolean => {
            let last = -slack;
            for (let i = 1; i < SPAN_CHECKS; i++) {
                const t = i / SPAN_CHECKS;
                const at = evaluateRuledIntersectionSpan(pair, branch, k, t);
                if (!at || at.point.distanceTo(new Vector3().lerpVectors(pts[k], pts[k + 1], t)) > reach) return false;
                const x = new Vector3().subVectors(at.point, pts[k]).dot(along);
                if (forward && !(x >= last - slack)) return false;
                last = Math.max(last, x);
            }
            return !forward || last <= along.lengthSq() + slack;
        };
        const holds = [first, first === 'u' ? 's' : 'u'] as const;
        for (const forward of [true, false]) {
            for (const hold of holds) {
                branch.hold[k] = hold;
                if (follows(forward)) { chosen = hold; break; }
            }
            if (chosen) break;
        }
        if (!chosen) return undefined;
        branch.hold[k] = chosen;
    }
    return {
        type: 'surface-intersection',
        // Their own copies: a transform moves a by-value surface in place.
        surfaces: [cloneRails(mine), cloneRails(theirs)],
        nodes,
        hold: branch.hold.map((x) => x),
    };
}

/**
 * ADR-106 Q4 — the curve of a run of chords between a re-fitted face and
 * the flat face `across`: the section of the wall by that face's plane.
 *
 * - **An ellipse** (ADR-107) where the wall is a cylinder or a cone over a
 *   conic and the plane cuts it in one ({@link planeSectionEllipse}): the
 *   run's points read their angles off it by the pull-back, and a run that
 *   returns to its start is the whole ellipse, one self-loop. A round one
 *   is written as the arc it is (ADR-107 D5).
 * - **Otherwise a `surface-intersection` edge** (ADR-106 D3) on the wall
 *   and the plane standing as flat rails over the face (ADR-106 D1), its
 *   chart the run's own vertices; a run that returns to its start is two
 *   such edges.
 *
 * Every point of the run must lie on what is written, and every span of
 * an ellipse on the wall. The pieces to put in, or why the chords stay.
 */
function fitPlaneCut(
    mesh: HalfEdgeMesh,
    rails: RailPairValue,
    across: Face,
    lp: LoopPlan,
    s: number,
    count: number,
    returns: boolean,
    pts: readonly Vector3[],
    tol: number,
): { pieces: Array<{ s: number; count: number; curve: EdgeCurve }> } | { reason: string } {
    const n = lp.hes.length;
    const planeTol = TOLERANCES.refitNeighborPlaneRel * railPairScale(rails);
    // The plane: the face's own, or the run's; the run and the face's
    // corners must both lie in it.
    const verts = mesh.getFaceVertices(across, 'outer').map((v) => v.position);
    let plane: { normal: Vector3; point: Vector3 } | null = null;
    for (const cand of [newellPlane(verts), newellPlane(pts)]) {
        if (!cand) continue;
        const off = (p: Vector3): number => Math.abs(cand.normal.dot(new Vector3().subVectors(p, cand.point)));
        if (verts.every((p) => off(p) <= planeTol) && pts.every((p) => off(p) <= planeTol)) { plane = cand; break; }
    }
    if (!plane) return { reason: 'plane-cut-neighbor-not-flat' };
    const normal = plane.normal;
    // Through the run's own points (each is on the wall and in the plane).
    let d = 0;
    for (const p of pts) d += normal.dot(p);
    const point = normal.clone().multiplyScalar(d / pts.length);

    const section = sectionEllipseRun(rails, point, normal, pts, returns, tol);
    if (section && 'curve' in section) return { pieces: [{ s, count, curve: section.curve }] };
    // A `surface-intersection` on the wall and the plane, the plane's
    // rulings across the wall's (so the two families always meet).
    const uMid = Math.min(1, Math.max(0, lp.uv[(s + Math.floor(count / 2)) % n][0]));
    const ruling = railPairPoint(rails, uMid, 1).sub(railPairPoint(rails, uMid, 0));
    const flat = flatRailPair(normal, [...verts, ...pts], new Vector3().crossVectors(normal, ruling));
    const half = Math.floor(count / 2);
    const spans: Array<[number, number]> = returns ? [[s, half], [(s + half) % n, count - half]] : [[s, count]];
    const pieces: Array<{ s: number; count: number; curve: EdgeCurve }> = [];
    for (const [ps, pc] of spans) {
        if (pc < 1) return { reason: 'plane-cut-run-too-short' };
        const runHes = Array.from({ length: pc }, (_, k) => lp.hes[(ps + k) % n]);
        const fitted = fitIntersectionRun(
            rails, flat,
            [lp.uv[(ps - 1 + n) % n], ...runHes.map((_, k) => lp.uv[(ps + k) % n])],
            [runHes[0].prev!.vertex.position, ...runHes.map((h) => h.vertex.position)],
        );
        if (!fitted) {
            return { reason: section && 'notEllipse' in section ? `plane-cut-not-fitted (${section.notEllipse})` : 'plane-cut-not-fitted' };
        }
        pieces.push({ s: ps, count: pc, curve: fitted });
    }
    return { pieces };
}

/**
 * The curve of a run of chords with `(u, v)` `uvs` through `pts`:
 * a piece of a rail or of a circular section when `v` is constant, a
 * line when the points are collinear, `undefined` when it is neither
 * (the chords stay).
 */
function fitRun(
    rails: RailPairValue,
    uvs: readonly UvPoint[],
    pts: readonly Vector3[],
    tol: number,
): EdgeCurve | undefined {
    const m = uvs.length - 1;
    const v0 = uvs[0][1];
    const sameV = uvs.every((p) => Math.abs(p[1] - v0) <= PARAM_EPS);
    const u0 = uvs[0][0], u1 = uvs[m][0];
    if (sameV && Math.abs(u1 - u0) > PARAM_EPS) {
        const section = railSectionCurve(rails, u0, u1, v0, tol);
        const curve: EdgeCurve | null | undefined = section === 'line' ? null : section;
        if (curve === null) return LINE_CURVE;
        if (curve) {
            // The run's own vertices must be on it.
            if (curve.type === 'arc' || curve.type === 'ellipse') {
                const sweep = curve.sweepAngle;
                const at = (t: number): Vector3 => curve.type === 'arc'
                    ? pointOnArc(curve as ArcCurve, t) : pointOnEllipse(curve, t);
                const ok = pts.every((p, k) => {
                    const t = (uvs[k][0] - u0) / (u1 - u0);
                    return at(t).distanceTo(p) <= 10 * tol && Number.isFinite(sweep);
                });
                if (ok) return curve;
            } else {
                return curve;
            }
        }
    }
    // Collinear?
    const a = pts[0], b = pts[m];
    const dir = new Vector3().subVectors(b, a);
    const len = dir.length();
    if (len > tol) {
        dir.divideScalar(len);
        const straight = pts.every((p) => {
            const d = new Vector3().subVectors(p, a);
            return d.addScaledVector(dir, -d.dot(dir)).length() <= tol;
        });
        if (straight) return LINE_CURVE;
    }
    return undefined;
}

/**
 * Replace `count` consecutive loop half-edges starting at `s` (and their
 * twins, consecutive in the face across) with one edge carrying `curve`.
 * Returns the new half-edge on this face's side.
 */
function replaceRun(
    mesh: HalfEdgeMesh,
    nf: NewFace,
    hes: HalfEdge[],
    s: number,
    count: number,
    curve: EdgeCurve,
    cap: number,
): HalfEdge {
    const n = hes.length;
    const run: HalfEdge[] = [];
    for (let k = 0; k < count; k++) run.push(hes[(s + k) % n]);
    const firstHe = run[0], lastHe = run[count - 1];
    const origin = firstHe.prev!.vertex;
    const dest = lastHe.vertex;
    const other = firstHe.twin!.face;
    const whole = count === n; // the run IS the loop
    const prev = firstHe.prev!, next = lastHe.next!;
    const tFirst = lastHe.twin!, tLast = firstHe.twin!; // twins run the other way
    const tPrev = tFirst.prev!, tNext = tLast.next!;
    const tWhole = tPrev === tLast; // the twins are the other face's whole loop

    // The run's end vertices lie on the curve read off the surface only to
    // within the fit's band (a cut vertex snapped onto a plane section is
    // a few `1e-9` of scale off it at building scale), and an edge's curve
    // must END at its vertices (validator rules 26 and 31): the curve is
    // moved onto them by the least similarity that does it.
    if (curve.type === 'arc' || curve.type === 'ellipse') {
        const at0 = curve.type === 'arc' ? pointOnArc(curve, 0) : pointOnEllipse(curve, 0);
        const forward = at0.distanceToSquared(origin.position) <= at0.distanceToSquared(dest.position);
        const [a, b] = forward ? [origin.position, dest.position] : [dest.position, origin.position];
        curve = conicThroughEnds(curve, a, b, 0) ?? curve;
    }
    const { h1, h2 } = mesh.createHalfEdgePair(origin, dest, curve);
    setHalfEdgeFace([h1], nf.face);
    setHalfEdgeFace([h2], other);
    if (whole) threadBetween(h1, h1, h1);
    else threadBetween(h1, prev, next);
    if (tWhole) threadBetween(h2, h2, h2);
    else threadBetween(h2, tPrev, tNext);
    writeRingFromThreading([h1, prev, tPrev]); // ADR-109 phase 1 (h1's twin is h2)

    const dead = new Set<HalfEdge>();
    for (const h of run) { dead.add(h); dead.add(h.twin!); }
    // Loop roots that pointed into the run.
    for (const f of [nf.face, other]) {
        if (!f) continue;
        rerootLoops(f, dead, f === nf.face ? h1 : h2);
    }
    for (const h of dead) {
        mesh.halfEdges.delete(h.id);
        mesh.spatialIndex.remove(h.id);
    }
    // A full circle is a self-loop: give the arc the sweep that makes the
    // kernel's reading of this half walk it the way the run went.
    if (origin === dest && (curve.type === 'arc' || curve.type === 'ellipse')) {
        const second = run[0].vertex.position;
        const fwd = selfLoopArcForward(h1);
        const tt = fwd ? 1 / Math.max(count, 2) : 1 - 1 / Math.max(count, 2);
        const along = (sweep: number): number => {
            const p = curve.type === 'arc'
                ? pointOnArc({ ...curve, sweepAngle: sweep }, tt)
                : pointOnEllipse({ ...curve, sweepAngle: sweep }, tt);
            return p.distanceTo(second);
        };
        const sw = Math.abs(curve.sweepAngle);
        setEdgeCurve(h1, { ...curve, sweepAngle: along(sw) <= along(-sw) ? sw : -sw }); // a new record (`EdgeCurveCopy.ts`)
        storeSenseAsRead(h1); // curve sense: the reading the sweep was chosen for
    }
    void cap;
    return h1;
}

/**
 * Step 5: a region that is the whole domain (holes aside) — outer loop
 * `rail A, ruling, rail B, ruling` with its corners at the domain's — is
 * the source kind again, its rails the two rail edges. The existing
 * rail-pair reading of those edges must reproduce the surface the face
 * carries, or the face stays `trimmed-rail`.
 */
function describe(nf: NewFace): void {
    const lp = nf.loops[0];
    if (lp.hes.length !== 4) return;
    // ADR-106 — a face that meets another curved face along the curve
    // they share stays `trimmed-rail`. The renderer and the Boolean
    // gateway share a rim between two `trimmed-rail` faces sample for
    // sample; a holed grid face across such a rim would re-sample it.
    for (const loop of nf.loops) {
        if (loop.hes.some((h) => h.curve.type === 'surface-intersection' || h.curve.type === 'patch-intersection' || h.curve.type === 'trim-rim')) return;
    }
    const near = (p: UvPoint, u: number, v: number): boolean =>
        Math.abs(p[0] - u) <= PARAM_EPS && Math.abs(p[1] - v) <= PARAM_EPS;
    // Destination corners in loop order from the edge that ends at (1, 0).
    const k = lp.uv.findIndex((p) => near(p, 1, 0));
    if (k < 0) return;
    const at = (i: number) => (k + i) % 4;
    if (!near(lp.uv[at(1)], 1, 1) || !near(lp.uv[at(2)], 0, 1) || !near(lp.uv[at(3)], 0, 0)) return;
    const railA = lp.hes[at(0)], ruling1 = lp.hes[at(1)], railB = lp.hes[at(2)], ruling2 = lp.hes[at(3)];
    if (ruling1.curve.type !== 'line' || ruling2.curve.type !== 'line') return;
    const wantKind = nf.sourceKind;
    if (wantKind === 'developable-bezier'
        && (railA.curve.type !== 'bezier-cubic' || railB.curve.type !== 'bezier-cubic')) return;
    const before = nf.face.surface;
    nf.face.surface = { kind: wantKind, railA, railB };
    const scale = railPairScale(nf.rails);
    for (const [u, v] of [[0.13, 0.31], [0.5, 0.5], [0.87, 0.73]] as const) {
        const p = railPairPoint(nf.rails, u, v);
        const inv = projectPointToRuledUV(p, nf.face);
        if (!inv || Math.sqrt(inv.distSq) > TOLERANCES.refitNeighborPlaneRel * scale) {
            nf.face.surface = before;
            return;
        }
    }
}
