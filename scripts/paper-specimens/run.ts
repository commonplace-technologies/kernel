/**
 * The paper specimen set
 * (https://github.com/commonplace-technologies/kernel/issues/662): each
 * specimen fitted with
 * `paperFit`, laid out with `paperModel` at full size on US Letter, and
 * written as a cut file (PDF, and one SVG per page) with a record of what
 * the kernel measured: how far the sheet stands from the mesh, its piece
 * and part counts, seam length, paper used, and the model's reference
 * dimensions to check the built specimen against.
 *
 *   npx tsx --tsconfig config/tsconfig.app.json scripts/paper-specimens/run.ts [out-dir] [name,...]
 *
 * The record of every specimen, written beside the cut files as JSON, is
 * what the measurement sheet is printed from.
 * @internal
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { paperFit } from '../../packages/kernel-stl/src/paperFitApi';
import { paperModel, paperPageSvg, paperPdf } from '../../packages/kernel/src/core/kernelApi';
import { can, checkWinding, frustum, holedBlock, ribbedBar, saddle, sphere, tee, torus, tube, type Mesh } from './shapes';

const MM = 0.001;

/** One specimen: what it tests, its mesh, the fit's gap, and the dimensions to measure on the built piece. */
interface Specimen {
    readonly name: string;
    readonly title: string;
    readonly tests: string;
    readonly closed: boolean;
    readonly mesh: () => Mesh;
    /** The fit's gap, meters. */
    readonly gap: number;
    /** Dimensions to measure on the built specimen, millimeters on the model's surface. */
    readonly measure: readonly { what: string; model: number; how: string }[];
}

