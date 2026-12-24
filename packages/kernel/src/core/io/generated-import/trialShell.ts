/**
 * A B-rep shell of an import built on its own (`buildFromImportIR.ts`): its
 * kernel spec in meters, tried with its cylinder and cone faces on their
 * rails first, then as trimmed patches, and checked.
 * @internal
 */
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../../half-edge/HalfEdgeMesh';
import { attemptShell, emptyFacePairs, withoutFaces } from './emptyFacePairs';
import { splitPinchedCorners } from '../../half-edge/BrepPinchedCorner';
import type { BrepEdgeUse, BrepShellSpec } from '../../half-edge/BrepShellBuilder';
import { normalizeArcBasis, type ArcCurve } from '../../half-edge/EdgeCurve';
import { reverseParamTrim, transposeParamTrim } from '../../half-edge/ParametricTrim';
import type { FaceSurface, NurbsSurfaceBicubicFaceSurface, NurbsSurfaceFaceSurface } from '../../half-edge/FaceSurface';
import type { RecognizedSurface } from '../../half-edge/RecognizedSurface';
import type { FaceSource } from '../../half-edge/FaceSource';
import type { NurbsSurface, NurbsSurfaceBicubic } from '../../math/NurbsSurfaceMath';
import type { ImportShell, ImportShellArc, ImportShellBezierRail, ImportSurfaceFace, Vec3 } from './ImportIR';
import { MAX_IMPORT_DEGREE, transposeNurbsSurface } from './importNurbs';
import { RAIL_EDGE_ON_SURFACE } from '../../math/tolerances/io';
import { TOLERANCES } from '../../math/KernelTolerances';
import { railPairScale } from '../../math/RailPairScale';
import { projectToRailPair } from '../../math/RailPairEval';
import { sampleHalfEdgeUniform } from '../../half-edge/EdgeTessellation';
import { shellEdgeTolerances, withEdgeTolerances } from './shellEdgeTolerance';
import { kernelTrim } from './kernelTrim';
import { trialRevolvedShell, type RevolvedShellSpec } from '../../half-edge/RevolvedShell';
import { withoutNamedFaces } from './namedFaces';

