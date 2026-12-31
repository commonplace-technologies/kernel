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
 * the mesh's size (never less than the file's own float32 rounding). An
 * ASCII file printed to six digits or more was rounded there, and is fitted
 * at its digits' rounding; where that leaves a piece as triangles, it is
 * fitted again at float32's, and that reading kept unless it leaves more
 * pieces as triangles.
 * @internal
 */
import { buildCheckedThreeDm, buildCheckedThreeDmStreamed, checkThreeDm, loadShellEvaluator } from '@commonplace-technologies/kernel/step-support';
import { ReadTicker, type ReadControl } from '@commonplace-technologies/kernel/step-support';
import { METERS_PER_UNIT, type ImportDefinition, type ImportIR, type ImportLengthUnit, type ImportShell } from '@commonplace-technologies/kernel/step-support';
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import { readStep, STEP_OBJECTS } from '@commonplace-technologies/kernel/step-support';
import { collapseShortSides } from '@commonplace-technologies/kernel/step-support';
import { badLoop, oracleTolerance } from '@commonplace-technologies/kernel/step-support';
import { triangleSoupDefinition } from './triangleSoup';
import { placementsOf, type StepBody, type StepBodyPlacement, type StepReadControl } from '@commonplace-technologies/kernel/step-support';
import { flipCaps, indexStl, readStlCorners, vertexAt, type StlMesh } from './stlMesh';
import { segmentStl, segmentStlSteps, type StlSegmentation } from './stlSegment';
import { buildStlBrep } from './stlBrep';
import { writeStlBrepStep } from './stlStep';
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import { meshOf, modelOf } from '@commonplace-technologies/kernel/step-support';
import { STL_FIT_REL, stlRoundingFloor } from '@commonplace-technologies/kernel/step-support';
import type { LengthUnit } from '@commonplace-technologies/kernel/step-support';
import type { Refusal } from '@commonplace-technologies/kernel/step-support';
import { refusalFields } from '@commonplace-technologies/kernel/step-support';
import type { Writable } from '@commonplace-technologies/kernel/step-support';
import { say, sentences } from '@commonplace-technologies/kernel/step-support';
import { MESH_REPAIR_REL } from '@commonplace-technologies/kernel/step-support';
import { findMeshDamage, foldOnOpening, repairable, repairMeshDamage } from './stlDamage';
import { markFaceSources } from '@commonplace-technologies/kernel/step-support';
import { maxOf, pushAll } from '@commonplace-technologies/kernel/step-support';

/** @internal */
export interface StlReadOptions {
    /** The unit the file's numbers are in; STL states none. Millimeters when left out. */
    readonly units?: LengthUnit;
    /** How far a vertex may lie from its fitted surface, in `units`. */
    readonly tolerance?: number;
    /** False to bring the triangles in as they are, with no fitting. */
    readonly fit?: boolean;
    /** The body's name when the file gives none. */
    readonly name?: string;
    /**
     * True to read a damaged file repaired: its folded triangles removed and
     * its cracks closed, every corner moved at most a thousandth of the
     * part's size, and the repair recorded in the ledger. Left out, a
     * damaged file is refused (`damaged`), with its `defects`.
     */
    readonly repair?: boolean;
    /** Stops the read between steps; see `ReadControl`. */
    readonly signal?: ReadControl['signal'];
    /** Where the read stands; see `ReadControl`. */
    readonly onProgress?: ReadControl['onProgress'];
    /** Run the read on a worker; see `ReadControl`. */
    readonly workers?: ReadControl['workers'];
    /**
     * Each body, with where it stands, once it is final: for an STL file,
     * when all are built, since a fitted body the model checker refuses is
     * built again from its triangles beside the rest.
     */
    readonly onBody?: StepReadControl['onBody'];
}

/**

 * What the fitter found and what came of it.

 * @internal

 */
