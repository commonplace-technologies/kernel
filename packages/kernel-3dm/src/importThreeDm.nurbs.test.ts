/**
 * ADR-035 Phase 5: a NURBS face reaches Modeler through the `.3dm` import.
 * An untrimmed bicubic surface that is a Rhino object of its own becomes
 * a `nurbs-surface-bicubic` face; every other curved face still comes in
 * as facets, and the ledger says why. Fixtures are written by rhino3dm in
 * the test, as in `importThreeDm.test.ts`.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { loadRhino3dm } from './rhino3dmLoad';

import { importThreeDm, checkAndBuildThreeDm } from './importThreeDm.testutil';
import { modernModule } from './rhino3dmModern';
import { rhinoFileToImportIR, type RhinoFile3dm } from './rhino3dmReader';
import type { BuiltDefinition } from '../../kernel/src/core/io/generated-import/buildFromImportIR';
import { runOracle } from '../../kernel/src/core/io/generated-import/oracle';
import type { ImportIR } from '../../kernel/src/core/io/generated-import/ImportIR';
import { isNurbsSurfaceBicubicFace } from '../../kernel/src/core/half-edge/FaceSurface';
import { validateMesh } from '../../kernel/src/core/half-edge/MeshValidator';
import { bumpSurface, namedAttributes, newThreeDmFile, periodicBand, polarBump, withSurfacesReportedTrimmed, p3, cp4 } from './threeDmFixtures.testutil';
import { computeEulerPoincareCounts, computeSignedVolume } from '../../kernel/src/core/half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../../kernel/src/core/half-edge/DevelopedArcCore';
import { nurbsSurfacePoint } from '../../kernel/src/core/io/generated-import/importNurbs';
import type { HalfEdgeMesh } from '../../kernel/src/core/half-edge/HalfEdgeMesh';

/* eslint-disable @typescript-eslint/no-explicit-any -- rhino3dm's runtime API, typed only where the reader uses it */
let rh: any;
beforeAll(async () => { rh = await loadRhino3dm(); await loadDevelopedArcEvaluator(); });

const newFile = () => newThreeDmFile(rh);
const named = (name: string) => namedAttributes(rh, name);
const bump = (order: number, n?: number, w?: number) => bumpSurface(rh, order, n, w);
const built = (bs: BuiltDefinition[] | undefined, name: string) => bs!.find((b) => b.name === name)!;
const curvedFaces = (r: { ledger: { subject: string; effect: string; detail: string; count?: number }[] }) =>
    r.ledger.filter((e) => e.subject === 'curved faces');

