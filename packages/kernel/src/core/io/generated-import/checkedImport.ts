/**
 * The format-neutral middle of an import that has a reviewed reader (the
 * `.3dm` and STEP imports): the oracle at the file's own tolerance, a
 * shell that fails its checks faceted, bad faces left out, and the build
 * of what was kept. It knows no file format and no scene.
 * @internal
 */
import { buildDefinitions, fallbackLost, type BuiltDefinition } from './buildFromImportIR';
import type { ImportDefinition, ImportFace, ImportIR, ImportShell, Vec3 } from './ImportIR';
import type { LedgerEntry } from './ledger';
import { badLoop, newellNormal, oracleTolerance, projectionAxes, runOracle, shellsToFacet, type OracleReport } from './oracle';
import { triangulateRings } from './ringTriangulation';
import { collapseShortSides } from './readers/shellFacets';
import { buildLedger } from './buildLedger';
import { say, sentences } from '../../messages/say';
import { buildDefinitionsStreamed, type BuildShare, type ReadTicker } from './readControl';
import { loadDevelopedArcEvaluator } from '../../half-edge/DevelopedArcCore';
import { loadToleranceOps } from '../../half-edge/EntityTolerance';
import { hypot3 } from '../../math/hypot';
import { sampledFallback } from './sampledFallback';

/**
 * The Rhino face counts {@link buildCheckedThreeDm} words its ledger
 * with (the `.3dm` reader's 3DM stats has them).
 * @internal
 */
export interface RhinoFaceCounts {
    brepFaces: number;
    planarFaces: number;
    curvedFromMesh: number;
    curvedSampled: number;
    meshFaces: number;
    facets: number;
    exactNurbs: number;
}

/**
 * Faces that may fail a per-face check before the model is refused.
 * @internal
 */
export const THREEDM_MAX_BAD_FACE_FRACTION = 0.01;

/**
 * Load the surface evaluator a shell's NURBS faces are measured and built
 * through, on the calling thread: the oracle and the build both need it,
 * and the STEP import shares them.
 * @internal
 */
export const loadShellEvaluator = (): Promise<void> =>
    // ADR-126: a shell's edges may carry a tolerance, so the operations on one load with it.
    Promise.all([loadDevelopedArcEvaluator(), loadToleranceOps()]).then(() => undefined);

/** @internal */
export type CheckedThreeDm =
    | { oracle: OracleReport; kept: ImportIR; built: BuiltDefinition[]; ledger: LedgerEntry[] }
    | { oracle: OracleReport; kept?: undefined; built?: undefined; ledger: LedgerEntry[] };

/**
 * The oracle's half of a checked `.3dm` import: plain data, so it
 * can be made off the main thread. `kept` is
 * what may be built; absent when the oracle refused the model, `ledger`
 * then saying why. `faceted` counts the shells that came in as facets;
 * `absoluteTolerance` is the file's, which the oracle judged by.
 * @internal
 */
export type OracleCheckedThreeDm =
    | { oracle: OracleReport; kept: ImportIR; faceted: number; absoluteTolerance: number; ledger?: undefined }
    | { oracle: OracleReport; kept?: undefined; faceted: number; ledger: LedgerEntry[] };

/**
 * Run the oracle on a `.3dm` IR at the file's tolerance (IR units),
 * faceting a shell that fails its checks and leaving out bad faces.
 * @internal
 */