export interface StlFitReport {
    /** Triangles read from the file. */
    readonly triangles: number;
    /** Triangles left out: two equal corners. */
    readonly degenerate: number;
    /** Connected pieces of the mesh, and how many are closed. */
    readonly componentCount: number;
    /** How many of them are closed. */
    readonly closedComponentCount: number;
    /** Faces the fitter made, by surface; `facet` counts flat faces in a smooth patch no surface fitted. */
    readonly faces: {
        /** Flat faces fitted to planes. */
        readonly plane: number;
        /** Faces fitted to cylinders. */
        readonly cylinder: number;
        /** Faces fitted to cones. */
        readonly cone: number;
        /** Faces fitted to spheres. */
        readonly sphere: number;
        /** Faces fitted to tori. */
        readonly torus: number;
        /** Flat faces in a smooth patch that no surface fitted. */
        readonly facet: number;
    };
    /** Components brought in as their triangles, and why. */
    readonly unfitted: readonly {
        /** The component's index. */
        readonly component: number;
        /** Why no surfaces were fitted to it. */
        readonly reason: string;
    }[];
    /** The farthest a vertex of a fitted body was moved onto its surfaces, in `units`. */
    readonly moved: number;
    /** Faces of the built bodies: flat, and curved (exact). */
    readonly built: {
        /** Flat faces. */
        readonly flat: number;
        /** Curved faces, each on an exact surface. */
        readonly curved: number;
    };
    /** The fitted model as a STEP file (lengths in millimeters for inches and feet). */
    readonly step?: string;
    /**
     * Where each built body's geometry came from: `fitted`, its faces are
     * planes, cylinders, cones, spheres and tori fitted to the file's
     * triangles, every vertex within `tolerance` (in `units`) of them; else
     * the file's triangles as they are. An application that keeps or shows a
     * body should keep this with it: the surfaces are a reading of the mesh,
     * not the file's own.
     */
    readonly bodies: readonly {
        /** The body's id. */
        readonly bodyId: string;
        /** True when the body's faces are fitted surfaces; false when they are the file's own triangles. */
        readonly fitted: boolean;
        /** The farthest any vertex of the body may lie from its fitted surfaces, in `units`. */
        readonly tolerance: number;
    }[];
}

/** @internal */
export type StlReadResult =
    | {
        /** The file was read. */
        readonly ok: true;
        /** The bodies read, ready to load into a model. */
        readonly bodies: readonly StepBody[];
        /** Where each body stands. */
        readonly placements: readonly StepBodyPlacement[];
        /** The length unit the file was read in. */
        readonly unit: LengthUnit;
        /** The distance within which the fitted surfaces follow the file's triangles, in `unit`. */
        readonly tolerance: number;
        /** What the fitter found and what came of it. */
        readonly report: StlFitReport;
        /** The import ledger: what reading kept, changed or left out of the file. */
        readonly ledger: readonly LedgerEntry[];
    }
    | {
          ok: false;
          /** Why: its code and the sentence a host may show. */
          readonly error: Refusal<'unreadable' | 'rejected' | 'damaged'>;
          /** Where a `damaged` file contradicts itself: each place. */
          readonly defects?: readonly {
              /** A `crack` (a seam whose sides miss each other) or a `fold` (triangles folded back flat onto their neighbors). */
              readonly kind: 'crack' | 'fold';
              /** A point near it, in the file's unit. */
              readonly at: readonly [number, number, number];
              /** How big, in the file's unit: a crack's width; for a fold, the farthest its repair moves a corner. */
              readonly size: number;
          }[];
          /** The import ledger up to where reading stopped. */
          ledger: LedgerEntry[];
      };

const STEP_UNIT: Partial<Record<ImportLengthUnit, 'mm' | 'cm' | 'm'>> = { mm: 'mm', cm: 'cm', m: 'm' };

/**
 * Read an STL file (binary or ASCII) into kernel bodies with fitted faces.
 * @internal
 */
