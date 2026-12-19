/**
 * The intermediate representation a generated import adapter returns.
 *
 * An adapter is a pure function `(input) => ImportIR` that runs in a
 * sandbox. It never emits kernel structures: it emits
 * polygons with holes, which `buildFromImportIR.ts` turns into
 * `HalfEdgeMesh`es with kernel code, after `oracle.ts` has checked them.
 * The `HalfEdgeMeshIO` JSON is deliberately not the target — it needs
 * consistent twin/next/prev ids, and `meshFromJSON` does not validate.
 *
 * Plain JSON throughout, so it crosses the sandbox boundary as a string.
 *
 * See `README.md` in this directory, and ADR-102 (the stage this
 * precedes).
 * @internal
 */

import type { AdapterLedgerEntry } from './ledger';
import { LENGTH_UNITS, METERS_PER_LENGTH_UNIT, type LengthUnit } from '../../kernelShapes';
import { UNIT_ZERO } from '../../math/tolerances/basis';
import type { FaceSource } from '../../half-edge/FaceSource';

/** @internal */
export type Vec3 = [number, number, number];

/**
 * Units the IR's coordinates are in. ADR-102 D9: stated, never guessed.
 * The kernel's {@link LengthUnit}.
 * @internal
 */
export type ImportLengthUnit = LengthUnit;

/** @internal */
export interface ImportFace {
    /** The outer boundary, in order, not closed (first point not repeated). */
    outer: Vec3[];
    /** Holes, each in order, not closed. */
    holes?: Vec3[][];
    /**
     * The plane the source file itself stores for this face, if it stores
     * one: `a·x + b·y + c·z + d = 0`. Format-intrinsic redundancy — the
     * oracle measures every vertex against it, which is the strongest
     * evidence the adapter decoded the vertices, loops and their order
     * correctly.
     */
    plane?: [number, number, number, number];
    /**
     * In a shell's `fallback`: the index of the shell face (in
     * `ImportShell.faces`) this face, or facet, stands for. The builder
     * counts a shell face no fallback face names as lost when the
     * fallback is built (a fallback that names none is not counted).
     */
    shellFace?: number;
    /**
     * Which of the source's points each corner is: one number per point
     * of `outer`, then of each hole in turn. When every face of a
     * definition gives them, its points are joined by these alone, not by
     * position: two corners at one point with different numbers stay
     * apart (a cut in a sheet, two layers of a folded one), and corners
     * with one number are one point. A format whose faces index a shared
     * vertex list (FOLD) gives them.
     */
    ids?: number[];
    /**
     * Faces with the same number merge only with each other in the
     * builder's coplanar merge, never with an unnumbered face or another
     * number: an edge the source marks between two coplanar faces (an IFC
     * terrain's breakline) stays.
     */
    mergeGroup?: number;
    /**
     * A facet standing for a curved face (or a face with curved edges) of
     * a shell that came in as its fallback (`sampledFallback`): the
     * builder marks the faces it makes from it as a mesh's facets
     * (`FaceSource.ts`), so a writer does not call them exact.
     */
    sampled?: true;
}

/**
 * A NURBS surface, by value, in the IR's units. Control points are
 * Euclidean (not weighted), row-major: `controls[i * countV + j]` is
 * `P(i, j)`, `i` along u. Knot vectors carry every knot, the two end
 * knots openNURBS leaves out included: `count + degree + 1` each.
 * @internal
 */
export interface ImportNurbsSurface {
    degreeU: number;
    degreeV: number;
    countU: number;
    countV: number;
    controls: Vec3[];
    weights: number[];
    knotsU: number[];
    knotsV: number[];
}

/**
 * A face held exactly as its surface: the whole surface, untrimmed, its
 * boundary the surface's own four sides (ADR-035 Phase 5, through the
 * `.3dm` import). Faces with a trim are polygons (`ImportFace`).
 * @internal
 */
export interface ImportSurfaceFace {
    nurbs: ImportNurbsSurface;
    /**
     * Points of the face as the source's own evaluator puts them, at
     * the surface parameters `uv`. Format-intrinsic redundancy, as
     * `ImportFace.plane` is: the oracle evaluates `nurbs` at each `uv`
     * and measures the distance, which is near zero only if the control
     * net, the weights, the knots and their order were all decoded right.
     */
    samples: { uv: [number, number]; p: Vec3 }[];
}

