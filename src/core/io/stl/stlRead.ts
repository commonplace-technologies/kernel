/**
 * An STL file as kernel bodies, each face on an exact surface where one
 * fits (plan: STL import with fitted kernel geometry).
 *
 * 1. The triangles are read and their corners indexed (`stlMesh`).
 * 2. The mesh is split into regions, each on a fitted plane, sphere,
 *    cylinder, cone or torus (`stlSegment`, `stlFit`).
 * 3. The regions become a B-rep: vertices and edges on the surfaces they
 *    lie on (`stlBrep`), written as a STEP file (`stlStep`).
 * 4. That file is read by the STEP reader, checked by the import oracle at
 *    the fit tolerance and built, as a STEP file's bodies are. A shell the
 *    checks or the kernel refuse comes in as the STL's own triangles, flat
 *    faces joined where they lie in one plane; so does a component the
 *    fitter could not make a shell of, and every triangle when `fit` is
 *    false.
 *
 * No vertex moves farther than the tolerance: by default a millionth of
 * the mesh's size (never less than the file's own float32 rounding).
 * @internal
 */
import { buildCheckedThreeDm, checkThreeDm, loadShellEvaluator } from '../generated-import/checkedImport';
import { METERS_PER_UNIT, type ImportDefinition, type ImportIR, type ImportLengthUnit, type ImportShell } from '../generated-import/ImportIR';
import type { LedgerEntry } from '../generated-import/ledger';
import { readStep, STEP_OBJECTS } from '../generated-import/readers/stepReader';
import { triangleSoupDefinition } from './triangleSoup';
import type { StepBody, StepBodyPlacement } from '../generated-import/stepBodies';
import { indexStl, readStlCorners, vertexAt, type StlMesh } from './stlMesh';
import { segmentStl } from './stlSegment';
import { buildStlBrep } from './stlBrep';
import { writeStlBrepStep } from './stlStep';
import { hypot3 } from '../../math/hypot';
import { STL_FIT_REL, stlFloat32Floor } from '../../math/tolerances/io';

/** @internal */
export interface StlReadOptions {
    /** The unit the file's numbers are in; STL states none. Millimeters when left out. */
    unit?: ImportLengthUnit;
    /** How far a vertex may lie from its fitted surface, in `unit`. */
    tolerance?: number;
    /** False to bring the triangles in as they are, with no fitting. */
    fit?: boolean;
    /** The body's name when the file gives none. */
    name?: string;
}

/**

 * What the fitter found and what came of it.

 * @internal

 */
export interface StlFitReport {
    triangles: number;
    /** Triangles left out: two equal corners. */
    degenerate: number;
    /** Connected pieces of the mesh, and how many are closed. */
    components: number;
    closedComponents: number;
    /** Faces the fitter made, by surface; `facet` counts flat faces in a smooth patch no surface fitted. */
    faces: { plane: number; cylinder: number; cone: number; sphere: number; torus: number; facet: number };
    /** Components brought in as their triangles, and why. */
    unfitted: { component: number; reason: string }[];
    /** The farthest a vertex was moved onto its surfaces, in `unit`. */
    moved: number;
    /** Faces of the built bodies: flat, and curved (exact). */
    built: { flat: number; curved: number };
    /** The fitted model as a STEP file (lengths in millimeters for inches and feet). */
    step?: string;
}

/** @internal */
export type StlReadResult =
    | {
        ok: true;
        bodies: StepBody[];
        placements: StepBodyPlacement[];
        unit: ImportLengthUnit;
        tolerance: number;
        report: StlFitReport;
        ledger: LedgerEntry[];
    }
    | { ok: false; code: 'unreadable' | 'rejected'; message: string; ledger: LedgerEntry[] };

const STEP_UNIT: Partial<Record<ImportLengthUnit, 'mm' | 'cm' | 'm'>> = { mm: 'mm', cm: 'cm', m: 'm' };

/**
 * Read an STL file (binary or ASCII) into kernel bodies with fitted faces.
 * @internal
 */