export function checkThreeDm(read: ImportIR, absoluteTolerance: number, extentMeters?: [number, number], maxBadFaceFraction = THREEDM_MAX_BAD_FACE_FRACTION): OracleCheckedThreeDm {
    // A shell that is not one comes in as the faces it would have been without it, and those are checked as any face is.
    const faceted = shellsToFacet(read, { absoluteTolerance });
    // A fallback's sides shorter than the oracle's grid cell are drawn to a point: the reader facets a shell at its
    // own size, and a small shell in a large model (a thread's flank beside its part) has sides that the oracle,
    // judging by the model's size, takes for a repeated point. A facet that still repeats one (its side could not
    // be drawn in without parting an edge) is left out, counted lost with its shell face, not the whole model.
    const tol = oracleTolerance(read, { absoluteTolerance });
    const close = hypot3(tol, tol, tol);
    const fallbackOf = (h: ImportShell): ImportShell => {
        const fallback = collapseShortSides(sampledFallback(h), close, 0).filter((f) => ![f.outer, ...(f.holes ?? [])].some((l) => badLoop(l, tol)));
        return { ...h, fallback };
    };
    const shellsOut: ImportIR = faceted.size
        ? { ...read, definitions: read.definitions.map((d) => {
            if (!d.shells?.some((_, k) => faceted.has(`${d.id}#h${k}`))) return d;
            const keep = d.shells.filter((_, k) => !faceted.has(`${d.id}#h${k}`));
            const out = d.shells.filter((_, k) => faceted.has(`${d.id}#h${k}`)).map(fallbackOf);
            // Counted, so a face the fallback holds nothing for is reported as lost.
            const lost = (d.fallbackLostFaces ?? 0) + out.reduce((n, h) => n + fallbackLost(h), 0);
            // Counted too, so a shell faceted here is reported as one the build faceted is.
            const oracleFacetedShells = (d.oracleFacetedShells ?? 0) + out.length;
            return { ...d, faces: [...d.faces, ...out.flatMap((h) => h.fallback)], ...(lost ? { fallbackLostFaces: lost } : {}), oracleFacetedShells, ...(keep.length ? { shells: keep } : { shells: undefined }) };
        }) }
        : read;
    const ir = withFlatFacets(shellsOut, tol);
    const oracle = runOracle(ir, { maxBadFaceFraction, absoluteTolerance, ...(extentMeters ? { extentMeters } : {}) });
    if (!oracle.pass) {
        const checks = oracle.checks.filter((c) => c.status === 'fail').map((c) => `term.import-check-${c.id}`);
        return { oracle, faceted: faceted.size, ledger: [{ stage: 'oracle', effect: 'lost', subject: 'the model', reversible: 'from-source',
            detail: sentences(say('ledger.read.nothing-imported', { checks })) }] };
    }
    const bad = oracle.badFaces;
    const kept: ImportIR = bad
        ? { ...ir, definitions: ir.definitions.map((d) => ({
            ...d,
            faces: d.faces.filter((_, k) => !bad.has(`${d.id}#${k}`)),
            ...(d.surfaces ? { surfaces: d.surfaces.filter((_, k) => !bad.has(`${d.id}#s${k}`)) } : {}),
        })) }
        : ir;
    return { oracle, kept, faceted: faceted.size, absoluteTolerance };
}

/**
 * `ir` with each facet of a curved face (`sampled`) that bends off its own plane by more than `tol` (the
 * oracle's) split into triangles: a curved face laid alone as facets (`stepReader.laidAlone`, ABC 0007 72680)
 * can come as polygons of a dozen points along the surface, and the oracle's planarity check, judging them as
 * flat faces, refused the whole model.
 */
function withFlatFacets(ir: ImportIR, tol: number): ImportIR {
    const bends = (f: ImportFace) => {
        const n = newellNormal(f.outer), nl = hypot3(n[0], n[1], n[2]);
        if (!(nl > 0)) return false;
        const c = f.outer[0];
        return [f.outer, ...(f.holes ?? [])].some((l) => l.some((p) => Math.abs((p[0] - c[0]) * n[0] + (p[1] - c[1]) * n[1] + (p[2] - c[2]) * n[2]) / nl > tol));
    };
    const split = (f: ImportFace): ImportFace[] => {
        const [i, j] = projectionAxes(newellNormal(f.outer));
        const pts: Vec3[] = [f.outer, ...(f.holes ?? [])].flat();
        const holeIdx: number[] = [];
        let at = f.outer.length;
        for (const h of f.holes ?? []) { holeIdx.push(at); at += h.length; }
        const tris = triangulateRings(pts.flatMap((p) => [p[i], p[j]]), holeIdx);
        if (tris.length < 3) return [f];
        const { outer: _o, holes: _h, ids: _i, plane: _p, ...rest } = f;
        const out: ImportFace[] = [];
        for (let t = 0; t < tris.length; t += 3) out.push({ ...rest, outer: [pts[tris[t]], pts[tris[t + 1]], pts[tris[t + 2]]] });
        return out;
    };
    if (!ir.definitions.some((d) => d.faces.some((f) => f.sampled && f.outer.length > 3 && bends(f)))) return ir;
    return { ...ir, definitions: ir.definitions.map((d) => (d.faces.some((f) => f.sampled && f.outer.length > 3 && bends(f))
        ? { ...d, faces: d.faces.flatMap((f) => (f.sampled && f.outer.length > 3 && bends(f) ? split(f) : [f])) }
        : d)) };
}

