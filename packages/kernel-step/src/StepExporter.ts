/**
 * ADR-114 — the document as a STEP file (ISO 10303-21): AP242 by default,
 * AP214 on request, exact B-rep solids and sheets.
 *
 * The scene graph is written as a STEP assembly (D6): the document is the
 * root product, each Context definition a product written once in its own
 * coordinates, each instance a placed occurrence of it. A placement that
 * scales or mirrors cannot be a STEP placement, so that instance is baked
 * into a part of its own. `structure: 'flat'` writes every solid in world
 * coordinates as one part instead. A Context that a void or a hosted
 * opening cuts is written as its composite, the solid the user sees
 * (re-fitted onto its curved walls once the live re-fit has settled; the
 * caller awaits that, see the format service).
 *
 * Lengths are written in the document's unit (D7); a face's color is a
 * `STYLED_ITEM` on its face.
 *
 * Loaded on first export, off first paint.
 *
 * @module
 */
import { Box3, Matrix4, Vector3 } from '@commonplace-technologies/kernel/step-support';
import { cssColorToSRGB } from '@commonplace-technologies/kernel/step-support';
import { invertMatrix4, matrix4Determinant } from '@commonplace-technologies/kernel/step-support';
import { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { Part21Data, stepList, stepReal, stepString } from '@commonplace-technologies/kernel/step-support';
import { writeBrep, type StepBrepResult } from './StepBrepWriter';
import { StepFaceSources } from './StepFaceSources';
import { PARAM_RESOLUTION } from '@commonplace-technologies/kernel/step-support';
import { STEP_EXPORT_TOLERANCE_FLOOR, STEP_EXPORT_TOLERANCE_REL } from '@commonplace-technologies/kernel/step-support';
import { METERS_PER_LENGTH_UNIT, type LengthUnit } from '@commonplace-technologies/kernel/step-support';
import { libm } from '@commonplace-technologies/kernel/step-support';

/**
 * A length unit a STEP file can state (the document's model units).
 * @internal
 */
export type StepUnits = LengthUnit;

/**
 * A placed Context as the export reads it.
 * @internal
 */
export interface StepInstance {
    id: string;
    definitionId: string;
    name: string;
    matrix: Matrix4;
    updateMatrix(): void;
    /** The `+1` sibling this instance's opening cuts, if any. */
    hostInstanceId?: string;
}

/**
 * A Context as the export reads it: its mesh, whether it is a void
 * (`'-1'`), and what is placed in it.
 * @internal
 */
export interface StepContext {
    id: string;
    name: string;
    sign: string;
    geometry: unknown;
    children: StepInstance[];
    /** The opening this Context cuts in its host when hosted. */
    opening?: unknown;
}

/**
 * The document the export walks, read structurally (ADR-037: the writer
 * does not import the scene). The app's scene graph satisfies it.
 * @internal
 */
export interface StepDocument {
    rootDefinitionId: string;
    getDefinition(id: string): StepContext | undefined;
    /** The Context cut by its voids and hosted openings, when it has any. */
    getComposedAssembly(id: string): {
        mesh: HalfEdgeMesh;
        interiorFaceIds: readonly string[];
        ownership: { foldedInstanceIds: ReadonlySet<string> };
    } | null | undefined;
}

/** @internal */
export type StepSchema = 'ap242' | 'ap214';

/**
 * `assembly`: the scene graph's tree (D6); `flat`: one part in world coordinates.
 * @internal
 */
export type StepStructure = 'assembly' | 'flat';

/** @internal */
export interface StepExportOptions {
    /** The product's name and the file's name. */
    projectName: string;
    author: string;
    /** Part of the output: pin it for a reproducible file. */
    timestamp: Date;
    /** Defaults to AP242 (ADR-114 D2). */
    schema?: StepSchema;
    /** Defaults to `assembly` (ADR-114 D6, Q2). */
    structure?: StepStructure;
    /** The document's unit, which lengths are written in (D7). Defaults to meters. */
    units?: StepUnits | null;
}

/**
 * What was written, for the summary the user sees (ADR-114 D4).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface StepExportSummary {
    /** Closed bodies written. */
    readonly solids: number;
    /** Open bodies written. */
    readonly sheets: number;
    /** Parts (products with geometry), and the occurrences placing them (D6). */
    readonly parts: number;
    /** Occurrences placing the parts. */
    readonly occurrences: number;
    /** Instances scaled or mirrored, each written as a part of its own. */
    readonly baked: number;
    /** Parts written in a context of their own, its uncertainty their largest tolerance (ADR-126 D8). */
    readonly tolerant: number;
    /** `PCURVE`s written for tolerant edges on B-spline faces (ADR-126 D8). */
    readonly pcurves: number;
    /** Surfaces written as `CYLINDRICAL_SURFACE` or `CONICAL_SURFACE` (ADR-134 D3); their faces count among `faces.exact`. */
    readonly analytic: number;
    /** Offset patches written as an `OFFSET_SURFACE` of their C¹ B-spline host, exactly; their faces count among `faces.exact`. */
    readonly offsetSurfaces: number;
    /** The unit lengths are written in. */
    readonly units: StepUnits;
    /** `fitted`: on a surface fitted within the tolerance (D4). */
    readonly faces: {
        /** Faces written on their exact surfaces. */
        readonly exact: number;
        /** Faces written on a surface fitted within the tolerance. */
        readonly fitted: number;
        /** Faces left out. `skipped` gives the reasons. */
        readonly skipped: number;
    };
    /** Edges written, by how their curves were written. */
    readonly edges: {
        /** Edges written on their exact curves. */
        readonly exact: number;
        /** Edges written on a curve fitted within the tolerance. */
        readonly fitted: number;
        /** Edges written as a curve through points sampled along them. */
        readonly sampled: number;
    };
    /** The export tolerance, in meters. */
    readonly tolerance: number;
    /** Largest error of a fitted edge or surface, in meters. */
    readonly worstFit: number;
    /** Skipped faces by reason. */
    readonly skipped: Record<string, number>;
}