export async function readStlBodies(bytes: Uint8Array, options: StlReadOptions = {}): Promise<StlReadResult> {
    const unit = options.unit ?? 'mm';
    let mesh: StlMesh;
    try {
        const read = readStlCorners(bytes);
        // Inches and feet are fitted and written in millimeters (STEP states them by conversion).
        const k = STEP_UNIT[unit] ? 1 : METERS_PER_UNIT[unit] / METERS_PER_UNIT.mm;
        if (k !== 1) for (let i = 0; i < read.corners.length; i++) read.corners[i] *= k;
        mesh = indexStl(read.corners, read.name ?? options.name);
    } catch (e) {
        return { ok: false, code: 'unreadable', message: e instanceof Error ? e.message : String(e), ledger: [] };
    }
    if (!mesh.nT) return { ok: false, code: 'unreadable', message: 'The STL file holds no triangles with area.', ledger: [] };
    const stepUnit = STEP_UNIT[unit] ?? 'mm';
    const toFile = STEP_UNIT[unit] ? 1 : METERS_PER_UNIT.mm / METERS_PER_UNIT[unit];

    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], big = 0;
    for (let v = 0; v < mesh.nV; v++) {
        const p = vertexAt(mesh, v);
        lo = lo.map((x, i) => Math.min(x, p[i])); hi = hi.map((x, i) => Math.max(x, p[i]));
        big = Math.max(big, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
    }
    const size = hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    const tol = options.tolerance !== undefined ? options.tolerance / toFile : Math.max(STL_FIT_REL * size, stlFloat32Floor(big));

    const report: StlFitReport = {
        triangles: mesh.nT, degenerate: mesh.degenerate, components: mesh.components,
        closedComponents: mesh.closed.filter(Boolean).length,
        faces: { plane: 0, cylinder: 0, cone: 0, sphere: 0, torus: 0, facet: 0 }, unfitted: [], moved: 0, built: { flat: 0, curved: 0 },
    };
    const name = mesh.name ?? options.name ?? 'STL';
    const ir: ImportIR = {
        irVersion: 1, units: { unit: stepUnit, basis: `STL carries no unit; taken as ${unit}` }, format: 'stl',
        definitions: [], instances: [], notLoaded: [],
    };
    const leftOver: number[] = [];
    if (options.fit === false) {
        for (let c = 0; c < mesh.components; c++) { leftOver.push(c); report.unfitted.push({ component: c, reason: 'fitting was turned off' }); }
    } else {
        const seg = segmentStl(mesh, tol, size || 1);
        const brep = buildStlBrep(mesh, seg, tol);
        report.moved = brep.moved * toFile;
        for (const [c, reason] of brep.refused) { leftOver.push(c); report.unfitted.push({ component: c, reason }); }
        for (const shell of brep.shells) for (const f of shell.faces) {
            const r = seg.regions[f.region];
            if (r.facet) report.faces.facet++; else report.faces[f.surface.type]++;
        }
        if (brep.shells.length) {
            const text = writeStlBrepStep(brep, stepUnit, tol, name);
            report.step = text;
            const read = readStep(new TextEncoder().encode(text));
            // The shells in the order written: each falls back to its component's own triangles.
            const shells = read.ir.definitions.flatMap((d) => d.shells ?? []);
            if (shells.length === brep.shells.length) {
                shells.forEach((s: ImportShell, i) => { s.fallback = componentTriangles(mesh, brep.shellComponent[i]); });
                ir.definitions.push(...read.ir.definitions);
                ir.instances.push(...read.ir.instances);
            } else {
                for (const c of brep.shellComponent) { leftOver.push(c); report.unfitted.push({ component: c, reason: 'the STEP reader did not read the fitted shell back' }); }
            }
        }
    }
    if (leftOver.length) {
        const set = new Set(leftOver);
        const idx: number[] = [];
        for (let t = 0; t < mesh.nT; t++) if (set.has(mesh.component[t])) idx.push(mesh.tri[3 * t], mesh.tri[3 * t + 1], mesh.tri[3 * t + 2]);
        const def = triangleSoupDefinition('stl-triangles', name, idx, (i) => vertexAt(mesh, i));
        if (def) {
            ir.definitions.push(def);
            ir.instances.push({ definition: def.id, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] });
        }
    }
    if (ir.definitions.some((d) => d.shells?.length)) await loadShellEvaluator();
    const checked = buildCheckedThreeDm(checkThreeDm(ir, tol), { objects: STEP_OBJECTS });
    if (!checked.kept) return { ok: false, code: 'rejected', message: checked.ledger.map((e) => e.detail).join(' '), ledger: checked.ledger };
    const bodies: StepBody[] = [];
    for (const b of checked.built) {
        if (b.status !== 'built' || !b.mesh) continue;
        bodies.push({ id: b.id, name: b.name, mesh: b.mesh, open: b.open === true });
        for (const f of b.mesh.faces.values()) {
            if (!f.surface || f.surface.kind === 'planar') report.built.flat++; else report.built.curved++;
        }
    }
    const scale = METERS_PER_UNIT[checked.kept.units.unit];
    const built = new Set(bodies.map((b) => b.id));
    const placements: StepBodyPlacement[] = [];
    for (const inst of checked.kept.instances) {
        if (!built.has(inst.definition)) continue;
        const matrix = [...inst.transform];
        matrix[12] *= scale; matrix[13] *= scale; matrix[14] *= scale;
        placements.push({ bodyId: inst.definition, ...(inst.name ? { name: inst.name } : {}), matrix });
    }
    return { ok: true, bodies, placements, unit, tolerance: tol * toFile, report, ledger: checked.ledger };
}

/** A component's triangles as flat faces (the shell's fallback). */
function componentTriangles(mesh: StlMesh, comp: number): ImportDefinition['faces'] {
    const out: ImportDefinition['faces'] = [];
    for (let t = 0; t < mesh.nT; t++) {
        if (mesh.component[t] !== comp) continue;
        out.push({ outer: [0, 1, 2].map((k) => vertexAt(mesh, mesh.tri[3 * t + k])) });
    }
    return out;
}
