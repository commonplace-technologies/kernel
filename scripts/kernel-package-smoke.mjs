#!/usr/bin/env node
// The kernel package used the way a consumer uses it (plan 132 step 4):
//
//   npm run build:kernel && npm run test:kernel-package
//
// Makes an empty project in a temp directory whose node_modules holds the
// built package and the packages its manifest names, and nothing else of
// this repo. Then, in that project:
//   1. Node imports both entries by package name and uses each area of the
//      0.1 surface: draws a solid, undoes and redoes it, has a bad edit
//      refused, validates, measures, subtracts, tessellates.
//   2. The same file bundled as an app ships it, by Vite (Rollup) and by
//      esbuild, runs too. Both manifests say `"sideEffects": false`, so a
//      bundler drops any file of the package reached only for its effects;
//      a registration lost that way fails here.
//   3. tsc type-checks that same file against the shipped declarations,
//      with library checking on, so a declaration that reaches for a file
//      or a type the package does not ship fails here.
// A dependency the build left out of the manifest is an unresolved import
// in step 1; one the declarations need is an error in step 2.
//   4. `three` is not installed for steps 1 to 3 (ADR-132 §4: the kernel's
//      value types are its own, three an optional peer). Then it is, and a
//      second file uses the `./three` adapter entry.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist-kernel');
if (!existsSync(join(DIST, 'package.json'))) {
    console.error('kernel-package-smoke: dist-kernel/ is not built; run `npm run build:kernel` first.');
    process.exit(1);
}
const manifest = JSON.parse(readFileSync(join(DIST, 'package.json'), 'utf8'));
// The STEP package (plan 132 step 6b), installed beside the kernel it runs on.
const STEP_DIST = join(ROOT, 'dist-kernel-step');
const stepManifest = JSON.parse(readFileSync(join(STEP_DIST, 'package.json'), 'utf8'));
// The IFC package, built the same way.
const IFC_DIST = join(ROOT, 'dist-kernel-ifc');
const ifcManifest = JSON.parse(readFileSync(join(IFC_DIST, 'package.json'), 'utf8'));
const IFC_FIXTURE = join(ROOT, 'test-models/import/ifc/wall-opening-column.ifc');
// The FOLD package, built the same way.
const FOLD_DIST = join(ROOT, 'dist-kernel-fold');
const foldManifest = JSON.parse(readFileSync(join(FOLD_DIST, 'package.json'), 'utf8'));
// The STL package, built the same way.
const STL_DIST = join(ROOT, 'dist-kernel-stl');
const stlManifest = JSON.parse(readFileSync(join(STL_DIST, 'package.json'), 'utf8'));
// The DXF package, built the same way.
const DXF_DIST = join(ROOT, 'dist-kernel-dxf');
const dxfManifest = JSON.parse(readFileSync(join(DXF_DIST, 'package.json'), 'utf8'));
// The 3DM package, built the same way.
const THREE_DM_DIST = join(ROOT, 'dist-kernel-3dm');
const threeDmManifest = JSON.parse(readFileSync(join(THREE_DM_DIST, 'package.json'), 'utf8'));
// The OBJ package, built the same way.
const OBJ_DIST = join(ROOT, 'dist-kernel-obj');
const objManifest = JSON.parse(readFileSync(join(OBJ_DIST, 'package.json'), 'utf8'));
// The 3MF package, built the same way.
const THREE_MF_DIST = join(ROOT, 'dist-kernel-3mf');
const threeMfManifest = JSON.parse(readFileSync(join(THREE_MF_DIST, 'package.json'), 'utf8'));
// The glTF package, built the same way.
const GLTF_DIST = join(ROOT, 'dist-kernel-gltf');
const gltfManifest = JSON.parse(readFileSync(join(GLTF_DIST, 'package.json'), 'utf8'));
// The civil package, built the same way.
const CIVIL_DIST = join(ROOT, 'dist-kernel-civil');
const civilManifest = JSON.parse(readFileSync(join(CIVIL_DIST, 'package.json'), 'utf8'));
// The CityJSON package, built the same way.
const CITYJSON_DIST = join(ROOT, 'dist-kernel-cityjson');
const cityJsonManifest = JSON.parse(readFileSync(join(CITYJSON_DIST, 'package.json'), 'utf8'));
const CITYJSON_FIXTURE = join(ROOT, 'test-models/import/cityjson/csol.json');
const project = mkdtempSync(join(tmpdir(), 'kernel-package-'));
const modules = join(project, 'node_modules');

