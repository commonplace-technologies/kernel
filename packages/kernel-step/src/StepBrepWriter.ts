/**
 * ADR-114 D3–D5 — one half-edge mesh as STEP B-rep entities: its faces on
 * exact surfaces, its edges on exact curves where the kernel's are, fitted
 * within the export tolerance where they have no NURBS form, joined into
 * closed shells (solids) and open shells (sheets).
 *
 * The mesh is written through a placement matrix (the instance's world
 * matrix while the scene is flattened). Points and NURBS controls go
 * through it exactly; a circle or ellipse stays a `CIRCLE` or `ELLIPSE`
 * under a similarity and becomes its rational B-spline otherwise; a mirror
 * reverses every loop.
 *
 * An edge with more than two faces (ADR-110) is one `EDGE_CURVE` for all
 * of its uses, and such a mesh is written as the cells its faces enclose
 * (`radialCells`), each a solid; a face between two cells is in both.
 *
 * @module
 */
import { type Matrix4, Vector3 } from '@commonplace-technologies/kernel/step-support';
import type { Face, HalfEdge, HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import type { ArcCurve } from '@commonplace-technologies/kernel/step-support';
import { tessellateHalfEdge } from '@commonplace-technologies/kernel/step-support';
import { ellipsePrincipalForm, isEllipseCollapsed, pointOnEllipse } from '@commonplace-technologies/kernel/step-support';
import { halfEdgesOfEdge, radialEdgeOpsOrNull, runsSameWay } from '@commonplace-technologies/kernel/step-support';
import { Part21Data, stepBool, stepList, stepReal } from '@commonplace-technologies/kernel/step-support';
import { BrepGeometry, type SurfaceGeom } from '@commonplace-technologies/kernel/step-support';
import { transformNurbs, type Nurbs } from '@commonplace-technologies/kernel/step-support';
import { NURBS_COEFFICIENT_MATCH } from '@commonplace-technologies/kernel/step-support';
import type { ParametricTrimPiece } from '@commonplace-technologies/kernel/step-support';
import { isNurbsGridKind } from '@commonplace-technologies/kernel/step-support';
import type { FaceSource } from '@commonplace-technologies/kernel/step-support';
import { largestStretch } from '@commonplace-technologies/kernel/step-support';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/**
 * What one mesh came out as, and what the summary (D4) counts.
 * @internal
 */
export interface StepBrepResult {
    /** `MANIFOLD_SOLID_BREP` ids. */
    solids: string[];
    /** `OPEN_SHELL` ids. */
    sheets: string[];
    /** `fitted`: on a surface fitted within the tolerance (D4). */
    faces: { exact: number; fitted: number; skipped: number };
    edges: { exact: number; fitted: number; sampled: number };
    /** `PCURVE`s written for tolerant edges on B-spline faces (ADR-126 D8). */
    pcurves: number;
    /** Surfaces written as `CYLINDRICAL_SURFACE` or `CONICAL_SURFACE` (ADR-134 D3). */
    analytic: number;
    /** Offset patches written as `OFFSET_SURFACE` of their host. */
    offsetSurfaces: number;
    /** Largest error of a fitted edge or surface, in world units. */
    worstFit: number;
    /** Why faces were skipped, with counts. */
    skipped: Map<string, number>;
    /** Each written `ADVANCED_FACE` of a colored face, with its CSS color (D7). */
    styled: { item: string; color: string }[];
    /**
     * Faces among `faces.exact` whose surface was not the model's own
     * (`FaceSource.ts`): fitted to a mesh (with the
     * largest gap a face carries, in world units, 0 when none says), or a
     * mesh's flat facets; and edges among `edges.exact` with such a face
     * on a side.
     */
    sourced: { fitted: number; fittedGap: number; faceted: number; edges: number };
    /**
     * Each written `ADVANCED_FACE` whose face carries a source, with that
     * source (its gap in file units) and whether it went into an open
     * shell (a sheet) rather than a solid, for the file's user-defined
     * attributes.
     */
    sources: { item: string; source: FaceSource; sheet: boolean }[];
}

/** @internal */
export interface StepBrepOptions {
    /** The placement the mesh is written through. */
    matrix: Matrix4;
    /** Fitted geometry stays within this, in world units (ADR-114 D4). */
    tolerance: number;
}

interface SurfaceOut {
    id: string;
    /** Is the face's outward normal along the written surface's normal? */
    sense: boolean;
    /** Fitted within the tolerance rather than exact (D4). */
    fitted: boolean;
}

const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);