describe('importThreeDm — NURBS faces (ADR-035 Phase 5)', () => {
    it('builds an untrimmed bicubic surface as one NURBS face, valid, in meters', async () => {
        const doc = newFile();
        doc.objects.addSurface(bump(4), named('Bump'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'bump.3dm' });
        expect(r.stage).toBe('built');
        expect(r.stats!.exactNurbs).toBe(1);
        expect(r.stats!.curvedSampled + r.stats!.curvedFromMesh).toBe(0);

        const def = r.ir!.definitions[0];
        expect(def.faces).toHaveLength(0);
        expect(def.surfaces).toHaveLength(1);
        expect(def.surfaces![0].nurbs.knotsU).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
        expect(r.oracle!.checks.find((c) => c.id === 'surfaces')?.status).toBe('pass');

        const b = built(r.built, 'Bump');
        expect(b.status).toBe('built');
        expect(b.nurbsFaces).toBe(1);
        expect(b.mesh!.faces.size).toBe(1);
        const face = [...b.mesh!.faces.values()][0];
        expect(face.surface.kind).toBe('nurbs-surface-bicubic');
        expect(validateMesh(b.mesh!)).toEqual([]);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: false })).toEqual([]);
        // Written in meters: the far corner control is at (3, 3, 0) m.
        if (!isNurbsSurfaceBicubicFace(face.surface)) throw new Error('not a NURBS face');
        const far = face.surface.surface.controls[15];
        expect(far.x).toBeCloseTo(3, 12);
        expect(far.y).toBeCloseTo(3, 12);

        expect(curvedFaces(r).find((e) => e.effect === 'kept')?.count).toBe(1);
        expect(r.ledger.find((e) => e.subject === 'NURBS faces' && e.effect === 'kept')?.count).toBe(1);
    });

    it('keeps a rational surface with an inner knot exactly, its six sides as edges', async () => {
        const doc = newFile();
        doc.objects.addSurface(bump(4, 5, 2), named('Rational'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'rational.3dm' });
        expect(r.stage).toBe('built');
        const s = r.ir!.definitions[0].surfaces![0].nurbs;
        expect(s.countU).toBe(5);
        expect(s.knotsU).toEqual([0, 0, 0, 0, 0.5, 1, 1, 1, 1]);
        expect(Math.max(...s.weights)).toBe(2);
        const b = built(r.built, 'Rational');
        expect(b.nurbsFaces).toBe(1);
        // Two Bézier pieces along each side: 2·2 + 2·2 boundary edges.
        const face = [...b.mesh!.faces.values()][0];
        expect(b.mesh!.getFaceHalfEdges(face, 'outer')).toHaveLength(8);
        expect(validateMesh(b.mesh!)).toEqual([]);
    });

    it('a surface of degree above 3 comes in exact at its own degrees, as a trimmed patch (ADR-127)', async () => {
        const doc = newFile();
        doc.objects.addSurface(bump(5, 5), named('Quartic'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'quartic.3dm' });
        expect(r.stage).toBe('built');
        expect(r.stats!.exactNurbs).toBe(1);
        expect(r.stats!.notExact.degree).toBe(0);
        expect(r.stats!.curvedSampled).toBe(0);
        const shell = r.ir!.definitions[0].shells![0];
        expect([shell.faces[0].surface!.nurbs.degreeU, shell.faces[0].surface!.nurbs.degreeV]).toEqual([4, 4]);
        // Its sides are straight: four edges, a line each.
        expect(shell.edges.map((e) => e.bezier)).toEqual([undefined, undefined, undefined, undefined]);
        const b = built(r.built, 'Quartic');
        expect(b.status).toBe('built');
        const face = [...b.mesh!.faces.values()][0];
        expect(face.surface.kind === 'trimmed-patch' && face.surface.patch.kind).toBe('nurbs-surface');
        expect(validateMesh(b.mesh!, '+1', { expectClosed: false })).toEqual([]);
    });

    it('a surface of degree 4 × 3 extruded and capped comes in as one closed exact shell (ADR-127)', async () => {
        const doc = newFile();
        const ns = rh.NurbsSurface.create(3, false, 5, 4, 5, 4);
        for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) ns.points.setPoint(i, j, cp4([i * 750 + 250 * Math.sin(2 * j), j * 1000 + 250 * Math.sin(i), 300 * Math.sin(i + 2 * j), 1]));
        [0, 0, 0, 0, 1, 1, 1, 1].forEach((k: number, i: number) => ns.knotsU.set(i, k));
        [0, 0, 0, 1, 1, 1].forEach((k: number, i: number) => ns.knotsV.set(i, k));
        doc.objects.addBrep(brepOf(ns).faces.get(0).createExtrusion(down(2000), true), named('Quartic box'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'quartic-box.3dm' });
        expect(r.stats!.notExact.degree).toBe(0);
        expect(r.stats!.exactNurbs).toBe(6);
        const b = built(r.built, 'Quartic box');
        expect(b.status).toBe('built');
        expect(b.open).toBe(false);
        const general = [...b.mesh!.faces.values()].filter((f) => f.surface.kind === 'trimmed-patch' && f.surface.patch.kind === 'nurbs-surface');
        // The two caps (4 × 3) and the two walls under their v-sides (quartics swept along a line).
        expect(general.length).toBe(4);
        // The caps' u-sides are quartics, held at their degree.
        const quartics = [...b.mesh!.halfEdges.values()].filter((h) => h.curve.type === 'rational-bezier-general' && h.curve.controls.length === 5);
        expect(quartics.length).toBeGreaterThan(0);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: true })).toEqual([]);
    });

    it('a surface of degree 2 is raised to 3 × 3, exactly, and comes in as a NURBS face', async () => {
        const doc = newFile();
        doc.objects.addSurface(bump(3), named('Quadratic'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'quadratic.3dm' });
        expect(r.stage).toBe('built');
        expect(r.stats!.exactNurbs).toBe(1);
        const s = r.ir!.definitions[0].surfaces![0].nurbs;
        expect([s.degreeU, s.degreeV]).toEqual([3, 3]);
        // The source's own points on it, within the file's tolerance (the oracle measured them).
        expect(r.oracle!.checks.find((c) => c.id === 'surfaces')?.status).toBe('pass');
        expect(r.oracle!.checks.find((c) => c.id === 'surfaces')!.measured!).toBeLessThan(1e-9);
        expect(built(r.built, 'Quadratic').nurbsFaces).toBe(1);
    });

    it('a trimmed face on a surface closed on itself is cut across its seam into two exact trimmed faces', () => {
        const doc = newFile();
        doc.objects.addSurface(periodicBand(rh), named('Trimmed'));
        const file = modernModule(rh).File3dm.fromByteArray(doc.toByteArray()) as RhinoFile3dm;
        const module = withSurfacesReportedTrimmed(rh);
        const read = rhinoFileToImportIR(file as RhinoFile3dm, module);
        expect(read.stats.notExact.trimmed).toBe(0);
        expect(read.stats.exactNurbs).toBe(1);
        expect(read.stats.trimmedNurbs).toBe(1);
        expect(read.stats.cutClosed).toBe(1);
        const shell = read.ir.definitions[0].shells![0];
        // Two halves of the band, each bounded by its trims: the seam on one side, the cut on the other.
        expect(shell.faces).toHaveLength(2);
        for (const f of shell.faces) {
            expect(f.trims).toBeDefined();
            expect(f.loops).toHaveLength(1);
            expect(f.loops[0]).toHaveLength(f.trims![0].length);
        }
        const checked = checkAndBuildThreeDm(read.ir, read.absoluteTolerance, read.stats);
        expect(checked.oracle!.checks.find((c) => c.id === 'shells')?.status).toBe('pass');
        const b = built(checked.built, 'Trimmed');
        expect(b.status).toBe('built');
        expect(b.shellNurbsFaces).toBe(2);
        const faces = [...b.mesh!.faces.values()];
        expect(faces.filter((f) => f.surface.kind === 'trimmed-patch')).toHaveLength(2);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: false, checkLoopMembership: true })).toEqual([]);
        // An open tube: two boundary loops (the rims), V − E + F = 0.
        const c = computeEulerPoincareCounts(b.mesh!);
        expect(c.V - c.E + c.F).toBe(0);
        file.delete();
    });

    it('a bicubic with a pole comes in exact, a trimmed face through the pole', async () => {
        const doc = newFile();
        doc.objects.addSurface(polarBump(rh), named('Pole'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'pole.3dm' });
        expect(r.stage).toBe('built');
        expect(r.stats!.notExact.pole).toBe(0);
        expect(r.stats!.exactNurbs).toBe(1);
        expect(r.oracle!.checks.find((c) => c.id === 'shells')?.status).toBe('pass');
        const shell = r.ir!.definitions[0].shells![0];
        // Three edges: the side opposite the pole and the two that run into it.
        expect(shell.faces[0].loops[0]).toHaveLength(3);
        const b = built(r.built, 'Pole');
        expect(b.status).toBe('built');
        const faces = [...b.mesh!.faces.values()];
        expect(faces).toHaveLength(1);
        expect(faces[0].surface.kind).toBe('trimmed-patch');
        expect(validateMesh(b.mesh!, '+1', { expectClosed: false, checkLoopMembership: true })).toEqual([]);
    });

    it('a reversed face with a pole comes in turned over across u, the pole kept on a v-side', async () => {
        const doc = newFile();
        const brep = rh.Brep.createFromSurface(polarBump(rh));
        brep.flip();
        doc.objects.addBrep(brep, named('Flipped'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'flipped-pole.3dm' });
        expect(r.stats!.exactNurbs).toBe(1);
        expect(r.oracle!.checks.find((c) => c.id === 'shells')?.status).toBe('pass');
        const b = built(r.built, 'Flipped');
        expect(b.status).toBe('built');
        expect([...b.mesh!.faces.values()].map((f) => f.surface.kind)).toEqual(['trimmed-patch']);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: false, checkLoopMembership: true })).toEqual([]);
    });

    it('a sphere comes in closed and exact: cut across its seam, two poles on each half', async () => {
        const doc = newFile();
        doc.objects.addBrep(rh.Brep.createFromSphere(new rh.Sphere(p3([0, 0, 0]), 1000)), named('Sphere'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'sphere.3dm' });
        expect(r.stats!.notExact.pole).toBe(0);
        expect(r.stats!.exactNurbs).toBe(1);
        expect(r.stats!.shells).toBe(1);
        expect(r.oracle!.checks.find((c) => c.id === 'shells')?.status).toBe('pass');
        const b = built(r.built, 'Sphere');
        expect(b.status).toBe('built');
        expect(b.open).toBe(false);
        const faces = [...b.mesh!.faces.values()];
        expect(faces.map((f) => f.surface.kind)).toEqual(['trimmed-patch', 'trimmed-patch']);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: true, checkLoopMembership: true })).toEqual([]);
        const c = computeEulerPoincareCounts(b.mesh!);
        expect(c.V - c.E + c.F).toBe(2);
        // Volume of a 1 m sphere, from its exact faces' tessellation.
        expect(computeSignedVolume(b.mesh!)).toBeCloseTo((4 / 3) * Math.PI, 1);
    });

    it('the oracle catches a surface decoded wrong: two control points swapped', async () => {
        const doc = newFile();
        doc.objects.addSurface(bump(4), named('Bump'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'bump.3dm' });
        const ir: ImportIR = JSON.parse(JSON.stringify(r.ir));
        const c = ir.definitions[0].surfaces![0].nurbs.controls;
        [c[5], c[6]] = [c[6], c[5]];
        const report = runOracle(ir, { absoluteTolerance: 0.01 });
        expect(report.pass).toBe(false);
        expect(report.checks.find((k) => k.id === 'surfaces')?.status).toBe('fail');
    });
});