/** @internal */
export interface StepExportResult {
    text: string;
    summary: StepExportSummary;
    /**
     * Faces counted in `summary.faces.exact` whose surfaces came from a
     * mesh (`FaceSource.ts`): fitted, with the largest gap in meters, and
     * flat facets; and edges counted in `summary.edges.exact` with such a
     * face on a side.
     */
    sourced: { fitted: number; fittedGap: number; faceted: number; edges: number };
}

const SCHEMAS: Record<StepSchema, { fileSchema: string; context: string; protocol: string; year: number }> = {
    ap242: {
        fileSchema: 'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }',
        context: 'managed model based 3d engineering',
        protocol: 'ap242_managed_model_based_3d_engineering',
        year: 2011,
    },
    ap214: {
        fileSchema: 'AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }',
        context: 'core data for automotive mechanical design processes',
        protocol: 'automotive_design',
        year: 2000,
    },
};

const UNIT_NAMES: Record<StepUnits, string> = { mm: 'millimeters', cm: 'centimeters', m: 'meters', in: 'inches', ft: 'feet' };

/** Meters per document unit. */
const METERS_PER: Readonly<Record<StepUnits, number>> = METERS_PER_LENGTH_UNIT;

/** One mesh to write, and where; `name` is its Context's. */
interface Placement {
    mesh: HalfEdgeMesh;
    world: Matrix4;
    name?: string;
}

/**
 * What a Context contributes on its own: its mesh (its composite when a
 * void or a hosted opening cuts it, which then holds the children it
 * folds), and the children still placed on their own. The rule
 * the scene graph draws by: `−1` children are never placed.
 */
function contentsOf(sg: StepDocument, def: StepContext): { mesh: HalfEdgeMesh | null; children: StepInstance[] } {
    const assembly = def.sign === '+1' && mayBeCut(sg, def) ? sg.getComposedAssembly(def.id) : null;
    const cut = !!assembly && assembly.interiorFaceIds.length > 0;
    const mesh = cut ? assembly.mesh : def.sign === '+1' ? meshOf(def) : null;
    const children = def.children.filter((inst) => {
        const child = sg.getDefinition(inst.definitionId);
        return !!child && child.sign !== '-1' && !(cut && assembly.ownership.foldedInstanceIds.has(inst.id));
    });
    return { mesh: mesh && mesh.faces.size > 0 ? mesh : null, children };
}