/** A shell's kernel spec, in meters; turned over when `flip`. */
function shellSpec(h: ImportShell, scale: number, flip: boolean, useRails: (f: ImportShell['faces'][number]) => boolean = () => false): BrepShellSpec {
    const v = (p: Vec3) => new Vector3(p[0] * scale, p[1] * scale, p[2] * scale);
    const circle = (a: ImportShellArc): ArcCurve => normalizeArcBasis({
        type: 'arc', center: v(a.center), radius: a.radius * scale, normal: new Vector3(...a.normal), refAxis: new Vector3(...a.refAxis),
        startAngle: a.startAngle, sweepAngle: a.sweepAngle,
    });
    // ADR-134 D5: the cylinder or cone the source names, in meters; and where the surface came from, its gap in meters.
    const recognized = ({ analytic: a, source: s }: ImportShell['faces'][number]): { recognized?: RecognizedSurface; source?: FaceSource } => ({ ...(a ? { recognized: {
        type: a.type, origin: v(a.origin), axis: new Vector3(...a.axis), x: new Vector3(...a.x), radius: a.radius * scale, semiAngle: a.semiAngle,
    } } : {}), ...(s ? { source: s.gap === undefined ? { kind: s.kind } : { kind: s.kind, gap: s.gap * scale } } : {}) });
    return {
        vertices: h.vertices.map(v),
        edges: h.edges.map((e) => ({
            from: e.from, to: e.to,
            // A cubic, or a piece along a surface of degree above 3 at that degree (ADR-127).
            ...(e.bezier ? { curve: e.bezier.controls.length === 4 ? {
                type: 'rational-bezier-cubic' as const,
                controls: e.bezier.controls.map(v) as [Vector3, Vector3, Vector3, Vector3],
                weights: [...e.bezier.weights] as [number, number, number, number],
            } : {
                type: 'rational-bezier-general' as const,
                controls: e.bezier.controls.map(v),
                weights: [...e.bezier.weights],
            } } : {}),
            // An ellipse exactly (ADR-131 S5): its semi-axes as vectors, in meters.
            ...(e.arc?.minor !== undefined ? { curve: {
                type: 'ellipse' as const, center: v(e.arc.center),
                axisU: new Vector3(...e.arc.refAxis).multiplyScalar(e.arc.radius * scale),
                axisV: new Vector3(...e.arc.normal).cross(new Vector3(...e.arc.refAxis)).multiplyScalar(e.arc.minor * scale),
                startAngle: e.arc.startAngle, sweepAngle: e.arc.sweepAngle,
            } } : e.arc ? { curve: normalizeArcBasis({
                type: 'arc' as const, center: v(e.arc.center), radius: e.arc.radius * scale,
                normal: new Vector3(...e.arc.normal), refAxis: new Vector3(...e.arc.refAxis),
                startAngle: e.arc.startAngle, sweepAngle: e.arc.sweepAngle,
            }) } : {}),
        })),
        faces: h.faces.map((f) => {
            // ADR-134 D1: the cut ruled face between its rails (a cut paper face between Bézier rails), its loops its edges (turned over: the rails exchanged).
            if (f.rails && useRails(f)) {
                const [a, b]: (ImportShellArc | ImportShellBezierRail)[] = flip ? [f.rails.b, f.rails.a] : [f.rails.a, f.rails.b];
                const rail = (r: ImportShellArc | ImportShellBezierRail) => ('bezier' in r ? { type: 'bezier-cubic' as const, controls: r.bezier.map(v) as [Vector3, Vector3, Vector3, Vector3] } : circle(r));
                const loops = f.loops.map((l) => {
                    const uses = l.map((x): BrepEdgeUse => (x >= 0 ? { edge: x, reversed: false } : { edge: -x - 1, reversed: true }));
                    return flip ? [...uses].reverse().map((u) => ({ edge: u.edge, reversed: !u.reversed })) : uses;
                });
                const t = 'tangent' in f.rails ? f.rails.tangent : undefined; // its front read off its loops, either way
                if (t) return { surface: { kind: 'tangent-developable' as const, directrix: { type: 'bezier-cubic' as const, controls: t.directrix.map(v) as [Vector3, Vector3, Vector3, Vector3] }, rulingRange: [t.sRange[0], t.sRange[1]] as const }, loops, ...recognized(f) };
                return { surface: { kind: 'trimmed-rail' as const, rails: { railA: rail(a), railB: rail(b) }, sourceKind: 'bezier' in a ? 'developable-bezier' as const : 'ruled' as const }, loops, ...recognized(f) };
            }
            const n = f.surface ? kernelNurbs(flip ? transposeNurbsSurface(f.surface.nurbs) : f.surface.nurbs, scale) : null;
            // Above 3 × 3 the surface is held at its own degrees, only ever under a trimmed patch (ADR-127).
            const nurbs: NurbsSurfaceBicubicFaceSurface | NurbsSurfaceFaceSurface | null = !n ? null
                : n.degreeU === 3 && n.degreeV === 3 ? { kind: 'nurbs-surface-bicubic', surface: n as NurbsSurfaceBicubic }
                    : { kind: 'nurbs-surface', surface: n };
            // A trimmed NURBS face ("Sew and trim", part 2): the region of its
            // surface its loops bound, each use carrying its trim curve.
            const surface: FaceSurface = !nurbs ? { kind: 'planar' }
                : f.trims || nurbs.kind === 'nurbs-surface' ? { kind: 'trimmed-patch', patch: nurbs, reversed: false }
                    : nurbs;
            // Turned over: each loop the other way round (its uses reversed, in reverse order), each trim with it, `u` and `v` exchanged.
            const loops = f.loops.map((l, li) => {
                const trims = f.trims?.[li];
                const uses = l.map((x, k): BrepEdgeUse => ({
                    ...(x >= 0 ? { edge: x, reversed: false } : { edge: -x - 1, reversed: true }),
                    ...(trims ? { paramTrim: kernelTrim(trims[k], scale, f.surface?.nurbs) } : {}),
                }));
                return flip ? [...uses].reverse().map((u) => ({
                    edge: u.edge, reversed: !u.reversed,
                    ...(u.paramTrim ? { paramTrim: transposeParamTrim(reverseParamTrim(u.paramTrim)) } : {}),
                })) : uses;
            });
            return { surface, loops, ...(f.ruled ? { ruled: true } : {}), ...(f.tip ? { tip: true } : {}), ...recognized(f) };
        }),
    };
}

/** A read NURBS surface as the kernel's, in meters. */
function kernelNurbs(n: ImportSurfaceFace['nurbs'], scale: number): NurbsSurface {
    return {
        degreeU: n.degreeU, degreeV: n.degreeV, uCount: n.countU, vCount: n.countV,
        controls: n.controls.map((c) => new Vector3(c[0] * scale, c[1] * scale, c[2] * scale)),
        weights: [...n.weights], knotsU: [...n.knotsU], knotsV: [...n.knotsV],
    };
}

/**
 * Build a shell on its own and validate it: closed and outward when it
 * closes (turned over when it came in inside out), open otherwise. The
 * spec that builds, `nothing` for a shell whose faces all lie on each
 * other in pairs (`emptyFacePairs`), or null. A shell some of whose faces
 * the checker refuses builds without them, open there (`withoutNamedFaces`).
 * @internal
 */
