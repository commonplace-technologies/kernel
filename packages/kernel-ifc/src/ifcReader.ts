/**
 * An IFC file (IFC2X3, IFC4, IFC4X3) as the import IR: each building
 * element with a body becomes a definition in its own frame, placed once
 * where its local placement chain puts it. Extrusions come in as exact
 * shells; faceted B-reps, surface models and face sets as polygons.
 * Openings (`IfcRelVoidsElement`) and Boolean clippings are not applied
 * here: each cutting solid is a definition of its own, in the frame of
 * what it cuts, listed in `cuts` for the kernel's Boolean to subtract
 * once both are built (`ifcBodies.ts`).
 *
 * The reader refuses what it does not read, item by item, with a reason
 * (`stats.refused`); it never approximates a solid it cannot read.
 * @internal
 */
import { METERS_PER_UNIT, namedLengthUnit, type ImportDefinition, type ImportFace, type ImportInstance, type ImportIR, type ImportLengthUnit, type ImportShell } from '@commonplace-technologies/kernel/step-support';
import type { AdapterLedgerEntry } from '@commonplace-technologies/kernel/step-support';
import { readStepFile, type StepEntity, type StepFile, type StepValue } from '@commonplace-technologies/kernel/step-support';
import { ifcClassName } from './ifcClasses';
import { apply, IDENTITY, IfcModel, IfcUnsupported, ifcUnits, invertAffine, isFalse, listOf, mul, num, refId, str, unit, type Mat4, type V3 } from './ifcModel';
import { hasBez, IfcProfiles } from './ifcProfile';
import { IfcGrids } from './ifcGridPlacement';
import { IfcRuleLog, isGlobalId, OFFICIAL_SCHEMAS, type IfcRuleCode } from './ifcRules';
import { IfcDirectrix, type AreaSweep, type CurveSet, type SweptDisk } from './ifcSweptDisk';
import { IfcLinearPlacements } from './ifcLinearPlacement';
import { alignmentOfNoLength, IfcAlignmentCurves } from './ifcAlignmentCurve';
import { sectionedShells } from './ifcSectioned';
import { alignmentSweepShells, sweepsAlongAlignment } from './ifcAlignmentSweep';
import { alignmentAxis, alignmentWire } from './ifcAlignmentWires';
import { IfcSelection, type IfcSelect } from './ifcSelect';
import { CSG_PRIMITIVES, loopPieces, reachesAxis, readCsgPrimitive, revolvedTurn, type IfcTurned } from './ifcCsg';
import { holdsAdvancedFaces, readAdvancedBrep } from './ifcAdvancedBrep';
import { boxFaces, extrusionShell, IfcFacets, outward, revolutionShell, shellUse } from './ifcSolids';
import { RESOLUTION_REL, UNIT_ZERO } from '@commonplace-technologies/kernel/step-support';
import { IFC_LENGTH_FLOOR } from '@commonplace-technologies/kernel/step-support';
import { hypot2, hypot3 } from '@commonplace-technologies/kernel/step-support';
import type { Writable } from '@commonplace-technologies/kernel/step-support';
import { say, sentences } from '@commonplace-technologies/kernel/step-support';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/**
 * What the reader found and did, for the ledger and the corpus.
 * @internal
 */
export interface IfcStats {
    /** Elements with a body read. */
    readonly elements: number;
    /** Elements with a body the reader could not read. */
    readonly elementsWithoutBody: number;
    /** Areas extruded along a direction. */
    readonly extrusions: number;
    /** Extrusions whose profile has arcs. */
    readonly extrusionArcs: number;
    /** Areas revolved about an axis. */
    readonly revolutions: number;
    /** Swept disks (bars, pipes): read here, swept by the kernel after the build. */
    readonly sweptDisks: number;
    /** Areas swept along a directrix (`IfcFixedReferenceSweptAreaSolid`, `IfcSurfaceCurveSweptAreaSolid`). */
    readonly areaSweeps: number;
    /** CSG primitives (block, pyramid, cylinder, cone, sphere); a cone and a sphere are turned by the kernel after the build. */
    readonly csgPrimitives: number;
    /** Advanced B-reps, read by the STEP reader's B-rep code. */
    readonly advancedBreps: number;
    /** Faceted B-reps. */
    readonly facetedBreps: number;
    /** Surface models (shell-based and face-based). */
    readonly surfaceModels: number;
    /** Triangulated and polygonal face sets. */
    readonly faceSets: number;
    /** Terrain triangles the file marks as holes or voids, left out as it says. */
    readonly terrainHoles: number;
    /** Triangles of face sets and terrains left out because they name points the file does not hold. */
    readonly trianglesMissingPoints: number;
    /** Breakline edges of terrains, kept. */
    readonly breaklines: number;
    /** Curve sets read as wires and points (`IfcGeometricSet`, `IfcGeometricCurveSet`). */
    readonly curveSets: number;
    /** Alignments whose axis was read as a wire. */
    readonly alignments: number;
    /** Sectioned solids and surfaces read (`IfcSectionedSolidHorizontal`, `IfcSectionedSurface`). */
    readonly sectioned: number;
    /** Cubic pieces fitted to spirals and graded runs in alignments. */
    readonly fittedCurvePieces: number;
    /** Alignment segments whose start the file leaves out, worked out from the curvature of the segment before. */
    readonly inferredSegmentStarts: number;
    /** Mapped items: shared representations placed again. */
    readonly mappedItems: number;
    /** Items not read, by entity and reason. */
    readonly refused: Record<string, number>;
    /** Openings found. Each is cut after the build. */
    readonly openings: number;
    /** Clippings found. Each is cut after the build. */
    readonly clippings: number;
    /** Elements left out by class (spaces, openings themselves, annotations…). */
    readonly skipped: Record<string, number>;
    /** Elements left out because the caller's selection did not choose them. */
    readonly unselected: number;
    /**
     * Breaks of buildingSMART's normative rules met while reading, by rule
     * code (`GEM111`…), each read as `IFC_RULES[code].taken` says.
     */
    readonly rules: Partial<Record<IfcRuleCode, number>>;
}