/**
 * Whether anything placed in `def` can cut it: a `−1` child, or a child
 * hosted on a sibling with an opening. Only then can its
 * composite hold interior faces, so only then is the composer asked: a
 * Context with neither is written as its own mesh whatever the composite
 * is, and composing it (unioning its shells) would be thrown away.
 */
function mayBeCut(sg: StepDocument, def: StepContext): boolean {
    return def.children.some((inst) => {
        const child = sg.getDefinition(inst.definitionId);
        if (!child) return false;
        return child.sign === '-1' || (!!inst.hostInstanceId && !!child.opening);
    });
}

/** Every mesh under Context `definitionId` placed at `world`, depth first. */
function placementsUnder(sg: StepDocument, definitionId: string, world: Matrix4, visited = new Set<string>()): Placement[] {
    const def = sg.getDefinition(definitionId);
    if (!def || visited.has(definitionId)) return [];
    const { mesh, children } = contentsOf(sg, def);
    const out: Placement[] = mesh ? [{ mesh, world, name: def.name }] : [];
    const next = new Set(visited).add(definitionId);
    for (const inst of children) {
        inst.updateMatrix();
        // Not `push(...xs)`: a Context of many placed instances overflows the call stack.
        for (const p of placementsUnder(sg, inst.definitionId, new Matrix4().multiplyMatrices(world, inst.matrix), next)) out.push(p);
    }
    return out;
}

/**
 * Every mesh the export writes, with its world matrix: what the viewport
 * draws from the model's top level (scene graph).
 * @internal
 */
export function stepPlacements(sg: StepDocument): Placement[] {
    return placementsUnder(sg, sg.rootDefinitionId, new Matrix4());
}

function meshOf(def: StepContext): HalfEdgeMesh | null {
    return def.geometry instanceof HalfEdgeMesh ? def.geometry : null;
}

/**
 * ADR-114 D4 — the export tolerance: `1e-7 ×` the size of what is written,
 * never under 1e-9 m.
 * @internal
 */
export function stepTolerance(placements: readonly Placement[]): number {
    const box = new Box3();
    for (const p of placements) {
        const bb = p.mesh.boundingBox();
        if (!bb) continue;
        box.union(new Box3(bb.min.clone(), bb.max.clone()).applyMatrix4(p.world));
    }
    const size = box.isEmpty() ? 1 : box.getSize(new Vector3()).length();
    return Math.max(STEP_EXPORT_TOLERANCE_REL * size, STEP_EXPORT_TOLERANCE_FLOOR);
}

/**
 * ADR-126 D8 — the largest tolerance on a placement's mesh, in meters as
 * placed: an edge's or a vertex's, times the placement's largest stretch
 * ({@link largestStretch}: how far it can move two points apart).
 * @internal
 */
export function placedTolerance(p: Placement): number {
    let largest = 0;
    for (const h of p.mesh.halfEdges.values()) if (h.tol !== undefined && h.tol > largest) largest = h.tol;
    for (const v of p.mesh.vertices.values()) if (v.tol !== undefined && v.tol > largest) largest = v.tol;
    if (largest === 0) return 0;
    return largest * largestStretch(p.world);
}

/**
 * The largest factor by which the linear part `A` of `m` lengthens a
 * vector: its largest singular value, `√λmax(AᵀA)`. The largest column
 * norm is that only when the columns are orthogonal (a rotation, a mirror,
 * a scale along the axes); a shear stretches some direction between the
 * axes further (`[[1, 1], [0, 1]]`: √2 along the columns, the golden ratio
 * at most). Never less than the largest column norm, so rounding in the
 * eigenvalue cannot make the bound smaller than the old one.
 * @internal
 */