/**
 * Write `mesh`'s faces into `data`.
 * @internal
 */
export function writeBrep(data: Part21Data, mesh: HalfEdgeMesh, options: StepBrepOptions): StepBrepResult {
    return new BrepWriter(data, mesh, options).write();
}

class BrepWriter {
    private readonly m: Matrix4;
    private readonly mirror: boolean;
    /** Uniform scale when the placement is a similarity, else `null`. */
    private readonly scale: number | null;
    /** The faces' surfaces and the edges' curves (ADR-114 D3–D4). */
    private readonly geom: BrepGeometry;
    private readonly vertexIds = new Map<string, string>();
    private readonly edgeIds = new Map<HalfEdge, { id: string; forward: boolean }>();
    private readonly surfaceIds = new Map<SurfaceGeom, SurfaceOut>();
    private readonly faceIds = new Map<Face, string | null>();
    /** Each written face's loops and surface, to write it reversed. */
    private readonly faceParts = new Map<Face, { outer: string; inner: string[]; surf: SurfaceOut }>();
    private readonly reversedIds = new Map<Face, string>();
    private paramContext: string | null = null;
    private readonly result: StepBrepResult = {
        solids: [], sheets: [], faces: { exact: 0, fitted: 0, skipped: 0 }, edges: { exact: 0, fitted: 0, sampled: 0 }, pcurves: 0, analytic: 0, offsetSurfaces: 0, worstFit: 0, skipped: new Map(), styled: [],
        sourced: { fitted: 0, fittedGap: 0, faceted: 0, edges: 0 }, sources: [],
    };
    /** The source of each written face item that has one, gap in file units. */
    private readonly itemSources = new Map<string, FaceSource>();

    private readonly data: Part21Data;
    private readonly mesh: HalfEdgeMesh;

    constructor(data: Part21Data, mesh: HalfEdgeMesh, options: StepBrepOptions) {
        this.data = data;
        this.mesh = mesh;
        this.geom = new BrepGeometry(mesh, options.matrix, options.tolerance);
        this.m = options.matrix;
        this.mirror = this.geom.mirror;
        this.scale = this.geom.scale;
    }

    // ── Primitives ──────────────────────────────────────────────────────

    private point(p: Vector3): string {
        const q = p.clone().applyMatrix4(this.m);
        return this.data.add(`CARTESIAN_POINT('',${stepList([stepReal(q.x), stepReal(q.y), stepReal(q.z)])})`);
    }

    /** A direction already in world space. */
    private direction(d: Vector3): string {
        const u = d.clone().normalize();
        return this.data.add(`DIRECTION('',${stepList([stepReal(u.x), stepReal(u.y), stepReal(u.z)])})`);
    }

    /** `AXIS2_PLACEMENT_3D` at a local point, with world axis and x. */
    private axis(origin: Vector3, z: Vector3, x: Vector3): string {
        return this.data.add(`AXIS2_PLACEMENT_3D('',${this.point(origin)},${this.direction(z)},${this.direction(x)})`);
    }

    private vertex(v: { id: string; position: Vector3 }): string {
        let id = this.vertexIds.get(v.id);
        if (!id) {
            id = this.data.add(`VERTEX_POINT('',${this.point(v.position)})`);
            this.vertexIds.set(v.id, id);
        }
        return id;
    }

    /** A local NURBS curve, written in world space. */
    private bsplineCurve(local: Nurbs): string {
        const n = transformNurbs(local, this.m);
        const { mults, values } = compressKnots(n.knots);
        const ctrl = stepList(n.controls.map((c) => this.data.add(`CARTESIAN_POINT('',${stepList([stepReal(c.x), stepReal(c.y), stepReal(c.z)])})`)));
        const knotPart = `${stepList(mults)},${stepList(values.map(stepReal))},.UNSPECIFIED.`;
        if (!n.weights) return this.data.add(`B_SPLINE_CURVE_WITH_KNOTS('',${n.degree},${ctrl},.UNSPECIFIED.,.F.,.F.,${knotPart})`);
        return this.data.add(
            `(BOUNDED_CURVE()B_SPLINE_CURVE(${n.degree},${ctrl},.UNSPECIFIED.,.F.,.F.)B_SPLINE_CURVE_WITH_KNOTS(${knotPart})`
            + `CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE(${stepList(n.weights.map(stepReal))})REPRESENTATION_ITEM(''))`,
        );
    }

