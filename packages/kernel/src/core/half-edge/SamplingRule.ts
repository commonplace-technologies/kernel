/**
 * How finely the rim sampler and the face samplers of the tessellation
 * core sample (plan 2026-11-24, slice T3): one rule per emitter.
 *
 * - {@link booleanRule}: the BSP Boolean's. Every curve at the Boolean
 *   chord (a millionth of the operands' size), capped at
 *   {@link MAX_TESSELLATION_DENSITY} columns; a twisted strip's rows and a
 *   grid face's cells at the coarser of the chord and the render
 *   deviation; slivers under the band dropped (the BSP welds them shut).
 *   What `TessellationGateway` always sampled at.
 * - {@link meshRule}: the MeshGL emitter's (the composer, section, hidden
 *   line, mesh-print export). Every curve and surface at the caller's
 *   chord deviation, as the viewport draws it, with no column cap the
 *   deviation does not set; no triangle dropped, because `manifold-3d`
 *   welds nothing: a dropped sliver is a hole.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform, tessellateHalfEdgeCount } from './EdgeTessellation';
import { heldGridColumns, planHeldRows, planRuledRows } from '../math/RuledTwistGrid';
import { Vector3 } from '../math/linear';
import { sampleRuledChain, type RuledChainRails } from './RuledChain';
import { MIN_RULED_RAIL_SAMPLES } from './StraightRails';
import { loopChordCaps } from './LoopChordClearance';
import { OWN_SIZE_DEVIATION, deviationOfSurface, edgeDeviation, faceDeviation, type ChordDeviation } from './RenderDeviation';
import { railPairSignature } from '../math/RailPairSurface';
import { railGridCount, railPairDeviation } from './TrimmedRail';
import type { RailPairValue } from '../math/RailPairEval';
import { gridCellCounts, gridScale, type GridSurfaceValue } from '../math/GridSurface';
import { gridLinesFor, gridSurfaceOfFace, renderGridLines, type GridExtraLines } from './TrimmedPatch';
import { uvBentPolyline } from './TrimmedPatchUvChords';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { uLinesFromWall } from './FixedSideCover';
import {
    GRID_BOOLEAN_DEVIATION_REL,
    MAX_GRID_BOOLEAN_CELLS,
    MAX_TESSELLATION_DENSITY,
    MIN_GRID_BOOLEAN_CELLS,
    MIN_TESSELLATION_DENSITY,
    linesNearestEven,
} from './RimSamplerFrames';

/**
 * A sampling rule ({@link booleanRule}, {@link meshRule}).
 * @internal
 */
export interface SamplingRule {
    /** Samples on `he`'s edge at its own budget, before strip unification. */
    edgeCount(he: HalfEdge, mesh: HalfEdgeMesh): number;
    /** Bounds on a strip's (and a rail frame's) sample count per rail. */
    readonly minColumns: number;
    readonly maxColumns: number;
    /**
     * The columns a twisted strip `face` on rails `railA`, `railB` asks
     * for (0: none beyond its rails').
     */
    twistColumns(face: Face, railA: HalfEdge, railB: HalfEdge, mesh: HalfEdgeMesh): number;
    /** Row lines of strip `face` with rails sampled `a`, `b` at its columns; `null`: one row. */
    rowLines(face: Face, a: readonly Vector3[], b: readonly Vector3[]): number[] | null;
    /**
     * The columns a twisted `ruled-chain` face is cut into (at least its
     * breakpoints), or `0` when this pass leaves the face to its caller.
     */
    chainColumns(face: Face, rails: RuledChainRails): number;
    /** A rail frame on `rails` in `mesh`: its column count and the sag its rows hold. */
    railColumns(rails: RailPairValue, mesh: HalfEdgeMesh): number;
    railRowDeviation(rails: RailPairValue): number;
    /** How a rail frame's rows are planned (`TrimmedRail.planRailFrame`). */
    readonly railRows: 'rows' | 'grid';
    /** The cell lines of grid face `face` on `g`, with `extra` lines kept. */
    gridLines(mesh: HalfEdgeMesh, face: Face, g: GridSurfaceValue, extra: GridExtraLines): { uGrid: number[]; vGrid: number[] };
    /** Drop a triangle whose height is under the band ({@link addUnlessSliver}). */
    readonly dropSlivers: boolean;
    /**
     * A trimmed strip's frame puts a point between two columns on their
     * chords (`true`), or on the rails at its own `u` (`false`).
     */
    readonly frameOnChords: boolean;
    /** Refine a holed closed band's columns until its seam misses its openings. */
    readonly refineForSeams: boolean;
}

/**
 * The BSP Boolean's rule at `chord` (see the module header).
 * @internal
 */