/**
 * One use's trim curve on its face's surface (decision 2026-10-18,
 * "Sew and trim", part 2; ADR-006's parametric trim): rational cubic
 * Béziers end to end in the surface's own `(u, v)`, running as the use
 * runs, and how far the edge's 3D curve stands from the surface's image of
 * them (the reader measured it).
 * @internal
 */
export interface ImportShellTrim {
    pieces: { controls: [[number, number], [number, number], [number, number], [number, number]]; weights: [number, number, number, number] }[];
    tolerance: number;
}

/**
 * ADR-134 D5: a right circular cylinder (`semiAngle` 0) or cone a source
 * names. `origin` is on the axis where the radius is `radius`; `axis`
 * (unit) runs the way a cone's radius grows; `x` (unit) is square to it.
 * @internal
 */
export interface ImportAnalyticSurface {
    type: 'cylinder' | 'cone';
    origin: Vec3;
    axis: Vec3;
    x: Vec3;
    radius: number;
    semiAngle: number;
}

/**
 * ADR-134: a rail of a cut paper face read from a B-spline surface: a cubic Bézier.
 * @internal
 */
export interface ImportShellBezierRail {
    /** A cubic Bézier's four controls, in the file's units. */
    bezier: [Vec3, Vec3, Vec3, Vec3];
}

/**
 * ADR-134: a tangent developable a B-spline face was written from, read back as one.
 * @internal
 */
export interface ImportShellTangent {
    /** The directrix `c`, a cubic Bézier's four controls, in the file's units. */
    directrix: [Vec3, Vec3, Vec3, Vec3];
    /** The ruling parameter's range `[s_min, s_max]` of `c(t) + s·c′(t)`. */
    sRange: [number, number];
}

/**
 * A circular edge exactly (ADR-131 D4): the point at `t ∈ [0, 1]` is
 * `center + radius·(cos θ·refAxis + sin θ·(normal × refAxis))`, `θ =
 * startAngle + t·sweepAngle`; `normal` and `refAxis` are unit and
 * orthogonal. It runs from its edge's `from` (t = 0) to its `to`; a
 * whole circle (|sweepAngle| = 2π) is an edge from a vertex to itself.
 * @internal
 */
export interface ImportShellArc {
    center: Vec3;
    normal: Vec3;
    refAxis: Vec3;
    radius: number;
    startAngle: number;
    sweepAngle: number;
    /**
     * An ellipse (ADR-131 S5): `radius` is then its semi-axis along
     * `refAxis` and `minor` its semi-axis along `normal × refAxis`, and
     * the angles are its parameter's.
     */
    minor?: number;
}

/**
 * A B-rep shell held exactly, by its own topology (decision
 * 2026-10-18, "Sew and trim"): its vertices, its edges, and its faces,
 * each a loop of edge uses. Faces that share an edge name the same edge,
 * so the kernel builds one twin pair for it and a closed shell comes in
 * closed. A face is planar, a NURBS face whose loop is its surface's own
 * boundary (untrimmed), or a NURBS face bounded by its trims (`trims`).
 * @internal
 */
