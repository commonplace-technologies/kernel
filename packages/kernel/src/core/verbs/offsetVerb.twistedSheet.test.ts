/**
 * Decision 2026-11-19: Offset wall on a sheet of twisted faces (a
 * hypar roof) is its shifted copy with straight side walls. Every copy
 * is the original surface translated by one vector, so it stays exact;
 * the volume is the thickness times the sheet's vector area.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { MeshHistory, meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { resolveMoveBend, type BendMode } from '../half-edge/BendResolve';
import { applyBendTopology, displaceVertices } from './VertexPlacement';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh, type Face, type Vertex } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadRadialRing } from '../half-edge/RadialRingCore';
import { exportPlacements } from '../../../../kernel-step/src/StepExporter';
import { offsetParams, offsetVerb } from './offsetVerb';
import type { MeshVerbContext, VerbResult } from './VerbCore';
import { developabilityCertificate, isPaperCertificate } from '../analysis/DevelopabilityCertificate';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { drawArc, drawArcParams } from './arcVerb';
import { skin, skinParams } from './skinVerb';
import { developableBrush, developableBrushParams } from './developableVerb';
import { drawRectangle, drawRectangleParams } from './rectangleVerb';
import { cuboid, cuboidParams } from './cuboidVerb';
import { placeMeshForCompose } from '../scene/PlaceMesh';
import type { VerbNotice } from './VerbNotice';

vi.setConfig({ testTimeout: 60_000 });

beforeAll(async () => { await loadRadialRing(); });

let refusals = 0;
beforeEach(() => {
    refusals = 0;
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => { refusals++; });
});
afterEach(() => { _resetMeshPostconditionGate(); });

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh; cm: MeshHistory } {
    const mesh = new HalfEdgeMesh();
    const cm = new MeshHistory();
    return { ctx: meshVerbContext(mesh, cm), mesh, cm };
}

/** Move `ids` by `d`, bending as `mode` says: the bend's answer made on the mesh, then the vertices moved (the Move verb's kernel steps). */
function bendMove(mesh: HalfEdgeMesh, ids: string[], d: Vector3, mode: BendMode): void {
    const bend = resolveMoveBend(mesh, ids, d, { mode });
    if (bend.kind === 'refused') throw new Error(bend.rejection.message);
    applyBendTopology(mesh, bend);
    displaceVertices(mesh, new Set(ids), d, bend.kind === 'resolved' ? bend.positions : null, { heldCurves: bend.kind === 'resolved' ? bend.heldCurves : undefined });
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

/** A flat sheet through `pts` (local XY, scaled by `s`, offset by `o`), split by `cuts` (index pairs). */
function sheet(mesh: HalfEdgeMesh, pts: ReadonlyArray<readonly [number, number]>, cuts: ReadonlyArray<readonly [number, number]>, s: number, o: Vector3): Vertex[] {
    const vs: Vertex[] = [mesh.addVertex(new Vector3(pts[0][0] * s, pts[0][1] * s, 0).add(o))];
    for (let i = 1; i < pts.length; i++) vs.push(mesh.makeEdgeVertex(vs[i - 1], new Vector3(pts[i][0] * s, pts[i][1] * s, 0).add(o)).vertex);
    mesh.makeFaceEdge(vs[vs.length - 1], vs[0]);
    for (const [a, b] of cuts) mesh.makeFaceEdge(vs[a], vs[b]);
    return vs;
}

/** Half the sum of the faces' Newell vectors: the sheet's vector area. */
function vectorArea(mesh: HalfEdgeMesh, faces: readonly Face[]): Vector3 {
    const n = new Vector3();
    for (const f of faces) {
        const p = mesh.getFaceVertices(f, 'outer').map((v) => v.position);
        for (let i = 0; i < p.length; i++) {
            const a = p[i], b = p[(i + 1) % p.length];
            n.x += (a.y - b.y) * (a.z + b.z);
            n.y += (a.z - b.z) * (a.x + b.x);
            n.z += (a.x - b.x) * (a.y + b.y);
        }
    }
    return n.multiplyScalar(0.5);
}

const SCALES = [{ s: 1, o: new Vector3() }, { s: 1000, o: new Vector3(5e4, -2e4, 300) }];

describe.each(SCALES)('Offset wall on a twisted sheet (scale $s)', ({ s, o }) => {
    function lift(mesh: HalfEdgeMesh, v: Vertex, z: number): void {
        bendMove(mesh, [v.id], new Vector3(0, 0, z * s), 'twist');
    }

    it('a roof of two hypars: one step, a closed exact slab, undo takes it back', async () => {
        const { ctx, mesh, cm } = doc();
        // Two quads side by side; a far corner of each lifted.
        const vs = sheet(mesh, [[0, 0], [3, 0], [6, 0], [6, 2], [3, 2], [0, 2]], [[1, 4]], s, o);
        lift(mesh, vs[2], 1);
        lift(mesh, vs[5], 1);
        const faces = [...mesh.faces.values()];
        expect(faces.map((f) => f.surface.kind)).toEqual(['ruled', 'ruled']);
        const area = vectorArea(mesh, faces);
        const before = json(mesh);
        const depth = cm.undoCount();

        const r = await offsetVerb(ctx, offsetParams.parse({ mode: 'wall', faceIds: faces.map((f) => f.id), distance: 0.2 * s }));
        expect(r.error).toBeUndefined();
        // The loss is stated: thinner than 0.2 where the roof leans.
        expect(r.notices.map((n) => n.code)).toContain('offset.thickness-varies');
        expect(cm.undoCount()).toBe(depth + 1);
        expect(validateMesh(mesh, '+1')).toEqual([]);
        // Two roofs and six rims.
        expect(mesh.faces.size).toBe(2 + 2 + 6);
        // The copy is the sheet moved by 0.2 along its vector area.
        const shift = area.clone().normalize().multiplyScalar(0.2 * s);
        const ids = new Set(vs.map((v) => v.id));
        const moved = new Set([...mesh.vertices.values()].filter((v) => !ids.has(v.id)));
        expect(moved.size).toBe(6);
        for (const v of vs) {
            const target = mesh.vertices.get(v.id)!.position.clone().add(shift);
            expect([...moved].some((c) => c.position.distanceTo(target) < 1e-9 * s)).toBe(true);
        }
        expect(Math.abs(computeSignedVolume(mesh))).toBeCloseTo(0.2 * s * area.length(), 6 - Math.log10(s ** 3));
        for (const f of mesh.faces.values()) expect(['ruled', 'planar']).toContain(f.surface.kind);
        const step = exportPlacements([{ mesh, world: new Matrix4() }], { projectName: 'T', author: '', timestamp: new Date(0) });
        expect(step.summary).toMatchObject({ solids: 1, faces: { exact: 10, skipped: 0 } });

        cm.undo();
        expect(json(mesh)).toBe(before);
        expect(refusals).toBe(0);
    });

    it('a twisted hexagon (a ruled chain): its copy keeps its rulings, moved', async () => {
        const { ctx, mesh } = doc();
        const vs = sheet(mesh, [[0, 0], [2, 0], [3, 1], [2, 2], [0, 2], [-1, 1]], [], s, o);
        lift(mesh, vs[2], 0.8);
        const [face] = [...mesh.faces.values()];
        expect(face.surface.kind).toBe('ruled-chain');
        const r = await offsetVerb(ctx, offsetParams.parse({ mode: 'wall', faceIds: [face.id], distance: -0.1 * s }));
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1')).toEqual([]);
        const copy = [...mesh.faces.values()].find((f) => f !== face && f.surface.kind === 'ruled-chain');
        expect(copy).toBeDefined();
        const shift = vectorArea(mesh, [face]).normalize().multiplyScalar(-0.1 * s);
        const ends = (h: { vertex: Vertex; twin: { vertex: Vertex } | null }) => [h.twin!.vertex.position, h.vertex.position];
        const s0 = face.surface.kind === 'ruled-chain' ? face.surface : null;
        const s1 = copy!.surface.kind === 'ruled-chain' ? copy!.surface : null;
        for (const [a, b] of [[s0!.rulingA, s1!.rulingA], [s0!.rulingB, s1!.rulingB]]) {
            const want = ends(a).map((p) => p.clone().add(shift));
            const got = ends(b);
            // The same edge, either way round.
            const d = Math.min(
                want[0].distanceTo(got[0]) + want[1].distanceTo(got[1]),
                want[0].distanceTo(got[1]) + want[1].distanceTo(got[0]),
            );
            expect(d).toBeLessThan(1e-9 * s);
        }
    });

    it('part of a twisted sheet takes its shifted slab, the rest joined at its edge (decision 2026-12-21); a sheet that folds back past square is still refused and unchanged', async () => {
        const { ctx, mesh } = doc();
        const vs = sheet(mesh, [[0, 0], [3, 0], [6, 0], [6, 2], [3, 2], [0, 2]], [[1, 4]], s, o);
        lift(mesh, vs[2], 1);
        const faces = [...mesh.faces.values()];
        const twisted = faces.find((f) => mesh.getFaceVertices(f).some((v) => v.id === vs[2].id))!;
        const flat = faces.find((f) => f !== twisted)!;
        const one = await offsetVerb(ctx, offsetParams.parse({ mode: 'wall', faceIds: [twisted.id], distance: 0.2 * s }));
        expect(one.error).toBeUndefined();
        expect(validateMesh(mesh, '+1')).toEqual([]);
        expect(mesh.faces.has(flat.id) && mesh.faces.has(twisted.id)).toBe(true);
        expect(Math.abs(computeSignedVolume(mesh))).toBeGreaterThan(0);

        // A strip folded back over itself, then twisted: its faces face
        // opposite ways, so no one shift thickens it.
        const { ctx: ctx2, mesh: m2 } = doc();
        const ws = sheet(m2, [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]], [[1, 4]], s, o);
        bendMove(m2, [ws[2].id, ws[3].id], new Vector3(-1.8 * s, 0, 0.3 * s), 'fold');
        lift(m2, ws[0], 0.3);
        const all = [...m2.faces.values()];
        expect(all.some((f) => f.surface.kind === 'ruled' && !m2.isFaceOuterLoopPlanar(f, 1e-6 * s))).toBe(true);
        const b2 = json(m2);
        const r = await offsetVerb(ctx2, offsetParams.parse({ mode: 'wall', faceIds: all.map((f) => f.id), distance: 0.1 * s }));
        expect(r.ok).toBe(false);
        expect(json(m2)).toBe(b2);
    });
});

