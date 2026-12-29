/**
 * The `.3dm` import end to end, on files rhino3dm itself writes in the
 * test (no third-party fixture file is committed: the McNeel example
 * files carry no stated license). `importThreeDm.corpus.test.ts` runs the
 * same import over a local corpus by hand.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Box3, Matrix4, Vector3 } from 'three';
import { loadRhino3dm } from './rhino3dmLoad';

import { importThreeDm } from './importThreeDm.testutil';
import { p3, cp4 } from './threeDmFixtures.testutil';
import type { BuiltDefinition } from '../../kernel/src/core/io/generated-import/buildFromImportIR';
import { read3dm } from './threeDmApi';
import { validateMesh } from '../../kernel/src/core/half-edge/MeshValidator';
import type { LedgerEntry } from '../../kernel/src/core/io/generated-import/ledger';

/* eslint-disable @typescript-eslint/no-explicit-any -- rhino3dm's runtime API, typed only where the reader uses it */
let rh: any;
beforeAll(async () => { rh = await loadRhino3dm(); });

function newFile(unit = 'Millimeters', tolerance = 0.01): any {
    const doc = new rh.File3dm();
    doc.settings.modelUnitSystem = rh.UnitSystem[unit];
    doc.settings.modelAbsoluteTolerance = tolerance;
    return doc;
}
const named = (name: string) => { const a = new rh.ObjectAttributes(); a.name = name; return a; };
const bytesOf = (doc: any): Uint8Array => doc.toByteArray();
const polyline = (pts: number[][]) => rh.Curve.createControlPointCurve(pts.map(p3), 1);
const built = (bs: BuiltDefinition[] | undefined, name: string) => bs!.find((b) => b.name === name)!;
const entry = (ledger: LedgerEntry[], subject: string, effect?: string) => ledger.find((e) => e.subject === subject && (!effect || e.effect === effect));

function holeCount(b: BuiltDefinition): number {
    let n = 0;
    for (const f of b.mesh!.faces.values()) n += f.innerLoops?.length ?? 0;
    return n;
}

