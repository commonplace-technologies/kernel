/**
 * "Sew and trim", part 2 (owner ruling 2026-10-18): a trimmed Rhino NURBS
 * face comes in as an exact trimmed face (`trimmed-patch` on its NURBS
 * surface, ADR-006's parametric-trim addendum), its trims read from the
 * Brep's own archive, and a Brep of such faces as one exact shell.
 * Fixtures are written by rhino3dm in the test (`trimmedBumpBrep`).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { loadRhino3dm } from './rhino3dmLoad';

import { checkAndBuildThreeDm, importThreeDm } from './importThreeDm.testutil';
import { modernModule } from './rhino3dmModern';
import { rhinoFileToImportIR, type RhinoFile3dm } from './rhino3dmReader';
import type { BuiltDefinition } from '../../kernel/src/core/io/generated-import/buildFromImportIR';
import { runOracle } from '../../kernel/src/core/io/generated-import/oracle';
import type { ImportIR } from '../../kernel/src/core/io/generated-import/ImportIR';
import { nurbsSurfacePoint } from '../../kernel/src/core/io/generated-import/importNurbs';
import { bumpSurface, namedAttributes, newThreeDmFile, trimmedBumpBrep, withSurfacesReportedTrimmed, p3 } from './threeDmFixtures.testutil';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from '../../kernel/src/core/half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../../kernel/src/core/half-edge/DevelopedArcCore';
import { computeFaceSurfaceArea } from '../../kernel/src/core/half-edge/FaceArea';
import type { HalfEdgeMesh } from '../../kernel/src/core/half-edge/HalfEdgeMesh';

/* eslint-disable @typescript-eslint/no-explicit-any -- rhino3dm's runtime API, typed only where the reader uses it */
let rh: any;
beforeAll(async () => { rh = await loadRhino3dm(); await loadDevelopedArcEvaluator(); });

const built = (bs: BuiltDefinition[] | undefined, name: string) => bs!.find((b) => b.name === name)!;
const down = (mm: number) => new rh.LineCurve(p3([0, 0, 0]), p3([0, 0, -mm]));
/** The z of the shell's first face's `S_u × S_v` at the middle of its trimmed part. */
const normalZ = (ir: ImportIR) => {
    const n = ir.definitions[0].shells![0].faces[0].surface!.nurbs, h = 1e-4;
    const a = nurbsSurfacePoint(n, 0.5, 0.5), u = nurbsSurfacePoint(n, 0.5 + h, 0.5), v = nurbsSurfacePoint(n, 0.5, 0.5 + h);
    return (u[0] - a[0]) * (v[1] - a[1]) - (u[1] - a[1]) * (v[0] - a[0]);
};
const trimmedFaces = (m: HalfEdgeMesh) => [...m.faces.values()].filter((f) => f.surface.kind === 'trimmed-patch');