export function largestStretch(m: Matrix4): number {
    const e = m.elements;
    const c0 = [e[0], e[1], e[2]], c1 = [e[4], e[5], e[6]], c2 = [e[8], e[9], e[10]];
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    // G = AᵀA, symmetric positive semidefinite.
    const g00 = dot(c0, c0), g11 = dot(c1, c1), g22 = dot(c2, c2);
    const g01 = dot(c0, c1), g02 = dot(c0, c2), g12 = dot(c1, c2);
    const column = Math.max(g00, g11, g22);
    const off = g01 * g01 + g02 * g02 + g12 * g12;
    if (off === 0) return Math.sqrt(column);
    // The largest eigenvalue of a symmetric 3×3 in closed form (the
    // trigonometric solution of its characteristic cubic).
    const q = (g00 + g11 + g22) / 3;
    const d0 = g00 - q, d1 = g11 - q, d2 = g22 - q;
    const p = Math.sqrt((d0 * d0 + d1 * d1 + d2 * d2 + 2 * off) / 6);
    let lambda = column;
    if (p > 0) {
        const det = d0 * (d1 * d2 - g12 * g12) - g01 * (g01 * d2 - g12 * g02) + g02 * (g01 * g12 - d1 * g02);
        const r = Math.max(-1, Math.min(1, det / (2 * p * p * p)));
        lambda = Math.max(column, q + 2 * p * libm.cos(libm.acos(r) / 3));
    }
    // A Gram matrix's eigenvalue is bounded by its trace; never above it.
    return Math.sqrt(Math.min(lambda, g00 + g11 + g22));
}

/** Is `m` a rotation and a translation, which a STEP placement can be? */
function isRigid(m: Matrix4): boolean {
    const e = m.elements;
    const c = [new Vector3(e[0], e[1], e[2]), new Vector3(e[4], e[5], e[6]), new Vector3(e[8], e[9], e[10])];
    const eps = PARAM_RESOLUTION;
    return c.every((v) => Math.abs(v.length() - 1) < eps)
        && Math.abs(c[0].dot(c[1])) < eps && Math.abs(c[1].dot(c[2])) < eps && Math.abs(c[0].dot(c[2])) < eps
        && matrix4Determinant(m) > 0;
}

/** A product and the representation it is placed by. */
interface Product {
    pd: string;
    /** The definition's `PRODUCT_DEFINITION_SHAPE`. */
    pds: string;
    rep: string;
    /** The representation's origin: the item an occurrence places. */
    origin: string;
}

/** The writer of one file: its contexts, units, products and styles. */
class StepFileWriter {
    readonly data = new Part21Data();
    readonly results: StepBrepResult[] = [];
    readonly summary = { parts: 0, occurrences: 0, baked: 0, tolerant: 0 };
    private readonly ctx: string;
    private readonly app: string;
    private readonly pctx: string;
    private readonly pdc: string;
    /** Meters to file units, applied to every mesh and placement. */
    private readonly toFile: Matrix4;
    private readonly fileTolerance: number;
    /** The units every representation context assigns, and the length unit's name. */
    private readonly units: string;
    private readonly len: string;
    private readonly unitsName: StepUnits;
    /** ADR-126 D8: a tolerant body's context, by its uncertainty (file units). */
    private readonly tolerantContexts = new Map<number, string>();
    private readonly productIds = new Set<string>();
    private readonly styles = new Map<string, string>();
    private readonly faceSources: StepFaceSources;
    private nauo = 0;

    constructor(schema: (typeof SCHEMAS)[StepSchema], units: StepUnits, tolerance: number) {
        const data = this.data;
        const k = METERS_PER[units];
        this.toFile = new Matrix4().makeScale(1 / k, 1 / k, 1 / k);
        this.fileTolerance = tolerance / k;
        const len = this.lengthUnit(units);
        const ang = data.add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
        const sol = data.add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
        this.units = `${len},${ang},${sol}`;
        this.len = len;
        this.unitsName = units;
        this.ctx = this.context(this.fileTolerance);
        this.app = data.add(`APPLICATION_CONTEXT(${stepString(schema.context)})`);
        data.add(`APPLICATION_PROTOCOL_DEFINITION('international standard',${stepString(schema.protocol)},${schema.year},${this.app})`);
        this.pctx = data.add(`PRODUCT_CONTEXT('',${this.app},'mechanical')`);
        this.pdc = data.add(`PRODUCT_DEFINITION_CONTEXT('part definition',${this.app},'design')`);
        this.faceSources = new StepFaceSources(data, this.ctx, len, schema === SCHEMAS.ap214);
    }