//
// Decision 2026-11-19 carried to twisted sheets with CURVED rails:
// a Skin between two skew arcs and a Developable Brush that fell back to
// one ruled face. Offset wall (and a push of a lone twisted face) is the
// sheet's copy moved one way: the copy is the same rail pair translated,
// each rim the general cylinder an edge sweeps (paper), and the varying
// thickness is stated (`offset.thickness-varies`), measured square to
// the sheet. A flat sheet says nothing.
type P = [number, number, number];

/** The kernel verbs these scenarios call, by their registry ids, operands parsed as the registry parses them. */
const VERBS: Record<string, (ctx: MeshVerbContext, params: unknown) => Promise<VerbResult<unknown>>> = {
    'tool.arc': (c, p) => drawArc(c, drawArcParams.parse(p)),
    'tool.skin': (c, p) => skin(c, skinParams.parse(p)),
    'tool.developableBrush': (c, p) => developableBrush(c, developableBrushParams.parse(p)),
    'tool.rectangle': (c, p) => drawRectangle(c, drawRectangleParams.parse(p)),
    'tool.cuboid': (c, p) => cuboid(c, cuboidParams.parse(p)),
    'tool.offset': (c, p) => offsetVerb(c, offsetParams.parse(p)),
};

/** One mesh on the headless history (`meshVerbContext`), its verbs run by id. */
class Doc {
    mesh = new HalfEdgeMesh();
    ctx: MeshHostContext = meshVerbContext(this.mesh);
    readonly s: number;
    readonly o: Vector3;
    constructor(s: number, o: Vector3) { this.s = s; this.o = o; }
    /** A point of the unit-scale design, scaled and moved. */
    p(x: number, y: number, z: number): P { return [x * this.s + this.o.x, y * this.s + this.o.y, z * this.s + this.o.z]; }
    /** Replace the document by `mesh`, with a fresh history. */
    reset(mesh: HalfEdgeMesh): void { this.mesh = mesh; this.ctx = meshVerbContext(mesh); }
    async tryRun(id: string, params: unknown): Promise<VerbResult<unknown>> { return VERBS[id](this.ctx, params); }
    async run(id: string, params: unknown): Promise<readonly VerbNotice[]> {
        const r = await this.tryRun(id, params);
        if (!r.ok) throw new Error(`${id}: ${JSON.stringify(r.error)}`);
        return r.notices;
    }
}