/**
 * One element read.
 * @internal
 */
export interface IfcElementInfo {
    /** The expression id of the element (`#id`). */
    step: number;
    globalId: string;
    ifcClass: string;
    name: string;
    /** The definitions that hold its body: its plain items, then each clipped item. */
    definitions: string[];
    /** Why parts of its body were not read, one entry per item (none when all were). */
    refused: string[];
}

/**
 * One cut to make after the build: `cutter` subtracted from `host` (both definition ids, the cutter in the host's frame).
 * @internal
 */
export interface IfcCut {
    host: string;
    cutter: string;
    kind: 'opening' | 'clipping';
    /** The Boolean a clipping makes with its host: a difference unless it says otherwise. */
    op?: 'union' | 'intersection';
}

/**
 * The swept disks of one definition (`id`), built after the rest with the
 * kernel's path sweep and joined to what the IR builds for it, if
 * anything; `transform` places them where the IR holds no instance.
 * @internal
 */
export interface IfcSweeps {
    id: string;
    transform: Mat4;
    disks: (SweptDisk | IfcTurned | AreaSweep | CurveSet)[];
}

/**
 * What {@link readIfc} read.
 * @internal
 */
export interface IfcRead {
    ir: ImportIR;
    elements: IfcElementInfo[];
    cuts: IfcCut[];
    sweeps: IfcSweeps[];
    /** The file's precision in the IR's units (0 when it states none). */
    absoluteTolerance: number;
    schema: string;
    stats: IfcStats;
}

/** Classes whose bodies are not building elements: left out, counted. */
const SKIPPED = new Set([
    'IFCOPENINGELEMENT', 'IFCOPENINGSTANDARDCASE', 'IFCSPACE', 'IFCANNOTATION', 'IFCGRID', 'IFCVIRTUALELEMENT',
    'IFCSTRUCTURALCURVEMEMBER', 'IFCSTRUCTURALSURFACEMEMBER', 'IFCSTRUCTURALPOINTCONNECTION', 'IFCSTRUCTURALCURVECONNECTION',
    'IFCSPATIALZONE', 'IFCEXTERNALSPATIALELEMENT',
]);

/** Spatial structure and context classes: what an element is in, not an element. */
const SPATIAL = /^IFC(PROJECT|PROJECTLIBRARY|SITE|BUILDING|BUILDINGSTOREY|SPACE|FACILITY\w*|BRIDGE\w*|ROAD\w*|RAILWAY\w*|MARINEFACILITY|TUNNEL\w*|SPATIALZONE|EXTERNALSPATIALELEMENT|ZONE)$/;

/** Representation types the reader looks in for a body. */
const BODY_IDS = new Set(['BODY', 'FACETATION']);

/** Why an element with a shape but no body representation has no bodies. */
const NO_BODY = 'no Body or Facetation representation';

/** Elements past this count are left out: a guard against a file that names a billion. */
const MAX_ELEMENTS = 500_000;

/** A part of an element's body in the IR. */
/**
 * How deep body items may nest (Booleans, CSG trees, mapped items): writers chain one difference per opening, 30 deep
 * in the wild, and a file that refers to itself must still stop.
 */
const MAX_ITEM_DEPTH = 1024;

/** A body read: its faces, shells and sweeps; as a Boolean's second operand, how it combines (`op`, else a difference) and, when that operand is itself a Boolean, the operands made with it first (`inner`, in order). */
interface Part { shells: ImportShell[]; faces: ImportFace[]; sweeps: (SweptDisk | IfcTurned | AreaSweep | CurveSet)[]; op?: 'union' | 'intersection'; inner?: Part[] }

/** A part with nothing in it. */
const emptyPart = (): Part => ({ shells: [], faces: [], sweeps: [] });

/** Whether a part holds any body. */
const holds = (p: Part): boolean => p.shells.length > 0 || p.faces.length > 0 || p.sweeps.length > 0;

/**
 * Read an IFC file into the import IR (see the module comment). Throws a
 * `StepParseError` when the text is not an ISO 10303-21 file.
 * @internal
 */
export function readIfc(bytes: Uint8Array): IfcRead {
    const file = readStepFile(new TextDecoder().decode(bytes), { keep: false });
    return readIfcFile(file);
}

/**
 * {@link readIfc} on a file already indexed.
 * @internal
 */