    /** A local tensor-product surface (rows along u), written in world space. */
    private bsplineSurface(rows: Vector3[][], weights: number[][] | null, du: number, dv: number, ku: number[], kv: number[]): string {
        const U = compressKnots(ku);
        const V = compressKnots(kv);
        const net = stepList(rows.map((r) => stepList(r.map((p) => this.point(p)))));
        const knotPart = `${stepList(U.mults)},${stepList(V.mults)},${stepList(U.values.map(stepReal))},${stepList(V.values.map(stepReal))},.UNSPECIFIED.`;
        if (!weights) return this.data.add(`B_SPLINE_SURFACE_WITH_KNOTS('',${du},${dv},${net},.UNSPECIFIED.,.F.,.F.,.F.,${knotPart})`);
        return this.data.add(
            `(BOUNDED_SURFACE()B_SPLINE_SURFACE(${du},${dv},${net},.UNSPECIFIED.,.F.,.F.,.F.)B_SPLINE_SURFACE_WITH_KNOTS(${knotPart})`
            + `GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE(${stepList(weights.map((r) => stepList(r.map(stepReal))))})REPRESENTATION_ITEM('')SURFACE())`,
        );
    }

    // ── Edges ───────────────────────────────────────────────────────────

    /** The `EDGE_CURVE` of `he`'s edge, and whether `he` runs along it. */
    private edge(he: HalfEdge): { id: string; forward: boolean } {
        const hit = this.edgeIds.get(he);
        if (hit) return hit;
        // An edge of an open face may have no twin (a save that wrote
        // none): it starts where the half-edge before it in the loop ends.
        const twin = he.twin;
        const origin = twin?.vertex ?? he.prev?.vertex ?? he.vertex;
        const dest = he.vertex;
        const c = he.curve;
        let geom: string;
        let forward = true, exact = true;
        if (c.type === 'line') {
            const a = origin.position.clone().applyMatrix4(this.m);
            const b = dest.position.clone().applyMatrix4(this.m);
            const along = b.clone().sub(a);
            const vec = this.data.add(`VECTOR('',${this.direction(along)},${stepReal(along.length())})`);
            geom = this.data.add(`LINE('',${this.point(origin.position)},${vec})`);
            this.result.edges.exact++;
        } else if (c.type === 'arc' && this.scale !== null) {
            forward = this.geom.walksForward(he, () => new Vector3());
            geom = this.circle(c, this.scale);
            this.result.edges.exact++;
        } else if (c.type === 'ellipse' && this.scale !== null && !isEllipseCollapsed(c)) {
            // On its principal axes (ADR-107 D2): STEP's parameter runs
            // from the major axis towards the minor, which turns with the
            // sweep's sign as the circle's axis does.
            forward = this.geom.walksForward(he, (t) => pointOnEllipse(c, t));
            const pf = ellipsePrincipalForm(c);
            const x = this.geom.worldDir(pf.major);
            const axisZ = x.clone().cross(this.geom.worldDir(pf.minor)).multiplyScalar(Math.sign(c.sweepAngle) || 1);
            geom = this.data.add(`ELLIPSE('',${this.axis(c.center, axisZ, x)},${stepReal(pf.a * this.scale)},${stepReal(pf.b * this.scale)})`);
            this.result.edges.exact++;
        } else {
            // Exact NURBS, fitted within the tolerance, or through samples.
            const e = this.geom.edge(he);
            forward = e.forward;
            if (e.analytic?.kind === 'line') {
                // Plan 114 gap 4: a trim along a ruling, through the vertices it joins.
                const a = (forward ? origin : dest).position;
                const along = (forward ? dest : origin).position.clone().applyMatrix4(this.m).sub(a.clone().applyMatrix4(this.m));
                const vec = this.data.add(`VECTOR('',${this.direction(along)},${stepReal(along.length())})`);
                geom = this.data.add(`LINE('',${this.point(a)},${vec})`);
            } else if (e.analytic?.kind === 'circle' && this.scale !== null) {
                geom = this.circle(e.analytic.arc, this.scale);
            } else {
                geom = this.bsplineCurve(e.nurbs);
            }
            this.result.edges[e.kind]++;
            exact = e.kind === 'exact';
        }
        const start = forward ? origin : dest;
        const end = forward ? dest : origin;
        // Every use of the edge (ADR-110) is one EDGE_CURVE.
        let halves: HalfEdge[];
        try { halves = halfEdgesOfEdge(he); } catch { halves = twin ? [he, twin] : [he]; }
        if (twin && !halves.includes(twin)) halves.push(twin);
        const along = new Map<HalfEdge, boolean>();
        for (const x of halves) {
            if (this.edgeIds.has(x)) continue;
            const same = x === he || (x !== twin && (origin === dest ? this.sameWalk(x, he) : runsSameWay(x, he)));
            along.set(x, same ? forward : !forward);
        }
        // An edge of a face fitted to a mesh, or of a mesh's facet, follows that face.
        if (exact && halves.some((x) => x.face?.source)) this.result.sourced.edges++;
        const pcurves = he.tol !== undefined ? this.pcurves(along) : [];
        if (pcurves.length > 0) geom = this.data.add(`SURFACE_CURVE('',${geom},${stepList(pcurves)},.CURVE_3D.)`);
        const id = this.data.add(`EDGE_CURVE('',${this.vertex(start)},${this.vertex(end)},${geom},.T.)`);
        for (const [x, f] of along) this.edgeIds.set(x, { id, forward: f });
        return this.edgeIds.get(he)!;
    }