/** As `vectorArea`, curved edges densely sampled: the sheet's vector area. */
function sampledVectorArea(mesh: HalfEdgeMesh, faces: readonly Face[]): Vector3 {
    const n = new Vector3();
    for (const f of faces) {
        const p: Vector3[] = [];
        for (const he of mesh.getFaceHalfEdges(f, 'outer')) {
            const pts = he.curve.type === 'line' ? [he.twin!.vertex.position] : sampleHalfEdgeUniform(he, 2001, mesh).slice(0, -1);
            p.push(...pts);
        }
        for (let i = 0; i < p.length; i++) {
            const a = p[i], b = p[(i + 1) % p.length];
            n.x += (a.y - b.y) * (a.z + b.z);
            n.y += (a.z - b.z) * (a.x + b.x);
            n.z += (a.x - b.x) * (a.y + b.y);
        }
    }
    return n.multiplyScalar(0.5);
}

/**
 * A Skin between two skew arcs: one twisted ruled face with arc rails.
 * Drawn at unit size, then scaled and moved whole: a Skin or Brush of
 * a twisted face drawn at building scale is slow (reported separately).
 */
async function skinOfArcs(d: Doc): Promise<void> {
    await d.run('tool.arc', { start: [0, 0, 0], through: [1, 0.5, 0], end: [2, 0, 0] });
    await d.run('tool.arc', { start: [0, 2, 1], through: [1, 2.5, 0], end: [2, 2, -1] });
    const arcs = [...d.mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc' && h.twin && h.id < h.twin.id);
    await d.run('tool.skin', { firstRailEdgeId: arcs[0].id, secondRailEdgeId: arcs[1].id });
    await toScale(d);
}

/** A Developable Brush whose rails no developable spans: one ruled face between Béziers (ADR-031). */
async function brushFallback(d: Doc): Promise<void> {
    await d.run('tool.developableBrush', {
        railA: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]],
        railB: [[0, 2, 1], [1, 2, 0.3], [2, 2, -0.3], [3, 2, -1]],
    });
    await toScale(d);
}