describe('importThreeDm', () => {
    it('builds a box Brep as a closed solid of six flat faces, in meters', async () => {
        const doc = newFile();
        doc.objects.addBrep(rh.Brep.createFromBox(new rh.BoundingBox(p3([0, 0, 0]), p3([1000, 2000, 3000]))), named('Box'));
        const r = await importThreeDm(bytesOf(doc), { fileName: 'box.3dm' });
        expect(r.stage).toBe('built');
        expect(r.ir!.units).toEqual({ unit: 'mm', basis: 'the file states millimeters' });
        const box = built(r.built, 'Box');
        expect(box.status).toBe('built');
        expect(box.open).toBe(false);
        expect(box.mesh!.faces.size).toBe(6);
        expect(validateMesh(box.mesh!, '+1', { expectClosed: true })).toEqual([]);
        const bb = new Box3();
        for (const v of box.mesh!.vertices.values()) bb.expandByPoint(v.position);
        expect(bb.max.x - bb.min.x).toBeCloseTo(1, 9);
        expect(bb.max.z - bb.min.z).toBeCloseTo(3, 9);
        expect(entry(r.ledger, 'flat faces', 'kept')?.count).toBe(6);
        expect(entry(r.ledger, 'units', 'changed')?.detail).toContain('millimeters');
    });

    it('keeps a flat face\'s hole: an extruded plate with an opening', async () => {
        const doc = newFile();
        const plate = rh.Extrusion.create(polyline([[0, 0, 0], [400, 0, 0], [400, 300, 0], [0, 300, 0], [0, 0, 0]]), 50, true);
        expect(plate.addInnerProfile(polyline([[100, 100, 0], [100, 200, 0], [300, 200, 0], [300, 100, 0], [100, 100, 0]]))).toBe(true);
        doc.objects.addExtrusion(plate, named('Plate'));
        const r = await importThreeDm(bytesOf(doc), { fileName: 'plate.3dm' });
        expect(r.stage).toBe('built');
        const holed = r.ir!.definitions[0].faces.filter((f) => f.holes?.length);
        expect(holed).toHaveLength(2);
        expect(holed[0].holes![0]).toHaveLength(4);
        const b = built(r.built, 'Plate');
        expect(b.open).toBe(false);
        expect(b.mesh!.faces.size).toBe(10);
        expect(holeCount(b)).toBe(2);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: true })).toEqual([]);
    });

    it('places a block twice with its transforms, translations in meters', async () => {
        const doc = newFile();
        const idx = doc.instanceDefinitions.add('Panel', 'a block', '', '', p3([0, 0, 0]),
            [rh.Brep.createFromBox(new rh.BoundingBox(p3([0, 0, 0]), p3([200, 200, 200])))], [new rh.ObjectAttributes()]);
        const idef = doc.instanceDefinitions.get(idx);
        const at = (tx: number, angle: number) => rh.Transform.multiply(rh.Transform.translation(tx, 1000, 0), rh.Transform.rotation(angle, p3([0, 0, 1]), p3([0, 0, 0])));
        doc.objects.addInstanceObject(new rh.InstanceReferenceGeometry(idef.id, at(5000, 0)), named('A'));
        doc.objects.addInstanceObject(new rh.InstanceReferenceGeometry(idef.id, at(7000, Math.PI / 2)), named('B'));
        const r = await importThreeDm(bytesOf(doc), { fileName: 'blocks.3dm' });
        expect(r.stage).toBe('built');
        expect(r.ir!.instances.map((i) => i.name).sort()).toEqual(['A', 'B']);
        const panel = built(r.built, 'Panel');
        expect(panel.mesh!.faces.size).toBe(6);

        // Through the public reader: one body, placed twice.
        const read = await read3dm(bytesOf(doc));
        if (!read.ok) throw new Error(read.error.message);
        expect(read.bodies).toHaveLength(1);
        expect(read.placements).toHaveLength(2);
        const B = read.placements.find((p) => p.name === 'B')!;
        // The block's corner (0.2, 0, 0) m, turned a quarter about Z and moved to (7, 1) m.
        const corner = new Vector3(0.2, 0, 0).applyMatrix4(new Matrix4().fromArray(B.matrix));
        expect(corner.x).toBeCloseTo(7, 9);
        expect(corner.y).toBeCloseTo(1.2, 9);
        expect(r.ledger.some((e) => e.subject === 'block definitions never placed')).toBe(false);
    });

    it('reads a mesh as its triangles and joins its flat neighbors again', async () => {
        const doc = newFile('Meters', 1e-4);
        const mesh = new rh.Mesh();
        for (const p of [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0.5, 0.5, 1]]) mesh.vertices.add(...p);
        mesh.faces.addFace(0, 3, 2, 1);
        mesh.faces.addFace(0, 1, 4); mesh.faces.addFace(1, 2, 4); mesh.faces.addFace(2, 3, 4); mesh.faces.addFace(3, 0, 4);
        doc.objects.addMesh(mesh, named('Pyramid'));
        const r = await importThreeDm(bytesOf(doc), { fileName: 'mesh.3dm' });
        expect(r.stage).toBe('built');
        expect(r.ir!.units.unit).toBe('m');
        expect(r.ir!.definitions[0].faces).toHaveLength(6);
        const b = built(r.built, 'Pyramid');
        expect(b.open).toBe(false);
        expect(b.mesh!.faces.size).toBe(5);
        expect(entry(r.ledger, 'mesh faces', 'changed')?.count).toBe(5);
        expect(entry(r.ledger, 'units', 'kept')).toBeDefined();
    });

    it('samples a NURBS surface with no render mesh, and says it came in as facets', async () => {
        const doc = newFile();
        // A pole on its u-side (the row i = 0 one point), which is not held exactly yet (importThreeDm.nurbs.test.ts).
        const ns = rh.NurbsSurface.create(3, false, 5, 5, 5, 5);
        for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
            ns.points.setPoint(i, j, cp4([i * 750, i === 0 ? 0 : j * 750, i > 0 && i < 4 && j > 0 && j < 4 ? 1000 : 0, 1]));
        }
        [0, 0, 0, 0, 1, 1, 1, 1].forEach((k: number, i: number) => { ns.knotsU.set(i, k); ns.knotsV.set(i, k); });
        doc.objects.addSurface(ns, named('Bump'));
        doc.objects.addLine(p3([0, 0, 0]), p3([1000, 0, 0]));
        const r = await importThreeDm(bytesOf(doc), { fileName: 'bump.3dm' });
        expect(r.stage).toBe('built');
        expect(r.stats!.curvedSampled).toBe(1);
        expect(r.stats!.facets).toBeGreaterThan(50);
        const b = built(r.built, 'Bump');
        expect(b.status).toBe('built');
        expect(b.open).toBe(true);
        // The facets lie on the surface: the peak of the bump, 0.875² of the net's 1 m, is at its center.
        let top = 0;
        for (const v of b.mesh!.vertices.values()) top = Math.max(top, v.position.z);
        expect(top).toBeGreaterThan(0.75);
        expect(top).toBeLessThan(0.765625 + 1e-9);
        const sampled = r.ledger.find((e) => e.subject === 'curved faces' && e.detail.includes('sampled'));
        expect(sampled?.count).toBe(1);
        expect(sampled?.effect).toBe('changed');
        expect(entry(r.ledger, 'curves', 'lost')?.count).toBe(1);
        // Layers are read now, as tags (ADR-128 D7), not left out.
        expect(entry(r.ledger, 'layers', 'lost')).toBeUndefined();
    });

    it('reads the layer table and each object\'s layer (ADR-128 D7)', async () => {
        const doc = newFile();
        const layer = (name: string, visible = true, parentLayerId?: string) => {
            const l = new rh.Layer();
            l.name = name;
            l.isVisible = visible;
            if (parentLayerId) l.parentLayerId = parentLayerId;
            doc.layers.add(l);
            return doc.layers.count - 1;
        };
        const site = layer('Site');
        const trees = layer('Trees', false, doc.layers.get(site).id);
        const onLayer = (name: string, index: number) => { const a = named(name); a.layerIndex = index; return a; };
        doc.objects.addBrep(rh.Brep.createFromBox(new rh.BoundingBox(p3([0, 0, 0]), p3([1000, 1000, 1000]))), onLayer('Oak', trees));
        const r = await importThreeDm(bytesOf(doc), { fileName: 'site.3dm' });
        const layers = r.ir!.layers!;
        const siteL = layers.find((l) => l.name === 'Site')!;
        const treesL = layers.find((l) => l.name === 'Trees')!;
        expect(treesL).toMatchObject({ parent: siteL.id, visible: false });
        expect(layers.indexOf(siteL)).toBeLessThan(layers.indexOf(treesL));
        const oak = r.ir!.definitions.find((d) => d.name === 'Oak')!;
        expect(oak.layer).toBe(treesL.id);
    });

    it('builds a capped cylinder closed, its wall sampled to meet its caps', async () => {
        const doc = newFile();
        doc.objects.addBrep(rh.Brep.createFromCylinder(new rh.Cylinder(new rh.Circle(500), 2000), true, true), named('Drum'));
        doc.objects.addBrep(rh.Brep.createFromSphere(new rh.Sphere(p3([5000, 0, 0]), 1000)), named('Ball'));
        const r = await importThreeDm(bytesOf(doc), { fileName: 'drum.3dm' });
        expect(r.stage).toBe('built');
        for (const name of ['Drum', 'Ball']) {
            const b = built(r.built, name);
            expect(b.status).toBe('built');
            expect(b.open).toBe(false);
            expect(validateMesh(b.mesh!, '+1', { expectClosed: true })).toEqual([]);
        }
        expect(entry(r.ledger, 'flat faces', 'kept')?.count).toBe(2);
    });

    it('uses the render mesh a face carries', async () => {
        const doc = newFile();
        // A pole on its u-side (the row i = 0 one point), so the face stays faceted.
        const ns = rh.NurbsSurface.create(3, false, 5, 2, 5, 2);
        for (let i = 0; i < 5; i++) for (let j = 0; j < 2; j++) {
            ns.points.setPoint(i, j, cp4([i * 250, i === 0 ? 0 : j * 1000, i * j * 125, 1]));
        }
        [0, 0, 0, 0, 1, 1, 1, 1].forEach((k: number, i: number) => ns.knotsU.set(i, k));
        [0, 1].forEach((k: number, i: number) => ns.knotsV.set(i, k));
        const brep = rh.Brep.createFromSurface(ns);
        const mesh = new rh.Mesh();
        const n = 4;
        for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) { const q = ns.pointAt(i / n, j / n); mesh.vertices.add(q.X, q.Y, q.Z); }
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
            const a = i * (n + 1) + j;
            mesh.faces.addFace(a, a + n + 1, a + n + 2, a + 1);
        }
        expect(brep.faces.get(0).setMesh(rh.MeshType.Render, mesh)).toBe(true);
        doc.objects.addBrep(brep, named('Saddle'));
        const r = await importThreeDm(bytesOf(doc), { fileName: 'saddle.3dm' });
        expect(r.stage).toBe('built');
        expect(r.stats!.curvedFromMesh).toBe(1);
        // 16 quads, two triangles each, less the four that close to a line at the pole.
        expect(r.stats!.facets).toBe(28);
        expect(r.ledger.find((e) => e.subject === 'curved faces' && e.detail.includes('render mesh'))?.count).toBe(1);
    });

    it('refuses a file that is not a .3dm', async () => {
        const r = await importThreeDm(new TextEncoder().encode('solid x\nfacet normal 0 0 1\nendsolid\n'), { fileName: 'x.3dm' });
        expect(r.stage).toBe('gate');
        const read = await read3dm(new TextEncoder().encode('solid x\nendsolid\n'));
        expect(read.ok).toBe(false);
        if (!read.ok) expect(read.error.message).toContain('not a Rhino .3dm file');
    });
});