    /** A 3D representation context with the units and `uncertainty` (file units). */
    private context(uncertainty: number): string {
        const unc = this.data.add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(${stepReal(uncertainty)}),${this.len},'distance_accuracy_value','confusion accuracy')`);
        return this.data.add(
            `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${unc}))`
            + `GLOBAL_UNIT_ASSIGNED_CONTEXT((${this.units}))REPRESENTATION_CONTEXT('Context','3D Context with UNIT and UNCERTAINTY'))`,
        );
    }

    /**
     * ADR-126 D8 — the context a part's representations are in: the file's,
     * or, when the part carries a tolerance over the file's uncertainty, a
     * context of its own whose uncertainty is the part's largest tolerance
     * (as placed, in file units), so a reader joins its tolerant edges.
     */
    private contextOf(placements: readonly Placement[]): string {
        let largest = 0;
        for (const p of placements) largest = Math.max(largest, placedTolerance(p));
        const own = largest / METERS_PER[this.unitsName];
        if (!(own > this.fileTolerance)) return this.ctx;
        let ctx = this.tolerantContexts.get(own);
        if (!ctx) this.tolerantContexts.set(own, ctx = this.context(own));
        this.summary.tolerant++;
        return ctx;
    }

    /** D7 — SI for metric units, a conversion-based unit for inch and foot. */
    private lengthUnit(units: StepUnits): string {
        const si = (prefix: string) => this.data.add(`(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(${prefix},.METRE.))`);
        if (units === 'm') return si('$');
        if (units === 'mm') return si('.MILLI.');
        if (units === 'cm') return si('.CENTI.');
        const mm = si('.MILLI.');
        const measure = this.data.add(`LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(${stepReal(METERS_PER[units] * 1e3)}),${mm})`);
        const dims = this.data.add('DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.)');
        return this.data.add(`(CONVERSION_BASED_UNIT(${stepString(units === 'in' ? 'INCH' : 'FOOT')},${measure})LENGTH_UNIT()NAMED_UNIT(${dims}))`);
    }

    /** An `AXIS2_PLACEMENT_3D` at `m` (in meters; written in file units), or the origin. */
    private axis(m?: Matrix4): string {
        const f = m ? new Matrix4().multiplyMatrices(this.toFile, m).multiply(invertMatrix4(new Matrix4().copy(this.toFile))) : new Matrix4();
        const o = new Vector3().setFromMatrixPosition(f);
        const z = new Vector3(0, 0, 1).transformDirection(f);
        const x = new Vector3(1, 0, 0).transformDirection(f);
        const vec = (v: Vector3) => `(${stepReal(v.x)},${stepReal(v.y)},${stepReal(v.z)})`;
        return this.data.add(
            `AXIS2_PLACEMENT_3D('',${this.data.add(`CARTESIAN_POINT('',${vec(o)})`)},${this.data.add(`DIRECTION('',${vec(z)})`)},${this.data.add(`DIRECTION('',${vec(x)})`)})`,
        );
    }

    /** Write meshes at placements (in meters) into B-rep entities. */
    private write(placements: readonly Placement[]): StepBrepResult[] {
        const out = placements.map((p) => writeBrep(this.data, p.mesh, {
            matrix: new Matrix4().multiplyMatrices(this.toFile, p.world),
            tolerance: this.fileTolerance,
        }));
        for (const r of out) this.results.push(r);
        return out;
    }

    /** A `PRODUCT` with its definition, shaped by `rep`. */
    private product(name: string, rep: string, origin: string): Product {
        let id = name;
        for (let n = 2; this.productIds.has(id); n++) id = `${name} ${n}`;
        this.productIds.add(id);
        const product = this.data.add(`PRODUCT(${stepString(id)},${stepString(name)},'',(${this.pctx}))`);
        this.data.add(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${product}))`);
        const formation = this.data.add(`PRODUCT_DEFINITION_FORMATION('','',${product})`);
        const pd = this.data.add(`PRODUCT_DEFINITION('design','',${formation},${this.pdc})`);
        const pds = this.data.add(`PRODUCT_DEFINITION_SHAPE('','',${pd})`);
        this.data.add(`SHAPE_DEFINITION_REPRESENTATION(${pds},${rep})`);
        return { pd, pds, rep, origin };
    }

    /**
     * A part: its solids in an advanced B-rep representation, its sheets in
     * a manifold surface one, both related to the part's own when there
     * are both. `null` when nothing was written. `force` writes an empty
     * part (a file with nothing in it still has its product).
     */
    part(name: string, placements: readonly Placement[], force = false): Product | null {
        const results = this.write(placements);
        const solids = results.flatMap((r) => r.solids);
        const sheets = results.flatMap((r) => r.sheets);
        if (solids.length === 0 && sheets.length === 0 && !force) return null;
        const ctx = this.contextOf(placements);
        const nm = stepString(name);
        let brep: { rep: string; origin: string } | null = null;
        let sheet: { rep: string; origin: string } | null = null;
        if (solids.length > 0) {
            const origin = this.axis();
            brep = { origin, rep: this.data.add(`ADVANCED_BREP_SHAPE_REPRESENTATION(${nm},${stepList([origin, ...solids])},${ctx})`) };
        }
        if (sheets.length > 0) {
            const origin = this.axis();
            const model = this.data.add(`SHELL_BASED_SURFACE_MODEL('',${stepList(sheets)})`);
            sheet = { origin, rep: this.data.add(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION(${nm},${stepList([origin, model])},${ctx})`) };
        }
        let top: { rep: string; origin: string };
        if (brep && !sheet) top = brep;
        else if (sheet && !brep) top = sheet;
        else {
            const origin = this.axis();
            top = { origin, rep: this.data.add(`SHAPE_REPRESENTATION(${nm},(${origin}),${ctx})`) };
            for (const sub of [brep, sheet]) if (sub) this.data.add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',${top.rep},${sub.rep})`);
        }
        this.summary.parts++;
        const product = this.product(name, top.rep, top.origin);
        // Where each face's surface came from, as user-defined attributes on its face.
        this.faceSources.part(product.pds, results.flatMap((r) => r.sources.map(({ item, source, sheet: inSheet }) => ({
            item, source, rep: (inSheet ? sheet : brep)!.rep,
        }))));
        return product;
    }

    /** An assembly of `parts`, each placed by its matrix (in meters). */
    assembly(name: string, parts: readonly { product: Product; matrix: Matrix4; name: string }[]): Product {
        const origin = this.axis();
        const axes = parts.map((p) => this.axis(p.matrix));
        const rep = this.data.add(`SHAPE_REPRESENTATION(${stepString(name)},${stepList([origin, ...axes])},${this.ctx})`);
        const self = this.product(name, rep, origin);
        parts.forEach((p, i) => {
            const nauo = this.data.add(
                `NEXT_ASSEMBLY_USAGE_OCCURRENCE(${stepString(String(++this.nauo))},${stepString(p.name)},'',${self.pd},${p.product.pd},$)`,
            );
            const pds = this.data.add(`PRODUCT_DEFINITION_SHAPE('Placement','Placement of an item',${nauo})`);
            const idt = this.data.add(`ITEM_DEFINED_TRANSFORMATION('','',${p.product.origin},${axes[i]})`);
            const rel = this.data.add(
                `(REPRESENTATION_RELATIONSHIP('','',${p.product.rep},${rep})REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${idt})SHAPE_REPRESENTATION_RELATIONSHIP())`,
            );
            this.data.add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${rel},${pds})`);
            this.summary.occurrences++;
        });
        return self;
    }

    /** D7 — every colored face as a `STYLED_ITEM`, in one presentation representation. */
    finishStyles(): void {
        const items: string[] = [];
        for (const r of this.results) {
            for (const { item, color } of r.styled) items.push(this.data.add(`STYLED_ITEM('color',(${this.style(color)}),${item})`));
        }
        if (items.length > 0) this.data.add(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',${stepList(items)},${this.ctx})`);
    }

    /** The presentation style of one color, written once. */
    private style(css: string): string {
        // An unreadable color reads as white.
        const rgb = cssColorToSRGB(css);
        // On the 8-bit grid a CSS color is authored on.
        const key = [rgb.r, rgb.g, rgb.b].map((x) => stepReal(Math.round(x * 255) / 255)).join(',');
        const hit = this.styles.get(key);
        if (hit) return hit;
        const d = this.data;
        const color = d.add(`COLOUR_RGB('',${key})`);
        const fill = d.add(`FILL_AREA_STYLE('',(${d.add(`FILL_AREA_STYLE_COLOUR('',${color})`)}))`);
        const side = d.add(`SURFACE_SIDE_STYLE('',(${d.add(`SURFACE_STYLE_FILL_AREA(${fill})`)}))`);
        const id = d.add(`PRESENTATION_STYLE_ASSIGNMENT((${d.add(`SURFACE_STYLE_USAGE(.BOTH.,${side})`)}))`);
        this.styles.set(key, id);
        return id;
    }
}