export interface ImportShell {
    vertices: Vec3[];
    /**
     * Each edge runs `from` → `to` (vertex indices), straight or along a
     * rational Bézier whose ends are those vertices: cubic, or of the
     * degree of a surface above 3 it lies along (up to 11; ADR-127), or
     * along a circle (`arc`, ADR-131 D4).
     */
    edges: { from: number; to: number; bezier?: { controls: Vec3[]; weights: number[] }; arc?: ImportShellArc }[];
    /**
     * Each face's loops, the outer one first: edge indices, `e` run
     * forward, `-(e + 1)` run from `to` to `from`, counter-clockwise about
     * the face's normal (an inner loop clockwise). A NURBS face carries its
     * surface, oriented so `S_u × S_v` is that normal; a face without one
     * is planar, unless it is `ruled`.
     */
    faces: {
        surface?: ImportSurfaceFace;
        /**
         * ADR-131 D4 (S5): the face is the kernel's own ruled face: one
         * loop of four uses, two opposite ones arcs (its rails) and the
         * other two straight (its rulings, or one seam edge run both
         * ways). A cylinder's or a cone's wall, as an extruded circle's
         * is. It carries no surface and no trims.
         */
        ruled?: boolean;
        /**
         * ADR-131 D4 (S5): the face is a cone's point, the kernel's cone
         * tip: one loop of three uses, one an arc (its rim) and two
         * straight edges to the apex (one seam run both ways round a whole
         * circle). The cone of lines from the apex to the rim; it carries
         * no surface and no trims.
         */
        tip?: boolean;
        /**
         * ADR-134 D1: a cylinder or cone face that is also the region of the ruled surface between these two
         * coaxial circles (the same start and sweep) that its loops bound: built as the kernel's cut ruled face
         * (`trimmed-rail`, front `S_u × S_v` with `S_v` from `a` to `b`), its `surface` and `trims` kept for
         * when the shell does not build that way. Two cubic Bézier rails (`bezier`): a B-spline face that is a
         * developable ruled patch, built as a cut paper face (`developable-bezier`) the same way, or as the
         * tangent developable `tangent` when it is one (its front read off its loops).
         */
        rails?: { a: ImportShellArc; b: ImportShellArc } | { a: ImportShellBezierRail; b: ImportShellBezierRail; tangent?: ImportShellTangent };
        /**
         * ADR-134 D5: the right circular cylinder or cone the source names as the face's surface, whatever
         * kind the face is built as (ruled, cut ruled or trimmed patch): kept on the built face so a reader
         * need not recognize it again. In the file's units; `axis` and `x` unit.
         */
        analytic?: ImportAnalyticSurface;
        /**
         * Where the face's surface came from, as the source records it
         * (STEP's `source` attribute, `StepFaceSources.ts`): kept on the
         * built face, its gap in the IR's units.
         */
        source?: FaceSource;
        loops: number[][];
        /**
         * A trimmed NURBS face's trim curves, one per use, aligned with
         * `loops`: the face is the region of its surface they bound (a
         * face without them is its surface's own boundary).
         */
        trims?: ImportShellTrim[][];
        /**
         * Points of a trimmed face's `(u, v)` beside its trims, each said
         * to be inside the face or not by the source's own convention
         * (openNURBS: the face lies to the left of every trim). The oracle
         * tests each against the region `trims` bound.
         */
        probes?: { uv: [number, number]; inside: boolean }[];
    }[];
    /**
     * The same faces as polygons and facets, as they would have come in
     * without the shell: built instead when the shell is not (a check or
     * the kernel refuses it), so nothing is lost and nothing is half-sewn.
     */
    fallback: ImportFace[];
    /**
     * ADR-131 D4 (S5): the shell is the whole of a sphere or a ring torus
     * (its one face), as the solid a circle of `radius` sweeps turned
     * about the line through `center` along `axis` (unit) when its center
     * is `ring` from that line along `refAxis` (unit, square to `axis`);
     * `ring` 0 is a sphere. Built as the kernel's own revolved solid, the
     * faces above where that is refused.
     */
    revolution?: ImportShellRevolution;
    /**
     * ADR-126: how far the source's own points stand off the curves and
     * surfaces they lie on, as the reader measured them (IR units), where
     * that is more than the file states: a flat face may bend by it (its
     * vertices off one plane by as much as they are off their edges).
     */
    tolerance?: number;
}

/** @internal */
export interface ImportShellRevolution { center: Vec3; axis: Vec3; refAxis: Vec3; ring: number; radius: number }

/** @internal */
export interface ImportDefinition {
    /** Adapter-local id, unique within the IR. */
    id: string;
    name?: string;
    /** The source file's own persistent identity for it, if any (hex). */
    guid?: string;
    faces: ImportFace[];
    /** Faces held exactly as NURBS surfaces, each standing free of the others. */
    surfaces?: ImportSurfaceFace[];
    /** Shells held exactly by their own topology (a reviewed reader's B-reps). */
    shells?: ImportShell[];
    /**
     * Edges the source marks as smooth: the faces either side read as one
     * curved surface. Each by its two end points, exactly as the faces
     * state them; built as soft edges (`HalfEdge.isSoft`).
     */
    softEdges?: [Vec3, Vec3][];
    /**
     * ADR-123 — the source's mountain and valley creases, each by its two
     * end points as the faces state them, with the fold angle it asks
     * for (degrees, 0 to 180; absent, 180). Built as crease marks
     * (`HalfEdge.crease`).
     */
    creases?: ImportCrease[];
    /**
     * The states the source folds the sheet through, in
     * order (a FOLD file's further frames): each crease's fold angle in
     * each, by its end points as `creases` names them. The builder does
     * not read them; the FOLD importer finds their edges in what it built.
     */
    foldSteps?: ImportFoldStep[];
    /**
     * Faces of shells that came in as their fallback before the build (the
     * oracle refused them, `shellsToFacet`; the fallback is among `faces`)
     * that the fallback holds nothing for: counted, so a face lost there
     * is reported, not silently dropped.
     */
    fallbackLostFaces?: number;
    /**
     * Shells that came in as their fallback before the build (the oracle
     * refused them, `shellsToFacet`): counted with the ones the build
     * facets, so no shell comes in as facets unreported.
     */
    oracleFacetedShells?: number;
    /**
     * The source layer (an {@link ImportLayer} id) of the definition's own
     * placement, for a definition the source places once without an
     * instance (a `.3dm` top-level object).
     */
    layer?: string;
}