export function readIfcFile(file: StepFile, select?: IfcSelect): IfcRead {
    const schema = file.schemas.find((s) => s.startsWith('IFC')) ?? '';
    const rules = new IfcRuleLog();
    if (!OFFICIAL_SCHEMAS.has(schema.toUpperCase())) rules.note('IFC101');
    if (!file.ofType('IFCGEOMETRICREPRESENTATIONCONTEXT').length) rules.note('GEM051');
    const { meters, radians, precision, basis } = ifcUnits(file, rules);
    const named = namedLengthUnit(meters);
    const unitName: ImportLengthUnit = named ?? 'm';
    const scale = named ? 1 : meters;
    const tol = precision * scale;
    // Points closer than this are one point, and shorter pieces are dropped: the file's own precision, or a micron.
    const eps = Math.max(tol, IFC_LENGTH_FLOOR / (named ? METERS_PER_UNIT[named] : 1));
    const g = new IfcModel(file, scale, radians, eps, rules);
    const selection = select ? new IfcSelection(file, select) : null;
    /** Meters in one unit of the IR. */
    const irMeters = named ? METERS_PER_UNIT[named] : 1;
    const profiles = new IfcProfiles(g, eps);
    const grids = new IfcGrids(g, profiles, eps);
    g.grids = (e, placement) => grids.placement(e, placement);
    const directrices = new IfcDirectrix(g, eps);
    const alignmentCurves = new IfcAlignmentCurves(g, (e) => directrices.pieces(e));
    const linear = new IfcLinearPlacements(g, alignmentCurves);
    g.linear = (e, placement) => linear.placement(e, placement);
    const stats: Writable<IfcStats> = {
        elements: 0, elementsWithoutBody: 0, extrusions: 0, extrusionArcs: 0, revolutions: 0, sweptDisks: 0, areaSweeps: 0, csgPrimitives: 0, advancedBreps: 0, facetedBreps: 0, surfaceModels: 0, faceSets: 0, terrainHoles: 0, trianglesMissingPoints: 0, breaklines: 0, curveSets: 0, alignments: 0, sectioned: 0, fittedCurvePieces: 0, inferredSegmentStarts: 0, mappedItems: 0,
        refused: {}, openings: 0, clippings: 0, skipped: {}, unselected: 0, rules: rules.counts,
    };
    const refuse = (e: unknown, fallback: string): string => {
        const why = e instanceof IfcUnsupported ? `${ifcClassName(e.entity)}: ${e.why}` : `${fallback}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`;
        stats.refused[why] = (stats.refused[why] ?? 0) + 1;
        return why;
    };

    /** A body item (and, through a mapped item, the items it maps) into `part`, its points through `m`. */
    /** Where an item a mapped item holds is reported when refused: the element being read (an opening's, nowhere). */
    let mappedRefused: string[] = [];
    const readItem = (item: StepEntity, m: Mat4, part: Part, clipped: { part: Part; cutters: Part[] }[], depth = 0): void => {
        if (depth > MAX_ITEM_DEPTH) throw new IfcUnsupported(item.type, sentences(say('ifc-why.items-nested-too-deep', { depth: MAX_ITEM_DEPTH })));
        const a = item.args;
        switch (item.type) {
            case 'IFCEXTRUDEDAREASOLID': {
                // (SweptArea, Position, ExtrudedDirection, Depth)
                // A composite profile: each of its pieces extruded, a solid each (they touch at most).
                const pieces = profiles.pieces(g.entity(a[0], item.type));
                const at = mul(m, g.axis2(a[1]));
                const d = unit(g.direction(a[2]), item.type);
                const depthLen = (num(a[3]) ?? NaN) * scale;
                if (!(depthLen > 0)) throw new IfcUnsupported(item.type, sentences(say('ifc-why.depth-not-positive')));
                for (const profile of pieces) part.shells.push(extrusionShell(profile, [d[0] * depthLen, d[1] * depthLen, d[2] * depthLen], at));
                stats.extrusions++;
                if (pieces.some((profile) => [profile.outer, ...profile.holes].some((l) => l.some((s) => s.arc)))) stats.extrusionArcs++;
                return;
            }
            case 'IFCEXTRUDEDAREASOLIDTAPERED': {
                // (SweptArea, Position, ExtrudedDirection, Depth, EndSweptArea): the sides run from the start profile to the end one.
                const pieces = profiles.pieces(g.entity(a[0], item.type));
                const ends = profiles.pieces(g.entity(a[4], item.type));
                if (ends.length !== pieces.length) throw new IfcUnsupported(item.type, sentences(say('ifc-why.end-profile-not-start-profile')));
                const at = mul(m, g.axis2(a[1]));
                const d = unit(g.direction(a[2]), item.type);
                const depthLen = (num(a[3]) ?? NaN) * scale;
                if (!(depthLen > 0)) throw new IfcUnsupported(item.type, sentences(say('ifc-why.depth-not-positive')));
                pieces.forEach((profile, i) => part.shells.push(extrusionShell(profile, [d[0] * depthLen, d[1] * depthLen, d[2] * depthLen], at, ends[i])));
                stats.extrusions++;
                return;
            }
            case 'IFCREVOLVEDAREASOLID': {
                // (SweptArea, Position, Axis: IfcAxis1Placement(Location, Axis), Angle)
                const pieces = profiles.pieces(g.entity(a[0], item.type));
                const at = mul(m, g.axis2(a[1]));
                const ax = g.entity(a[2], item.type);
                const origin = g.point(ax.args[0]);
                const dir = g.maybe(ax.args[1]) ? g.direction(ax.args[1]) : [0, 0, 1] as V3;
                const angle = (num(a[3]) ?? NaN) * g.radians;
                for (const profile of pieces) {
                    // A profile with an arc (a torus), or one reaching its axis, is turned by the kernel's revolve after the build.
                    const loops = [profile.outer, ...profile.holes];
                    if (loops.some((l) => l.some((seg) => seg.arc || seg.bez)) || reachesAxis(loops, origin, dir)) part.sweeps.push(revolvedTurn(profile, origin, dir, angle, at));
                    else part.shells.push(revolutionShell(profile, origin, dir, angle, at));
                }
                stats.revolutions++;
                return;
            }
            case 'IFCFACETEDBREP':
            case 'IFCFACETEDBREPWITHVOIDS': {
                // (Outer) / (Outer, Voids)
                const shell = new IfcFacets(g).topoShell(a[0], m);
                const use = shellUse(shell);
                if (!use.twiceEachWay) rules.note('GEM001');
                if (use.pieces > 1) rules.note('BRP002');
                stats.facetedBreps++;
                const voids = item.type === 'IFCFACETEDBREPWITHVOIDS' ? listOf(a[1]) : [];
                if (!voids.length) { part.shells.push(shell); return; }
                // Each void a closed shell inside the outer one: the solid it bounds cut from the outer solid by the exact Boolean.
                const outer = emptyPart();
                outer.shells.push(shell);
                clipped.push({ part: outer, cutters: voids.map((v) => ({ ...emptyPart(), shells: [new IfcFacets(g).topoShell(v, m)] })) });
                return;
            }
            case 'IFCFACEBASEDSURFACEMODEL':
            case 'IFCSHELLBASEDSURFACEMODEL': {
                // (FbsmFaces) / (SbsmBoundary)
                if (holdsAdvancedFaces(file, item)) {
                    pushAll(part.shells, readAdvancedBrep(file, item, m, scale, g.radians, eps));
                    stats.advancedBreps++;
                    return;
                }
                const facets = new IfcFacets(g);
                for (const s of listOf(a[0])) {
                    const shell = facets.topoShell(s, m);
                    if (shellUse(shell).pieces > 1) rules.note('BRP002');
                    part.shells.push(shell);
                }
                stats.surfaceModels++;
                return;
            }
            case 'IFCTRIANGULATEDFACESET': {
                const set = new IfcFacets(g).triangulated(item, m);
                pushAll(part.faces, set.faces);
                stats.faceSets++;
                stats.trianglesMissingPoints += set.missing;
                return;
            }
            case 'IFCTRIANGULATEDIRREGULARNETWORK': {
                const tin = new IfcFacets(g).tin(item, m);
                pushAll(part.faces, tin.faces);
                stats.faceSets++;
                stats.terrainHoles += tin.holes;
                stats.breaklines += tin.breaklines;
                stats.trianglesMissingPoints += tin.missing;
                return;
            }
            case 'IFCPOLYGONALFACESET':
                pushAll(part.faces, new IfcFacets(g).polygonal(item, m));
                stats.faceSets++;
                return;
            case 'IFCMAPPEDITEM': {
                // (MappingSource: IfcRepresentationMap(MappingOrigin, MappedRepresentation), MappingTarget)
                const map = g.entity(a[0], item.type);
                const origin = g.axis2(map.args[0]);
                const target = g.operator3d(a[1]);
                const rep = g.entity(map.args[1], map.type);
                const inner = mul(m, mul(target, invertAffine(origin)));
                stats.mappedItems++;
                for (const it of listOf(rep.args[3])) {
                    try { readItem(g.entity(it, rep.type), inner, part, clipped, depth + 1); } catch (e) { mappedRefused.push(refuse(e, 'IfcMappedItem')); }
                }
                return;
            }
            case 'IFCBOOLEANCLIPPINGRESULT':
            case 'IFCBOOLEANRESULT': {
                // (Operator, FirstOperand, SecondOperand)
                const op = a[0]?.k === 'enum' ? a[0].v : '';
                if (op !== 'DIFFERENCE' && op !== 'UNION' && op !== 'INTERSECTION') throw new IfcUnsupported(item.type, sentences(say('ifc-why.boolean-operator', { op: op || 'missing' })));
                if (op !== 'DIFFERENCE' && item.type === 'IFCBOOLEANCLIPPINGRESULT') throw new IfcUnsupported(item.type, sentences(say('ifc-why.clipping-not-difference')));
                const first = emptyPart();
                const inner: { part: Part; cutters: Part[] }[] = [];
                readItem(g.entity(a[1], item.type), m, first, inner, depth + 1);
                // A difference of a difference: the cuts are made one after the other, on the innermost body.
                const empty = !holds(first);
                if (inner.length > 1 || (inner.length && !empty)) throw new IfcUnsupported(item.type, sentences(say('ifc-why.boolean-whose-first-operand-holds')));
                const base = inner.length ? inner[0] : { part: first, cutters: [] as Part[] };
                const second = g.entity(a[2], item.type);
                if (op !== 'DIFFERENCE' && /HALFSPACE/.test(second.type)) throw new IfcUnsupported(second.type, sentences(say('ifc-why.half-space-in', { op })));
                const cutter = op === 'DIFFERENCE' ? readCutter(second, m, base.part, depth + 1) : { ...readCutter(second, m, base.part, depth + 1), op: op === 'UNION' ? 'union' as const : 'intersection' as const };
                clipped.push({ part: base.part, cutters: [...base.cutters, cutter] });
                stats.clippings++;
                return;
            }
            case 'IFCGEOMETRICSET':
            case 'IFCGEOMETRICCURVESET':
                // Curves and points (terrain contours, survey points): the kernel's detached wires and point marks.
                part.sweeps.push(directrices.curveSet(item, m, (err, what) => mappedRefused.push(refuse(err, what))));
                stats.curveSets++;
                return;
            case 'IFCSECTIONEDSOLIDHORIZONTAL':
            case 'IFCSECTIONEDSURFACE': {
                const { shells, fitted } = sectionedShells(g, profiles, alignmentCurves, item, m, eps);
                pushAll(part.shells, shells);
                stats.sectioned++;
                stats.fittedCurvePieces += fitted;
                return;
            }
            case 'IFCSWEPTDISKSOLID':
            case 'IFCSWEPTDISKSOLIDPOLYGONAL':
                part.sweeps.push(directrices.sweptDisk(item, m));
                stats.sweptDisks++;
                return;
            case 'IFCFIXEDREFERENCESWEPTAREASOLID':
            case 'IFCDIRECTRIXDERIVEDREFERENCESWEPTAREASOLID':
            case 'IFCSURFACECURVESWEPTAREASOLID': {
                // (SweptArea, Position, Directrix, StartParam, EndParam, FixedReference | ReferenceSurface)
                if (sweepsAlongAlignment(g, item)) {
                    const { shells, fitted } = alignmentSweepShells(g, profiles, alignmentCurves, item, m, eps);
                    pushAll(part.shells, shells);
                    stats.areaSweeps++;
                    stats.fittedCurvePieces += fitted;
                    return;
                }
                for (const profile of profiles.pieces(g.entity(a[0], item.type))) {
                    if (hasBez([profile.outer, ...profile.holes])) throw new IfcUnsupported(item.type, sentences(say('ifc-why.profile-curved-other-than-circle-2')));
                    part.sweeps.push(directrices.areaSweep(item, profile, m, loopPieces));
                }
                stats.areaSweeps++;
                return;
            }
            case 'IFCADVANCEDBREP':
            case 'IFCADVANCEDBREPWITHVOIDS':
                // Read by the STEP reader's B-rep code: its faces exact on their planes, quadrics and B-spline surfaces.
                pushAll(part.shells, readAdvancedBrep(file, item, m, scale, g.radians, eps));
                stats.advancedBreps++;
                return;
            case 'IFCCSGSOLID':
                // (TreeRootExpression): a Boolean tree or one primitive.
                readItem(g.entity(a[0], item.type), m, part, clipped, depth + 1);
                return;
            default:
                if (CSG_PRIMITIVES.has(item.type)) {
                    readCsgPrimitive(g, item, m, part, (t) => part.sweeps.push(t));
                    stats.csgPrimitives++;
                    return;
                }
                throw new IfcUnsupported(item.type, sentences(say('ifc-why.body-kind-not-read')));
        }
    };

    /** A Boolean's second operand as a solid to subtract: a solid item, or a half-space bounded to beyond what it cuts. */
    const readCutter = (e: StepEntity, m: Mat4, cut: Part, depth: number): Part => {
        if (e.type === 'IFCHALFSPACESOLID' || e.type === 'IFCBOXEDHALFSPACE' || e.type === 'IFCPOLYGONALBOUNDEDHALFSPACE') {
            return halfSpaceCutter(g, e, m, cut);
        }
        const out = emptyPart();
        const nested: { part: Part; cutters: Part[] }[] = [];
        readItem(e, m, out, nested, depth);
        // An operand that is itself a Boolean: its own result is made first, then used.
        if (!nested.length) return out;
        if (nested.length > 1 || holds(out)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.boolean-operand-holds-several-bodies')));
        return { ...nested[0].part, inner: nested[0].cutters };
    };

    // Openings by host, and the opening elements themselves.
    const openingsOf = new Map<number, number[]>();
    for (const rel of file.ofType('IFCRELVOIDSELEMENT')) {
        // (GlobalId, OwnerHistory, Name, Description, RelatingBuildingElement, RelatedOpeningElement)
        const host = refId(rel.args[4]), opening = refId(rel.args[5]);
        if (host === null || opening === null) continue;
        openingsOf.set(host, [...(openingsOf.get(host) ?? []), opening]);
    }
    // An element's parts (IfcRelAggregates): an opening in an element cuts its parts too, as in an elemented wall whose panels carry the bodies.
    const parentOf = new Map<number, number>();
    for (const rel of file.ofType('IFCRELAGGREGATES')) {
        // (GlobalId, OwnerHistory, Name, Description, RelatingObject, RelatedObjects)
        const whole = refId(rel.args[4]);
        if (whole === null) continue;
        for (const r of listOf(rel.args[5])) {
            const part = refId(r);
            if (part !== null && !parentOf.has(part)) {
                parentOf.set(part, whole);
                // OJP001 (IFC2X3, IFC4): a part of an element is placed relative to the element.
                const w = file.get(whole), p = file.get(part);
                const wp = w && g.maybe(w.args[5]), pp = p && g.maybe(p.args[5]);
                if (!schema.startsWith('IFC4X3') && w && p && !SPATIAL.test(w.type) && !SPATIAL.test(p.type)
                    && wp?.type === 'IFCLOCALPLACEMENT' && pp?.type === 'IFCLOCALPLACEMENT' && refId(pp.args[0]) !== wp.id) rules.note('OJP001');
            }
        }
    }
    /** The openings in an element and in every element it is a part of. */
    const openingsFor = (id: number): number[] => {
        const out: number[] = [];
        const seen = new Set<number>();
        for (let at: number | undefined = id; at !== undefined && !seen.has(at); at = parentOf.get(at)) {
            seen.add(at);
            pushAll(out, (openingsOf.get(at) ?? []));
        }
        return out;
    };

    const bodyItems = (product: StepEntity): StepEntity[] => {
        const pds = g.maybe(product.args[6]);
        if (!pds || pds.type !== 'IFCPRODUCTDEFINITIONSHAPE') return [];
        const reps = listOf(pds.args[2]).map((r) => g.maybe(r)).filter((r): r is StepEntity => r?.type === 'IFCSHAPEREPRESENTATION');
        const body = reps.filter((r) => BODY_IDS.has(str(r.args[1]).toUpperCase()));
        const ids = body.map((r) => str(r.args[1]).toUpperCase());
        if (new Set(ids).size < ids.length) rules.note('GEM003');
        const chosen = body.length ? [body.find((r) => str(r.args[1]).toUpperCase() === 'BODY') ?? body[0]] : [];
        const items = chosen.flatMap((r) => listOf(r.args[3]).map((it) => g.maybe(it)).filter((x): x is StepEntity => !!x));
        // MPD001: what a mapped item maps has the identifier of the representation that holds it, and one type for all.
        for (const r of chosen) {
            const types = new Set<string>();
            for (const it of items) {
                if (it.type !== 'IFCMAPPEDITEM') continue;
                const mapped = g.maybe(g.maybe(it.args[0])?.args[1]);
                if (!mapped) continue;
                if (str(mapped.args[1]).toUpperCase() !== str(r.args[1]).toUpperCase()) rules.note('MPD001');
                types.add(str(mapped.args[2]));
            }
            if (types.size > 1) rules.note('MPD001');
        }
        return items;
    };

    const definitions: ImportDefinition[] = [];
    const instances: ImportInstance[] = [];
    const elements: IfcElementInfo[] = [];
    const cuts: IfcCut[] = [];
    const sweeps: IfcSweeps[] = [];
    // A product with a shape; its placement is read below (none is the project origin, LOP000; one the file does not hold is refused there).
    const placedOrDangling = (v: StepValue | undefined) => v?.k === 'null' || (v?.k === 'ref' && !file.get(v.id)) || g.maybe(v)?.type.endsWith('PLACEMENT') === true;
    const isProduct = (e: StepEntity) => e.args.length >= 7 && placedOrDangling(e.args[5]) && g.maybe(e.args[6])?.type === 'IFCPRODUCTDEFINITIONSHAPE';
    const guids = new Set<string>();
    const candidates = file.types().filter((t) => t.startsWith('IFC') && !t.startsWith('IFCREL'));
    // The layouts and segments each alignment nests (IfcRelNests).
    const nests = new Map<number, number[]>();
    for (const rel of file.ofType('IFCRELNESTS')) {
        const whole = refId(rel.args[4]);
        if (whole !== null) nests.set(whole, [...(nests.get(whole) ?? []), ...listOf(rel.args[5]).map(refId).filter((x): x is number => x !== null)]);
    }
    const nested = (id: number): StepEntity[] => (nests.get(id) ?? []).map((n) => file.get(n)).filter((x): x is StepEntity => !!x);
    /** An alignment: its axis curve (its own, or a layout's it nests) as a detached wire. */
    const readAlignment = (el: StepEntity): void => {
        const guid = str(el.args[0]), name = str(el.args[2]);
        const info: IfcElementInfo = { step: el.id, globalId: guid, ifcClass: ifcClassName(el.type), name, definitions: [], refused: [] };
        if (selection && !selection.chooses(el.id, guid, info.ifcClass, name)) { stats.unselected++; return; }
        // Listed without a body only when it has a shape of its own, as any product: one whose axis its layouts hold is listed with that axis or not at all.
        const without = (why: string) => { if (!isProduct(el)) return; info.refused.push(why); elements.push(info); stats.elementsWithoutBody++; };
        const axis = alignmentAxis(g, el, nested);
        if (!axis) { without(sentences(say('ifc-why.no-axis-curve'))); return; }
        // An alignment of no length (segments that only close its layouts) has no axis to draw: listed without a body, not refused.
        if (alignmentOfNoLength(g, axis)) { without(sentences(say('ifc-why.alignment-no-length'))); return; }
        try {
            const world = g.placement(el.args[5]);
            const { set, fitted } = alignmentWire(alignmentCurves, axis, eps);
            const id = `e${el.id}`;
            sweeps.push({ id, transform: world, disks: [set] });
            info.definitions.push(id);
            stats.alignments++;
            stats.fittedCurvePieces += fitted;
            elements.push(info);
            stats.elements++;
        } catch (e) { without(refuse(e, 'IfcAlignment')); }
    };
    for (const type of candidates) {
        const all = file.ofType(type);
        if (type === 'IFCALIGNMENT') { all.forEach(readAlignment); continue; }
        // Any occurrence, not the first: a part with no placement of its own (aggregated by a type) can come first.
        if (!all.some(isProduct)) continue;
        if (SKIPPED.has(type)) { stats.skipped[ifcClassName(type)] = all.length; continue; }
        for (const el of all) {
            if (elements.length >= MAX_ELEMENTS) throw new IfcUnsupported(type, sentences(say('ifc-why.too-many-elements', { count: MAX_ELEMENTS })));
            if (!isProduct(el)) continue;
            const guid = str(el.args[0]);
            const name = str(el.args[2]);
            // Every element with a shape is in `elements`, with the reasons where its body was not read.
            const info: IfcElementInfo = { step: el.id, globalId: guid, ifcClass: ifcClassName(type), name, definitions: [], refused: [] };
            if (selection && !selection.chooses(el.id, guid, info.ifcClass, name)) { stats.unselected++; continue; }
            const without = (why: string | null) => { if (why) info.refused.push(why); elements.push(info); stats.elementsWithoutBody++; };
            const items = bodyItems(el);
            if (!items.length) { without(NO_BODY); continue; }
            let world: Mat4;
            if (el.args[5]?.k === 'null') rules.note('LOP000');
            try {
                if (el.args[5]?.k !== 'null') g.entity(el.args[5], 'IfcObjectPlacement');
                world = g.placement(el.args[5]);
            } catch (e) { without(refuse(e, 'IfcLocalPlacement')); continue; }
            if (!isGlobalId(guid) || guids.has(guid)) rules.note('PJS003');
            guids.add(guid);
            const plain = emptyPart();
            const clipped: { part: Part; cutters: Part[] }[] = [];
            for (const it of items) {
                mappedRefused = info.refused;
                try { readItem(it, IDENTITY, plain, clipped); } catch (e) { info.refused.push(refuse(e, ifcClassName(it.type))); }
            }
            const parts = [...(holds(plain) ? [{ part: plain, cutters: [] as Part[] }] : []), ...clipped];
            if (!parts.length) { without(info.refused.length ? null : sentences(say('ifc-why.items-no-geometry'))); continue; }
            if (selection?.boxed) {
                const box = worldBox(parts.map((p) => p.part), world, irMeters);
                if (!selection.meets(box?.lo ?? null, box?.hi ?? null)) { stats.unselected++; continue; }
            }
            // Openings, in this element's frame (its own and those of any element it is a part of): each opening's body subtracted from every part.
            const openingParts: Part[] = [];
            mappedRefused = [];
            for (const oid of openingsFor(el.id)) {
                const op = file.get(oid);
                if (!op || !isProduct(op)) continue;
                try {
                    const rel = mul(invertAffine(world), g.placement(op.args[5]));
                    const part = emptyPart();
                    for (const it of bodyItems(op)) readItem(it, rel, part, []);
                    if (holds(part)) { openingParts.push(part); stats.openings++; }
                } catch (e) { refuse(e, 'IfcOpeningElement'); }
            }
            /** A part as a definition: its faces and shells in the IR (when it has any), its swept disks beside it. */
            const define = (id: string, part: Part, extra: Partial<ImportDefinition>, transform?: Mat4): void => {
                if (part.shells.length || part.faces.length) {
                    definitions.push({ id, ...extra, faces: part.faces, ...(part.shells.length ? { shells: part.shells } : {}) });
                    if (transform) instances.push({ definition: id, transform, ...(name ? { name } : {}) });
                }
                if (part.sweeps.length) sweeps.push({ id, transform: transform ?? IDENTITY, disks: part.sweeps });
            };
            parts.forEach(({ part, cutters }, k) => {
                const id = `e${el.id}${k ? `.${k}` : ''}`;
                define(id, part, { name: name || info.ifcClass, guid: info.globalId || undefined }, world);
                info.definitions.push(id);
                // Each cutter defined, the Booleans inside it made first, then used on its host.
                const useCutter = (host: string, c: Part, cid: string): void => {
                    define(cid, c, {});
                    (c.inner ?? []).forEach((d, j) => useCutter(cid, d, `${cid}~c${j}`));
                    cuts.push({ host, cutter: cid, kind: 'clipping', ...(c.op ? { op: c.op } : {}) });
                };
                cutters.forEach((c, j) => useCutter(id, c, `${id}~c${j}`));
                openingParts.forEach((c, j) => {
                    const cid = `${id}~o${j}`;
                    define(cid, c, {});
                    cuts.push({ host: id, cutter: cid, kind: 'opening' });
                });
            });
            elements.push(info);
            stats.elements++;
        }
    }

    const ledger: AdapterLedgerEntry[] = [];
    const skipped = Object.entries(stats.skipped);
    if (skipped.length) {
        ledger.push({ effect: 'lost', subject: 'elements', count: skipped.reduce((n, [, k]) => n + k, 0), reversible: 'from-source',
            detail: sentences(say('ledger.read.ifc-not-elements', { classes: skipped.map(([c, k]) => `${k} ${c}`) })) });
    }
    if (stats.trianglesMissingPoints) {
        ledger.push({ effect: 'lost', subject: 'triangles naming missing points', count: stats.trianglesMissingPoints, reversible: 'from-source',
            detail: sentences(say('ledger.read.ifc-missing-points')) });
    }
    if (stats.terrainHoles) {
        ledger.push({ effect: 'kept', subject: 'terrain triangles marked as holes or voids', count: stats.terrainHoles, reversible: 'exact',
            detail: sentences(say('ledger.read.ifc-terrain-holes')) });
    }
    stats.inferredSegmentStarts = alignmentCurves.inferredStarts;
    if (stats.inferredSegmentStarts) {
        ledger.push({ effect: 'changed', subject: 'alignment segment starts inferred', count: stats.inferredSegmentStarts, reversible: 'from-source',
            detail: sentences(say('ledger.read.ifc-segment-starts')) });
    }
    if (stats.fittedCurvePieces) {
        // A fit of exact geometry is said where it is made: alignment spirals and graded runs, and the rails of sectioned solids and sweeps.
        ledger.push({ effect: 'changed', subject: 'curve pieces fitted', count: stats.fittedCurvePieces, reversible: 'from-source',
            detail: sentences(say('ledger.read.ifc-curves-fitted', { precision: eps, unit: `term.unit-${unitName}` })) });
    }
    g.release();
    const refusedCount = Object.values(stats.refused).reduce((n, k) => n + k, 0);
    return {
        ir: {
            irVersion: 1,
            units: { unit: unitName, basis },
            format: `IFC ${schema}`.trim(),
            definitions,
            instances,
            notLoaded: refusedCount ? Object.entries(stats.refused).map(([what, count]) => ({ what: `body items (${what})`, count })) : [],
            ...(ledger.length ? { ledger } : {}),
        },
        elements,
        cuts,
        sweeps,
        absoluteTolerance: tol,
        schema,
        stats,
    };
}

/**
 * The box in model meters of what parts hold, placed by `world`: null
 * where a part holds a sweep, whose box is not known before the build.
 */
function worldBox(parts: Part[], world: Mat4, meters: number): { lo: V3; hi: V3 } | null {
    const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (const part of parts) {
        if (part.sweeps.length) return null;
        const e = boundOf(part);
        if (!e) continue;
        for (let k = 0; k < 8; k++) {
            const p = apply(world, [k & 1 ? e.hi[0] : e.lo[0], k & 2 ? e.hi[1] : e.lo[1], k & 4 ? e.hi[2] : e.lo[2]]);
            for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i] * meters); hi[i] = Math.max(hi[i], p[i] * meters); }
        }
    }
    return lo[0] <= hi[0] ? { lo, hi } : null;
}