/**
 * Write the scene graph as STEP.
 * @internal
 */
export function exportStep(sg: StepDocument, options: StepExportOptions): StepExportResult {
    const name = options.projectName || 'Model';
    const all = stepPlacements(sg);
    if ((options.structure ?? 'assembly') === 'flat') return finish(options, all, (w) => w.part(name, all, true));
    return finish(options, all, (w) => {
        const products = new Map<string, Product | null>();
        /** Context `definitionId`'s product: a part, or an assembly of its parts and children. */
        const productOf = (definitionId: string, label: string, visited: Set<string>): Product | null => {
            if (products.has(definitionId)) return products.get(definitionId)!;
            const def = sg.getDefinition(definitionId);
            if (!def || visited.has(definitionId)) return null;
            const next = new Set(visited).add(definitionId);
            const { mesh, children } = contentsOf(sg, def);
            const own = mesh ? w.part(label, [{ mesh, world: new Matrix4() }]) : null;
            const parts: { product: Product; matrix: Matrix4; name: string }[] = [];
            if (own) parts.push({ product: own, matrix: new Matrix4(), name: label });
            for (const inst of children) {
                inst.updateMatrix();
                const childName = sg.getDefinition(inst.definitionId)?.name || inst.name;
                if (isRigid(inst.matrix)) {
                    const child = productOf(inst.definitionId, childName, next);
                    if (child) parts.push({ product: child, matrix: inst.matrix.clone(), name: inst.name || childName });
                } else {
                    // D6 — a scaled or mirrored instance, baked into a part of its own.
                    const baked = w.part(childName, placementsUnder(sg, inst.definitionId, inst.matrix, next));
                    if (baked) {
                        w.summary.baked++;
                        parts.push({ product: baked, matrix: new Matrix4(), name: inst.name || childName });
                    }
                }
            }
            const out = children.length === 0 ? own : parts.length > 0 ? w.assembly(label, parts) : null;
            products.set(definitionId, out);
            return out;
        };
        return productOf(sg.rootDefinitionId, name, new Set()) ?? w.part(name, [], true);
    });
}