    /** An arc's `CIRCLE`, its parameter running with the arc's sweep. */
    private circle(c: ArcCurve, scale: number): string {
        const x = c.refAxis.clone().normalize();
        const y = c.normal.clone().cross(x).normalize();
        const x0 = x.clone().multiplyScalar(libm.cos(c.startAngle)).addScaledVector(y, libm.sin(c.startAngle));
        const nEff = c.normal.clone().multiplyScalar(Math.sign(c.sweepAngle) || 1);
        const axisZ = this.geom.worldDir(nEff).multiplyScalar(this.mirror ? -1 : 1);
        return this.data.add(`CIRCLE('',${this.axis(c.center, axisZ, this.geom.worldDir(x0))},${stepReal(c.radius * scale)})`);
    }

    /**
     * ADR-126 D8 — a tolerant edge's `PCURVE`s: on each B-spline face at it,
     * the half's trim, which is in the surface's own `(u, v)` (a
     * `trimmed-patch` on a NURBS or a rational Bézier patch, written with
     * that parameterization), run the way the `EDGE_CURVE` does. A reader
     * then has each face's own boundary, not only the 3D curve the faces
     * lie within the tolerance of.
     */
    private pcurves(along: ReadonlyMap<HalfEdge, boolean>): string[] {
        const out: string[] = [];
        for (const [x, forward] of along) {
            const face = x.face;
            const trim = x.paramTrim;
            if (!face || !trim || face.surface.kind !== 'trimmed-patch') continue;
            if (!isNurbsGridKind(face.surface.patch.kind)) continue;
            const surf = this.surface(face, () => {});
            if (!surf || surf.fitted) continue;
            const curve = this.trimCurve(trim.pieces, forward);
            const rep = this.data.add(`DEFINITIONAL_REPRESENTATION('',(${curve}),${this.parameterContext()})`);
            out.push(this.data.add(`PCURVE('',${surf.id},${rep})`));
            this.result.pcurves++;
        }
        return out;
    }