export async function readStlBodies(bytes: Uint8Array, options: StlReadOptions = {}): Promise<StlReadResult> {
    const control = options.signal || options.onProgress || options.onBody ? options : undefined;
    const ticker = new ReadTicker(control);
    if (control) await ticker.step('parse', 0, 1);
    const unit = options.units ?? 'mm';
    let read: ReturnType<typeof readStlCorners>, mesh: StlMesh;
    try {
        read = readStlCorners(bytes);
        // Inches and feet are fitted and written in millimeters (STEP states them by conversion).
        const k = STEP_UNIT[unit] ? 1 : METERS_PER_UNIT[unit] / METERS_PER_UNIT.mm;
        if (k !== 1) for (let i = 0; i < read.corners.length; i++) read.corners[i] *= k;
        mesh = indexStl(read.corners, read.name ?? options.name, read.roundoff);
    } catch (e) {
        return { ok: false, ...refusalFields('unreadable', e instanceof Error ? e.message : String(e)), ledger: [] };
    }
    const damage = findMeshDamage(mesh);
    const meters = METERS_PER_UNIT[STEP_UNIT[unit] ?? 'mm'], toUnits = (STEP_UNIT[unit] ? 1 : METERS_PER_UNIT.mm / METERS_PER_UNIT[unit]);
    // Lengths in what the read says are given in the file's unit, as `defects` are, with the unit named: a message is
    // rendered here, where a host's own length format cannot reach it.
    const inFileUnit = { formatDistance: (m: number) => `${Number((m / METERS_PER_UNIT[unit]).toPrecision(3))} ${unit}` };
    /** The file read repaired, when asked and the repair keeps to its bound; else refused as `damaged`, with the ledger so far. */
    const repairedOrRefused = async (ledger: readonly LedgerEntry[]): Promise<StlReadResult> => {
        // A repair that had to move a corner farther than it said it would is not taken.
        const tried = options.repair && repairable(damage) ? repairMeshDamage(mesh, damage) : undefined;
        const fix = tried && tried.moved <= MESH_REPAIR_REL * damage.size ? tried : undefined;
        const fixed = fix ? await readMesh(indexStl(fix.corners, read.name ?? options.name, read.roundoff), unit, options, control, ticker) : undefined;
        if (fix && fixed?.ok) {
            const entry: LedgerEntry = { stage: 'build', effect: 'changed', subject: 'corners', count: damage.defects.length, reversible: 'from-source',
                detail: sentences(say('ledger.read.mesh-repaired', { places: damage.defects.length, move: fix.moved * meters }), inFileUnit) };
            return { ...fixed, ledger: [...fixed.ledger, entry] };
        }
        const folds = damage.defects.filter((d) => d.kind === 'fold'), cracks = damage.defects.filter((d) => d.kind === 'crack');
        const why = [say('damaged#mesh')];
        if (folds.length) why.push(say('damaged#mesh-folds', { places: folds.length }));
        if (cracks.length) why.push(say('damaged#mesh-cracks', { cracks: cracks.length, width: maxOf(cracks.map((c) => c.size)) * meters }));
        why.push(say(repairable(damage) ? 'damaged#mesh-repair' : 'damaged#mesh-too-far', { move: damage.farthestMove * meters }));
        const defects = damage.defects.map((d) => ({ kind: d.kind, at: [d.at[0] * toUnits, d.at[1] * toUnits, d.at[2] * toUnits] as const, size: d.size * toUnits }));
        return { ok: false, ...refusalFields('damaged', why.map((w) => sentences(w, inFileUnit)).join(' ')), defects, ledger: [...ledger] };
    };
    // A crack is damage whatever the read makes of it: the file is repaired or refused before it is fitted, so a
    // repaired read is the only fit.
    if (damage.defects.some((d) => d.kind === 'crack')) {
        const answer = await repairedOrRefused([]);
        if (answer.ok) for (const b of answer.bodies) control?.onBody?.(b, answer.placements.filter((p) => p.bodyId === b.id));
        return answer;
    }
    // A file printed to six digits or more was rounded there, past float32 (a wall of an OpenSCAD part stands off its
    // plane by up to half a unit in the sixth digit): it is fitted at the rounding its digits state, which at
    // float32's would split each surface into pieces or leave it as triangles. That reading is given up as soon as
    // it moves a corner farther than its tolerance; where it is given up, or leaves a piece as triangles, the file is
    // fitted again at float32's rounding, and that reading kept unless it leaves more pieces as triangles (its
    // triangles are joined into flat faces at a narrower band).
    const printed = read.printedRoundoff;
    const wide = printed !== undefined && printed > read.roundoff && options.fit !== false && options.tolerance === undefined;
    // Where the two readings come to the same mesh, tolerance and caps (most files: the welds and the fit's tolerance
    // are set by the part's size, not by its rounding), the second fits nothing again: it is the first.
    const memo: FitMemo = {};
    let result = wide ? await readMesh(indexStl(read.corners, read.name ?? options.name, printed), unit, options, control, ticker, memo, true) : undefined;
    if (!result) result = await readMesh(mesh, unit, options, control, ticker, memo);
    else if (!result.ok || result.report.unfitted.length) {
        const tight = await readMesh(mesh, unit, options, control, ticker, memo);
        if (tight.ok && (!result.ok || tight.report.unfitted.length <= result.report.unfitted.length)) result = tight;
    }
    // A fold the read left unresolved (faces left out, or an opening where the fold is) is damage: the file is read
    // repaired when asked, else refused. A fold the build resolves without moving a corner is read as the file states it.
    if (result.ok && (result.ledger.some((e) => e.effect === 'lost') || foldOnOpening(damage, result.bodies.filter((b) => b.open).map((b) => meshOf(b.model)), meters))) {
        result = await repairedOrRefused(result.ledger);
        if (!result.ok) return result;
    }
    if (result.ok) for (const b of result.bodies) control?.onBody?.(b, result.placements.filter((p) => p.bodyId === b.id));
    return result;
}

