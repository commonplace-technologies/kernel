/**
 * ADR-131 S1 to S3 — the STEP reader, through the STEP package's
 * `readStep`: the kernel's own writer read back (a stretched cylinder, an
 * assembly tree and the same model flat), and files written by
 * OpenCASCADE (`test-models/import/step/occt/`, made by
 * a host script, each with a `.json` of
 * what OpenCASCADE measures in it).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Matrix4, Vector3 } from '../../../math/linear';
import { HalfEdgeMesh } from '../../../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../../../half-edge/CuboidBuilder';
import { computeSignedVolume } from '../../../half-edge/MeshValidator';
import { computeFaceSurfaceArea } from '../../../half-edge/FaceArea';
import { exportPlacements, exportStep } from '../../../../../../kernel-step/src/StepExporter';
import { StepTree, place, placed } from '../../../../../../kernel-step/src/StepExporter.testutil';
import { closeBottomFromNullFaceLoop } from '../../../half-edge/CuboidBuilder';
import { readStepBodies, type StepBodiesResult } from '../stepBodies';
import { readStep } from './stepReader';
import { kernelQuery } from '../../../half-edge/KernelQuery';
import { loadMassProperties } from '../../../half-edge/MassPropertiesCore';
import { meshOf } from '../../../half-edge/ModelTable';

const opts = { projectName: 'Test', author: '', timestamp: new Date('2026-11-10T00:00:00Z') };
const bytes = (text: string) => new TextEncoder().encode(text);
/** The STEP package's read (`readStep` in stepApi.ts): the bodies built, or the failure thrown. */
async function read(b: Uint8Array): Promise<Extract<StepBodiesResult, { ok: true }>> {
    const r = await readStepBodies(b);
    if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
    return r;
}
/** Shells that came in as flat faces and facets, not from their own topology. */
const faceted = (r: { ledger: StepBodiesResult['ledger'] }) => r.ledger.find((e) => e.subject === 'shells' && e.effect === 'changed')?.count ?? 0;

/** An asymmetric box, so a wrong rotation shows. */
function brick(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(), max: new Vector3(1, 2, 3) });
    return m;
}

/** The model's own brick; a Brick placed twice; a Pair of two Bricks, placed turned and lifted. */
function tree(): { sg: StepTree; worlds: Matrix4[] } {
    const sg = new StepTree(brick());
    const brickId = sg.createDefinition(brick(), 'Brick');
    const pairId = sg.createDefinition(new HalfEdgeMesh(), 'Pair');
    const a = place(new Vector3(5, 0, 0));
    const b = place(new Vector3(10, 1, 0), Math.PI / 2);
    const inPair = [place(new Vector3()), place(new Vector3(0, 4, 0), Math.PI)];
    const pair = place(new Vector3(-6, 2, 1), -Math.PI / 3);
    sg.addChild(sg.rootDefinitionId, placed(brickId, 'Brick A', a));
    sg.addChild(sg.rootDefinitionId, placed(brickId, 'Brick B', b));
    for (const [i, m] of inPair.entries()) sg.addChild(pairId, placed(brickId, `Pair brick ${i + 1}`, m));
    sg.addChild(sg.rootDefinitionId, placed(pairId, 'Pair', pair));
    return { sg, worlds: [new Matrix4(), a, b, ...inPair.map((m) => pair.clone().multiply(m))] };
}

/** Where a placement sends the brick's far corner: a fingerprint of the whole transform. */
const corner = (m: Matrix4) => new Vector3(1, 2, 3).applyMatrix4(m).toArray().map((x) => Math.round(x * 1e6) / 1e6).join(',');