export function booleanRule(chord: number, density = 1): SamplingRule {
    // `density` raises the caps (a Boolean retried on a finer soup, `MeshBoolean`).
    const maxDensity = MAX_TESSELLATION_DENSITY * density;
    const maxCells = MAX_GRID_BOOLEAN_CELLS * density;
    return {
        edgeCount: (he, mesh) => Math.min(tessellateHalfEdgeCount(he, chord, mesh), maxDensity + 1),
        minColumns: MIN_TESSELLATION_DENSITY + 1,
        maxColumns: maxDensity + 1,
        twistColumns: (_face, railA, railB) => cornerTwistColumns(railA, railB, chord),
        // The chord (1e-6) is out of reach under the density cap for any
        // visible twist, as it is for a curved rail: the render budget.
        rowLines: (face, a, b) => planRuledRows(a, b, Math.max(chord, deviationOfSurface(face))),
        // A twisted chain operand is cut into its strips first
        // (`RuledChainStrips`); one left whole is refused.
        chainColumns: () => 0,
        railColumns: (rails) => railGridCount(rails, chord, MIN_TESSELLATION_DENSITY + 1, maxDensity + 1),
        railRowDeviation: (rails) => Math.max(chord, railPairDeviation(rails, OWN_SIZE_DEVIATION)),
        railRows: 'rows',
        gridLines: (_mesh, _face, g, extra) => {
            const deviation = Math.max(chord, GRID_BOOLEAN_DEVIATION_REL * gridScale(g));
            const lines = gridLinesFor(g, deviation, MIN_GRID_BOOLEAN_CELLS, maxCells, extra);
            // ADR-028 R4 — a revolved patch beside a wall takes its `u`
            // cell lines from the wall's rim samples (`gridLinesFor`). The
            // wall's strip is at the density cap at the Boolean chord, far
            // finer than a cell, and a line at every sample made the patch
            // several times the triangles of the rest of the operand,
            // which the BSP pays for quadratically. So only as many of
            // them are lines as the patch's own budget asks for; the
            // samples between two lines stay points of the rim, inside
            // the cell they fall in, and every line still meets the rim at
            // a sample.
            if (uLinesFromWall(g, extra)) {
                lines.uGrid = linesNearestEven(lines.uGrid, gridCellCounts(g, deviation, MIN_GRID_BOOLEAN_CELLS, maxCells)[0]);
            }
            return lines;
        },
        dropSlivers: true,
        frameOnChords: false,
        refineForSeams: false,
    };
}

/**
 * ADR-106 Q4 follow-up — the columns a strip with straight rails `railA`,
 * `railB` needs for its twist to hold `chord` in one row: a twisted quad
 * bows off each column's flat facets by about `h·Δu/4`, `h` the height of
 * one corner over the plane of the other three, so a cut vertex the
 * Boolean leaves on a facet is within reach of the surface. A flat quad
 * and a curved rail ask for nothing here.
 */
function cornerTwistColumns(railA: HalfEdge, railB: HalfEdge, chord: number): number {
    if (railA.curve.type !== 'line' || railB.curve.type !== 'line' || !railA.twin || !railB.twin) return 0;
    const p0 = railA.twin.vertex.position, p1 = railA.vertex.position;
    const p2 = railB.twin.vertex.position, p3 = railB.vertex.position;
    const n = new Vector3().subVectors(p2, p0).cross(new Vector3().subVectors(p3, p0));
    const len = n.length();
    if (len === 0) return 0;
    const h = Math.abs(new Vector3().subVectors(p1, p0).dot(n)) / len;
    if (!(h > 4 * chord)) return 0;
    return Math.ceil(h / (4 * chord)) + 1;
}

/** The most columns a rail frame takes under {@link meshRule}: the viewport's. */
const MESH_MAX_COLUMNS = 4096;

const uvBentCounts = new WeakMap<HalfEdge, { key: string; count: number }>();
const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;
function objectId(o: object | null | undefined): number {
    if (!o) return 0;
    let id = objectIds.get(o);
    if (id === undefined) objectIds.set(o, (id = nextObjectId++));
    return id;
}

/**
 * The count of {@link uvBentPolyline}, kept per half-edge while what it
 * reads is the same: the curve and the grids (by identity: neither is
 * changed in place), the edge's two ends, the deviation, and which lazy
 * evaluators have loaded. It projects every sample onto each grid by
 * Newton–Raphson refinement, most of a curved part's sampler build once
 * the rim splits are kept (NIST CTC 02: 120 of 200 ms), and an edit
 * leaves most edges as they were. A surface trim reads its host face
 * through the mesh, so it is not kept.
 */
function uvBentCount(mesh: HalfEdgeMesh, grids: readonly (GridSurfaceValue | null)[], he: HalfEdge, d: number): number {
    if (he.curve.type === 'surface-trim' || !he.twin) return uvBentPolyline(mesh, grids, he, d).length;
    const a = he.twin.vertex.position, b = he.vertex.position;
    const loaded = [surfaceIntersectionImplOrNull(), patchIntersectionImplOrNull(), developedArcImplOrNull()].map((x) => (x ? 1 : 0)).join('');
    const key = [d, objectId(he.curve), ...grids.map(objectId), a.x, a.y, a.z, b.x, b.y, b.z, loaded].join(',');
    const hit = uvBentCounts.get(he);
    if (hit && hit.key === key) return hit.count;
    const count = uvBentPolyline(mesh, grids, he, d).length;
    uvBentCounts.set(he, { key, count });
    return count;
}