/**
 * {@link readStlBodies} past the parse: the indexed mesh fitted and built, its bodies not yet handed to `onBody`.
 * With `withinTolerance`, nothing is built when the fit moves a corner farther than its tolerance: `undefined`.
 */
async function readMesh(mesh: StlMesh, unit: ImportLengthUnit, options: StlReadOptions, control: StlReadOptions | undefined, ticker: ReadTicker, memo: FitMemo, withinTolerance: true): Promise<StlReadResult | undefined>;
async function readMesh(mesh: StlMesh, unit: ImportLengthUnit, options: StlReadOptions, control: StlReadOptions | undefined, ticker: ReadTicker, memo?: FitMemo): Promise<StlReadResult>;
async function readMesh(mesh: StlMesh, unit: ImportLengthUnit, options: StlReadOptions, control: StlReadOptions | undefined, ticker: ReadTicker, memo: FitMemo = {}, withinTolerance = false): Promise<StlReadResult | undefined> {
    if (!mesh.nT) return { ok: false, ...refusalFields('unreadable', sentences(say('unreadable#stl-no-area'))), ledger: [] };
    const stepUnit = STEP_UNIT[unit] ?? 'mm';
    const toFile = STEP_UNIT[unit] ? 1 : METERS_PER_UNIT.mm / METERS_PER_UNIT[unit];

    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], big = 0;
    for (let v = 0; v < mesh.nV; v++) {
        const p = vertexAt(mesh, v);
        lo = lo.map((x, i) => Math.min(x, p[i])); hi = hi.map((x, i) => Math.max(x, p[i]));
        big = Math.max(big, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
    }
    const size = hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    // Fitting allows the file's rounding at its largest coordinate. Triangles kept as the file states them need only
    // the rounding at the part's own size: a small part far from the origin keeps its fine features.
    const given = options.tolerance !== undefined ? options.tolerance / toFile : undefined;
    const tol = given ?? Math.max(STL_FIT_REL * size, stlRoundingFloor(big, mesh.roundoff));
    // Not the weld's least at the part's place (`stlWeld`): the corners were welded already, and a builder's weld as
    // wide as that would draw a fine curve's short sides to points.
    const keptTol = given ?? Math.max(STL_FIT_REL * size, stlRoundingFloor(Math.min(big, size), mesh.roundoff));

    const faces: Writable<StlFitReport['faces']> = { plane: 0, cylinder: 0, cone: 0, sphere: 0, torus: 0, facet: 0 };
    const builtCounts: Writable<StlFitReport['built']> = { flat: 0, curved: 0 };
    const report: Writable<StlFitReport> = {
        triangles: mesh.nT, degenerate: mesh.degenerate, componentCount: mesh.components,
        closedComponentCount: mesh.closed.filter(Boolean).length,
        faces, unfitted: [], moved: 0, built: builtCounts, bodies: [],
    };
    const name = mesh.name ?? options.name ?? 'STL';
    const leftOver: number[] = [];
    /** How far the fit moved a corner of each fitted component; one that comes in as its triangles moved none. */
    const movedIn = new Map<number, number>();
    /** The fitted definitions, one shell each, with the component behind each. */
    const fitted: { def: ImportDefinition; instances: ImportIR['instances']; component: number }[] = [];
    if (control) await ticker.step('parse', 1, 1);
    if (options.fit === false) {
        for (let c = 0; c < mesh.components; c++) { leftOver.push(c); report.unfitted.push({ component: c, reason: sentences(say('stl-fit.off')) }); }
    } else {
        if (control) await ticker.step('fit', 0, 1);
        // Fitted without the file's caps; a component the fit refuses keeps the file's own triangles.
        const fitMesh = flipCaps(mesh, stlRoundingFloor(big, mesh.roundoff));
        const key: FitKey = { mesh, fitMesh, tol, keptTol, size };
        const again = memo.key && sameFit(memo.key, key) ? memo : undefined;
        if (again?.result) return again.result;
        // With a read control, the seeds of curved regions tried one at a time: the read reports them and stops between them.
        let seg: StlSegmentation;
        if (again?.seg) seg = again.seg;
        else if (control) {
            const steps = segmentStlSteps(fitMesh, tol, size || 1);
            for (let next = steps.next(); ; next = steps.next()) {
                if (next.done) { seg = next.value; break; }
                await ticker.step('fit', next.value.done, next.value.total);
            }
        } else seg = segmentStl(fitMesh, tol, size || 1);
        const brep = again?.brep ?? buildStlBrep(fitMesh, seg, tol);
        Object.assign(memo, { key, seg, brep, result: undefined });
        if (withinTolerance && brep.shellMoved.some((m) => m > tol)) return undefined;
        brep.shellComponent.forEach((c, i) => movedIn.set(c, brep.shellMoved[i]));
        for (const [c, reason] of brep.refused) { leftOver.push(c); report.unfitted.push({ component: c, reason }); }
        for (const shell of brep.shells) for (const f of shell.faces) {
            const r = seg.regions[f.region];
            if (r.facet) faces.facet++; else faces[f.surface.type]++;
        }
        if (brep.shells.length) {
            const text = writeStlBrepStep(brep, stepUnit, tol, name);
            report.step = text;
            const read = readStep(new TextEncoder().encode(text), { wholeBodies: true });
            // The closed shells in the order written, then the open ones, which the reader keeps apart as surfaces: each
            // falls back to its component's own triangles, and each is a definition of its own, so that one the checker
            // refuses goes back to its triangles alone.
            const components = [true, false].flatMap((closed) => brep.shellComponent.filter((_, i) => brep.shells[i].closed === closed));
            const shells = read.ir.definitions.flatMap((d) => d.shells ?? []);
            if (shells.length === brep.shells.length) {
                let k = 0;
                for (const d of read.ir.definitions) {
                    const instances = read.ir.instances.filter((i) => i.definition === d.id);
                    let looseFaces = d.faces;
                    (d.shells ?? []).forEach((sh: ImportShell, j) => {
                        const component = components[k++];
                        // A shell the reader stopped on comes back empty: its component keeps its triangles.
                        if (!sh.faces.length) {
                            leftOver.push(component);
                            report.unfitted.push({ component, reason: sentences(say('stl-fit.not-read-back')) });
                            return;
                        }
                        const id = `${d.id}.${j}`;
                        const faces = looseFaces;
                        looseFaces = [];
                        fitted.push({
                            def: { ...d, id, faces, shells: [{ ...sh, fallback: componentTriangles(mesh, component) }] },
                            instances: instances.map((i) => ({ ...i, definition: id })), component,
                        });
                    });
                }
            } else {
                for (const c of brep.shellComponent) { leftOver.push(c); report.unfitted.push({ component: c, reason: sentences(say('stl-fit.not-read-back')) }); }
            }
        }
    }
    const fittedIds = new Set(fitted.map((f) => f.def.id));
    /** The fit's tolerance where a fitted shell is built, else the file's own triangles' weld. */
    const tolOf = (ir: ImportIR) => (ir.definitions.some((d) => fittedIds.has(d.id)) ? tol : keptTol);
    const compose = (dropped: ReadonlySet<number>): ImportIR => {
        const ir: ImportIR = {
            irVersion: 1, units: { unit: stepUnit, basis: `STL carries no unit; taken as ${unit}` }, format: 'stl',
            definitions: [], instances: [], notLoaded: [],
        };
        for (const f of fitted) if (!dropped.has(f.component)) { ir.definitions.push(f.def); pushAll(ir.instances, f.instances); }
        const set = new Set([...leftOver, ...dropped]);
        if (!set.size) return ir;
        const idx: number[] = [];
        for (let t = 0; t < mesh.nT; t++) if (set.has(mesh.component[t])) idx.push(mesh.tri[3 * t], mesh.tri[3 * t + 1], mesh.tri[3 * t + 2]);
        const soup = triangleSoupDefinition('stl-triangles', name, idx, (i) => vertexAt(mesh, i));
        if (!soup) return ir;
        ir.definitions.push(soup);
        ir.instances.push({ definition: soup.id, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] });
        // Sides shorter than the checker's grid cell drawn to a point, as a shell's fallback's are: the checker
        // judges by the model's size and takes such a side for a repeated point. A triangle that still repeats
        // one is left out.
        const cell = oracleTolerance(ir, { absoluteTolerance: tolOf(ir) });
        soup.faces = collapseShortSides(soup.faces, hypot3(cell, cell, cell), 0).filter((f) => !badLoop(f.outer, cell));
        return ir;
    };
    if (control && options.fit !== false) await ticker.step('fit', 1, 1);
    if (fitted.length) await loadShellEvaluator();
    const owner = new Map(fitted.map((f) => [f.def.id, f.component]));
    // With a read control, built one definition at a time: the read gives the page turns and stops between them.
    let builtTol = tol;
    const build = (ir: ImportIR) => {
        builtTol = tolOf(ir);
        return control
            ? buildCheckedThreeDmStreamed(checkThreeDm(ir, builtTol), ticker, () => {}, { objects: STEP_OBJECTS })
            : buildCheckedThreeDm(checkThreeDm(ir, builtTol), { objects: STEP_OBJECTS });
    };
    let checked = await build(compose(new Set()));
    // A fitted body the model checker refuses comes in as its triangles, and the rest are built again beside them; so
    // does one with a face laid as facets, or that came in open from a closed piece (a face of its fit the STEP reader could lay as nothing),
    // or that lost a face: its shell failed its checks and a face of the fit gave no facets (too small for the checker's grid), where
    // the file's own triangles hold every face.
    const refusedFits = new Set((checked.built ?? []).filter((b) => owner.has(b.id) && (b.status !== 'built' || b.facetedFaces || b.lostFaces || (b.open === true && mesh.closed[owner.get(b.id)!]))).map((b) => owner.get(b.id)!));
    if (refusedFits.size) {
        for (const c of refusedFits) report.unfitted.push({ component: c, reason: sentences(say('stl-fit.checker-refused')) });
        checked = await build(compose(refusedFits));
    }
    if (!checked.kept) return { ok: false, ...refusalFields('rejected', checked.ledger.map((e) => e.detail).join(' ')), ledger: checked.ledger };
    const bodies: StepBody[] = [];
    for (const b of checked.built) {
        const c = owner.get(b.id);
        // Built from the file's triangles after all: the shell's checks or the shell builder refused the fitted shell.
        if (c !== undefined && b.oracleFacetedShells) report.unfitted.push({ component: c, reason: sentences(say('stl-fit.shell-checks')) });
        else if (c !== undefined && b.facetedShells) report.unfitted.push({ component: c, reason: sentences(say('stl-fit.shell-refused')) });
        if (b.status !== 'built' || !b.mesh) continue;
        bodies.push({ id: b.id, name: b.name, model: modelOf(b.mesh), open: b.open === true });
        const isFitted = c !== undefined && !b.oracleFacetedShells && !b.facetedShells;
        report.bodies.push({ bodyId: b.id, fitted: isFitted, tolerance: builtTol * toFile });
        if (isFitted) report.moved = Math.max(report.moved, (movedIn.get(c!) ?? 0) * toFile);
        // The faces say where they came from, so a later writer does not call them exact.
        markFaceSources(b.mesh, isFitted ? { kind: 'fitted', gap: builtTol * METERS_PER_UNIT[stepUnit] } : { kind: 'faceted' });
        for (const f of b.mesh.faces.values()) {
            if (!f.surface || f.surface.kind === 'planar') builtCounts.flat++; else builtCounts.curved++;
        }
    }
    // Nothing built from a file that has triangles: a refusal with the checker's reasons, never an empty model.
    if (!bodies.length) {
        const why = [...checked.ledger.map((e) => e.detail), ...checked.built.filter((b) => b.status !== 'built' && b.detail).map((b) => b.detail!)];
        return { ok: false, ...refusalFields('rejected', why.join(' ')), ledger: checked.ledger };
    }
    const built = new Set(bodies.map((b) => b.id));
    const placements = placementsOf(checked.kept, (id) => built.has(id));
    const outcome: StlReadResult = { ok: true, bodies, placements, unit, tolerance: builtTol * toFile, report, ledger: checked.ledger };
    if (memo.key) memo.result = outcome;
    return outcome;
}