/**
 * The kernel's half of a checked `.3dm` import: build what the
 * oracle kept, open sheets included. Runs on the main thread. `objects`
 * names what a faceted shell was in the source format, for the ledger
 * (`'Rhino objects'`, `'STEP bodies'`); `stats` words the face count in
 * Rhino's terms.
 * @internal
 */
export function buildCheckedThreeDm(
    checked: OracleCheckedThreeDm,
    { stats, objects = 'Rhino objects', built: onBuilt }: { stats?: RhinoFaceCounts; objects?: string; built?: (input: ImportDefinition) => void } = {},
): CheckedThreeDm {
    const { oracle, kept } = checked;
    if (!kept) return { oracle, ledger: checked.ledger };
    // Welded at the band the oracle judged by: the file's tolerance.
    return checkedFromBuilt(checked, kept, buildDefinitions(kept, { allowOpen: true, sourceTolerance: checked.absoluteTolerance, built: onBuilt }), { stats, objects });
}

/**
 * {@link buildCheckedThreeDm}, its definitions built one at a time
 * ({@link buildDefinitionsStreamed}): each kept body is handed to
 * `control.onBody` once it is final, the read yields between definitions,
 * and `control.signal` stops it there.
 * @internal
 */
export async function buildCheckedThreeDmStreamed(
    checked: OracleCheckedThreeDm, control: ReadTicker, onBody: (b: BuiltDefinition) => void,
    { objects = 'Rhino objects', built: onBuilt, share }: { objects?: string; built?: (input: ImportDefinition) => void; share?: BuildShare } = {},
): Promise<CheckedThreeDm> {
    const { oracle, kept } = checked;
    if (!kept) return { oracle, ledger: checked.ledger };
    const built = await buildDefinitionsStreamed(kept, { allowOpen: true, sourceTolerance: checked.absoluteTolerance, built: onBuilt }, control, onBody, share);
    return checkedFromBuilt(checked, kept, built, { objects });
}

/**
 * The ledger and result of a checked import once its definitions are built.
 * @internal
 */
export function checkedFromBuilt(
    checked: OracleCheckedThreeDm, kept: ImportIR, built: BuiltDefinition[], { stats, objects = 'Rhino objects' }: { stats?: RhinoFaceCounts; objects?: string },
): CheckedThreeDm {
    const { oracle } = checked;
    const ledger = buildLedger(kept, oracle, built);
    if (stats) {
        // The builder counts IR faces, which for a curved face are its facets: say it in Rhino's terms.
        const out = built.filter((b) => b.status === 'built').reduce((n, b) => n + (b.builtFaces ?? 0), 0);
        const joined = ledger.find((e) => e.stage === 'build' && e.subject === 'faces' && e.detail === sentences(say('ledger.read.faces-joined', { from: e.count ?? 0, to: out })));
        if (joined) {
            const curved = stats.curvedFromMesh + stats.curvedSampled;
            joined.count = stats.brepFaces + stats.meshFaces;
            const parts = `${stats.exactNurbs ? 'nurbs' : 'plain'}${stats.meshFaces ? '-mesh' : ''}`;
            joined.detail = sentences(say('ledger.read.rhino-faces-joined', {
                parts, from: stats.brepFaces, flat: stats.planarFaces, exact: stats.exactNurbs, curved, facets: stats.facets, meshFaces: stats.meshFaces, to: out,
            }));
        }
    }
    const bad = oracle.badFaces;
    if (bad?.size) ledger.push({ stage: 'oracle', effect: 'lost', subject: 'faces', count: bad.size, reversible: 'from-source',
        detail: sentences(say('ledger.read.bad-faces')) });
    if (checked.faceted) ledger.push({ stage: 'oracle', effect: 'changed', subject: objects, count: checked.faceted, reversible: 'from-source',
        detail: sentences(say('ledger.read.shells-faceted#checks')) });
    return { oracle, kept, built, ledger };
}