/**
 * A layer or tag of the source (`.3dm` layers and sublayers, IFC classifications):
 * it becomes a tag (ADR-128 D7; under the reference's own tag for a
 * reference model, ADR-129 D6).
 * @internal
 */
export interface ImportLayer {
    /** Adapter-local id, unique within the IR. */
    id: string;
    name: string;
    /** Its parent layer's id, for a sublayer. */
    parent?: string;
    /** False when the source has it switched off. */
    visible?: false;
    /** True when the source has it locked (an IFC layer's `LayerBlocked`). */
    locked?: true;
    /** A CSS color. */
    color?: string;
    /**
     * A classification system (on the topmost) or a reference in it, with
     * its code (ADR-128 D7: an IFC classification).
     */
    classification?: { identification?: string };
}

/**
 * A crease the source marks mountain or valley (see {@link ImportDefinition.creases}).
 * @internal
 */
export interface ImportCrease {
    ends: [Vec3, Vec3];
    kind: 'mountain' | 'valley';
    angle?: number;
}

/**
 * One state of a fold sequence (see {@link ImportDefinition.foldSteps}):
 * every crease the source states an angle for, in degrees, positive a
 * mountain (the kernel's sign, not FOLD's).
 * @internal
 */
export interface ImportFoldStep {
    title?: string;
    creases: { ends: [Vec3, Vec3]; degrees: number }[];
}

/** @internal */
export interface ImportInstance {
    definition: string;
    /** Column-major 4×4 affine, in the IR's units. */
    transform: number[];
    name?: string;
    /** The source layer of this placement (an {@link ImportLayer} id). */
    layer?: string;
    /**
     * Further layers it is on (ImportLayer ids): an IFC element's
     * presentation layers and classifications beside its class (ADR-128 D7).
     */
    layers?: string[];
}

/**
 * A saved view of the source (a named view), in the IR's units and
 * world frame. It becomes a saved camera.
 * @internal
 */
export interface ImportScene {
    name: string;
    eye: Vec3;
    target: Vec3;
    up: Vec3;
    /** `parallel`: an orthographic view `height` tall (IR units). */
    projection: { kind: 'parallel'; height: number } | { kind: 'perspective'; fovDeg: number };
}

/** @internal */
export interface ImportIR {
    /** Always 1 for now. */
    irVersion: 1;
    units: {
        unit: ImportLengthUnit;
        /** Why the adapter believes it: a tag it read, a convention, … */
        basis: string;
    };
    /** Free-text identity of the source format and version. */
    format: string;
    definitions: ImportDefinition[];
    instances: ImportInstance[];
    /**
     * What the adapter saw and did not load. Feeds ADR-102 D3's "Left
     * out". An adapter that silently drops things cannot be told apart
     * from one that loaded everything; this list is how it says so.
     */
    notLoaded: { what: string; count: number }[];
    /**
     * What the adapter knows about the translation beyond counts: source
     * concepts the kernel has no place for, distinctions it collapses, values
     * it assumed. `notLoaded` entries become `lost` ledger entries on
     * their own; this is for everything else. See `ledger.ts`.
     */
    ledger?: AdapterLedgerEntry[];
    /** The source's saved views, when it has any and the adapter reads them. */
    scenes?: ImportScene[];
    /** The source's layers or tags, parents before children. */
    layers?: ImportLayer[];
}

/** @internal */
export const METERS_PER_UNIT: Readonly<Record<ImportLengthUnit, number>> = METERS_PER_LENGTH_UNIT;

/**
 * The IR unit a file's unit (`meters` in one) is, to rounding; null when
 * it is none of them, and a reader then writes meters with its
 * coordinates scaled.
 * @internal
 */
export function namedLengthUnit(meters: number): ImportLengthUnit | null {
    return LENGTH_UNITS.find((u) => Math.abs(METERS_PER_UNIT[u] - meters) <= UNIT_ZERO * METERS_PER_UNIT[u]) ?? null;
}
