// Regression for docs/limitations/retired/a-trimmed-or-joined-rhino-nurbs-face-comes-in-as-facets.md
import { describe, it, expect, beforeAll } from 'vitest';
import { loadRhino3dm } from './rhino3dmLoad';
import { importThreeDm, checkAndBuildThreeDm } from './importThreeDm.testutil';
import { modernModule } from './rhino3dmModern';
import { rhinoFileToImportIR, type RhinoFile3dm } from './rhino3dmReader';
import { bumpSurface, namedAttributes, newThreeDmFile, periodicBand, polarBump, trimmedBumpBrep, withSurfacesReportedTrimmed, p3 } from './threeDmFixtures.testutil';
import { loadDevelopedArcEvaluator } from '../../kernel/src/core/half-edge/DevelopedArcCore';
import type { HalfEdgeMesh } from '../../kernel/src/core/half-edge/HalfEdgeMesh';

/* eslint-disable @typescript-eslint/no-explicit-any -- rhino3dm's runtime API */
let rh: any;
beforeAll(async () => { rh = await loadRhino3dm(); await loadDevelopedArcEvaluator(); });

/** NURBS faces, trimmed (a `trimmed-patch` on a NURBS surface) or not. */
const nurbsFaces = (meshes: (HalfEdgeMesh | undefined)[]) =>
    meshes.reduce((n, m) => n + [...(m?.faces.values() ?? [])].filter((f) => f.surface.kind === 'nurbs-surface-bicubic'
        || (f.surface.kind === 'trimmed-patch' && f.surface.patch.kind === 'nurbs-surface-bicubic')).length, 0);

// ADR-035 Phase 5 through the `.3dm` import (ADR-067): an untrimmed
// NURBS surface of degree 3 or less comes in as a NURBS face, standing
// free or (since 2026-10-18, "Sew and trim") joined to the other faces of
// its Brep as one shell, a surface closed on itself cut in two. Since
// 2026-10-18 ("Sew and trim", part 2) a trimmed one on an open surface
// comes in exact too, bounded by its trim curves (ADR-006 addendum), and
// since 2026-10-30 one on a surface closed in one direction, cut across
// it, and a face with a pole on a `v`-side, the pole a vertex between
// two of its trims. What is left (degree above 3, a torus trimmed, a trim
// off the parameter lines of a reparameterized surface) comes in as
// facets with the reason in the ledger, and so does every face of its
// Brep (never half-joined).
describe('regression: a trimmed or joined Rhino NURBS face comes in as facets — CLOSED 2026-10-30', () => {
    it('today (2026-10-18): a bicubic face joined to flat walls comes in exact, as one shell with them', async () => {
        const doc = newThreeDmFile(rh);
        const brep = rh.Brep.createFromSurface(bumpSurface(rh, 4)).faces.get(0).createExtrusion(new rh.LineCurve(p3([0, 0, 0]), p3([0, 0, -500])), true);
        doc.objects.addBrep(brep, namedAttributes(rh, 'Box'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'box.3dm' });
        expect(nurbsFaces((r.built ?? []).map((b) => b.mesh))).toBe(2);
        expect(r.built![0].open).toBe(false);
    });

    it('today: an untrimmed bicubic surface standing alone comes in as a NURBS face', async () => {
        const doc = newThreeDmFile(rh);
        doc.objects.addSurface(bumpSurface(rh, 4), namedAttributes(rh, 'Bump'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'bump.3dm' });
        expect(nurbsFaces((r.built ?? []).map((b) => b.mesh))).toBe(1);
    });

    it('today (2026-10-18, part 2): a trimmed bicubic face on an open surface comes in as a trimmed NURBS face', async () => {
        const doc = newThreeDmFile(rh);
        doc.objects.addBrep(trimmedBumpBrep(rh), namedAttributes(rh, 'Trimmed'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'trimmed.3dm' });
        expect(nurbsFaces((r.built ?? []).map((b) => b.mesh))).toBe(1);
        expect(r.stats!.trimmedNurbs).toBe(1);
    });

    it('today (2026-10-30): a trimmed bicubic face on a surface closed on itself comes in as NURBS faces, cut across its seam', () => {
        const doc = newThreeDmFile(rh);
        doc.objects.addSurface(periodicBand(rh), namedAttributes(rh, 'Trimmed'));
        const file = modernModule(rh).File3dm.fromByteArray(doc.toByteArray()) as RhinoFile3dm;
        const read = rhinoFileToImportIR(file as RhinoFile3dm, withSurfacesReportedTrimmed(rh));
        file.delete();
        expect(read.stats.notExact.trimmed).toBe(0);
        const checked = checkAndBuildThreeDm(read.ir, read.absoluteTolerance, read.stats);
        expect(nurbsFaces((checked.built ?? []).map((b) => b.mesh))).toBe(2);
    });

    it('today (2026-10-30): a bicubic face with a pole comes in as a NURBS face, through its pole', async () => {
        const doc = newThreeDmFile(rh);
        doc.objects.addSurface(polarBump(rh), namedAttributes(rh, 'Pole'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'pole.3dm' });
        expect(nurbsFaces((r.built ?? []).map((b) => b.mesh))).toBe(1);
    });

    it('today (2026-10-18): a bicubic band closed on itself comes in as NURBS faces, cut in two along its middle and joined', async () => {
        const doc = newThreeDmFile(rh);
        doc.objects.addSurface(periodicBand(rh), namedAttributes(rh, 'Band'));
        const r = await importThreeDm(doc.toByteArray(), { fileName: 'band.3dm' });
        expect(nurbsFaces((r.built ?? []).map((b) => b.mesh))).toBe(2);
        expect(r.built![0].shells).toBe(1);
    });
});