/** `deviation`, no coarser than `cap`. */
const finerThan = (deviation: ChordDeviation, cap = Infinity): ChordDeviation =>
    (typeof deviation === 'number' ? Math.min(deviation, cap) : { ...deviation, cap: Math.min(deviation.cap, cap) });

/**
 * The MeshGL emitter's rule at `deviation` (see the module header).
 * @internal
 */
export function meshRule(deviation: ChordDeviation): SamplingRule {
    // A flat face whose loops run closer than their chords' sag has
    // its crossing edges sampled finer, and so every face across them
    // (`LoopChordClearance`, abc-0007 00071830). Read once per mesh.
    const caps = new WeakMap<HalfEdgeMesh, Map<string, number>>();
    const capsOf = (mesh: HalfEdgeMesh): Map<string, number> => {
        let c = caps.get(mesh);
        if (!c) {
            c = loopChordCaps(mesh, mesh.faces.values(), (he) => edgeDeviation(deviation, he));
            caps.set(mesh, c);
        }
        return c;
    };
    /** The finest cap on an edge of each rail pair's walls, by the pair's signature. */
    const wallCaps = new WeakMap<HalfEdgeMesh, Map<string, number>>();
    const wallCapsOf = (mesh: HalfEdgeMesh): Map<string, number> => {
        let w = wallCaps.get(mesh);
        if (!w) {
            w = new Map();
            for (const [id, d] of capsOf(mesh)) {
                const surface = mesh.halfEdges.get(id)?.face?.surface;
                if (surface?.kind !== 'trimmed-rail') continue;
                const wall = railPairSignature(surface.rails);
                w.set(wall, Math.min(d, w.get(wall) ?? Infinity));
            }
            wallCaps.set(mesh, w);
        }
        return w;
    };
    return {
        edgeCount: (he, mesh) => {
            let d = Math.min(edgeDeviation(deviation, he), capsOf(mesh).get(he.id) ?? Infinity);
            // The rim of a pane or decal is drawn at its host's deviation:
            // the patch is cut on the host's cells, and a rim coarser than
            // them cuts the patch short.
            for (const f of [he.face, he.twin?.face]) {
                const host = f?.surface.kind === 'host-patch' ? mesh.faces.get(f.surface.hostFaceId) : undefined;
                if (host) d = Math.min(d, faceDeviation(deviation, host));
            }
            // An edge of a grid face is cut for the `(u, v)` chords its
            // faces' grids read, not only its sag in space (`TrimmedPatchUvChords`).
            const grids = [he.face, he.twin?.face].map((f) => (f ? gridSurfaceOfFace(f) : null));
            return grids.some((g) => g) ? uvBentCount(mesh, grids, he, d) : tessellateHalfEdgeCount(he, d, mesh);
        },
        minColumns: MIN_TESSELLATION_DENSITY,
        maxColumns: MESH_MAX_COLUMNS,
        // The square grid that holds the deviation (`planRuledGrid`), its
        // rows no taller than its columns are wide.
        twistColumns: (face, railA, railB, mesh) => {
            const n = Math.max(tessellateHalfEdgeCount(railA, edgeDeviation(deviation, railA), mesh),
                tessellateHalfEdgeCount(railB, edgeDeviation(deviation, railB), mesh), MIN_TESSELLATION_DENSITY);
            const a = sampleHalfEdgeUniform(railA, n, mesh);
            const b = sampleHalfEdgeUniform(railB, n, mesh).reverse();
            const columns = heldGridColumns(a, b, faceDeviation(deviation, face));
            return columns > n ? columns : 0;
        },
        rowLines: (face, a, b) => planHeldRows(a, b, faceDeviation(deviation, face)),
        // The square grid that holds the deviation, from the eight
        // columns a ruled face starts at (`MIN_RULED_RAIL_SAMPLES`).
        chainColumns: (face, rails) => {
            const s = sampleRuledChain(rails, MIN_RULED_RAIL_SAMPLES);
            return Math.min(Math.max(s.u.length, heldGridColumns(s.a, s.b, faceDeviation(deviation, face))), MESH_MAX_COLUMNS);
        },
        // A wall's rim points are put on its columns' chords (`frameOnChords`): as fine as the finest edge capped on it.
        railColumns: (rails, mesh) => railGridCount(rails, finerThan(deviation, wallCapsOf(mesh).get(railPairSignature(rails))), MIN_TESSELLATION_DENSITY, MESH_MAX_COLUMNS),
        railRowDeviation: (rails) => railPairDeviation(rails, deviation),
        railRows: 'grid',
        gridLines: (mesh, face, g, extra) => renderGridLines(mesh, face, g, deviation, extra),
        dropSlivers: false,
        frameOnChords: true,
        refineForSeams: true,
    };
}