/**
 * Write meshes at world placements as one STEP part.
 * @internal
 */
export function exportPlacements(placements: readonly Placement[], options: StepExportOptions): StepExportResult {
    return finish(options, placements, (w) => w.part(options.projectName || 'Model', placements, true));
}

function finish(
    options: StepExportOptions,
    placements: readonly Placement[],
    build: (w: StepFileWriter) => Product | null,
): StepExportResult {
    const schema = SCHEMAS[options.schema ?? 'ap242'];
    const units = options.units ?? 'm';
    const tolerance = stepTolerance(placements);
    const w = new StepFileWriter(schema, units, tolerance);
    build(w);
    w.finishStyles();

    const results = w.results;
    const k = METERS_PER[units];
    const skipped: Record<string, number> = {};
    for (const r of results) for (const [key, v] of r.skipped) skipped[key] = (skipped[key] ?? 0) + v;
    const sum = (f: (r: StepBrepResult) => number) => results.reduce((s, r) => s + f(r), 0);
    const summary: StepExportSummary = {
        solids: sum((r) => r.solids.length),
        sheets: sum((r) => r.sheets.length),
        ...w.summary,
        units,
        faces: { exact: sum((r) => r.faces.exact), fitted: sum((r) => r.faces.fitted), skipped: sum((r) => r.faces.skipped) },
        edges: { exact: sum((r) => r.edges.exact), fitted: sum((r) => r.edges.fitted), sampled: sum((r) => r.edges.sampled) },
        tolerance,
        pcurves: sum((r) => r.pcurves),
        analytic: sum((r) => r.analytic),
        offsetSurfaces: sum((r) => r.offsetSurfaces),
        worstFit: results.reduce((m, r) => Math.max(m, r.worstFit), 0) * k,
        skipped,
    };

    const name = options.projectName || 'Model';
    const text = w.data.file({
        schema: schema.fileSchema,
        description: 'Commonplace kernel B-rep',
        name: `${name}.step`,
        timestamp: options.timestamp,
        author: options.author,
    });
    const sourced = {
        fitted: sum((r) => r.sourced.fitted),
        fittedGap: results.reduce((m, r) => Math.max(m, r.sourced.fittedGap), 0) * k,
        faceted: sum((r) => r.sourced.faceted),
        edges: sum((r) => r.sourced.edges),
    };
    return { text, summary, sourced };
}