const link = (name, target) => {
    const at = join(modules, name);
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(target, at, 'dir');
};
// Type packages a consumer of these dependencies would install with them.
const TYPES = { three: '@types/three', earcut: '@types/earcut' };
try {
    link(manifest.name, DIST);
    const optional = new Set(Object.entries(manifest.peerDependenciesMeta ?? {}).filter(([, m]) => m.optional).map(([d]) => d));
    if (!optional.has('three')) throw new Error('kernel-package-smoke: three is not an optional peer dependency of the kernel package');
    for (const dep of [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {}).filter((d) => !optional.has(d))]) {
        link(dep, join(ROOT, 'node_modules', dep));
        const types = TYPES[dep];
        if (types && existsSync(join(ROOT, 'node_modules', types))) link(types, join(ROOT, 'node_modules', types));
    }
    // Copied, not linked: Node resolves a linked package's own imports from
    // its real path, where the kernel package is not installed.
    cpSync(STEP_DIST, join(modules, stepManifest.name), { recursive: true });
    cpSync(IFC_DIST, join(modules, ifcManifest.name), { recursive: true });
    cpSync(FOLD_DIST, join(modules, foldManifest.name), { recursive: true });
    cpSync(STL_DIST, join(modules, stlManifest.name), { recursive: true });
    cpSync(DXF_DIST, join(modules, dxfManifest.name), { recursive: true });
    cpSync(THREE_DM_DIST, join(modules, threeDmManifest.name), { recursive: true });
    cpSync(THREE_MF_DIST, join(modules, threeMfManifest.name), { recursive: true });
    cpSync(GLTF_DIST, join(modules, gltfManifest.name), { recursive: true });
    cpSync(OBJ_DIST, join(modules, objManifest.name), { recursive: true });
    cpSync(CIVIL_DIST, join(modules, civilManifest.name), { recursive: true });
    cpSync(CITYJSON_DIST, join(modules, cityJsonManifest.name), { recursive: true });
    for (const dep of [...Object.keys(stepManifest.dependencies ?? {}), ...Object.keys(ifcManifest.dependencies ?? {}), ...Object.keys(foldManifest.dependencies ?? {}), ...Object.keys(stlManifest.dependencies ?? {}), ...Object.keys(dxfManifest.dependencies ?? {}), ...Object.keys(threeDmManifest.dependencies ?? {}), ...Object.keys(threeMfManifest.dependencies ?? {}), ...Object.keys(gltfManifest.dependencies ?? {}), ...Object.keys(objManifest.dependencies ?? {})]) {
        if (!existsSync(join(modules, dep))) link(dep, join(ROOT, 'node_modules', dep));
    }
    // The entry, its lane-free twin, the math classes and the STEP package's.
    const entries = Object.keys(manifest.exports).sort().join(', ');
    if (entries !== '., ./core, ./fabrication, ./internal, ./materials/*.json, ./math, ./step-support, ./three') throw new Error(`kernel-package-smoke: the package exports ${entries}, not its entry, ./core, ./fabrication, ./materials/*.json, ./math, ./step-support (the earlier name of ./internal) and ./three`);
    // The stable words (ADR-306 `@public`, docs/kernel/STABILITY.md) say so
    // in the shipped declarations, and nothing else does: each
    // `@stability stable` sits on the declaration of a public name, and
    // every public name has one.
    const surface = JSON.parse(readFileSync(join(ROOT, 'scripts/kernel/api-surface.json'), 'utf8')).surface;
    const publicNames = new Set(Object.entries(surface).filter(([, v]) => v.startsWith('public ')).map(([k]) => k.split(' ')[1]));
    const declarationFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory()
        ? declarationFiles(join(dir, d.name))
        : d.name.endsWith('.d.ts') ? [join(dir, d.name)] : []);
    const claimed = new Set();
    const strays = [];
    for (const file of declarationFiles(join(DIST, 'types'))) {
        const text = readFileSync(file, 'utf8');
        for (const m of text.matchAll(/@stability stable\b[\s\S]*?\*\/\s*(?:export\s+)?(?:declare\s+)?(?:abstract\s+)?(?:const|function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g)) {
            const name = m[1].replace(/\$\d+$/, '');
            if (publicNames.has(name)) claimed.add(name);
            else strays.push(`${name} (${file.slice(DIST.length + 1)})`);
        }
    }
    const unclaimed = [...publicNames].filter((n) => !claimed.has(n));
    if (strays.length > 0) throw new Error(`kernel-package-smoke: declarations claim a stable tier for names that are not public: ${strays.slice(0, 5).join(', ')}`);
    if (unclaimed.length > 0) throw new Error(`kernel-package-smoke: public names whose declarations do not say \`@stability stable\`: ${unclaimed.slice(0, 5).join(', ')}`);
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'kernel-consumer', private: true, type: 'module' }));

    const consumer = `
import {
    Model, loadKernel, draw, validate, isMeshClosed, toleranceContext,
    subtract, move, develop, offset, decomposeNurbsSurfaceToRationalBezierPatches, query, tessellate,
    saveModel, loadModel, undo, redo,
} from '${manifest.name}';
import { Matrix4 } from '${manifest.name}/math';
import { Model as CoreModel } from '${manifest.name}/core';
import { checkMaterialBuild, sheetStockFromMaterial, validateMaterialLibrary } from '${manifest.name}/fabrication';
import plywood from '${manifest.name}/materials/plywood.json' with { type: 'json' };
import { readStep, writeStep } from '${stepManifest.name}';
import { readIfc } from '${ifcManifest.name}';
import { readFold, writeFold } from '${foldManifest.name}';
import { readStl, writeStl } from '${stlManifest.name}';
import { drawDxf, readDxf, writeDxf } from '${dxfManifest.name}';
import { read3dm, write3dm } from '${threeDmManifest.name}';
import { write3mf } from '${threeMfManifest.name}';
import { writeGltf } from '${gltfManifest.name}';
import { writeObj } from '${objManifest.name}';
import { alignmentFromDesign } from '${civilManifest.name}';
import { readCityJson } from '${cityJsonManifest.name}';

/** @type {(ok: unknown, what: string) => asserts ok} */
const check = (ok, what) => { if (!ok) throw new Error(what); };
await loadKernel();
/** @type {(x: number, size: number) => Parameters<typeof draw.cuboid>[1]} */
const box = (x, size) => ({ base: { kind: 'rectangle', corners: [[x, 0, 0], [x + size, 0, 0], [x + size, size, 0], [x, size, 0]] }, height: size });
/** @type {(m: Model) => number} */
const volume = (m) => query(m).massProperties()?.volume ?? NaN;

// A model, verbs, history: draw a box, undo it, redo it.
const model = new Model();
const faces = () => query(model).counts().faceCount;
const made = await draw.cuboid(model, box(0, 2));
check(made.ok && faces() === 6, 'draw.cuboid made ' + faces() + ' faces');
check(undo(model) && faces() === 0, 'undo left faces');
check(redo(model) && faces() === 6, 'redo did not bring the box back');
const refused = await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]] }, height: 1 });
check(!refused.ok && typeof refused.error?.code === 'string' && faces() === 6, 'a degenerate box was not refused with a code');

// A model made from one entry is the model another entry asks for: the
// declarations the entries share are one declaration (scripts/kernel/rollup-declarations.mjs).
check(typeof validate(new CoreModel()).ok === 'boolean', 'validate did not read a model made from ./core');

// Query.
const report = validate(model, { expectClosed: true });
check(report.ok, 'the box is not valid: ' + report.problems.map((p) => p.message).join('; '));
check(isMeshClosed(model), 'the box is not closed');
check(Math.abs(volume(model) - 8) < 1e-9, 'the box has volume ' + volume(model));

// Boolean: a 2-box less a 2-box shifted one unit along x leaves a 1 x 2 x 2 slab, as one step; then a rigid move; undo both.
const cutter = new Model();
await draw.cuboid(cutter, box(1, 2));
const edited = await subtract(model, { other: cutter });
check(edited.ok && Math.abs(volume(model) - 4) < 1e-9, 'subtract left volume ' + volume(model));
check(validate(model, { expectClosed: true }).ok, 'the subtract is not a valid closed solid');
// The verb loads the exact engine with its solvers: nothing here loaded them first.
check(edited.ok && edited.value?.engine === 'exact' && edited.value.faceted === 0, 'subtract ran on the ' + (edited.ok ? edited.value?.engine : 'no') + ' engine, not the exact one');
const slab = model.clone();
const moved = await move(model, { matrix: new Matrix4().makeTranslation(0, 0, 5) });
check(moved.ok && validate(model, { expectClosed: true }).ok, 'the moved solid is not valid');
const scaled = await move(model, { matrix: new Matrix4().makeScale(2, 2, 2) });
check(!scaled.ok && scaled.error?.code === 'not-rigid', 'a scale was not refused as not-rigid');
// The same translation as plain column-major entries, not a three Matrix4 (plan 132 W3).
const plain = await move(model, { matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 1] } });
check(plain.ok && undo(model), 'a move by plain matrix entries failed');
check(undo(model) && undo(model) && Math.abs(volume(model) - 8) < 1e-9, 'undo did not bring the box back');

// Offset (push): pull the box's top face up by one, then undo.
const pick = query(model).pickFace([0.5, 0.5, 10], [0, 0, -1]);
check(pick, 'the box has no top face');
const pulled = await offset(model, { mode: 'push', faceIds: [pick.faceId], distance: 1 });
check(pulled.ok && Math.abs(volume(model) - 12) < 1e-9, 'offset left volume ' + volume(model) + ' ' + (pulled.error?.code ?? ''));
check(undo(model) && Math.abs(volume(model) - 8) < 1e-9, 'undo did not take the offset back');

// A developable face from a rail, in its own model.
const sheet = new Model();
const developed = await develop(sheet, { kind: 'rail', rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]], family: { kind: 'cylindrical', offset: [0, 0, 2] } });
check(developed.ok && query(sheet).counts().faceCount === 1 && validate(sheet).ok, 'develop did not make one valid face');

// Materials as data: a starter library the package ships, read and checked
// against the developed face. The kernel picks no material; the caller does.
const library = validateMaterialLibrary(plywood);
check(library.errors.length === 0 && library.materials.length > 0, 'the plywood library did not read: ' + JSON.stringify(library.errors));
const ply = library.materials[0];
check(sheetStockFromMaterial(ply).ok, 'a plywood material is not a sheet stock');
const built = checkMaterialBuild(sheet, { faceId: query(sheet).faceIds()[0], material: ply });
check(built !== null && built.buildClass === 'developable' && built.bend !== null, 'the developed face was not checked against plywood');

// Tessellation and tolerance.
const tess = tessellate(slab);
check(tess !== null, 'no tessellation');
check(typeof toleranceContext === 'object', 'no tolerance context');
check(typeof decomposeNurbsSurfaceToRationalBezierPatches === 'function', 'experimental entry is missing a name');

// The STEP package: write the box, read it back, and edit what was read with
// a kernel verb. The model it returns is this kernel's Model, not a copy's.
const file = writeStep([{ model }], { name: 'box', units: 'mm', timestamp: new Date(0) });
check(file.ok && file.ledger.every((e) => e.stage === 'write' && e.effect === 'kept'), 'writeStep wrote the box inexactly: ' + JSON.stringify(file.ledger));
const back = await readStep(new TextEncoder().encode(file.text));
if (!back.ok) throw new Error('readStep refused its own file: ' + back.error.message);
check(back.unit === 'mm' && back.bodies.length === 1, 'readStep read ' + back.bodies.length + ' bodies in ' + back.unit);
const part = back.bodies[0].model;
check(part instanceof Model, 'the STEP package runs on a second copy of the kernel');
check(Math.abs(volume(part) - 8) < 1e-9, 'the part read back has volume ' + volume(part));
const partTop = query(part).pickFace([1, 1, 10], [0, 0, -1]);
check(partTop, 'the part read back has no top face');
const grown = await offset(part, { mode: 'push', faceIds: [partTop.faceId], distance: 1 });
check(grown.ok && Math.abs(volume(part) - 12) < 1e-9, 'offset on the part read back left volume ' + volume(part));
const unread = await readStep(new TextEncoder().encode('not a STEP file'));
check(!unread.ok && unread.error.code === 'unreadable', 'a file that is not STEP was not refused as unreadable');

const bounds = query(model).bounds();
check(bounds !== null && Math.abs(bounds.max[2] - bounds.min[2] - 2) < 1e-9, 'the bounds have the wrong height');

// The read side by id, and a pick (docs/kernel/QUERY.md): a ray down onto the box's top.
const q = query(model);
check(q.counts().faceCount === 6, 'query does not read the box');
const hit = q.pickFace([0.5, 0.5, 10], [0, 0, -1]);
check(hit !== null && Math.abs(hit.point[2] - 2) < 1e-9, 'pickFace missed the top of the box');
const topRecord = q.face(hit.faceId);
check(topRecord !== null && topRecord.flat && Math.abs((topRecord.area ?? NaN) - 4) < 1e-9, 'the picked face reads wrong');
check(q.neighborsOfFace(hit.faceId)?.length === 4, 'the top face does not have four neighbors');
check(q.pickEdge([1, -0.01, 10], [0, 0, -1], 0.05) !== null, 'pickEdge found no edge');

// Save and load (docs/kernel/SAVE_AND_LOAD.md): ids survive, a newer format is refused.
const saved = JSON.stringify(saveModel(model));
const loaded = loadModel(JSON.parse(saved));
check(loaded.ok && query(loaded.model).face(hit.faceId) !== null, 'loadModel lost the picked face id');
const newer = loadModel({ ...JSON.parse(saved), formatVersion: '2999-01-01' });
check(!newer.ok && newer.error.code === 'newer-format', 'a newer document was not refused');
console.log('kernel-package-smoke: a model, verbs, history, query, Boolean and tessellation ran through', '${manifest.name}');
console.log('kernel-package-smoke: a STEP write, read and edit ran through', '${stepManifest.name}');

// IFC: a wall with an opening, a mapped window, a round column and a slab.
const ifcRead = await readIfc(new TextEncoder().encode(${JSON.stringify(readFileSync(IFC_FIXTURE, 'utf8'))}));
check(ifcRead.ok, 'readIfc refused the fixture');
check(ifcRead.elements.length === 4 && ifcRead.cuts.made >= 1, 'readIfc read ' + ifcRead.elements.length + ' elements, ' + ifcRead.cuts.made + ' cuts');
const wall = ifcRead.elements.find((e) => e.ifcClass === 'IfcWall');
check(wall && Math.abs(wall.bodies.reduce((v, b) => v + volume(b.model), 0) - 1.98) < 1e-6, 'the wall opening was not cut');
console.log('kernel-package-smoke: an IFC building read and cut through', '${ifcManifest.name}');

// FOLD: a square creased along one diagonal (valley, 90°), read, written and read again.
const square = JSON.stringify({
    file_spec: 1.1, frame_unit: 'mm',
    vertices_coords: [[0, 0], [100, 0], [100, 100], [0, 100]],
    edges_vertices: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2]],
    edges_assignment: ['B', 'B', 'B', 'B', 'V'],
    edges_foldAngle: [0, 0, 0, 0, 90],
    faces_vertices: [[0, 1, 2], [0, 2, 3]],
});
const foldRead = await readFold(square);
check(foldRead.ok && query(foldRead.model).faceIds().length === 2, 'readFold did not read the square as two faces');
const foldWritten = writeFold(foldRead.model, { units: 'mm' });
check(foldWritten.ok, 'writeFold refused the square: ' + (foldWritten.ok ? '' : foldWritten.error.message));
const foldBack = JSON.parse(foldWritten.text);
check(foldBack.edges_assignment.filter((/** @type {string} */ a) => a === 'V').length === 1 && foldBack.edges_foldAngle.includes(90), 'the valley crease did not come back');
check((await readFold(foldWritten.text)).ok, 'readFold refused what writeFold wrote');
console.log('kernel-package-smoke: a FOLD read and write ran through', '${foldManifest.name}');

// STL: a cylinder 20 mm across and 50 mm tall in 32 facets, read back as an exact cylinder.
/** @type {number[][][]} */
const facets = [];
for (let i = 0; i < 32; i++) {
    /** @type {(k: number, z: number) => number[]} */
    const at = (k, z) => [10 * Math.cos((2 * Math.PI * (k % 32)) / 32), 10 * Math.sin((2 * Math.PI * (k % 32)) / 32), z];
    facets.push([at(i, 0), at(i + 1, 0), at(i + 1, 50)], [at(i, 0), at(i + 1, 50), at(i, 50)], [[0, 0, 0], at(i + 1, 0), at(i, 0)], [[0, 0, 50], at(i, 50), at(i + 1, 50)]);
}
const stlBytes = new Uint8Array(84 + 50 * facets.length);
const view = new DataView(stlBytes.buffer);
view.setUint32(80, facets.length, true);
facets.forEach((t, i) => t.forEach((p, k) => p.forEach((x, a) => view.setFloat32(84 + 50 * i + 12 + 12 * k + 4 * a, x, true))));
const stlRead = await readStl(stlBytes);
check(stlRead.ok && stlRead.report.faces.cylinder === 1 && stlRead.bodies.length === 1, 'readStl did not fit the cylinder');
const stlWritten = writeStl(stlRead.bodies);
check(stlWritten.ok && !stlWritten.ledger.some((e) => e.effect === 'lost' && e.subject === 'faces') && (stlWritten.bytes.length - 84) / 50 > 32, 'writeStl did not write the cylinder');
const stlVolume = volume(stlRead.bodies[0].model);
check(Math.abs(stlVolume / (Math.PI * 0.01 * 0.01 * 0.05) - 1) < 1e-6, 'the fitted cylinder has the volume ' + stlVolume);
console.log('kernel-package-smoke: an STL mesh read into an exact cylinder and written back through', '${stlManifest.name}');

// DXF: a 40 mm square with a 10 mm hole written, read back, and drawn into a model as a face with a hole.
const dxfWritten = writeDxf({ units: 'mm', layers: [{ name: 'cut', color: 1 }], entities: [
    { kind: 'polyline', layer: 'cut', points: [[0, 0], [40, 0], [40, 40], [0, 40]], closed: true },
    { kind: 'circle', layer: 'cut', center: [20, 20], radius: 5 },
] });
check(dxfWritten.ok && dxfWritten.ledger.some((e) => e.stage === 'write' && e.subject === 'units'), 'writeDxf did not write the square, or gave no ledger');
const dxfRead = await readDxf(dxfWritten.text);
check(dxfRead.ok && dxfRead.version === 'AC1015' && dxfRead.drawing.entities.length === 2, 'readDxf did not read what writeDxf wrote');
const dxfModel = new Model();
const dxfDrawn = await drawDxf(dxfModel, dxfRead.drawing);
check(dxfDrawn.drawnCount === 2 && query(dxfModel).counts().faceCount === 2, 'drawDxf did not draw the square and its hole');
console.log('kernel-package-smoke: a DXF written, read and drawn through', '${dxfManifest.name}');

// 3DM: a 1 m cube written in millimeters as one Brep of six faces, read back as one closed body of six flat faces.
const cube3dm = new Model();
check((await draw.cuboid(cube3dm, box(0, 1))).ok, 'draw.cuboid was refused for the 3DM cube');
const threeDm = await write3dm([{ model: cube3dm }]);
check(threeDm.ok && new TextDecoder().decode(threeDm.bytes.subarray(0, 24)) === '3D Geometry File Format ', 'write3dm did not write a .3dm file');
const threeDmRead = await read3dm(threeDm.bytes);
check(threeDmRead.ok && threeDmRead.unit === 'mm' && threeDmRead.bodies.length === 1 && !threeDmRead.bodies[0].open
    && threeDmRead.stats.planarFaces === 6, 'read3dm did not read the cube write3dm wrote');
console.log('kernel-package-smoke: a cube written and read as .3dm through', '${threeDmManifest.name}');
// 3MF: a 1 m cube written in millimeters, a stored ZIP whose model part holds one part of eight corners and twelve triangles.
const cube3mf = new Model();
check((await draw.cuboid(cube3mf, box(0, 1))).ok, 'draw.cuboid was refused for the 3MF cube');
const threeMf = write3mf([{ model: cube3mf }]);
const threeMfText = new TextDecoder().decode(threeMf.bytes);
check(threeMf.ok && threeMf.bytes[0] === 0x50 && threeMf.bytes[1] === 0x4b && threeMfText.includes('unit="millimeter"')
    && threeMfText.split('<vertex ').length === 9 && threeMfText.split('<triangle ').length === 13 && threeMfText.includes('x="1000"'), 'write3mf did not write the cube');
console.log('kernel-package-smoke: a cube written as 3MF through', '${threeMfManifest.name}');
// glTF: a 1 m cube written as a GLB, Y up, its six faces' own four corners each.
const gltfCube = new Model();
check((await draw.cuboid(gltfCube, box(0, 1))).ok, 'draw.cuboid was refused for the glTF cube');
const glb = writeGltf([{ model: gltfCube }]).bytes;
const glbView = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
const glbJson = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + glbView.getUint32(12, true))));
check(glbView.getUint32(0, true) === 0x46546c67 && glbView.getUint32(8, true) === glb.byteLength && glbJson.asset.version === '2.0'
    && glbJson.accessors[glbJson.meshes[0].primitives[0].attributes.POSITION].count === 24, 'writeGltf did not write the cube');
console.log('kernel-package-smoke: a cube written as glTF through', '${gltfManifest.name}');

// OBJ: a 1 m cube written in millimeters, its eight corners shared by six groups of two triangles.
const objCube = new Model();
check((await draw.cuboid(objCube, box(0, 1))).ok, 'draw.cuboid was refused for the OBJ cube');
const obj = writeObj([{ model: objCube }], { units: 'mm' });
const objLines = obj.text.split(String.fromCharCode(10));
check(obj.ok && objLines.filter((l) => l.startsWith('v ')).length === 8 && objLines.filter((l) => l.startsWith('g ')).length === 6
    && objLines.filter((l) => l.startsWith('f ')).length === 12 && objLines.includes('v 1000 1000 1000'), 'writeObj did not write the cube');
console.log('kernel-package-smoke: a cube written as OBJ through', '${objManifest.name}');

// Civil: a straight and a quarter circle of radius 100, its end, a station and a point's offset.
const road = alignmentFromDesign({ startStation: 1000, horizontal: [
    { kind: 'LINE', start: [0, 0], startDirection: 0, length: 50 },
    { kind: 'CIRCULARARC', start: [50, 0], startDirection: 0, startRadius: 100, endRadius: 100, length: 50 * Math.PI },
] });
const roadEnd = road.at(road.length).point;
check(Math.abs(roadEnd[0] - 150) < 1e-9 && Math.abs(roadEnd[1] - 100) < 1e-9 && road.gaps.length === 0, 'the alignment does not end at (150, 100)');
const foot = road.nearest([20, 3]);
check(Math.abs(foot.station - 1020) < 1e-9 && Math.abs(foot.offset - 3) < 1e-9, 'the point is not at station 1020, 3 left');
console.log('kernel-package-smoke: an alignment evaluated and a point located through', '${civilManifest.name}');

// CityJSON: two cubes sharing a face (a CompositeSolid) come in as two closed bodies.
const city = await readCityJson(${JSON.stringify(readFileSync(CITYJSON_FIXTURE, 'utf8'))});
check(city.ok && city.objects.flatMap((o) => o.bodies).length === 2 && city.objects.flatMap((o) => o.bodies).every((b) => !b.open), 'readCityJson did not read two closed cubes');
console.log('kernel-package-smoke: a city model read through', '${cityJsonManifest.name}');
`;
    writeFileSync(join(project, 'consumer.mjs'), consumer);
    execFileSync(process.execPath, ['consumer.mjs'], { cwd: project, stdio: 'inherit' });

    // Bundled, under the manifests' `"sideEffects"`: the kernel's lists only
    // the files the build kept for what they register (plan 132 W5), the
    // STEP package's is `false`.
    if (objManifest.sideEffects !== false) throw new Error(`kernel-package-smoke: ${objManifest.name} declares sideEffects ${JSON.stringify(objManifest.sideEffects)}, not false`);
    if (cityJsonManifest.sideEffects !== false) throw new Error(`kernel-package-smoke: ${cityJsonManifest.name} declares sideEffects ${JSON.stringify(cityJsonManifest.sideEffects)}, not false`);
    if (threeMfManifest.sideEffects !== false) throw new Error(`kernel-package-smoke: ${threeMfManifest.name} declares sideEffects ${JSON.stringify(threeMfManifest.sideEffects)}, not false`);
    if (gltfManifest.sideEffects !== false) throw new Error(`kernel-package-smoke: ${gltfManifest.name} declares sideEffects ${JSON.stringify(gltfManifest.sideEffects)}, not false`);
    if (civilManifest.sideEffects !== false) throw new Error(`kernel-package-smoke: ${civilManifest.name} declares sideEffects ${JSON.stringify(civilManifest.sideEffects)}, not false`);
    if (threeDmManifest.sideEffects !== false) throw new Error(`kernel-package-smoke: ${threeDmManifest.name} declares sideEffects ${JSON.stringify(threeDmManifest.sideEffects)}, not false`);
    if (dxfManifest.sideEffects !== false) throw new Error(`kernel-package-smoke: ${dxfManifest.name} declares sideEffects ${JSON.stringify(dxfManifest.sideEffects)}, not false`);
    if (stlManifest.sideEffects !== false) throw new Error(`kernel-package-smoke: ${stlManifest.name} declares sideEffects ${JSON.stringify(stlManifest.sideEffects)}, not false`);
    if (foldManifest.sideEffects !== false) throw new Error(`kernel-package-smoke: ${foldManifest.name} declares sideEffects ${JSON.stringify(foldManifest.sideEffects)}, not false`);
    if (ifcManifest.sideEffects !== false) throw new Error(`kernel-package-smoke: ${ifcManifest.name} declares sideEffects ${JSON.stringify(ifcManifest.sideEffects)}, not false`);
    if (stepManifest.sideEffects !== false) throw new Error(`kernel-package-smoke: ${stepManifest.name} declares sideEffects ${JSON.stringify(stepManifest.sideEffects)}, not false`);
    if (!Array.isArray(manifest.sideEffects) || manifest.sideEffects.length === 0 || manifest.sideEffects.some((f) => !existsSync(join(DIST, f)))) {
        throw new Error(`kernel-package-smoke: ${manifest.name} declares sideEffects ${JSON.stringify(manifest.sideEffects)}, not a list of its files`);
    }
    const external = [...new Set([manifest, stepManifest, ifcManifest, foldManifest, stlManifest, dxfManifest, threeDmManifest, threeMfManifest, gltfManifest, objManifest, civilManifest, cityJsonManifest].flatMap((m) => [...Object.keys(m.dependencies ?? {}), ...Object.keys(m.peerDependencies ?? {})]))]
        .filter((d) => d !== manifest.name && !optional.has(d));
    // Rollup's default chunking, no vendor chunk: the consumer awaits
    // `loadKernel()` at its top level. The main entry holds every part
    // statically (packages/kernel/src/kernel/allParts.ts), so no chunk the await loads
    // imports back from the chunk still waiting.
    writeFileSync(join(project, 'vite.config.mjs'), `export default {
    logLevel: 'error',
    build: {
        outDir: 'bundled-vite', minify: false, target: 'es2022',
        lib: { entry: { consumer: 'consumer.mjs' }, formats: ['es'] },
        rollupOptions: { external: ${JSON.stringify(external)} },
    },
};`);
    execFileSync(join(ROOT, 'node_modules/.bin/vite'), ['build'], { cwd: project, stdio: 'inherit' });
    execFileSync(join(ROOT, 'node_modules/.bin/esbuild'), [
        'consumer.mjs', '--bundle', '--format=esm', '--platform=node', '--splitting', '--outdir=bundled-esbuild', '--log-level=error',
        ...external.map((e) => `--external:${e}`),
    ], { cwd: project, stdio: 'inherit' });
    for (const out of ['bundled-vite/consumer.js', 'bundled-esbuild/consumer.js']) {
        console.log(`kernel-package-smoke: ${out}:`);
        execFileSync(process.execPath, [out], { cwd: project, stdio: 'inherit' });
    }

    // Tree-shaking (plan 132 W5): an app that imports one function from
    // `./core` keeps that function's imports, not the kernel. The main entry
    // holds every part statically (packages/kernel/src/kernel/allParts.ts), so from it an app
    // loads the whole kernel up front, by design. Measured as what the bundle loads before anything is awaited (its
    // entry chunk and the chunks those import statically) against the whole
    // bundle, the lazily loaded parts included.
    /** Bytes the bundle of `source` loads up front, and the whole bundle's. */
    const upFront = (name, source) => {
        writeFileSync(join(project, `${name}.mjs`), source);
        execFileSync(join(ROOT, 'node_modules/.bin/esbuild'), [
            `${name}.mjs`, '--bundle', '--format=esm', '--platform=browser', '--splitting', '--minify', `--outdir=shaken-${name}`, `--metafile=shaken-${name}.json`, '--log-level=error',
        ], { cwd: project, stdio: 'inherit' });
        const { outputs } = JSON.parse(readFileSync(join(project, `shaken-${name}.json`), 'utf8'));
        const seen = new Set();
        // The bundle's own entry: each lazily loaded chunk names an entry point too.
        const queue = [Object.keys(outputs).find((k) => outputs[k].entryPoint === `${name}.mjs`)];
        let eager = 0;
        while (queue.length > 0) {
            const k = queue.pop();
            if (seen.has(k)) continue;
            seen.add(k);
            eager += outputs[k].bytes;
            for (const i of outputs[k].imports) if (i.kind === 'import-statement' && outputs[i.path]) queue.push(i.path);
        }
        return { eager, whole: Object.values(outputs).reduce((sum, o) => sum + o.bytes, 0) };
    };
    const { eager, whole } = upFront('one', `import { computeSignedVolume } from '${manifest.name}';\nconsole.log(typeof computeSignedVolume);\n`);
    console.log(`kernel-package-smoke: esbuild, importing one function from the main entry loads ${(eager / 1e6).toFixed(2)} of the bundle's ${(whole / 1e6).toFixed(2)} MB up front (minified).`);
    // The lane-free entry. Bundled by Rollup (Vite),
    // importing the mesh class from `./core` keeps a fraction of what the
    // same import from the main entry keeps, which registers the edit lane
    // and the command passes. esbuild keeps the files listed in
    // `sideEffects` that any module in the import graph reaches, used or
    // not, so under it `./core` is no heavier than `.` but not yet lighter.
    /** Bytes the Vite (Rollup) bundle of `source` loads up front: its entry chunk and the chunks those import statically. */
    const upFrontVite = (name, source) => {
        writeFileSync(join(project, `${name}.mjs`), source);
        writeFileSync(join(project, `vite.${name}.config.mjs`), `export default {
    logLevel: 'error',
    build: { outDir: 'shaken-vite-${name}', emptyOutDir: true, minify: true, target: 'es2022', rollupOptions: { input: '${name}.mjs', output: { format: 'es', entryFileNames: 'entry.js' } } },
};`);
        execFileSync(join(ROOT, 'node_modules/.bin/vite'), ['build', '-c', `vite.${name}.config.mjs`], { cwd: project, stdio: 'inherit' });
        const dir = join(project, `shaken-vite-${name}`);
        const seen = new Set();
        const queue = ['entry.js'];
        let bytes = 0;
        while (queue.length > 0) {
            const rel = queue.pop();
            if (seen.has(rel)) continue;
            seen.add(rel);
            const text = readFileSync(join(dir, rel), 'utf8');
            bytes += Buffer.byteLength(text);
            for (const m of text.matchAll(/(?:^|[;}\n])\s*(?:import|export)\s*(?:[^'"()]*?\bfrom\s*)?["'](\.{1,2}\/[^"']+)["']/g)) {
                queue.push(join(dirname(rel), m[1]).split('\\').join('/'));
            }
        }
        return bytes;
    };
    const meshMain = upFrontVite('mesh-main', `import { Model } from '${manifest.name}';\nconsole.log(new Model().id);\n`);
    const meshCore = upFrontVite('mesh-core', `import { Model } from '${manifest.name}/core';\nconsole.log(new Model().id);\n`);
    console.log(`kernel-package-smoke: Vite, importing Model loads ${(meshMain / 1e6).toFixed(2)} MB up front from the entry, ${(meshCore / 1e6).toFixed(2)} MB from ./core.`);
    if (meshCore > 0.25 * meshMain) {
        throw new Error(`kernel-package-smoke: importing Model from ./core loads ${meshCore} bytes up front under Vite, not well under the main entry's ${meshMain}: ./core registers the lanes`);
    }
    const core = upFront('one-core', `import { computeSignedVolume, loadEditLane } from '${manifest.name}/core';\nconsole.log(typeof computeSignedVolume, typeof loadEditLane);\n`);
    console.log(`kernel-package-smoke: esbuild, the one-function import from ./core loads ${(core.eager / 1e6).toFixed(2)} of the bundle's ${(core.whole / 1e6).toFixed(2)} MB up front.`);
    // esbuild keeps every `sideEffects` file the import graph reaches, so it
    // shakes `./core` far less than Rollup does (2.17 of 2.83 MB on
    // 2026-11-30; the 37% this check reported before measured a lazily
    // loaded chunk, not the entry). Held here: never heavier than the main entry.
    if (core.eager > eager) {
        throw new Error(`kernel-package-smoke: importing from ./core loads ${core.eager} bytes up front, more than the main entry's ${eager}`);
    }

    writeFileSync(join(project, 'tsconfig.json'), JSON.stringify({
        compilerOptions: {
            target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', lib: ['ES2022', 'DOM', 'DOM.Iterable'],
            strict: true, noEmit: true, skipLibCheck: false, types: [], allowJs: true, checkJs: true, resolveJsonModule: true,
        },
        files: ['consumer.mjs'],
    }));
    execFileSync(join(ROOT, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.json'], { cwd: project, stdio: 'inherit' });
    console.log('kernel-package-smoke: the declarations type-check in a consumer.');
    if (existsSync(join(modules, 'three'))) throw new Error('kernel-package-smoke: three was installed for the steps that must run without it');
    console.log('kernel-package-smoke: all of the above ran with no three installed.');

    // The `./three` adapter, with three installed as the consumer's own.
    link('three', join(ROOT, 'node_modules', 'three'));
    if (existsSync(join(ROOT, 'node_modules/@types/three'))) link('@types/three', join(ROOT, 'node_modules/@types/three'));
    writeFileSync(join(project, 'adapter.mjs'), `
import * as THREE from 'three';
import { Model, draw, loadKernel, move, tessellate } from '${manifest.name}';
import { Vector3 } from '${manifest.name}/math';
import { facesToBufferGeometry, edgesToBufferGeometry, toThreeVector3, toThreeMatrix4 } from '${manifest.name}/three';
/** @type {(ok: unknown, what: string) => asserts ok} */
const check = (ok, what) => { if (!ok) throw new Error(what); };
await loadKernel();
const model = new Model();
await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] }, height: 1 });
// three's own values go in as they are.
const moved = await move(model, { matrix: new THREE.Matrix4().makeTranslation(0, 0, 2) });
check(moved.ok, 'a three.js Matrix4 did not move the box');
check(toThreeVector3(new Vector3(5, 5, 5)) instanceof THREE.Vector3 && toThreeMatrix4({ elements: new THREE.Matrix4().elements }) instanceof THREE.Matrix4, 'the adapter did not make three.js classes');
const frame = tessellate(model).frame({ curvature: false, faceDebug: false });
const faces = facesToBufferGeometry(frame);
check(faces instanceof THREE.BufferGeometry && faces.groups.length === 6, 'facesToBufferGeometry made ' + faces.groups.length + ' groups');
check(edgesToBufferGeometry(frame).getAttribute('position').count === 24, 'edgesToBufferGeometry did not draw 12 edges');
console.log('kernel-package-smoke: the ./three adapter ran with three', THREE.REVISION);
`);
    execFileSync(process.execPath, ['adapter.mjs'], { cwd: project, stdio: 'inherit' });
    writeFileSync(join(project, 'tsconfig.adapter.json'), JSON.stringify({
        compilerOptions: {
            target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', lib: ['ES2022', 'DOM', 'DOM.Iterable'],
            strict: true, noEmit: true, skipLibCheck: false, types: [], allowJs: true, checkJs: true,
        },
        files: ['adapter.mjs'],
    }));
    execFileSync(join(ROOT, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.adapter.json'], { cwd: project, stdio: 'inherit' });
    console.log('kernel-package-smoke: the ./three declarations type-check with three installed.');
} finally {
    rmSync(project, { recursive: true, force: true });
}