describe('the kernel\'s own STEP, read back', () => {
    it('curved: B-spline walls with no pcurves (S3) are carried onto their surfaces from the edges', async () => {
        await loadMassProperties();
        // A cylinder stretched 3 × along x: its circles become rational B-splines, its wall a B-spline surface.
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(new Vector3(), 1, new Vector3(0, 0, 1));
        const twin = face.outerLoop!.twin!;
        mesh.extrudeFace(face, 2);
        closeBottomFromNullFaceLoop(mesh, twin);
        const text = exportPlacements([{ mesh, world: new Matrix4().makeScale(3, 1, 1) }], opts).text;
        expect(text).toMatch(/B_SPLINE_SURFACE/);
        expect(text).not.toMatch(/PCURVE/);
        const r = await read(bytes(text));
        expect(r.stats).toMatchObject({ solids: 1, refused: {} });
        const v = volumeOf(meshOf(r.bodies[0].model));
        expect(Math.abs(v / (2 * Math.PI * 3) - 1)).toBeLessThan(2e-5);
    }, 60_000);

    it('an assembly: each part once, each occurrence at its placement', async () => {
        const { sg, worlds } = tree();
        const text = exportStep(sg, opts).text;
        const { ir, stats } = readStep(bytes(text));
        expect(stats).toMatchObject({ solids: 2, sheets: 0, faces: 12, planarFaces: 12, refused: {} });
        expect(ir.units.unit).toBe('m');
        expect(ir.definitions).toHaveLength(2);
        for (const d of ir.definitions) {
            expect(d.shells).toHaveLength(1);
            expect(d.shells![0].faces).toHaveLength(6);
            expect(d.shells![0].edges).toHaveLength(12);
            expect(d.shells![0].vertices).toHaveLength(8);
        }
        expect(ir.definitions.map((d) => d.name).sort()).toEqual(['Brick', 'Test']);
        const got = ir.instances.map((i) => corner(new Matrix4().fromArray(i.transform))).sort();
        expect(got).toEqual(worlds.map(corner).sort());

        const r = await read(bytes(text));
        expect(r.bodies).toHaveLength(2);
        for (const b of r.bodies) expect(computeSignedVolume(meshOf(b.model))).toBeCloseTo(6, 9);
        expect(r.placements.map((p) => corner(new Matrix4().fromArray(p.matrix))).sort()).toEqual(worlds.map(corner).sort());
    });

    it('flat: every solid in world coordinates, one shape', () => {
        const { sg, worlds } = tree();
        const { ir, stats } = readStep(bytes(exportStep(sg, { ...opts, structure: 'flat' }).text));
        expect(stats.solids).toBe(worlds.length);
        expect(ir.definitions).toHaveLength(1);
        expect(ir.definitions[0].shells).toHaveLength(worlds.length);
        expect(ir.instances).toHaveLength(1);
    });
});

/** A body's volume, exact over its curved faces where the kernel measures them so. */
const volumeOf = (m: HalfEdgeMesh) => (kernelQuery(m)?.massProperties() as { volume?: number } | undefined)?.volume ?? computeSignedVolume(m);

const OCCT = 'test-models/import/step/occt';
const occt = (name: string) => ({
    text: readFileSync(`${OCCT}/${name}.step`, 'utf8'),
    want: JSON.parse(readFileSync(`${OCCT}/${name}.json`, 'utf8')) as { solids: number; faces: number; volume_mm3: number; area_mm2: number; unit: string },
});

describe('the CAx-IF AS1 assembly (AP203, test-models/import/step/as1_pe_203.stp)', () => {
    it('reads its five parts once each, placed 18 times, and agrees with all 27 of its validation properties', async () => {
        const r = await read(new Uint8Array(readFileSync('test-models/import/step/as1_pe_203.stp')));
        expect(r.stats).toMatchObject({ solids: 5, placements: 18, refused: {} });
        expect(r.bodies.map((b) => b.name)).toEqual(['PLATE', 'L-BRACKET', 'BOLT', 'NUT', 'ROD']);
        expect(r.placements).toHaveLength(18);
        // Every occurrence is called "Next assembly relationship": no name tells them apart, so none is given.
        expect(r.placements.every((p) => p.name === undefined)).toBe(true);
        expect(r.validation).toHaveLength(27);
        expect(r.validation.filter((k) => !k.pass)).toEqual([]);
    }, 60_000);
});