describe('importThreeDm — trimmed NURBS faces ("Sew and trim", part 2)', () => {
    it('the fixture is a trimmed face: openNURBS does not read it as a bare surface', () => {
        const b = trimmedBumpBrep(rh);
        expect(b.isSurface).toBe(false);
        expect(b.faces.get(0).underlyingSurface().domain(0)).toEqual({ T0: -1, T1: 2 });
    });

    it('one trimmed bump comes in as one exact trimmed face, bounded by its trims', async () => {
        const doc = newThreeDmFile(rh);
        doc.objects.addBrep(trimmedBumpBrep(rh), namedAttributes(rh, 'Trimmed'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'trimmed.3dm' });
        expect(r.stage).toBe('built');
        expect(r.stats!.exactNurbs).toBe(1);
        expect(r.stats!.trimmedNurbs).toBe(1);
        const shell = r.ir!.definitions[0].shells![0];
        expect(shell.faces[0].trims?.[0]).toHaveLength(4);
        expect(shell.faces[0].probes!.length).toBeGreaterThan(0);
        expect(normalZ(r.ir!)).toBeGreaterThan(0);
        expect(r.oracle!.checks.find((c) => c.id === 'shells')?.status).toBe('pass');
        const b = built(r.built, 'Trimmed');
        expect(b.status).toBe('built');
        const faces = trimmedFaces(b.mesh!);
        expect(faces).toHaveLength(1);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: false, checkLoopMembership: true })).toEqual([]);
        expect(b.mesh!.getFaceHalfEdges(faces[0], 'outer').every((h) => h.paramTrim)).toBe(true);
        // The trimmed part only: 3 m square in plan, bent by the bump, nowhere near the 9 m square of the whole surface.
        const area = computeFaceSurfaceArea(b.mesh!, faces[0]);
        expect(area).toBeGreaterThan(9);
        expect(area).toBeLessThan(14);
        expect(r.ledger.some((e) => e.subject === 'curved faces' && e.effect === 'kept' && /Trimmed/.test(e.detail))).toBe(true);
    });

    it('the trimmed bump extruded and capped comes in closed and outward, one shell of exact faces', async () => {
        const doc = newThreeDmFile(rh);
        doc.objects.addBrep(trimmedBumpBrep(rh).faces.get(0).createExtrusion(down(500), true), namedAttributes(rh, 'Solid'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'solid.3dm' });
        expect(r.stats!.shells).toBe(1);
        expect(r.stats!.trimmedNurbs).toBeGreaterThanOrEqual(1);
        expect(r.oracle!.checks.find((c) => c.id === 'shells')?.status).toBe('pass');
        const b = built(r.built, 'Solid');
        expect(b.status).toBe('built');
        expect(b.open).toBe(false);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: true, checkLoopMembership: true })).toEqual([]);
        expect(computeSignedVolume(b.mesh!)).toBeGreaterThan(0);
        const c = computeEulerPoincareCounts(b.mesh!);
        expect(c.V - c.E + c.F).toBe(2);
        expect(trimmedFaces(b.mesh!).length).toBeGreaterThanOrEqual(1);
    });

    it('a reversed trimmed face comes in turned over, its trims with it', async () => {
        const doc = newThreeDmFile(rh);
        const brep = trimmedBumpBrep(rh);
        brep.flip();
        doc.objects.addBrep(brep, namedAttributes(rh, 'Flipped'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'flipped.3dm' });
        expect(r.stats!.trimmedNurbs).toBe(1);
        expect(r.oracle!.checks.find((c) => c.id === 'shells')?.status).toBe('pass');
        const b = built(r.built, 'Flipped');
        expect(b.status).toBe('built');
        expect(validateMesh(b.mesh!, '+1', { expectClosed: false, checkLoopMembership: true })).toEqual([]);
        const f = trimmedFaces(b.mesh!)[0];
        // Turned over: the face's normal points down where the bump's points up.
        expect(normalZ(r.ir!)).toBeLessThan(0);
        const he = b.mesh!.getFaceHalfEdges(f, 'outer')[0];
        expect(he.paramTrim).toBeDefined();
        expect(computeFaceSurfaceArea(b.mesh!, f)).toBeGreaterThan(9);
    });

    it('the oracle fails a trim that strays from its edge, and a probe on the wrong side', () => {
        const doc = newThreeDmFile(rh);
        doc.objects.addBrep(trimmedBumpBrep(rh), namedAttributes(rh, 'Trimmed'));
        const file = modernModule(rh).File3dm.fromByteArray(doc.toByteArray()) as RhinoFile3dm;
        const { ir } = rhinoFileToImportIR(file, modernModule(rh));
        const shellCheck = (x: ImportIR) => runOracle(x).checks.find((c) => c.id === 'shells');
        expect(shellCheck(ir)?.status).toBe('pass');

        const strays = structuredClone(ir) as ImportIR;
        const t = strays.definitions[0].shells![0].faces[0].trims![0][0];
        // Bow the first trim's middle controls off its iso-line.
        t.pieces[0].controls[1] = [t.pieces[0].controls[1][0] + 0.05, t.pieces[0].controls[1][1] + 0.05];
        t.pieces[0].controls[2] = [t.pieces[0].controls[2][0] + 0.05, t.pieces[0].controls[2][1] + 0.05];
        expect(shellCheck(strays)?.status).toBe('fail');
        expect(shellCheck(strays)?.detail).toMatch(/strays from its edge/);

        const wrong = structuredClone(ir) as ImportIR;
        const q = wrong.definitions[0].shells![0].faces[0].probes!;
        q[0] = { ...q[0], inside: !q[0].inside };
        expect(shellCheck(wrong)?.status).toBe('fail');
        expect(shellCheck(wrong)?.detail).toMatch(/puts (inside|outside) the face/);
    });

    it('a face trimmed along its surface\'s own boundary comes in as a trimmed face that covers it', () => {
        const doc = newThreeDmFile(rh);
        doc.objects.addSurface(bumpSurface(rh, 4), namedAttributes(rh, 'Whole'));
        const file = modernModule(rh).File3dm.fromByteArray(doc.toByteArray()) as RhinoFile3dm;
        const read = rhinoFileToImportIR(file as RhinoFile3dm, withSurfacesReportedTrimmed(rh));
        file.delete();
        expect(read.stats.trimmedNurbs).toBe(1);
        const checked = checkAndBuildThreeDm(read.ir, read.absoluteTolerance, read.stats);
        const b = built(checked.built, 'Whole');
        expect(b.status).toBe('built');
        expect(validateMesh(b.mesh!, '+1', { expectClosed: false, checkLoopMembership: true })).toEqual([]);
        expect(trimmedFaces(b.mesh!)).toHaveLength(1);
    });
});