export function trialShell(h: ImportShell, scale: number): TrialShell | { nothing: number } | null {
    const held = (f: ImportShell['faces'][number]) => !f.surface // bicubic, or (ADR-127) above 3 in a direction and trimmed
        || (f.surface.nurbs.degreeU === 3 && f.surface.nurbs.degreeV === 3)
        || (!!f.trims && f.surface.nurbs.degreeU <= MAX_IMPORT_DEGREE && f.surface.nurbs.degreeV <= MAX_IMPORT_DEGREE && (f.surface.nurbs.degreeU > 3 || f.surface.nurbs.degreeV > 3));
    if (!h.faces.every(held)) return null;
    // ADR-134 D1: with the cylinder and cone faces on their rails first, then (when that does not build) as trimmed patches.
    // A face beside a tolerant edge stays a trimmed patch (rule 35: no tolerant edge borders a cut ruled face).
    const tols = h.faces.some((f) => f.rails) ? shellEdgeTolerances(h) : [];
    const exact = (f: ImportShell['faces'][number]) => f.loops.every((l) => l.every((x) => tols[x >= 0 ? x : -x - 1] === undefined));
    const loose = new Set<ImportShell['faces'][number]>(); // on their rails only to their edges' sag: a cut's new corner would stand off them
    const tries = [(f: ImportShell['faces'][number]) => exact(f) && !loose.has(f), () => false];
    let refused: { spec: BrepShellSpec; ids: string[]; errors: string[]; split?: number; whole: boolean } | null = null;
    for (let t = h.faces.some((f) => f.rails && exact(f)) ? 0 : 1; t < tries.length; t++) {
        const useRails = tries[t];
        for (const flip of [false, true]) {
            // ADR-126 H0/H3; a corner that faces meet at in more than one fan parted, a corner each (`splitPinchedCorners`).
            const parted = splitPinchedCorners(withEdgeTolerances(shellSpec(h, scale, flip, useRails), h, scale, flip));
            let spec = parted.spec;
            // Rule 24 on: a face left `planar` off flat (a cone tip whose surface could not be read, NIST STC 07 e3) is refused, so the shell falls back to its facets.
            let a = attemptShell(spec);
            // Two faces lying on each other that bound only each other (`emptyFacePairs`) are left out, and the rest built again;
            // a shell of nothing else (ABC 00062345's Keel: two faces, a sliver 3e-5 mm wide) has no solid to build.
            const empty = typeof a === 'object' && a.errors.length ? emptyFacePairs(spec, a.r.faces.map((f) => f.id), a.errors) : null;
            if (empty?.size === spec.faces.length) return { nothing: empty.size };
            if (empty?.size) a = attemptShell(spec = withoutFaces(spec, empty));
            if (a === 'refused') break;
            if (a === 'inside-out') continue;
            if (a.errors.length) { // rule 10: the sign just above
                refused = { spec, ids: a.r.faces.map((f) => f.id), errors: a.errors, split: parted.split, whole: !empty?.size };
                break;
            }
            const kept = h.faces.filter((_, i) => !empty?.has(i)), { mesh, r } = a;
            const off = kept.filter((f, i) => f.rails && useRails(f) && !edgesOnRails(mesh, r.faces[i]));
            if (off.length) { for (const f of off) loose.add(f); tries.splice(t + 1, 0, useRails); break; }
            const nurbs = kept.filter((f) => f.surface && !(f.rails && useRails(f))).length;
            return { spec, nurbs, ...(parted.split ? { split: parted.split } : {}), ...(empty?.size ? { emptyFaces: empty.size } : {}) };
        }
    }
    // The last try's errors are the trimmed patches': the faces they name go to facets, the rest stay exact.
    const some = refused?.whole ? withoutNamedFaces(refused.spec, refused.ids, refused.errors) : null;
    return some && { spec: some.spec, left: some.left, nurbs: h.faces.filter((f, i) => f.surface && !some.left.has(i)).length, ...(refused!.split ? { split: refused!.split } : {}) };
}

/** Every edge of a cut ruled face lies on its rails as its corners must (rule 21), not only within a chord's sag,
 *  and the face across it holds the edge as closely (its trim's tube: a cut's corner on the edge is found on that face too). */
function edgesOnRails(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.surface.kind !== 'trimmed-rail') return true;
    const rails = face.surface.rails, tol = RAIL_EDGE_ON_SURFACE * TOLERANCES.railSurfaceIncidenceRel * railPairScale(rails);
    return mesh.getFaceHalfEdges(face).every((h) => (h.twin?.paramTrim?.tolerance ?? 0) <= tol && sampleHalfEdgeUniform(h, 9, mesh).every((p) => projectToRailPair(rails, p).dist <= tol));
}

/**
 * A shell's spec that builds; `left` are the faces of the shell the checker refused, left out of it for their facets.
 * @internal
 */
export interface TrialShell { spec: BrepShellSpec; nurbs: number; split?: number; emptyFaces?: number; left?: ReadonlySet<number> }

/**
 * A shell that built on its own: from its faces, or as a revolved solid.
 * @internal
 */
export type TriedShell = TrialShell | { revolved: RevolvedShellSpec; reverse: boolean; nurbs: 0 };

/**
 * A whole sphere or torus (ADR-131 D4) in meters, tried as the kernel's revolved solid.
 * @internal
 */
export function trialRevolution(r: NonNullable<ImportShell['revolution']>, scale: number): TriedShell | null {
    const revolved: RevolvedShellSpec = {
        center: new Vector3(r.center[0] * scale, r.center[1] * scale, r.center[2] * scale),
        axis: new Vector3(...r.axis).normalize(), refAxis: new Vector3(...r.refAxis).normalize(),
        ring: r.ring * scale, radius: r.radius * scale,
    };
    const ok = trialRevolvedShell(revolved);
    return ok ? { revolved, reverse: ok.reverse, nurbs: 0 } : null;
}
