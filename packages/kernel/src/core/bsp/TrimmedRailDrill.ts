/**
 * ADR-026 §G slice 4 — the through-cut of a circle drawn on a curved wall
 * ("draw a circle, then push it through"), and of
 * a window drawn on one.
 *
 * The drill itself is slice 4c-8's (`DevelopedDiscThroughCut`: the ring,
 * the graph condition, the heal, the prism through the wall it enters).
 * Only its last step differs. The polyhedral compositor would return the
 * whole wall faceted, so here the prism is carved by the BSP Boolean with
 * the curved re-fit ON: a rail wall (a cylinder, a cone, a `trimmed-rail`
 * face) stays ONE face on its surface with the cut's two mouths as holes
 * in it, and the tunnel's flat faces keep the prism's planes. A patch
 * wall (a sphere, a patched torus) comes back on its patches since
 * 2026-11-28 (`PatchSideSnap.ts`).
 *
 * Lives under `bsp/` because `half-edge/` cannot import the BSP; the
 * Offset tool reaches it through the host's rail-sweep loader.
 * @internal
 */
import { say, sentences } from '../messages/say';
import type { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { addCurvedPolygonPrismShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import type { CarveRefusal } from '../half-edge/ExactCarve';
import { carryHostTolerances } from '../half-edge/CutterTolerances';
import { foldHairWalls } from '../half-edge/SeamStubContract';
import { toleranceContext } from '../ToleranceContext';
import { DevelopedTrimRejection, developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { hasSheetBesideSolid, loadExactBooleanEngine, meshDifference, meshUnion, sheetBooleanExactly } from './MeshBoolean';
import { emptyRefitReport } from './RefitReportStart';
import { carrySheetsOntoResult, cutSheets } from './SheetImprint';
import { findDisjointFaceShells, findSolidShells, meshUnionOfParts, solidPartOf, solidShellsOverlap } from '../half-edge/DisjointShells';
import { facesMeetImplOrNull, loadFacesMeet } from '../half-edge/FacesMeetCore';
import { putSolidsBack, shellBox } from '../half-edge/PushJoinsSolids';
import { meshStoresRadialRing, requireRadialEdgeOps } from '../half-edge/RadialRingCore';
import type { AttachedSheetSplit } from '../half-edge/RadialEdgeOps';
import './BooleanComposer'; // every committed push composes with the kernel's Boolean once the drill has loaded
import { beyondRefit } from './RefitReach';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { circlePieceOf } from '../half-edge/CirclePieceBump';
import { throughCutCirclePiece } from '../half-edge/CirclePieceDrill';
export { tightenFaceEdges } from '../half-edge/ToleranceTighten';

/**
 * Carve `cutter` (a closed solid) out of `mesh` in place with the BSP
 * Boolean, re-fitted. Throws when the Boolean refuses; `mesh` is then
 * untouched.
 * @internal
 */
export function carveCutterRefitted(mesh: HalfEdgeMesh, cutter: HalfEdgeMesh): void {
    const cut = meshDifference(mesh, cutter, { refitCurvedFaces: true });
    if (!cut.ok) throw new Error(cut.detail);
    mesh.fromJSON(cut.mesh.toJSON());
}

/**
 * R1 — carve `cutter` out of `mesh` in place with nothing left faceted: the
 * exact Boolean first, the BSP Boolean with the re-fit when it refuses.
 * Returns why not, `mesh` then untouched: `emptied` when the cutter holds
 * the whole of `mesh` (nothing would be left), else the Boolean's refusal
 * or the faces the re-fit could not put back on their surfaces. `null`
 * when carved. The exact engine runs only once {@link loadExactCarve} has
 * resolved. A sheet standing on `mesh` is joined to the result no farther
 * than `sheetJoinWithin` from it (`BooleanOptions.sheetJoinWithin`).
 * @internal
 */
export function carveCutterExactly(mesh: HalfEdgeMesh, cutter: HalfEdgeMesh, sheetJoinWithin?: number): CarveRefusal | null {
    return booleanExactly(mesh, cutter, meshDifference, sheetJoinWithin);
}

/**
 * R1 — union `tool` (a closed solid) into `mesh` in place with nothing left
 * faceted, as {@link carveCutterExactly} carves: the push's grow fallback
 * fusing its prism into a curved solid whose wall it lies on.
 * @internal
 */
export function fuseSolidExactly(mesh: HalfEdgeMesh, tool: HalfEdgeMesh): CarveRefusal | null {
    const met = overlappingSolidsMet(mesh, tool);
    const start = met && mesh.toJSON();
    const refusal = booleanExactly(mesh, tool, meshUnion);
    if (!start || refusal || !solidsRunThroughThemselves(mesh, tool)) return refusal;
    const before = new HalfEdgeMesh();
    before.fromJSON(start);
    // A solid that ran through itself already (an imported body) is not this union's doing.
    if (solidsRunThroughThemselves(before, tool)) return null;
    const why = fuseOneByOne(before, tool);
    mesh.fromJSON(why ? start : before.toJSON());
    return why;
}

/** Whether `tool` may meet two or more closed solids of `mesh` that may overlap each other (read off their boxes). */
function overlappingSolidsMet(mesh: HalfEdgeMesh, tool: HalfEdgeMesh): boolean {
    const { solids } = findSolidShells(mesh);
    return solids.length > 1 && solidShellsOverlap(mesh, solidsNear(mesh, solids, tool));
}

/** The shells of `solids` whose box meets `tool`'s. */
function solidsNear(mesh: HalfEdgeMesh, solids: readonly Set<string>[], tool: HalfEdgeMesh): Set<string>[] {
    const box = shellBox(tool, new Set(tool.faces.keys()));
    return solids.filter((s) => shellBox(mesh, s).intersectsBox(box));
}

/** Whether a solid of `mesh` near `tool` has faces that pass through each other (rule 45, read for those solids only). */
function solidsRunThroughThemselves(mesh: HalfEdgeMesh, tool: HalfEdgeMesh): boolean {
    const faces = new Set<string>();
    for (const s of solidsNear(mesh, findSolidShells(mesh).solids, tool)) for (const id of s) faces.add(id);
    return (facesMeetImplOrNull()?.checkFacesMeet(mesh, { faces }).length ?? 0) > 0;
}

/**
 * `tool` united with the solids of `mesh` it meets, one at a time. Solids
 * that already overlap bound the space they share twice, which one Boolean
 * of them all with `tool` cannot read: `tool` made one shell of the two
 * with the faces of each still running through the other (fuzz hunt
 * f773a63789, a ring's end pulled past a box that stood in the ring).
 * A solid that `tool` does not meet, or only touches, stays apart. Sheets
 * are cut and joined as `meshUnion` does it. A refusal leaves `mesh` as it was.
 */
function fuseOneByOne(mesh: HalfEdgeMesh, tool: HalfEdgeMesh): CarveRefusal | null {
    const split = findSolidShells(mesh), rest = new Set(split.solids);
    let solid: HalfEdgeMesh | null = null;
    for (const s of solidsNear(mesh, split.solids, tool)) {
        const withTool = solidPartOf(mesh, [s]);
        const refusal = booleanExactly(withTool, tool, meshUnion);
        if (refusal?.disjoint) continue;
        if (refusal) return refusal;
        if (findSolidShells(withTool).solids.length > 1) continue;
        rest.delete(s);
        if (!solid) { solid = withTool; continue; }
        const joined = booleanExactly(solid, solidPartOf(mesh, [s]), meshUnion);
        if (joined) return joined;
    }
    solid ??= solidPartOf(tool, findSolidShells(tool).solids);
    if (!hasSheetBesideSolid(mesh) && !meshStoresRadialRing(mesh)) {
        putSolidsBack(mesh, split, [...rest], solid);
        return null;
    }
    const sheets = requireRadialEdgeOps('fuseOneByOne').splitAttachedSheets(mesh);
    const shells = rest.size > 0 ? meshUnionOfParts(solid, [solidPartOf(mesh, [...rest])]) : solid;
    mesh.fromJSON(carrySheetsOntoResult(shells, [{ split: sheets, cut: { removeInside: [tool] } }]).mesh.toJSON());
    return null;
}

/** Whether `mesh` is one open sheet and nothing else: no closed solid, no wire, no second sheet. */
function isOneOpenSheet(mesh: HalfEdgeMesh): boolean {
    let open = false;
    for (const h of mesh.halfEdges.values()) {
        if (h.face) continue;
        if (!h.twin?.face) return false;
        open = true;
    }
    return open && !meshStoresRadialRing(mesh) && findDisjointFaceShells(mesh).length === 1;
}

/**
 * `op(mesh, tool)` exact first, the re-fitted BSP after; written into `mesh`, or why not. An open sheet has no
 * inside for either to read: `tool` is joined to it or cut from it clear of its open edge (`PrepareExactOptions.openA`).
 */
function booleanExactly(mesh: HalfEdgeMesh, tool: HalfEdgeMesh, op: typeof meshDifference, sheetJoinWithin?: number): CarveRefusal | null {
    const report = emptyRefitReport();
    foldHairWalls(tool, toleranceContext.linear);
    carryHostTolerances(mesh, tool);
    if (isOneOpenSheet(mesh)) {
        const r = sheetBooleanExactly(mesh, tool, op === meshUnion ? 'union' : 'difference');
        if (!r.ok) return { emptied: false, detail: r.detail };
        mesh.fromJSON(r.mesh.toJSON());
        return null;
    }
    // Past a face the re-fit cannot take in good time only the exact engine runs (`RefitReach.ts`).
    const exactOnly = beyondRefit(mesh) || beyondRefit(tool);
    const cut = op(mesh, tool, { refitCurvedFaces: true, refitReport: report, exactFirst: true, exactOnly, sheetJoinWithin });
    if (!cut.ok) return { emptied: cut.reason === 'empty-result', detail: cut.detail, ...(cut.reason === 'disjoint' && { disjoint: true }) };
    if (report.stillFacetedCount > 0) {
        return { emptied: false, detail: sentences(say('boolean.still-faceted', { count: report.stillFacetedCount })) };
    }
    mesh.fromJSON(cut.mesh.toJSON());
    return null;
}

/**
 * The sheets of a carved host (`split`, its attached sheets: a fin, an
 * inner wall) carried onto the carve's `result` as a Boolean difference
 * carries them (`carrySheetsOntoResult`): cut where `cutter` crosses them,
 * the pieces inside it removed, and joined to the result where an edge of
 * theirs runs along one of its edges. Carried whole, a sheet the cutter ran
 * through kept its piece in the hole with its edges open (nightly verb
 * soak, seed 22).
 * @internal
 */
export function carveSheetsCutBy(result: HalfEdgeMesh, split: AttachedSheetSplit, cutter: HalfEdgeMesh): HalfEdgeMesh {
    return carrySheetsOntoResult(result, [{ split, cut: { removeInside: [cutter] } }]).mesh;
}

/**
 * The sheets of `split` carried onto `result`, its solids after an edit
 * that took no cutter (a face slid): cut where the result crosses them,
 * and the pieces in the volume the edit added or took removed. They are
 * joined to it along the edges they share, none moved farther than
 * `joinWithin`, but for a join that is no answer: of a sheet that runs
 * through a wall the solid never had an edge in, joined at one side of the
 * wall only, the space each side of it is one.
 * @internal
 */
export function sheetsBesideChange(result: HalfEdgeMesh, split: AttachedSheetSplit, joinWithin: number): HalfEdgeMesh {
    if (!split.sheets) return result;
    const pieces = cutSheets(split.sheets, { changed: { before: split.shells, after: result } }).mesh, leaveOut = new Set<string>();
    for (;;) {
        const { mesh, wrong } = carrySheetsOntoResult(result, [{ split, pieces }], { joinWithin, leaveOut, before: split.shells });
        if (wrong === undefined || leaveOut.has(wrong)) return mesh;
        leaveOut.add(wrong);
    }
}

/**
 * Load what {@link carveCutterExactly} and {@link fuseSolidExactly} need to run the exact engine and read its result.
 * @internal
 */
export async function loadExactCarve(): Promise<void> {
    await Promise.all([loadExactBooleanEngine(), loadFaceIntersectionSolver(), loadCurveIntersectionSolver(), loadDevelopedArcEvaluator(), loadFacesMeet()]);
}

/**
 * Carve the prism `corners × depth` out of `mesh` with the BSP Boolean,
 * re-fitted. The `PrismCarve` the drill injects: throws when the Boolean
 * refuses (the drill turns that into its typed refusal and restores).
 */
function carveByBoolean(mesh: HalfEdgeMesh, corners: ReadonlyArray<Vector3>, depth: number, curves?: ReadonlyArray<EdgeCurveJSON>): boolean {
    const prism = new HalfEdgeMesh();
    if (curves) addCurvedPolygonPrismShell(prism, corners.map((c) => c.clone()), curves, depth);
    else addPolygonPrismShell(prism, corners.map((c) => c.clone()), depth);
    carveCutterRefitted(mesh, prism);
    return true;
}

/**
 * Drill `disc` (a developed disc on a curved wall, a recessed one's cap,
 * or a piece of a split circle) straight through the wall it lies on.
 *
 * @throws {DevelopedTrimRejection} as `throughCutDevelopedDisc` does; the
 *   document is untouched.
 * @internal
 */
export function drillDiscOnTrimmedRail(mesh: HalfEdgeMesh, disc: Face): { carved: boolean } {
    const impl = developedArcImplOrNull();
    if (!impl) {
        throw new DevelopedTrimRejection(
            'through-cut-unsupported',
            sentences(say('curved-wall.loading')),
        );
    }
    // A piece of a split circle (a lens, a crescent) is drilled with the circles beside it drawn back.
    if (circlePieceOf(disc, mesh)) return { carved: throughCutCirclePiece(mesh, disc, carveByBoolean).carved };
    return { carved: impl.throughCut.throughCut(mesh, disc, carveByBoolean).carved };
}