/** Every NURBS face's edges have a face on the other side, or none (the boundary); every edge's twin shares its curve. */
function joined(mesh: HalfEdgeMesh) {
    const nurbs = [...mesh.faces.values()].filter((f) => f.surface.kind === 'nurbs-surface-bicubic');
    let shared = 0;
    for (const f of nurbs) for (const h of mesh.getFaceHalfEdges(f, 'outer')) {
        expect(h.twin!.curve).toBe(h.curve);
        if (h.twin!.face) shared++;
    }
    return { nurbs: nurbs.length, shared };
}

const brepOf = (s: any) => rh.Brep.createFromSurface(s);
const down = (mm: number) => new rh.LineCurve(p3([0, 0, 0]), p3([0, 0, -mm]));

describe('importThreeDm — joined NURBS faces, one shell per Brep (owner ruling 2026-10-18)', () => {
    it('an open Brep of a bicubic bump and four flat walls comes in as one open shell, the bump exact and joined', async () => {
        const doc = newFile();
        doc.objects.addBrep(brepOf(bump(4)).faces.get(0).createExtrusion(down(500), false), named('Open'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'open.3dm' });
        expect(r.stage).toBe('built');
        expect(r.stats!.exactNurbs).toBe(1);
        expect(r.stats!.shells).toBe(1);
        expect(r.stats!.planarFaces).toBe(4);
        expect(r.ir!.definitions[0].shells).toHaveLength(1);
        expect(r.oracle!.checks.find((c) => c.id === 'shells')?.status).toBe('pass');
        const b = built(r.built, 'Open');
        expect(b.status).toBe('built');
        expect(b.open).toBe(true);
        expect(b.shells).toBe(1);
        expect(b.mesh!.faces.size).toBe(5);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: false, checkLoopMembership: true })).toEqual([]);
        // The bump's four sides are each shared with a wall.
        expect(joined(b.mesh!)).toEqual({ nurbs: 1, shared: 4 });
        expect([...b.mesh!.faces.values()].filter((f) => f.surface.kind === 'planar')).toHaveLength(4);
        expect(r.ledger.find((e) => e.subject === 'shells' && e.effect === 'kept')?.count).toBe(1);
    });

    it('a closed Brep (the bump extruded and capped: two bicubic faces, four flat walls) comes in closed and outward', async () => {
        const doc = newFile();
        doc.objects.addBrep(brepOf(bump(4)).faces.get(0).createExtrusion(down(500), true), named('Closed'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'closed.3dm' });
        const b = built(r.built, 'Closed');
        expect(b.status).toBe('built');
        expect(b.open).toBe(false);
        expect(b.mesh!.faces.size).toBe(6);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: true, checkLoopMembership: true })).toEqual([]);
        const c = computeEulerPoincareCounts(b.mesh!);
        expect(c.V - c.E + c.F - c.H).toBe(2);
        expect(joined(b.mesh!)).toEqual({ nurbs: 2, shared: 8 });
        // A translate of the bump by 0.5 m over its 3 m × 3 m footprint.
        expect(computeSignedVolume(b.mesh!)).toBeCloseTo(4.5, 2);
    });

    it('a cylinder (a closed rational band of degree 2 × 1 and two flat caps) comes in closed: the band raised to 3 × 3 and cut in two', async () => {
        const doc = newFile();
        doc.objects.addBrep(rh.Brep.createFromCylinder(new rh.Cylinder(new rh.Circle(500), 800), true, true), named('Cylinder'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'cylinder.3dm' });
        expect(r.stats!.exactNurbs).toBe(1);
        expect(r.stats!.cutClosed).toBe(1);
        const b = built(r.built, 'Cylinder');
        expect(b.status).toBe('built');
        expect(b.open).toBe(false);
        expect(b.mesh!.faces.size).toBe(4);
        expect(b.nurbsFaces).toBe(2);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: true, checkLoopMembership: true })).toEqual([]);
        const c = computeEulerPoincareCounts(b.mesh!);
        expect(c.V - c.E + c.F - c.H).toBe(2);
        // The caps are flat; each half-band's four sides are shared (two rims with the caps, two seams with the other half).
        const { nurbs, shared } = joined(b.mesh!);
        expect(nurbs).toBe(2);
        expect(shared).toBeGreaterThanOrEqual(8);
        // Exact: the wall is at radius 0.5 m everywhere.
        for (const f of b.mesh!.faces.values()) {
            if (!isNurbsSurfaceBicubicFace(f.surface)) continue;
            const s = f.surface.surface;
            const { uCount, vCount, ...rest } = s;
            const ir = { ...rest, countU: uCount, countV: vCount, controls: s.controls.map((p) => [p.x, p.y, p.z] as [number, number, number]), weights: [...s.weights], knotsU: [...s.knotsU], knotsV: [...s.knotsV] };
            const [u0, u1] = [s.knotsU[3], s.knotsU[s.uCount]], [v0, v1] = [s.knotsV[3], s.knotsV[s.vCount]];
            for (const a of [0, 0.3, 0.71, 1]) for (const t of [0, 0.5, 1]) {
                const p = nurbsSurfacePoint(ir, u0 + (u1 - u0) * a, v0 + (v1 - v0) * t);
                expect(Math.hypot(p[0], p[1])).toBeCloseTo(0.5, 9);
            }
        }
        expect(computeSignedVolume(b.mesh!)).toBeCloseTo(Math.PI * 0.25 * 0.8, 1);
    });

    it('a periodic bicubic band standing alone comes in as two NURBS faces joined along their two cuts', async () => {
        const doc = newFile();
        doc.objects.addSurface(periodicBand(rh), named('Band'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'band.3dm' });
        const b = built(r.built, 'Band');
        expect(b.status).toBe('built');
        expect(b.open).toBe(true);
        expect(b.nurbsFaces).toBe(2);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: false, checkLoopMembership: true })).toEqual([]);
        expect(joined(b.mesh!).shared).toBeGreaterThanOrEqual(2);
        // Two openings, the tube's ends.
        const outside = [...b.mesh!.halfEdges.values()].filter((h) => !h.face);
        const seen = new Set<unknown>();
        let loops = 0;
        for (const h of outside) {
            if (seen.has(h)) continue;
            loops++;
            for (let x = h; !seen.has(x); x = x.next!) seen.add(x);
        }
        expect(loops).toBe(2);
    });

    it('a Brep with one face that cannot be exact comes in whole as facets; its other curved faces say "neighbor"', async () => {
        const doc = newFile();
        // A bicubic with a pole on its u-side (the row i = 0 one point), extruded and capped: the caps have
        // the pole, which is not held yet; the two walls under its v-sides could be exact.
        const ns = rh.NurbsSurface.create(3, false, 4, 4, 4, 4);
        for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) ns.points.setPoint(i, j, cp4(i === 0 ? [0, 1500, 0, 1] : [i * 1000, j * 1000 + 300 * Math.sin(i), 300 * Math.sin(i + 2 * j), 1]));
        [0, 0, 0, 1, 1, 1].forEach((k: number, i: number) => { ns.knotsU.set(i, k); ns.knotsV.set(i, k); });
        doc.objects.addBrep(brepOf(ns).faces.get(0).createExtrusion(down(2000), true), named('Mixed'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'mixed.3dm' });
        expect(r.stats!.exactNurbs).toBe(0);
        expect(r.stats!.notExact.pole).toBe(2);
        expect(r.stats!.notExact.neighbor).toBe(2);
        expect(r.ir!.definitions[0].shells).toBeUndefined();
        const b = built(r.built, 'Mixed');
        expect(b.status).toBe('built');
        expect([...b.mesh!.faces.values()].some((f) => f.surface.kind === 'nurbs-surface-bicubic')).toBe(false);
        expect(curvedFaces(r).some((e) => e.detail.includes('never half-joined'))).toBe(true);
    });

    it('a shell read wrong is caught by the oracle, and the Brep comes in whole from its fallback faces', async () => {
        const doc = newFile();
        doc.objects.addBrep(brepOf(bump(4)).faces.get(0).createExtrusion(down(500), true), named('Closed'));
        const file = modernModule(rh).File3dm.fromByteArray(doc.toByteArray()) as RhinoFile3dm;
        const read = rhinoFileToImportIR(file as RhinoFile3dm, modernModule(rh));
        file.delete();
        const ir: ImportIR = JSON.parse(JSON.stringify(read.ir));
        const e = ir.definitions[0].shells![0].edges[0];
        [e.from, e.to] = [e.to, e.from];
        expect(runOracle(ir, { absoluteTolerance: read.absoluteTolerance }).checks.find((c) => c.id === 'shells')?.status).toBe('fail');
        const checked = checkAndBuildThreeDm(ir, read.absoluteTolerance, read.stats);
        expect(checked.oracle.pass).toBe(true);
        const b = built(checked.built, 'Closed');
        expect(b.status).toBe('built');
        expect(b.shells).toBeUndefined();
        expect([...b.mesh!.faces.values()].some((f) => f.surface.kind === 'nurbs-surface-bicubic')).toBe(false);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: true })).toEqual([]);
        expect(checked.ledger.find((x) => x.subject === 'Rhino objects')?.count).toBe(1);
    });
});