    /** A trim's rational cubic pieces as one 2D rational B-spline, reversed when `forward` is false. */
    private trimCurve(pieces: readonly ParametricTrimPiece[], forward: boolean): string {
        const ordered = forward ? pieces : [...pieces].reverse().map((p) => ({
            controls: [p.controls[3], p.controls[2], p.controls[1], p.controls[0]] as const,
            weights: [p.weights[3], p.weights[2], p.weights[1], p.weights[0]] as const,
        }));
        const ctrl: (readonly [number, number])[] = [];
        const w: number[] = [];
        const knots: number[] = [0, 0, 0, 0];
        ordered.forEach((p, i) => {
            // Scale each piece's weights so it starts on the last one's end weight.
            const k = i === 0 ? 1 : w[w.length - 1] / p.weights[0];
            for (let j = i === 0 ? 0 : 1; j < 4; j++) { ctrl.push(p.controls[j]); w.push(p.weights[j] * k); }
            pushAll(knots, (i === ordered.length - 1 ? [i + 1, i + 1, i + 1, i + 1] : [i + 1, i + 1, i + 1]));
        });
        const pts = stepList(ctrl.map((c) => this.data.add(`CARTESIAN_POINT('',${stepList([stepReal(c[0]), stepReal(c[1])])})`)));
        const { mults, values } = compressKnots(knots);
        const knotPart = `${stepList(mults)},${stepList(values.map(stepReal))},.UNSPECIFIED.`;
        if (w.every((x) => x === w[0])) return this.data.add(`B_SPLINE_CURVE_WITH_KNOTS('',3,${pts},.UNSPECIFIED.,.F.,.F.,${knotPart})`);
        return this.data.add(
            `(BOUNDED_CURVE()B_SPLINE_CURVE(3,${pts},.UNSPECIFIED.,.F.,.F.)B_SPLINE_CURVE_WITH_KNOTS(${knotPart})`
            + `CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE(${stepList(w.map(stepReal))})REPRESENTATION_ITEM(''))`,
        );
    }

    /** The 2D parameter-space context every `PCURVE` is in, written once. */
    private parameterContext(): string {
        this.paramContext ??= this.data.add(
            "(GEOMETRIC_REPRESENTATION_CONTEXT(2)PARAMETRIC_REPRESENTATION_CONTEXT()REPRESENTATION_CONTEXT('2D SPACE',''))",
        );
        return this.paramContext;
    }

    /** Do two uses of one self-loop (a rim) walk it the same way round? */
    private sameWalk(x: HalfEdge, he: HalfEdge): boolean {
        const tol = this.geom.localTolerance;
        const px = tessellateHalfEdge(x, tol, this.mesh);
        const ph = tessellateHalfEdge(he, tol, this.mesh);
        if (px.length < 2 || ph.length < 2) return false;
        return px[1].clone().sub(px[0]).dot(ph[1].clone().sub(ph[0])) > 0;
    }

    private loop(start: HalfEdge): string {
        const hs: HalfEdge[] = [];
        let h: HalfEdge = start;
        do {
            hs.push(h);
            h = h.next!;
            if (hs.length > 1_000_000) throw new Error('STEP export: a face loop does not close');
        } while (h !== start);
        // A mirror turns every loop the other way round its face.
        const order = this.mirror ? [...hs].reverse() : hs;
        const oriented = order.map((he) => {
            const e = this.edge(he);
            return this.data.add(`ORIENTED_EDGE('',*,*,${e.id},${stepBool(this.mirror ? !e.forward : e.forward)})`);
        });
        return this.data.add(`EDGE_LOOP('',${stepList(oriented)})`);
    }

    // ── Surfaces ────────────────────────────────────────────────────────

    /** The face's surface entity, written once (an offset patch's host first). */
    private surface(face: Face, why: (reason: string) => void): SurfaceOut | null {
        const g = this.geom.surface(face, why);
        return g ? this.writeSurface(g) : null;
    }

    private writeSurface(g: SurfaceGeom): SurfaceOut {
        const hit = this.surfaceIds.get(g);
        if (hit) return hit;
        let out: SurfaceOut;
        if (g.kind === 'plane') {
            out = { id: this.data.add(`PLANE('',${this.axis(g.origin, g.z, g.x)})`), sense: true, fitted: false };
        } else if (g.analytic && this.scale !== null) {
            // ADR-134 D3 — a recognized cylinder or cone, analytically; its
            // normal points away from the axis whatever the placement.
            const a = g.analytic;
            const place = this.axis(a.origin, this.geom.worldDir(a.axis), this.geom.worldDir(a.x));
            const r = stepReal(a.radius * this.scale);
            const id = a.type === 'cylinder'
                ? this.data.add(`CYLINDRICAL_SURFACE('',${place},${r})`)
                : this.data.add(`CONICAL_SURFACE('',${place},${r},${stepReal(a.semiAngle)})`);
            out = { id, sense: a.sense, fitted: false };
            this.result.analytic++;
        } else if (g.offset && g.host && this.scale !== null) {
            // An offset patch on a C¹ B-spline host: exactly, by reference.
            // A mirror turns the basis's S_u × S_v, so the distance turns too.
            const basis = this.writeSurface(g.host);
            const d = g.offset.distance * this.scale * (this.mirror ? -1 : 1);
            out = { id: this.data.add(`OFFSET_SURFACE('',${basis.id},${stepReal(d)},.F.)`), sense: g.sense, fitted: false };
            this.result.offsetSurfaces++;
        } else {
            if (g.host) this.writeSurface(g.host);
            out = { id: this.bsplineSurface(g.rows, g.weights, g.du, g.dv, g.ku, g.kv), sense: g.sense, fitted: g.fitted };
        }
        this.surfaceIds.set(g, out);
        return out;
    }