/** The sheet scaled and moved whole to the scenario's frame (curves carried exactly), on a fresh history. */
async function toScale(d: Doc): Promise<void> {
    if (d.s === 1 && d.o.lengthSq() === 0) return;
    const m = new Matrix4().makeTranslation(d.o).multiply(new Matrix4().makeScale(d.s, d.s, d.s));
    d.reset(placeMeshForCompose(d.mesh, m));
}

describe.each(SCALES)('Offset of a twisted sheet with curved rails (scale $s)', ({ s, o }) => {
    for (const [name, make] of [['a Skin between two skew arcs', skinOfArcs], ['a Brush that fell back to a ruled face', brushFallback]] as const) {
        it(`${name}: wall is the exact shifted copy, rims paper, the thinning stated, undo takes it back`, async () => {
            const d = new Doc(s, o);
            await make(d);
            const mesh = d.mesh;
            const [sheet] = [...mesh.faces.values()];
            expect(mesh.faces.size).toBe(1);
            expect(sheet.surface.kind).toBe('ruled');
            expect(mesh.getFaceHalfEdges(sheet, 'outer').some((h) => h.curve.type !== 'line')).toBe(true);
            expect(isPaperCertificate(developabilityCertificate(mesh, sheet))).toBe(false);
            const area = sampledVectorArea(mesh, [sheet]);
            const exportOf = () => exportPlacements([{ mesh, world: new Matrix4() }], { projectName: 'T', author: '', timestamp: new Date(0) }).summary;
            // A ruled face between two skew arcs is not a NURBS: STEP carries it fitted (ADR-114 D4), its copy too.
            const fittedSheet = exportOf().faces.fitted;
            const before = json(mesh);
            const curvesBefore = mesh.getFaceHalfEdges(sheet, 'outer').filter((h) => h.curve.type !== 'line').map((h) => JSON.stringify(h.curve));
            const depth = d.ctx.commandManager.undoCount();
            const t = 0.2 * s;

            const notices = await d.run('tool.offset', { mode: 'wall', faceIds: [sheet.id], distance: t });
            expect(d.ctx.commandManager.undoCount()).toBe(depth + 1);
            expect(validateMesh(mesh, '+1')).toEqual([]);
            expect(mesh.faces.size).toBe(6);
            // The original keeps its curves.
            const kept = mesh.faces.get(sheet.id)!;
            expect(mesh.getFaceHalfEdges(kept, 'outer').filter((h) => h.curve.type !== 'line').map((h) => JSON.stringify(h.curve)).sort()).toEqual([...curvesBefore].sort());

            // The copy: the same ruled surface, every curve translated by one vector.
            const copy = [...mesh.faces.values()].find((f) => f !== kept && f.surface.kind === 'ruled'
                && mesh.getFaceHalfEdges(f, 'outer').every((h) => !mesh.getFaceHalfEdges(kept, 'outer').includes(h.twin!))
                && mesh.getFaceHalfEdges(f, 'outer').filter((h) => h.curve.type !== 'line').length === curvesBefore.length);
            expect(copy).toBeDefined();
            const keptPts = mesh.getFaceVertices(kept, 'outer').map((v) => v.position);
            const copyPts = mesh.getFaceVertices(copy!, 'outer').map((v) => v.position);
            const shift = copyPts[0].clone().sub(keptPts.reduce((best, p) => (p.distanceTo(copyPts[0]) < best.distanceTo(copyPts[0]) ? p : best)));
            expect(shift.length()).toBeCloseTo(t, 9 - Math.log10(s));
            expect(shift.clone().normalize().dot(area.clone().normalize())).toBeCloseTo(1, 4);
            for (const h of mesh.getFaceHalfEdges(copy!, 'outer')) {
                if (h.curve.type === 'line') continue;
                // Each curve point is a point of the original's curves moved by `shift`.
                for (const p of sampleHalfEdgeUniform(h, 9, mesh)) {
                    const back = p.clone().sub(shift);
                    const near = Math.min(...mesh.getFaceHalfEdges(kept, 'outer').filter((k) => k.curve.type !== 'line')
                        .map((k) => Math.min(...sampleHalfEdgeUniform(k, 4001, mesh).map((q) => q.distanceTo(back)))));
                    expect(near).toBeLessThan(2e-3 * s);
                }
            }
            // Every rim is paper: a parallelogram, or the cylinder a curve sweeps.
            for (const f of mesh.faces.values()) {
                if (f === kept || f === copy) continue;
                expect(isPaperCertificate(developabilityCertificate(mesh, f))).toBe(true);
            }
            // A translate sweeps the vector area: volume = shift · area.
            expect(Math.abs(computeSignedVolume(mesh)) / Math.abs(shift.dot(area))).toBeCloseTo(1, 3);
            expect(exportOf()).toMatchObject({ solids: 1, faces: { exact: 6 - 2 * fittedSheet, fitted: 2 * fittedSheet, skipped: 0 } });

            // The loss is stated, with numbers under the distance.
            const loss = notices.find((n) => n.code === 'offset.thickness-varies');
            expect(loss).toBeDefined();
            expect(loss!.level).toBe('warning');
            const nums = [...loss!.message.matchAll(/(\d+(?:\.\d+)?(?:e[-+]?\d+)?)/g)].map((m) => Number(m[1])).filter((x) => x > 0 && x <= t * (1 + 1e-9));
            expect(nums.length).toBeGreaterThanOrEqual(2);
            expect(Math.min(...nums)).toBeLessThan(0.95 * t);

            d.ctx.commandManager.undo();
            expect(json(mesh)).toBe(before);
            expect(refusals).toBe(0);
        });
    }

    it('a push of a lone twisted face states the same loss; a flat sheet says nothing', async () => {
        const d = new Doc(s, o);
        await skinOfArcs(d);
        const [sheet] = [...d.mesh.faces.values()];
        const notices = await d.run('tool.offset', { mode: 'push', faceIds: [sheet.id], distance: 0.2 * s });
        expect(validateMesh(d.mesh, '+1')).toEqual([]);
        expect(notices.map((n) => n.code)).toContain('offset.thickness-varies');

        const flat = new Doc(s, o);
        await flat.run('tool.rectangle', { corners: [flat.p(0, 0, 0), flat.p(2, 0, 0), flat.p(2, 2, 0), flat.p(0, 2, 0)] });
        const [f] = [...flat.mesh.faces.values()];
        const pushed = await flat.run('tool.offset', { mode: 'push', faceIds: [f.id], distance: 0.2 * s });
        expect(pushed.map((n) => n.code)).not.toContain('offset.thickness-varies');
        const flat2 = new Doc(s, o);
        await flat2.run('tool.rectangle', { corners: [flat2.p(0, 0, 0), flat2.p(2, 0, 0), flat2.p(2, 2, 0), flat2.p(0, 2, 0)] });
        const walled = await flat2.run('tool.offset', { mode: 'wall', faceIds: flat2.mesh.faces.size ? [...flat2.mesh.faces.keys()] : [], distance: 0.2 * s });
        expect(walled.map((n) => n.code)).not.toContain('offset.thickness-varies');
    });

    // ADR-113 D4: one face of the slab alone. Its arcs run along curved
    // faces left out, so the wall ends flush with them: each corner of the
    // end lands on the face beside it, and the gap between is stated.
    for (const distance of [0.05, -0.05]) {
        it(`each arc-edged face of the slab alone (${distance}): the end's corners on the faces beside it, both losses stated; undo takes it back`, async () => {
            const d = new Doc(s, o);
            await skinOfArcs(d);
            await d.run('tool.offset', { mode: 'push', faceIds: [...d.mesh.faces.keys()], distance: 0.2 * s });
            const curved = [...d.mesh.faces.values()].filter((f) => d.mesh.getFaceHalfEdges(f, 'outer').some((h) => h.curve.type === 'arc'));
            expect(curved.length).toBe(4);
            const start = json(d.mesh);
            for (const id of curved.map((f) => f.id)) {
                d.reset(new HalfEdgeMesh());
                d.mesh.fromJSON(JSON.parse(start));
                const before = json(d.mesh);
                const r = await d.tryRun('tool.offset', { mode: 'wall', faceIds: [id], distance: distance * s });
                expect(r.error).toBeUndefined();
                expect(validateMesh(d.mesh, '+1')).toEqual([]);
                const codes = r.notices.map((n) => n.code);
                expect(codes).toContain('offset.thickness-varies');
                expect(codes).toContain('offset.end-refit');
                const said = Number(/up to ([\d.e+-]+)/.exec(r.notices.find((n) => n.code === 'offset.end-refit')!.message)![1]);
                expect(said).toBeGreaterThan(0);
                expect(said).toBeLessThan(0.1 * Math.abs(distance) * s);
                d.ctx.commandManager.undo();
                expect(json(d.mesh)).toBe(before);
            }
            expect(refusals).toBe(0);
        });
    }

    // ADR-113 D4: the slab is a closed solid whose twisted faces have arc
    // edges. Each arc's copy is the arc through its copied ends and its
    // midpoint, solved in the tangent planes either side of it.
    for (const [which, distance] of [['every face, outward', 0.1], ['every face, inward', -0.05], ['the curved faces, inward', -0.05]] as const) {
        it(`a wall on the slab, ${which}: arcs copied as arcs, flat copies on their planes, the thickness stated; undo takes it back`, async () => {
            const d = new Doc(s, o);
            await skinOfArcs(d);
            await d.run('tool.offset', { mode: 'push', faceIds: [...d.mesh.faces.keys()], distance: 0.2 * s });
            const mesh = d.mesh;
            expect(validateMesh(mesh, '+1')).toEqual([]);
            const before = json(mesh);
            const hasArc = (f: Face) => mesh.getFaceHalfEdges(f, 'outer').some((h) => h.curve.type === 'arc');
            const flat = [...mesh.faces.values()].filter((f) => !hasArc(f));
            const curved = [...mesh.faces.values()].filter(hasArc);
            expect(curved.length).toBe(4);
            const selected = which.startsWith('every') ? [...mesh.faces.values()] : curved;
            const arcsBefore = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc').length;
            const r = await d.tryRun('tool.offset', { mode: 'wall', faceIds: selected.map((f) => f.id), distance: distance * s });
            expect(r.error).toBeUndefined();
            expect(validateMesh(mesh, '+1')).toEqual([]);
            // Every arc of the selection has an arc copy.
            expect([...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc').length).toBe(2 * arcsBefore);
            const copies = [...mesh.faces.values()].filter((f) => !before.includes(`"${f.id}"`));
            for (const f of flat.filter((g) => selected.includes(g))) {
                const p = mesh.getFaceVertices(f, 'outer').map((v) => v.position);
                const n = new Vector3().crossVectors(p[1].clone().sub(p[0]), p[2].clone().sub(p[0])).normalize();
                expect(copies.some((g) => mesh.getFaceVertices(g, 'outer').every((x) => Math.abs(Math.abs(x.position.clone().sub(p[0]).dot(n)) - Math.abs(distance) * s) < 1e-9 * s))).toBe(true);
            }
            expect(exportPlacements([{ mesh, world: new Matrix4() }], { projectName: 'T', author: '', timestamp: new Date(0) }).summary).toMatchObject({ faces: { skipped: 0 } });
            const loss = r.notices.find((n) => n.code === 'offset.thickness-varies');
            expect(loss).toBeDefined();
            const [thin, thick] = [...loss!.message.matchAll(/([\d.]+(?:e[+-]?\d+)?) to ([\d.]+(?:e[+-]?\d+)?)/g)][0].slice(1).map(Number);
            expect(thin).toBeGreaterThan(0.5 * Math.abs(distance) * s);
            expect(thin).toBeLessThan(thick);
            expect(thick).toBeLessThan(1.5 * Math.abs(distance) * s);
            d.ctx.commandManager.undo();
            expect(json(mesh)).toBe(before);
            expect(refusals).toBe(0);
        });
    }
});

//
// ADR-113 D4: a wall on a closed solid with twisted faces (a box whose top
// corner was lifted, so its top and the two sides at that corner are
// bilinear quads). Each corner of the copy is solved in the copies of the
// planes there, a twisted face giving its tangent plane; a twisted face's
// copy is the bilinear patch through its new corners (exact), and the
// thickness it then has across the face is stated, never silent.
describe.each(SCALES)('Offset wall on a solid with twisted faces (scale $s)', ({ s, o }) => {
    const at = (x: number, y: number, z: number): P => [x * s + o.x, y * s + o.y, z * s + o.z];
    async function twistedBox() {
        const d = new Doc(s, o);
        await d.run('tool.cuboid', { base: { kind: 'rectangle', corners: [at(0, 0, 0), at(2, 0, 0), at(2, 2, 0), at(0, 2, 0)] }, height: 2 * s });
        const mesh = d.mesh;
        const corner = [...mesh.vertices.values()].find((v) => v.position.distanceTo(new Vector3(...at(2, 2, 2))) < 1e-9 * s)!;
        // The top corner lifted, its faces twisting (the Move verb's kernel steps).
        bendMove(mesh, [corner.id], new Vector3(0, 0, 0.5 * s), 'twist');
        expect(validateMesh(mesh, '+1')).toEqual([]);
        const c = d.ctx;
        const run = (id: string, params: unknown) => d.tryRun(id, params);
        const twisted = (f: Face) => !mesh.isFaceOuterLoopPlanar(f, 1e-6 * s);
        expect([...mesh.faces.values()].filter(twisted).length).toBeGreaterThanOrEqual(1);
        return { c, mesh, run, twisted };
    }
    const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
    const exportOf = (mesh: HalfEdgeMesh) => exportPlacements([{ mesh, world: new Matrix4() }], { projectName: 'T', author: '', timestamp: new Date(0) }).summary;

    for (const [name, distance] of [['the sealed hollow, inward', -0.2], ['the sealed hollow, outward', 0.2]] as const) {
        it(`${name}: a second exact shell, flat copies on their planes, the thickness stated; undo takes it back`, async () => {
            const { c, mesh, run, twisted } = await twistedBox();
            const before = json(mesh);
            const flat = [...mesh.faces.values()].filter((f) => !twisted(f));
            const r = await run('tool.offset', { mode: 'wall', faceIds: [...mesh.faces.keys()], distance: distance * s });
            expect(r.error).toBeUndefined();
            expect(validateMesh(mesh, '+1')).toEqual([]);
            expect(mesh.faces.size).toBe(12);
            // Each flat face's copy lies in its plane moved by the distance.
            const copies = [...mesh.faces.values()].filter((f) => !before.includes(`"${f.id}"`));
            for (const f of flat) {
                const p = mesh.getFaceVertices(f, 'outer').map((v) => v.position);
                const n = new Vector3().crossVectors(p[1].clone().sub(p[0]), p[2].clone().sub(p[0])).normalize();
                const moved = copies.find((g) => {
                    const q = mesh.getFaceVertices(g, 'outer').map((v) => v.position);
                    return q.length === p.length && q.every((x) => Math.abs(Math.abs(x.clone().sub(p[0]).dot(n)) - 0.2 * s) < 1e-9 * s);
                });
                expect(moved).toBeDefined();
            }
            // The wall is about the distance times the box's area: a skin of
            // 0.2 thins or thickens toward its edges and corners only.
            const v1 = Math.abs(computeSignedVolume(mesh));
            const wall = v1; // the two shells: the volume between them
            const area = flat.concat([...mesh.faces.values()].filter((f) => before.includes(`"${f.id}"`) && twisted(f)))
                .reduce((a, f) => a + computeFaceSurfaceArea(mesh, f), 0);
            const skin = 0.2 * s * area;
            expect(Math.abs(wall) / skin).toBeGreaterThan(distance < 0 ? 0.8 : 1);
            expect(Math.abs(wall) / skin).toBeLessThan(distance < 0 ? 1 : 1.25);
            expect(exportOf(mesh)).toMatchObject({ faces: { skipped: 0 } });
            const loss = r.notices.find((n) => n.code === 'offset.thickness-varies');
            expect(loss).toBeDefined();
            expect(loss!.message).toMatch(/fitted again/);
            c.commandManager.undo();
            expect(json(mesh)).toBe(before);
            expect(refusals).toBe(0);
        });
    }

    it('the twisted top alone, the box opened below it; and the box opened at its flat bottom', async () => {
        for (const keep of ['top', 'all-but-bottom'] as const) {
            const { mesh, run } = await twistedBox();
            const ids = [...mesh.faces.values()].filter((f) => {
                const zs = mesh.getFaceVertices(f).map((v) => v.position.z - o.z);
                return keep === 'top' ? zs.every((z) => z > 1.5 * s) : !zs.every((z) => z < 0.5 * s);
            }).map((f) => f.id);
            const r = await run('tool.offset', { mode: 'wall', faceIds: ids, distance: -0.2 * s });
            expect(r.error).toBeUndefined();
            expect(validateMesh(mesh, '+1')).toEqual([]);
            expect(r.notices.map((n) => n.code)).toContain('offset.thickness-varies');
        }
    });

    for (const distance of [-0.2, 0.2]) {
        it(`a wall that ends flush with the twisted top left out (${distance}): its end on the top, the gap stated; undo takes it back`, async () => {
            const { c, mesh, run, twisted } = await twistedBox();
            const before = json(mesh);
            const top = [...mesh.faces.values()].find(twisted)!;
            const q = mesh.getFaceVertices(top, 'outer').map((v) => v.position.clone());
            // The twisted top as it was: z = 2 + x·y/8 over the box's square, in the unit design.
            const onTop = (p: Vector3) => {
                const x = (p.x - o.x) / s, y = (p.y - o.y) / s, z = (p.z - o.z) / s;
                return Math.abs(z - (2 + (x * y) / 8)) * s;
            };
            expect(Math.max(...q.map(onTop))).toBeLessThan(1e-9 * s);
            const flatOnes = [...mesh.faces.values()].filter((f) => !twisted(f));
            const r = await run('tool.offset', { mode: 'wall', faceIds: flatOnes.map((f) => f.id), distance: distance * s });
            expect(r.error).toBeUndefined();
            expect(validateMesh(mesh, '+1')).toEqual([]);
            // The five walls and their copies, a rim along each edge of the top; the top itself is gone.
            expect(mesh.faces.has(top.id)).toBe(false);
            expect(mesh.faces.size).toBe(14);
            // Every corner of the wall's end lies on the twisted top, exactly.
            const ends = [...mesh.faces.values()].filter((f) => !before.includes(`"${f.id}"`) && mesh.getFaceVertices(f).every((v) => onTop(v.position) < 1e-6 * s));
            expect(ends.length).toBe(4);
            for (const f of ends) for (const v of mesh.getFaceVertices(f)) expect(onTop(v.position)).toBeLessThan(1e-9 * s);
            // Each flat face's copy lies in its plane moved by the distance.
            const copies = [...mesh.faces.values()].filter((f) => !before.includes(`"${f.id}"`));
            for (const f of flatOnes) {
                const p = mesh.getFaceVertices(f, 'outer').map((v) => v.position);
                const n = new Vector3().crossVectors(p[1].clone().sub(p[0]), p[2].clone().sub(p[0])).normalize();
                expect(copies.some((g) => mesh.getFaceVertices(g, 'outer').every((x) => Math.abs(Math.abs(x.position.clone().sub(p[0]).dot(n)) - 0.2 * s) < 1e-9 * s))).toBe(true);
            }
            expect(exportOf(mesh)).toMatchObject({ faces: { skipped: 0 } });
            // Between its corners the end is a twisted quad of its own: how far it strays is stated.
            const gap = r.notices.find((n) => n.code === 'offset.end-refit');
            expect(gap).toBeDefined();
            expect(gap!.level).toBe('warning');
            const said = Number(/up to ([\d.e+-]+)/.exec(gap!.message)![1]);
            expect(said).toBeGreaterThan(0);
            expect(said).toBeLessThan(0.01 * s);
            c.commandManager.undo();
            expect(json(mesh)).toBe(before);
            expect(refusals).toBe(0);
        });
    }

});