/**
 * The summary as one line for the command history.
 * @internal
 */
export function describeStepSummary(s: StepExportSummary): string {
    const parts = [
        `${s.solids} solid${s.solids === 1 ? '' : 's'}`,
        ...(s.sheets > 0 ? [`${s.sheets} sheet${s.sheets === 1 ? '' : 's'}`] : []),
        `${s.faces.exact + s.faces.fitted} face${s.faces.exact + s.faces.fitted === 1 ? '' : 's'}`,
    ];
    if (s.occurrences > 0) parts.push(`an assembly of ${s.parts} part${s.parts === 1 ? '' : 's'}`);
    let line = `STEP export: ${parts.join(', ')}, in ${UNIT_NAMES[s.units]}.`;
    if (s.baked > 0) {
        line += ` ${s.baked} scaled or mirrored cop${s.baked === 1 ? 'y' : 'ies'} written as ${s.baked === 1 ? 'its' : 'their'} own part${s.baked === 1 ? '' : 's'}.`;
    }
    if (s.tolerant > 0) {
        line += ` ${s.tolerant} part${s.tolerant === 1 ? '' : 's'} with imported tolerant edges written with ${s.tolerant === 1 ? 'its' : 'their'} largest tolerance as uncertainty.`;
    }
    const fittedEdges = s.edges.fitted + s.edges.sampled;
    const fitted = [
        ...(s.faces.fitted > 0 ? [`${s.faces.fitted} surface${s.faces.fitted === 1 ? '' : 's'}`] : []),
        ...(fittedEdges > 0 ? [`${fittedEdges} curved edge${fittedEdges === 1 ? '' : 's'}`] : []),
    ];
    if (fitted.length > 0) {
        line += ` ${fitted.join(' and ')} with no exact form fitted`
            + (s.faces.fitted + s.edges.fitted > 0 ? ` within ${s.worstFit.toPrecision(2)} m` : '') + '.';
    }
    if (s.faces.skipped > 0) {
        const why = Object.entries(s.skipped).map(([k, v]) => `${v} × ${k}`).join('; ');
        line += ` ${s.faces.skipped} face${s.faces.skipped === 1 ? '' : 's'} not written (${why}).`;
    }
    return line;
}