    // ── Faces and shells ────────────────────────────────────────────────

    /** The face's `ADVANCED_FACE`, written once however many shells hold it. */
    private face(face: Face): string | null {
        if (this.faceIds.has(face)) return this.faceIds.get(face)!;
        let reason = '';
        const surf = this.surface(face, (r) => { reason = r; });
        let id: string | null = null;
        if (!surf) {
            this.result.faces.skipped++;
            bump(this.result.skipped, reason || face.surface.kind);
        } else {
            const outer = this.loop(face.outerLoop!);
            const inner = face.innerLoops.map((l) => this.loop(l));
            this.faceParts.set(face, { outer, inner, surf });
            const bounds = [this.data.add(`FACE_OUTER_BOUND('',${outer},.T.)`)];
            for (const l of inner) bounds.push(this.data.add(`FACE_BOUND('',${l},.T.)`));
            if (surf.fitted) this.result.faces.fitted++;
            else this.result.faces.exact++;
            if (!surf.fitted && face.source) this.countSourced(face.source);
            id = this.data.add(`ADVANCED_FACE('',${stepList(bounds)},${surf.id},${stepBool(surf.sense)})`);
            if (face.color) this.result.styled.push({ item: id, color: face.color });
            if (face.source) this.itemSources.set(id, this.placedSource(face.source));
        }
        this.faceIds.set(face, id);
        return id;
    }

    /** `source` as written: its gap in file units. */
    private placedSource(source: FaceSource): FaceSource {
        if (source.gap === undefined) return { kind: source.kind };
        return { kind: source.kind, gap: source.gap * (this.scale ?? largestStretch(this.m)) };
    }

    /** A solid's closed shell, or a sheet's open one, of written face items; noting the items' sources. */
    private shell(items: readonly string[], closed: boolean): void {
        if (closed) this.result.solids.push(this.data.add(`MANIFOLD_SOLID_BREP('',${this.data.add(`CLOSED_SHELL('',${stepList(items)})`)})`));
        else this.result.sheets.push(this.data.add(`OPEN_SHELL('',${stepList(items)})`));
        for (const item of items) {
            const source = this.itemSources.get(item);
            if (source) this.result.sources.push({ item, source, sheet: !closed });
        }
    }

    /** A face written on a surface that came from a mesh, counted by where it came from. */
    private countSourced(source: FaceSource): void {
        const c = this.result.sourced;
        if (source.kind === 'faceted') { c.faceted++; return; }
        c.fitted++;
        if (source.gap !== undefined) c.fittedGap = Math.max(c.fittedGap, source.gap * (this.scale ?? largestStretch(this.m)));
    }

    /**
     * The face facing the other way: its loops run backwards and its normal
     * turns. Written as a face of its own rather than an ORIENTED_FACE of
     * the first, which OpenCASCADE does not close a second solid with.
     */
    private reversedFace(face: Face): string | null {
        const hit = this.reversedIds.get(face);
        if (hit) return hit;
        if (!this.face(face)) return null;
        const { outer, inner, surf } = this.faceParts.get(face)!;
        const bounds = [this.data.add(`FACE_OUTER_BOUND('',${outer},.F.)`)];
        for (const l of inner) bounds.push(this.data.add(`FACE_BOUND('',${l},.F.)`));
        const id = this.data.add(`ADVANCED_FACE('',${stepList(bounds)},${surf.id},${stepBool(!surf.sense)})`);
        this.reversedIds.set(face, id);
        if (face.color) this.result.styled.push({ item: id, color: face.color });
        if (face.source) this.itemSources.set(id, this.placedSource(face.source));
        return id;
    }