const SPECIMENS: readonly Specimen[] = [
    {
        name: 'S1-cylinder', title: 'Open cylinder', tests: 'a single developable piece (cylinder)', closed: false,
        mesh: () => tube(30 * MM, 90 * MM), gap: 0.5 * MM,
        measure: [
            { what: 'Diameter at mid-height', model: 60, how: 'calipers across, two readings 90° apart, average' },
            { what: 'Diameter at top rim', model: 60, how: 'calipers across, two readings 90° apart, average' },
            { what: 'Height', model: 90, how: 'stand on the table, ruler or calipers at the seam and opposite it, average' },
        ],
    },
    {
        name: 'S2-cone', title: 'Open cone frustum', tests: 'a single developable piece (cone)', closed: false,
        mesh: () => frustum(35 * MM, 15 * MM, 70 * MM), gap: 0.5 * MM,
        measure: [
            { what: 'Diameter at base', model: 70, how: 'calipers across, two readings 90° apart, average' },
            { what: 'Diameter at top', model: 30, how: 'calipers across, two readings 90° apart, average' },
            { what: 'Height', model: 70, how: 'stand on the table, square and ruler at the seam and opposite it, average' },
        ],
    },
    {
        name: 'S3-can', title: 'Closed can', tests: 'a closed surface: cylinder wall, flat lid and base', closed: true,
        mesh: () => can(30 * MM, 60 * MM), gap: 0.5 * MM,
        measure: [
            { what: 'Diameter at mid-height', model: 60, how: 'calipers across, two readings 90° apart, average' },
            { what: 'Height', model: 60, how: 'calipers lid to base, at the seam and opposite it, average' },
            { what: 'Lid flatness', model: 0, how: 'straightedge across the lid: largest gap under it' },
        ],
    },
    {
        name: 'S4-sphere', title: 'Sphere', tests: 'doubly curved, closed, approximated by developable pieces', closed: true,
        mesh: () => sphere(50 * MM), gap: 1.5 * MM,
        measure: [
            { what: 'Diameter, axis 1', model: 100, how: 'calipers across, at the widest' },
            { what: 'Diameter, axis 2 (90° to 1)', model: 100, how: 'calipers across, at the widest' },
            { what: 'Diameter, axis 3 (90° to 1 and 2)', model: 100, how: 'calipers across, at the widest' },
        ],
    },
    {
        name: 'S5-saddle', title: 'Saddle (hyperbolic paraboloid)', tests: 'doubly curved, open, negative curvature', closed: false,
        mesh: () => saddle(100 * MM, 4), gap: 1 * MM,
        measure: [
            { what: 'Corner rise: +x corners above -y corners', model: 40, how: 'lay on the table on its low corners; height of each high corner, average' },
            { what: 'Diagonal, high corner to high corner', model: Math.hypot(100, 100), how: 'ruler or tape across, straight' },
            { what: 'Edge sag: middle of an edge below its ends', model: 10, how: 'straightedge across the two ends of one edge; gap at its middle' },
        ],
    },
    {
        name: 'S6-ribbed-bar', title: 'Bar with a narrow rib', tests: 'a narrow feature (rib 3 mm wide), closed', closed: true,
        mesh: () => ribbedBar(100 * MM, 30 * MM, 20 * MM, 3 * MM, 6 * MM), gap: 0.5 * MM,
        measure: [
            { what: 'Length', model: 100, how: 'calipers end to end' },
            { what: 'Rib width', model: 3, how: 'calipers across the rib, three places, average' },
            { what: 'Rib height above the top', model: 6, how: 'calipers depth gauge, three places, average' },
        ],
    },
    {
        name: 'S7-holed-block', title: 'Block with a round hole', tests: 'a hole through a closed surface (genus 1), nontrivial assembly order', closed: true,
        mesh: () => holedBlock(70 * MM, 40 * MM, 15 * MM), gap: 0.5 * MM,
        measure: [
            { what: 'Block width', model: 70, how: 'calipers across, both directions, average' },
            { what: 'Hole diameter, top', model: 30, how: 'calipers inside jaws, two readings 90° apart, average' },
            { what: 'Hole diameter, bottom', model: 30, how: 'calipers inside jaws, two readings 90° apart, average' },
            { what: 'Height', model: 40, how: 'calipers, four corners, average' },
        ],
    },
    {
        name: 'S8-tee', title: 'Pipe tee', tests: 'a complex seam (the saddle curve where two cylinders meet)', closed: false,
        mesh: () => tee(25 * MM, 120 * MM, 17.5 * MM, 70 * MM), gap: 0.5 * MM,
        measure: [
            { what: 'Main tube diameter, both ends', model: 50, how: 'calipers across each open end, two readings 90° apart, average' },
            { what: 'Branch diameter at its end', model: 35, how: 'calipers across, two readings 90° apart, average' },
            { what: 'Branch top above the main tube\'s axis', model: 70, how: 'stand the tee on the table; branch top height minus 25' },
            { what: 'Branch lean', model: 0, how: 'square on the table against the branch: gap at its top, two sides' },
        ],
    },
    {
        name: 'S9-torus', title: 'Torus', tests: 'doubly curved, closed, genus 1, positive and negative curvature, assembly order', closed: true,
        mesh: () => torus(45 * MM, 15 * MM), gap: 1.5 * MM,
        measure: [
            { what: 'Outer diameter', model: 120, how: 'calipers across, two readings 90° apart, average' },
            { what: 'Inner (hole) diameter', model: 60, how: 'calipers inside jaws, two readings 90° apart, average' },
            { what: 'Thickness', model: 30, how: 'calipers top to bottom, four places, average' },
        ],
    },
];

/** Signed volume (positive when the closed mesh faces outward). */
function volume(m: Mesh): number {
    let v = 0;
    for (const [a, b, c] of m.triangles) {
        const p = m.points[a], q = m.points[b], r = m.points[c];
        v += p.x * (q.y * r.z - q.z * r.y) - p.y * (q.x * r.z - q.z * r.x) + p.z * (q.x * r.y - q.y * r.x);
    }
    return v / 6;
}

function area(m: Mesh): number {
    let s = 0;
    for (const [a, b, c] of m.triangles) {
        const p = m.points[a], q = m.points[b], r = m.points[c];
        const u = [q.x - p.x, q.y - p.y, q.z - p.z], w = [r.x - p.x, r.y - p.y, r.z - p.z];
        s += Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2;
    }
    return s;
}

function ringArea(ring: readonly (readonly [number, number])[]): number {
    let twice = 0;
    for (let i = 0; i < ring.length; i++) { const [x0, y0] = ring[i], [x1, y1] = ring[(i + 1) % ring.length]; twice += x0 * y1 - x1 * y0; }
    return Math.abs(twice) / 2;
}

function pathLength(path: readonly (readonly [number, number])[]): number {
    let s = 0;
    for (let i = 1; i < path.length; i++) s += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    return s;
}