/**
 * A box in a part's frame that holds all of it: its points, the control
 * points of its curves and surfaces (a rational curve or surface with
 * positive weights lies in their hull), and the box of each circle or
 * ellipse its arcs lie on.
 */
function boundOf(part: Part): { lo: V3; hi: V3 } | null {
    const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
    const add = (p: readonly number[], r: readonly number[] = [0, 0, 0]) => { for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i] - r[i]); hi[i] = Math.max(hi[i], p[i] + r[i]); } };
    for (const f of part.faces) { f.outer.forEach((p) => add(p)); f.holes?.forEach((h) => h.forEach((p) => add(p))); }
    for (const h of part.shells) {
        h.vertices.forEach((p) => add(p));
        for (const e of h.edges) {
            e.bezier?.controls.forEach((p) => add(p));
            if (e.arc) {
                // The whole ellipse's reach along each axis: √(a²u_i² + b²v_i²), u its major axis and v = n × u.
                const n = unit(e.arc.normal), u = unit(e.arc.refAxis), a = e.arc.radius, b = e.arc.minor ?? a;
                const v = unit([n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]]);
                add(e.arc.center, [0, 1, 2].map((i) => hypot2(a * u[i], b * v[i])));
            }
        }
        for (const f of h.faces) f.surface?.nurbs.controls.forEach((p) => add(p));
    }
    return lo[0] <= hi[0] ? { lo, hi } : null;
}