    /** The faces across `g`'s edges, every use of each (ADR-110). */
    private neighbors(g: Face): Face[] {
        const out: Face[] = [];
        for (const he of this.mesh.getFaceHalfEdges(g, 'all')) {
            let halves: HalfEdge[];
            try { halves = halfEdgesOfEdge(he); } catch { halves = he.twin ? [he, he.twin] : [he]; }
            for (const x of halves) if (x.face && x.face !== g && x.face.outerLoop) out.push(x.face);
        }
        return out;
    }

    /** `faces` split into the sets joined across their edges. */
    private components(faces: readonly Face[]): Face[][] {
        const pool = new Set(faces);
        const seen = new Set<Face>();
        const out: Face[][] = [];
        for (const f of faces) {
            if (seen.has(f)) continue;
            const members: Face[] = [];
            const stack = [f];
            seen.add(f);
            while (stack.length) {
                const g = stack.pop()!;
                members.push(g);
                for (const o of this.neighbors(g)) if (pool.has(o) && !seen.has(o)) { seen.add(o); stack.push(o); }
            }
            out.push(members);
        }
        return out;
    }

    /** Is every edge of `members` between two of them (and no more)? */
    private isClosed(members: readonly Face[]): boolean {
        const set = new Set(members);
        return members.every((g) => this.mesh.getFaceHalfEdges(g, 'all').every((he) => {
            let n = 0;
            let halves: HalfEdge[];
            try { halves = halfEdgesOfEdge(he); } catch { halves = he.twin ? [he, he.twin] : [he]; }
            for (const x of halves) if (x.face && set.has(x.face)) n++;
            return n === 2;
        }));
    }

    /** Faces as solids where they close, open shells where they do not. */
    private writeShells(faces: readonly Face[]): void {
        for (const members of this.components(faces)) {
            const written = members.map((g) => this.face(g)).filter((id): id is string => id !== null);
            if (written.length === 0) continue;
            this.shell(written, written.length === members.length && this.isClosed(members));
        }
    }

    write(): StepBrepResult {
        const faces = [...this.mesh.faces.values()].filter((f) => f.outerLoop);
        const radial = faces.some((f) => this.mesh.getFaceHalfEdges(f, 'all').some((he) => he.radialNext !== null || he.twin?.radialNext));
        if (!radial) {
            this.writeShells(faces);
            return this.done();
        }
        // ADR-110 — an edge of three or more faces has no place in a
        // manifold shell (D5): each cell the faces enclose is a solid,
        // bounded by the sides of its faces that face into it. A face whose
        // front faces in is used reversed. What bounds no cell (a fin, a
        // flange) is written as sheets. A face between two cells is written
        // twice, once each way.
        const cells = radialEdgeOpsOrNull()?.radialCells(this.mesh) ?? null;
        if (!cells) {
            this.result.faces.skipped += faces.length;
            bump(this.result.skipped, /* internal */ 'edge with more than two faces whose cells could not be read');
            return this.done();
        }
        const inCell = new Set<Face>();
        for (const cell of cells) {
            const items: string[] = [];
            let complete = true;
            for (const side of cell.sides) {
                inCell.add(side.face);
                const id = side.front ? this.reversedFace(side.face) : this.face(side.face);
                if (!id) { complete = false; continue; }
                items.push(id);
            }
            if (items.length === 0) continue;
            this.shell(items, complete);
        }
        this.writeShells(faces.filter((f) => !inCell.has(f)));
        return this.done();
    }

    private done(): StepBrepResult {
        this.result.worstFit = this.geom.worstFit;
        return this.result;
    }
}

/** Multiplicities and distinct values of a full knot vector. */
function compressKnots(k: readonly number[]): { mults: number[]; values: number[] } {
    const mults: number[] = [];
    const values: number[] = [];
    for (const x of k) {
        if (values.length > 0 && Math.abs(values[values.length - 1] - x) <= NURBS_COEFFICIENT_MATCH) mults[mults.length - 1]++;
        else { values.push(x); mults.push(1); }
    }
    return { mults, values };
}