const out = process.argv[2] ?? 'paper-specimens-out';
const only = process.argv[3]?.split(',');
mkdirSync(out, { recursive: true });
const records: unknown[] = [];
for (const s of SPECIMENS) {
    if (only && !only.some((o) => s.name.startsWith(o))) continue;
    const mesh = s.mesh();
    const wind = checkWinding(mesh);
    if (wind.length) throw new Error(`${s.name}: ${wind.slice(0, 3).join('; ')}`);
    if (s.closed && !(volume(mesh) > 0)) throw new Error(`${s.name}: closed mesh faces inward`);
    const t0 = performance.now();
    const fit = paperFit(mesh, { gap: s.gap });
    const fitSeconds = (performance.now() - t0) / 1000;
    if (!fit.ok) { console.log(`${s.name}: refused ${fit.error.code}: ${fit.error.message}`); records.push({ name: s.name, refused: fit.error }); continue; }
    // Glued seams fold where both sides lay flat within 0.1 mm, unless that makes a part too big for a page.
    const layOut = (fold: boolean) => paperModel(fit.model, undefined, {
        paper: { size: 'Letter', orientation: 'portrait' }, scale: 1, ...(fold ? { foldGlued: { within: 0.1 * MM } } : {}),
    });
    let model = layOut(true);
    const gluedFolded = model.layout.tiled.length === 0;
    if (!gluedFolded) model = layOut(false);
    const dir = join(out, s.name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${s.name}.pdf`), paperPdf(model, `${s.name} ${s.title}`), 'latin1');
    model.pages.forEach((p, i) => writeFileSync(join(dir, `${s.name}-page${i + 1}.svg`), paperPageSvg(p)));
    // Paper used: the parts' outlines on the pattern (holes taken out, flaps not counted), mm².
    let partsMm2 = 0;
    for (const island of model.pattern.islands) for (const p of island.pieces) partsMm2 += p.loops.reduce((a, ring, k) => a + (k === 0 ? 1 : -1) * ringArea(ring), 0) / (MM * MM);
    // Seam length: each seam once, the mean of its two sides' flat lengths, mm.
    let seamMm = 0;
    for (const seam of model.numbering.seams) {
        if (seam.glued) { seamMm += ((seam.glued.lengths[0] + seam.glued.lengths[1]) / 2) / MM; continue; }
        const refs = seam.run ? seam.run[0] : [seam.sides[0]];
        for (const ref of refs) seamMm += pathLength(model.pattern.islands[ref.island].pieces[ref.piece].edges[ref.edge].path) / MM;
    }
    const folds = model.pattern.islands.flatMap((i) => i.pieces.flatMap((p) => p.edges)).filter((e) => e.role === 'fold').length / 2;
    const rec = {
        name: s.name, title: s.title, tests: s.tests, closed: s.closed,
        gapMm: s.gap / MM, meshTriangles: mesh.triangles.length, meshAreaMm2: area(mesh) / (MM * MM),
        fitSeconds: Number(fitSeconds.toFixed(1)),
        pieces: fit.pieces.length, pieceKinds: fit.pieces.reduce<Record<string, number>>((a, p) => { a[p.surface.kind] = (a[p.surface.kind] ?? 0) + 1; return a; }, {}),
        piecesAsTriangles: fit.pieces.filter((p) => p.asTriangles).length,
        faces: fit.faceCount,
        distancesMm: Object.fromEntries(Object.entries(fit.distances).map(([k, v]) => [k, Number((v / MM).toFixed(3))])),
        leftOff: fit.leftOff ? { areaShare: fit.leftOff.area, pieces: fit.leftOff.pieces.length, splitsSheet: fit.leftOff.splitsSheet } : null,
        parts: model.pattern.islands.length, gluedFolded, tiledParts: model.layout.tiled.length, pages: model.pages.length, seams: model.numbering.seams.length, folds,
        seamLengthMm: Math.round(seamMm), partsAreaMm2: Math.round(partsMm2), unfoldRefused: model.pattern.refused.length,
        measure: s.measure,
    };
    records.push(rec);
    console.log(JSON.stringify(rec));
}
writeFileSync(join(out, ['specimens', 'json'].join('.')), JSON.stringify(records, null, 2));