describe('OpenCASCADE\'s STEP', () => {
    for (const name of ['l-bracket', 'box-square-hole', 'box-inch']) {
        it(`${name}: the solid OpenCASCADE wrote, at its volume`, async () => {
            const { text, want } = occt(name);
            const r = await read(bytes(text));
            expect(r.stats).toMatchObject({ solids: want.solids, faces: want.faces, refused: {} });
            expect(r.unit).toBe(want.unit === 'INCH' ? 'in' : 'mm');
            expect(r.bodies).toHaveLength(want.solids);
            // Built in meters; OpenCASCADE measures in millimeters.
            const v = r.bodies.reduce((s, b) => s + computeSignedVolume(meshOf(b.model)), 0);
            expect(v * 1e9 / want.volume_mm3).toBeCloseTo(1, 9);
            // The uncertainty is the file's, in its own unit.
            expect(r.uncertainty).toBe(readStep(bytes(text)).absoluteTolerance);
        });
    }

    it('disc-sheet: a plane bounded by a circle is one face with exact arcs, built open at its area', async () => {
        const { text, want } = occt('disc-sheet');
        const r = await read(bytes(text));
        expect(r.stats).toMatchObject({ solids: 0, sheets: 1, faces: 1, planarFaces: 1, refused: {} });
        const shell = readStep(bytes(text)).ir.definitions[0].shells![0];
        // S5 (D4): its circle is one edge, a whole circle exactly, from its one vertex to itself.
        expect(shell.edges).toHaveLength(1);
        expect(shell.edges[0]).toMatchObject({ from: 0, to: 0, arc: { radius: 7 } });
        expect(r.bodies[0].open).toBe(true);
        const mesh = meshOf(r.bodies[0].model);
        const area = [...mesh.faces.values()].reduce((s, f) => s + computeFaceSurfaceArea(mesh, f), 0);
        expect(area * 1e6 / want.area_mm2).toBeCloseTo(1, 6);
    });

    // S2: cylinders, cones, spheres and tori as exact faces. OpenCASCADE's
    // own measure is an integration to its own tolerance, so the match is
    // relative, not to the last digit.
    const S2 = ['box-round-hole', 'cylinder', 'cone-frustum', 'cone-point', 'sphere', 'hemisphere', 'torus', 'torus-half', 'box-filleted', 'box-cross-holes'];
    for (const name of S2) {
        it(`${name}: built with exact curved faces, at OpenCASCADE's volume`, async () => {
            await loadMassProperties();
            const { text, want } = occt(name);
            const r = await read(bytes(text));
            expect(r.stats).toMatchObject({ solids: want.solids, faces: want.faces, refused: {} });
            expect(r.stats.curvedFaces).toBeGreaterThan(0);
            expect(r.bodies).toHaveLength(want.solids);
            expect(faceted(r)).toBe(0);
            const v = r.bodies.reduce((s, b) => s + volumeOf(meshOf(b.model)), 0);
            expect(Math.abs(v * 1e9 / want.volume_mm3 - 1)).toBeLessThan(2e-5);
        }, 60_000);
    }

    // S3: B-spline surfaces (the S2 shapes converted whole, a loft), and surfaces of extrusion and revolution.
    const S3 = [
        'cylinder-nurbs', 'cone-point-nurbs', 'sphere-nurbs', 'box-filleted-nurbs', 'box-cross-holes-nurbs', 'loft-cubic',
        'extrude-spline', 'revolve-spline',
    ];
    for (const name of S3) {
        it(`${name}: built with exact B-spline faces, at OpenCASCADE's volume`, async () => {
            await loadMassProperties();
            const { text, want } = occt(name);
            const r = await read(bytes(text));
            expect(r.stats).toMatchObject({ solids: want.solids, faces: want.faces, refused: {} });
            expect(r.bodies).toHaveLength(want.solids);
            expect(faceted(r)).toBe(0);
            const v = r.bodies.reduce((s, b) => s + volumeOf(meshOf(b.model)), 0);
            expect(Math.abs(v * 1e9 / want.volume_mm3 - 1)).toBeLessThan(2e-5);
        }, 60_000);
    }

    it('loft-conics: a curve of degree 14 refuses the body, saying so', () => {
        const { stats } = readStep(bytes(occt('loft-conics').text));
        expect(stats.solids).toBe(0);
        expect(stats.refused).toEqual({ B_SPLINE_CURVE: 1 });
        expect(stats.why.B_SPLINE_CURVE).toMatch(/degree 14, above the 11/);
    });

    it('assembly-xcaf (S4): names, a sub-assembly placed twice, layers, colors, and the file\'s own validation properties', async () => {
        const text = readFileSync(`${OCCT}/assembly-xcaf.step`, 'utf8');
        const want = JSON.parse(readFileSync(`${OCCT}/assembly-xcaf.json`, 'utf8')) as {
            products: Record<string, { volume_mm3: number; area_mm2: number; centroid_mm: number[] }>; placements: string[]; layers: Record<string, boolean>;
        };
        const r = await read(bytes(text));
        const { ir } = readStep(bytes(text));
        // Each body once: the validation properties' "solid data" repeats them under another representation.
        expect(r.stats).toMatchObject({ solids: 2, coloredBodies: 2, refused: {} });
        // The earlier spellings still read, outside the enumerable stats.
        expect(r.stats.colouredBodies).toBe(2);
        expect(r.stats.colouredFaces).toBe(r.stats.coloredFaces);
        expect(Object.keys(r.stats)).not.toContain('colouredBodies');
        expect(r.bodies.map((b) => b.name)).toEqual(['plate', 'pin']);
        expect(r.placements.map((p) => p.name)).toEqual(want.placements);
        const layers = ir.layers!;
        expect(Object.fromEntries(layers.map((l) => [l.name, l.visible !== false]))).toEqual(want.layers);
        const layerOf = (def: string) => ir.instances.filter((i) => i.definition === def).map((i) => layers.find((l) => l.id === i.layers?.[0])?.name);
        expect(layerOf('s0')).toEqual(['Plates']);
        expect(layerOf('s1')).toEqual(['Fasteners', 'Fasteners', 'Fasteners', 'Fasteners']);
        expect(r.ledger.find((e) => e.subject === 'colors')).toMatchObject({ effect: 'lost', count: 2 });
        // Every product's volume, area and centroid, the assemblies' included, as the file states them.
        const checks = r.validation;
        expect(checks).toHaveLength(12);
        expect(checks.filter((k) => !k.pass)).toEqual([]);
        for (const [product, p] of Object.entries(want.products)) {
            const vol = checks.find((k) => k.of === product && k.property === 'volume')!;
            expect(Math.abs((vol.measured as number) / p.volume_mm3 - 1)).toBeLessThan(2e-5);
        }
    }, 60_000);

    it('a validation property the built part does not match is a failed check', async () => {
        const text = readFileSync(`${OCCT}/assembly-xcaf.step`, 'utf8');
        const volume = /VOLUME_MEASURE\(\s*([0-9.E+-]+)\)/.exec(text)!;
        const r = await read(bytes(text.replace(volume[0], `VOLUME_MEASURE(${Number(volume[1]) * 1.01})`)));
        expect(r.validation.filter((k) => !k.pass).map((k) => `${k.property} of ${k.of}`)).toEqual(['volume of plate']);
    }, 60_000);

    it('a surface model beside the solid in one shape (a datum surface) is a definition of its own', async () => {
        // As NIST CTC 02 and CTC 05 write them: an OPEN_SHELL of one face in a
        // MANIFOLD_SURFACE_SHAPE_REPRESENTATION tied to the solid's shape. Here the
        // sheet repeats one of the solid's own faces, so in one definition with the
        // solid it would put three faces on its edges.
        const text = occt('box-square-hole').text;
        const at = text.lastIndexOf('ENDSEC;');
        const sheet = [
            "#9001 = OPEN_SHELL('',(#17));",
            "#9002 = SHELL_BASED_SURFACE_MODEL('',(#9001));",
            "#9003 = MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#9002),#645);",
            "#9004 = SHAPE_REPRESENTATION_RELATIONSHIP('','',#10,#9003);",
        ].join('\n');
        const file = bytes(`${text.slice(0, at)}${sheet}\n${text.slice(at)}`);
        const r = await read(file);
        expect(r.stats).toMatchObject({ solids: 1, sheets: 1, faces: 11, refused: {} });
        const defs = readStep(file).ir.definitions;
        expect(defs.map((d) => d.shells?.length)).toEqual([1, 1]);
        expect(defs[1].name).toMatch(/ surfaces$/);
        // Both placed where the shape is.
        expect(r.placements.map((p) => p.bodyId).sort()).toEqual(defs.map((d) => d.id).sort());
        const [solid, surfaces] = defs.map((d) => r.bodies.find((b) => b.id === d.id)!);
        expect(solid.open).toBe(false);
        expect(computeSignedVolume(meshOf(solid.model)) * 1e9 / occt('box-square-hole').want.volume_mm3).toBeCloseTo(1, 9);
        expect(surfaces.open).toBe(true);
        expect(meshOf(surfaces.model).faces.size).toBe(1);
    }, 60_000);

    it('a hidden layer that holds the surfaces beside a solid hides the surfaces, not the solid', () => {
        // As NIST CTC 04 (AP242) writes its construction surface 'Fill.1', and its
        // construction planes, on an invisible layer '-1'.
        const text = occt('box-square-hole').text;
        const at = text.lastIndexOf('ENDSEC;');
        const sheet = [
            "#9001 = OPEN_SHELL('',(#17));",
            "#9002 = SHELL_BASED_SURFACE_MODEL('Fill.1',(#9001));",
            "#9003 = MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#9002),#645);",
            "#9004 = SHAPE_REPRESENTATION_RELATIONSHIP('','',#10,#9003);",
            "#9005 = PRESENTATION_LAYER_ASSIGNMENT('-1','Layer -1',(#9002));",
            "#9006 = INVISIBILITY((#9005));",
        ].join('\n');
        const ir = readStep(bytes(`${text.slice(0, at)}${sheet}\n${text.slice(at)}`)).ir;
        expect(ir.layers).toEqual([{ id: 'l0', name: '-1', visible: false }]);
        const [solid, surfaces] = ir.definitions;
        expect(surfaces.name).toMatch(/ surfaces$/);
        expect(ir.instances.find((i) => i.definition === solid.id)!.layers).toBeUndefined();
        expect(ir.instances.find((i) => i.definition === surfaces.id)!.layers).toEqual(['l0']);
    });
});