/** What a fit reads: the mesh (and the same with its caps turned), its tolerances and its size. */
interface FitKey {
    mesh: StlMesh;
    fitMesh: StlMesh;
    tol: number;
    keptTol: number;
    size: number;
}

/**
 * A fit already made, and what it read, so that a second reading that reads the same takes it as it is: its
 * regions and shells (the shells' build demotes regions in place, so the two go together), and the result
 * built from them where one was.
 */
interface FitMemo {
    key?: FitKey;
    seg?: StlSegmentation;
    brep?: ReturnType<typeof buildStlBrep>;
    result?: StlReadResult;
}

function sameFit(a: FitKey, b: FitKey): boolean {
    const same = (x: ArrayLike<number>, y: ArrayLike<number>) => {
        if (x.length !== y.length) return false;
        for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
        return true;
    };
    return a.tol === b.tol && a.keptTol === b.keptTol && a.size === b.size && a.mesh.degenerate === b.mesh.degenerate
        && a.mesh.name === b.mesh.name && same(a.mesh.pos, b.mesh.pos) && same(a.mesh.tri, b.mesh.tri) && same(a.fitMesh.tri, b.fitMesh.tri);
}

/**
 * A component's triangles as flat faces (the shell's fallback), read as
 * `fit: false` reads them: repeated and degenerate triangles left out, so
 * a closed component stays closed.
 */
function componentTriangles(mesh: StlMesh, comp: number): ImportDefinition['faces'] {
    const idx: number[] = [];
    for (let t = 0; t < mesh.nT; t++) if (mesh.component[t] === comp) idx.push(mesh.tri[3 * t], mesh.tri[3 * t + 1], mesh.tri[3 * t + 2]);
    return triangleSoupDefinition('stl-fallback', undefined, idx, (i) => vertexAt(mesh, i))?.faces ?? [];
}