/** The corners of what a part holds, in its frame. */
function extentOf(part: Part): { lo: V3; hi: V3 } | null {
    const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
    const add = (p: readonly number[]) => { for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i]); hi[i] = Math.max(hi[i], p[i]); } };
    for (const h of part.shells) h.vertices.forEach(add);
    for (const f of part.faces) f.outer.forEach(add);

    return lo[0] <= hi[0] ? { lo, hi } : null;
}

/**
 * A half-space as a solid that covers all of `cut` on its side:
 * `IfcHalfSpaceSolid(BaseSurface, AgreementFlag)` (the material on the
 * side the plane's normal points away from when the flag is true),
 * `IfcPolygonalBoundedHalfSpace(…, Position, PolygonalBoundary)` (and
 * inside the prism the boundary sweeps along the position's z).
 */
function halfSpaceCutter(g: IfcModel, e: StepEntity, m: Mat4, cut: Part): Part {
    const plane = g.entity(e.args[0], e.type);
    if (plane.type !== 'IFCPLANE') throw new IfcUnsupported(plane.type, sentences(say('ifc-why.half-space-not-bounded-plane')));
    const pm = mul(m, g.axis2(plane.args[0]));
    const o = apply(pm, [0, 0, 0]);
    let n = unit([pm[8], pm[9], pm[10]]);
    // The material lies against the normal when the flag is true: point n into the material.
    if (!isFalse(e.args[1])) n = [-n[0], -n[1], -n[2]];
    const ext = extentOf(cut);
    if (!ext) throw new IfcUnsupported(e.type, sentences(say('ifc-why.clipping-nothing')));
    const size = hypot3(ext.hi[0] - ext.lo[0], ext.hi[1] - ext.lo[1], ext.hi[2] - ext.lo[2]);
    const mid: V3 = [(ext.lo[0] + ext.hi[0]) / 2, (ext.lo[1] + ext.hi[1]) / 2, (ext.lo[2] + ext.hi[2]) / 2];
    const big = 2 * size + 2 * hypot3(mid[0] - o[0], mid[1] - o[1], mid[2] - o[2]);
    if (e.type === 'IFCPOLYGONALBOUNDEDHALFSPACE') {
        // (BaseSurface, AgreementFlag, Position, PolygonalBoundary): the boundary's prism along the position's z, on the material side of the plane.
        const bm = mul(m, g.axis2(e.args[2]));
        const axis = unit([bm[8], bm[9], bm[10]]);
        const along = axis[0] * n[0] + axis[1] * n[1] + axis[2] * n[2];
        if (Math.abs(along) < RESOLUTION_REL) throw new IfcUnsupported(e.type, sentences(say('ifc-why.boundary-prism-lying-plane')));
        const curve = g.entity(e.args[3], e.type);
        if (curve.type !== 'IFCPOLYLINE') throw new IfcUnsupported(curve.type, sentences(say('ifc-why.half-space-boundary-not-polyline')));
        let ring = listOf(curve.args[0]).map((p) => g.point(p));
        if (ring.length > 1 && hypot2(ring[0][0] - ring.at(-1)![0], ring[0][1] - ring.at(-1)![1]) < UNIT_ZERO) ring = ring.slice(0, -1);
        if (ring.length < 3) throw new IfcUnsupported(e.type, sentences(say('ifc-why.boundary-fewer-than-three-points')));
        let area = 0;
        for (let i = 0; i < ring.length; i++) { const p = ring[i], q = ring[(i + 1) % ring.length]; area += p[0] * q[1] - q[0] * p[1]; }
        if (area < 0) ring = ring.reverse();
        // Each boundary point on the plane, and far beyond it on the material side, along the prism's axis.
        const onPlane = ring.map((p) => {
            const q = apply(bm, [p[0], p[1], 0]);
            const t = ((o[0] - q[0]) * n[0] + (o[1] - q[1]) * n[1] + (o[2] - q[2]) * n[2]) / along;
            return [q[0] + t * axis[0], q[1] + t * axis[1], q[2] + t * axis[2]] as V3;
        });
        const s = Math.sign(along);
        const far = onPlane.map((p) => [p[0] + s * big * axis[0], p[1] + s * big * axis[1], p[2] + s * big * axis[2]] as V3);
        const faces: ImportFace[] = [{ outer: [...onPlane].reverse() }, { outer: far }];
        for (let i = 0; i < ring.length; i++) {
            const j = (i + 1) % ring.length;
            faces.push({ outer: [onPlane[i], onPlane[j], far[j], far[i]] });
        }
        return { shells: [], faces: outward(faces), sweeps: [] };
    }
    // A boxed half-space's Enclosure only bounds where it is evaluated (the standard): the solid is the half-space.
    if (e.type !== 'IFCHALFSPACESOLID' && e.type !== 'IFCBOXEDHALFSPACE') throw new IfcUnsupported(e.type, sentences(say('ifc-why.half-space-kind-not-read')));
    // A cube `big` on a side: one face on the plane, centered on the foot of the part's middle, reaching into the material.
    const foot: V3 = (() => { const d = (mid[0] - o[0]) * n[0] + (mid[1] - o[1]) * n[1] + (mid[2] - o[2]) * n[2]; return [mid[0] - d * n[0], mid[1] - d * n[1], mid[2] - d * n[2]]; })();
    const a = unit(Math.abs(n[0]) < 0.9 ? [0, -n[2], n[1]] : [-n[2], 0, n[0]]);
    const b: V3 = [n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]];
    const corner: V3 = [foot[0] - (a[0] + b[0]) * big / 2, foot[1] - (a[1] + b[1]) * big / 2, foot[2] - (a[2] + b[2]) * big / 2];
    return { shells: [], faces: boxFaces(corner, a.map((x) => x * big) as V3, b.map((x) => x * big) as V3, n.map((x) => x * big) as V3), sweeps: [] };
}

