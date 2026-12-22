/**
 * Sectioned solids and surfaces along a directrix
 * (`IfcSectionedSolidHorizontal`, `IfcSectionedSurface`): cross sections
 * placed at distances along a curve (an alignment's, or any curve the
 * reader reads as lines and arcs), the shape between two of them swept
 * by linear interpolation of their points, as IfcOpenShell builds it.
 *
 * Each profile vertex runs along a rail: the directrix's point at `u`
 * plus the vertex's offset, interpolated between the sections on either
 * side, in the directrix's frame. The profiles hold straight pieces, so
 * between two rails the shape is ruled exactly: the side faces are ruled
 * surfaces between them. The rails are fitted as cubic Hermite spans
 * (their ends and end tangents the rail's own) within the file's
 * precision, halved where they miss, and the spans break at every
 * section and every joint of the directrix. A solid's ends are its first
 * and last section, flat.
 *
 * The sections of an `IfcSectionedSolidHorizontal` stand upright: their
 * `y` axis is the world's `z`, their `x` the directrix's level left (the
 * informal proposition of IFC 4.3), unless a pre-release file sets
 * `FixedAxisVertical` false, when they turn with the directrix's own
 * frame. A section's `Axis` and `RefDirection` turn it in that frame
 * (`x` = tangent, `y` = left, `z` = up): `Axis` is the section's `y`,
 * `RefDirection` its normal.
 */

import type { ImportFace, ImportShell, Vec3 } from '@commonplace-technologies/kernel/step-support';
import type { StepEntity } from '@commonplace-technologies/kernel/step-support';
import type { AlignmentFrame, IfcAlignmentCurves } from './ifcAlignmentCurve';
import { apply, cross, dot, IfcUnsupported, isFalse, listOf, num, unit, type IfcModel, type Mat4, type V3 } from './ifcModel';
import type { IfcProfiles, P2 } from './ifcProfile';
import { sideSurface } from './ifcSolids';
import { CENTRAL_DIFFERENCE_STEP, RESOLUTION_REL, say, sentences } from '@commonplace-technologies/kernel/step-support';
import { hypot2, hypot3 } from '@commonplace-technologies/kernel/step-support';
import { libm } from '@commonplace-technologies/kernel/step-support';

/** One section: its distance along, its basis in the directrix's frame, its offset, its loops' points. */
interface Section {
    u: number;
    x: V3;
    y: V3;
    off: V3;
    loops: P2[][];
}

/** A rail's cubic span: four controls. */
type Cubic = [V3, V3, V3, V3];

const MAX_DEPTH = 24;

/** Rail spans at most in one solid: past this it is refused rather than built of millions of faces. */
const MAX_SPANS = 20_000;

/**
 * A sectioned solid or surface as its shells (one, unless its directrix turns at a joint), and how many rail spans were fitted.
 * @internal
 */
export function sectionedShells(g: IfcModel, profiles: IfcProfiles, curves: IfcAlignmentCurves, e: StepEntity, m: Mat4, tolerance: number): { shells: ImportShell[]; fitted: number } {
    const solid = e.type === 'IFCSECTIONEDSOLIDHORIZONTAL';
    // (Directrix, CrossSections, CrossSectionPositions[, FixedAxisVertical]) / (Directrix, CrossSectionPositions, CrossSections[, FixedAxisVertical])
    const [pi, si] = solid ? [2, 1] : [1, 2];
    const curve = curves.curve(g.entity(e.args[0], e.type));
    const upright = !isFalse(e.args[3]);
    const positions = listOf(e.args[pi]).map((v) => g.entity(v, e.type));
    const shapes = listOf(e.args[si]).map((v) => g.entity(v, e.type));
    if (positions.length !== shapes.length) throw new IfcUnsupported(e.type, sentences(say('ifc-why.many-sections-positions')));
    if (positions.length < 2) throw new IfcUnsupported(e.type, sentences(say('ifc-why.fewer-than-two-sections')));
    const sections = positions.map((p, i) => section(g, profiles, p, shapes[i], solid, e.type)).sort((a, b) => a.u - b.u);
    const slack = RESOLUTION_REL * Math.max(1, Math.abs(curve.end));
    for (let i = 1; i < sections.length; i++) if (!(sections[i].u - sections[i - 1].u > slack)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.two-sections-distance-along')));
    const first = sections[0], last = sections[sections.length - 1];
    // Past an end by no more than the file's precision is at that end, as for a linear placement.
    const reach = Math.max(slack, g.eps);
    if (first.u < curve.start - reach || last.u > curve.end + reach) throw new IfcUnsupported(e.type, sentences(say('ifc-why.section-past-end-directrix')));
    const shape = first.loops.map((l) => l.length);
    if (sections.some((s) => s.loops.length !== shape.length || s.loops.some((l, k) => l.length !== shape[k]))) throw new IfcUnsupported(e.type, sentences(say('ifc-why.sections-whose-profiles-do-not')));

    const frame = (u: number, after?: boolean): AlignmentFrame => {
        const f = curve.frame(Math.min(Math.max(u, curve.start), curve.end), after);
        if (!upright) return f;
        const h = hypot2(f.t[0], f.t[1]);
        if (!(h > RESOLUTION_REL)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.directrix-runs-straight-up')));
        const t: V3 = [f.t[0] / h, f.t[1] / h, 0];
        return { p: f.p, t, left: [-t[1], t[0], 0], up: [0, 0, 1] };
    };
    /** Rail `(k, i)` at `u`, in the frame of the part. */
    const rail = (k: number, i: number, u: number, after?: boolean): V3 => {
        let j = 0;
        while (j + 2 < sections.length && u > sections[j + 1].u) j++;
        const a = sections[j], b = sections[j + 1];
        const f = Math.min(Math.max((u - a.u) / (b.u - a.u), 0), 1);
        const local = (s: Section): V3 => {
            const [px, py] = s.loops[k][i];
            return [s.x[0] * px + s.y[0] * py + s.off[0], s.x[1] * px + s.y[1] * py + s.off[1], s.x[2] * px + s.y[2] * py + s.off[2]];
        };
        const la = local(a), lb = local(b);
        const v = [0, 1, 2].map((c) => la[c] + f * (lb[c] - la[c]));
        const fr = frame(u, after);
        return apply(m, [0, 1, 2].map((c) => fr.p[c] + v[0] * fr.t[c] + v[1] * fr.left[c] + v[2] * fr.up[c]));
    };
    // Stations: the sections and the directrix's joints between them.
    const stops = [...new Set([...sections.map((s) => s.u), ...curve.breaks.filter((b) => b > first.u + slack && b < last.u - slack)])].sort((a, b) => a - b);
    return railShells(rail, shape, stops, tolerance, solid, e.type);
}

/**
 * The shells swept through `stops` (distances along, increasing) by loops
 * of `shape[k]` points whose point `(k, i)` runs along `rail(k, i, u)`,
 * straight between neighbors: each rail fitted as cubic Hermite spans
 * within `tolerance`, halved where they miss, the faces between rails
 * ruled, and (`closed`) flat ends. A span's ends are read on its own side
 * (`after` at its start: a stop may be a joint where the rail turns); where the rails part at a
 * stop by more than `tolerance` (the directrix turns there, so a corner
 * point offset from it jumps), the sweep is split into one shell on
 * either side, each ending square to its own tangent. Also how many rail
 * spans were fitted.
 * @internal
 */
export function railShells(rail: (k: number, i: number, u: number, after?: boolean) => V3, shape: number[], stops: number[], tolerance: number, closed: boolean, what: string): { shells: ImportShell[]; fitted: number } {
    const rails: [number, number][] = shape.flatMap((n, k) => Array.from({ length: n }, (_, i): [number, number] => [k, i]));
    const spans: { a: number; b: number; cubics: Cubic[] }[] = [];
    let fitted = 0;
    const fit = (a: number, b: number, depth: number): void => {
        const h = (b - a) * CENTRAL_DIFFERENCE_STEP;
        // One-sided second-order differences, inside the span (a joint may turn the rail there); its
        // start read on the piece that starts there, its end on the one that ends there.
        const cubics = rails.map(([k, i]): Cubic => {
            const p0 = rail(k, i, a, true), p3 = rail(k, i, b);
            const pa1 = rail(k, i, a + h), pa2 = rail(k, i, a + 2 * h), pb1 = rail(k, i, b - h), pb2 = rail(k, i, b - 2 * h);
            const d0 = [0, 1, 2].map((c) => (-3 * p0[c] + 4 * pa1[c] - pa2[c]) / (2 * h));
            const d1 = [0, 1, 2].map((c) => (3 * p3[c] - 4 * pb1[c] + pb2[c]) / (2 * h));
            const s = (b - a) / 3;
            return [p0, [p0[0] + d0[0] * s, p0[1] + d0[1] * s, p0[2] + d0[2] * s], [p3[0] - d1[0] * s, p3[1] - d1[1] * s, p3[2] - d1[2] * s], p3];
        });
        let miss = 0;
        for (let q = 1; q <= 7 && miss <= tolerance; q++) {
            const w = q / 8;
            rails.forEach(([k, i], r) => {
                const at = bezierAt(cubics[r], w), want = rail(k, i, a + w * (b - a));
                miss = Math.max(miss, hypot3(at[0] - want[0], at[1] - want[1], at[2] - want[2]));
            });
        }
        if (miss > tolerance && depth < MAX_DEPTH) {
            const mid = (a + b) / 2;
            fit(a, mid, depth + 1);
            fit(mid, b, depth + 1);
            return;
        }
        if (miss > tolerance) throw new IfcUnsupported(what, sentences(say('ifc-why.rail-no-cubic-span-follows')));
        if (spans.length >= MAX_SPANS) throw new IfcUnsupported(what, sentences(say('ifc-why.too-many-spans', { count: MAX_SPANS })));
        spans.push({ a, b, cubics });
        fitted += rails.length;
    };
    for (let j = 0; j + 1 < stops.length; j++) fit(stops[j], stops[j + 1], 0);

    // Runs of spans whose rails meet end to end.
    const runs: (typeof spans)[] = [[spans[0]]];
    for (let j = 1; j < spans.length; j++) {
        const parted = spans[j].cubics.some((c, r) => {
            const q = spans[j - 1].cubics[r][3];
            return hypot3(c[0][0] - q[0], c[0][1] - q[1], c[0][2] - q[2]) > tolerance;
        });
        if (parted) runs.push([spans[j]]);
        else runs[runs.length - 1].push(spans[j]);
    }
    return { shells: runs.map((run) => buildShell(run, shape, closed, what)), fitted };
}

/** A section: its position and its profile's points. */
function section(g: IfcModel, profiles: IfcProfiles, pos: StepEntity, shape: StepEntity, solid: boolean, what: string): Section {
    if (pos.type !== 'IFCAXIS2PLACEMENTLINEAR') throw new IfcUnsupported(pos.type, sentences(say('ifc-why.section-placed-other-than-along')));
    // (Location, Axis, RefDirection): Location an IfcPointByDistanceExpression(DistanceAlong, OffsetLateral, OffsetVertical, OffsetLongitudinal, BasisCurve).
    const loc = g.entity(pos.args[0], pos.type);
    if (loc.type !== 'IFCPOINTBYDISTANCEEXPRESSION') throw new IfcUnsupported(loc.type, sentences(say('ifc-why.section-placed-other-than-distance')));
    const along = loc.args[0];
    if (along?.k === 'typed' && along.type === 'IFCPARAMETERVALUE' && num(along) !== 0) throw new IfcUnsupported(loc.type, sentences(say('ifc-why.distance-along-given-parameter-value')));
    const u = (num(along) ?? NaN) * g.scale;
    if (!Number.isFinite(u)) throw new IfcUnsupported(loc.type, sentences(say('ifc-why.distance-along-not-number')));
    const off = (k: number) => (num(loc.args[k]) ?? 0) * g.scale;
    const axis = g.maybe(pos.args[1]) ? unit(g.direction(pos.args[1]), pos.type) : ([0, 0, 1] as V3);
    const normal = g.maybe(pos.args[2]) ? unit(g.direction(pos.args[2]), pos.type) : ([1, 0, 0] as V3);
    const x = cross(axis, normal);
    if (!(hypot3(x[0], x[1], x[2]) > RESOLUTION_REL)) throw new IfcUnsupported(pos.type, sentences(say('ifc-why.axis-along-reference-direction')));
    const xu = unit(x, pos.type);
    const y = cross(normal, xu);
    // The section's plane must face along the directrix, or its faces would turn inside out.
    if (!(dot(normal, [1, 0, 0]) > RESOLUTION_REL)) throw new IfcUnsupported(pos.type, sentences(say('ifc-why.section-does-not-face-along')));
    return { u, x: xu, y, off: [off(3), off(1), off(2)], loops: sectionLoops(g, profiles, shape, solid, what) };
}

/** A section's loops as points: a solid's closed (outer, then holes), a surface's one open run. */
function sectionLoops(g: IfcModel, profiles: IfcProfiles, shape: StepEntity, solid: boolean, what: string): P2[][] {
    if (solid) {
        const p = profiles.profile(shape);
        const loops = [p.outer, ...p.holes];
        if (loops.some((l) => l.some((s) => s.arc || s.bez))) throw new IfcUnsupported(shape.type, sentences(say('ifc-why.curved-section-edge-sectioned-solid')));
        return loops.map((l) => l.map((s) => s.p));
    }
    switch (shape.type) {
        case 'IFCOPENCROSSPROFILEDEF': {
            // (ProfileType, ProfileName, HorizontalWidths, Widths, Slopes, Tags, OffsetPoint)
            const level = shape.args[2]?.k === 'enum' && shape.args[2].v === 'T';
            const widths = listOf(shape.args[3]).map((v) => (num(v) ?? NaN) * g.scale);
            const slopes = listOf(shape.args[4]).map((v) => (num(v) ?? NaN) * g.radians);
            if (widths.length !== slopes.length || !widths.length) throw new IfcUnsupported(shape.type, sentences(say('ifc-why.many-widths-slopes')));
            const start = g.maybe(shape.args[6]) ? g.point(shape.args[6]) : [0, 0, 0];
            const out: P2[] = [[start[0], start[1]]];
            widths.forEach((w, i) => {
                const s = slopes[i];
                if (!Number.isFinite(w) || !Number.isFinite(s) || !(Math.abs(s) < Math.PI / 2 || !level)) throw new IfcUnsupported(shape.type, sentences(say('ifc-why.width-slope-not-number')));
                const [px, py] = out[out.length - 1];
                out.push(level ? [px + w, py + w * libm.tan(s)] : [px + w * libm.cos(s), py + w * libm.sin(s)]);
            });
            return [out];
        }
        case 'IFCARBITRARYOPENPROFILEDEF': {
            // (ProfileType, ProfileName, Curve)
            const run = profiles.openCurve(g.entity(shape.args[2], shape.type), 0);
            if (run.some((s) => s.arc || s.bez)) throw new IfcUnsupported(shape.type, sentences(say('ifc-why.curved-section-edge-sectioned-surface')));
            return [run.map((s) => s.p)];
        }
        default:
            throw new IfcUnsupported(shape.type, sentences(say('ifc-why.section-profile-kind', { of: what === 'IFCSECTIONEDSURFACE' ? 'surface' : 'solid' })));
    }
}

/** A cubic Bézier at `w`, by de Casteljau's algorithm. */
function bezierAt(c: Cubic, w: number): V3 {
    let q: number[][] = c;
    while (q.length > 1) q = q.slice(1).map((p, i) => [0, 1, 2].map((k) => (1 - w) * q[i][k] + w * p[k]));
    return q[0] as V3;
}

/**
 * The shell: a vertex per rail per station, a rail edge per rail per span,
 * a straight edge per section piece per station, a ruled face per section
 * piece per span (between the rails of its two ends), and flat ends for a
 * solid.
 */
function buildShell(spans: { a: number; b: number; cubics: Cubic[] }[], shape: number[], closed: boolean, what: string): ImportShell {
    const nRails = shape.reduce((s, n) => s + n, 0);
    const railOf = (k: number, i: number) => shape.slice(0, k).reduce((s, n) => s + n, 0) + i;
    const vertices: Vec3[] = [];
    const edges: ImportShell['edges'] = [];
    const faces: ImportShell['faces'] = [];
    const fallback: ImportFace[] = [];
    const stations = spans.length + 1;
    const vertex = (j: number, r: number) => j * nRails + r;
    for (let j = 0; j < stations; j++) for (let r = 0; r < nRails; r++) vertices.push(j < spans.length ? spans[j].cubics[r][0] : spans[j - 1].cubics[r][3]);
    // Rail edges: span j, rail r.
    const railEdge = (j: number, r: number) => j * nRails + r;
    spans.forEach((s, j) => s.cubics.forEach((c, r) => edges.push({ from: vertex(j, r), to: vertex(j + 1, r), bezier: { controls: [vertices[vertex(j, r)], c[1], c[2], vertices[vertex(j + 1, r)]], weights: [1, 1, 1, 1] } })));
    // Section edges: station j, loop k, piece i (from point i to the next).
    const pieces = shape.map((n) => (closed ? n : n - 1));
    const perStation = pieces.reduce((s, n) => s + n, 0);
    const sectionBase = edges.length;
    const sectionEdge = (j: number, k: number, i: number) => sectionBase + j * perStation + pieces.slice(0, k).reduce((s, n) => s + n, 0) + i;
    for (let j = 0; j < stations; j++) {
        shape.forEach((n, k) => {
            for (let i = 0; i < pieces[k]; i++) {
                const a = vertex(j, railOf(k, i)), b = vertex(j, railOf(k, (i + 1) % n));
                if (hypot3(vertices[a][0] - vertices[b][0], vertices[a][1] - vertices[b][1], vertices[a][2] - vertices[b][2]) === 0) throw new IfcUnsupported(what, sentences(say('ifc-why.section-two-points-place')));
                edges.push({ from: a, to: b });
            }
        });
    }
    const back = (e: number) => -(e + 1);
    // Side faces: outward is the piece's direction × the tangent; the loop runs B forward, across to A, A back, across to B.
    spans.forEach((_, j) => {
        shape.forEach((n, k) => {
            for (let i = 0; i < pieces[k]; i++) {
                const ra = railOf(k, i), rb = railOf(k, (i + 1) % n);
                const loop = [railEdge(j, rb), back(sectionEdge(j + 1, k, i)), back(railEdge(j, ra)), sectionEdge(j, k, i)];
                const surface = sideSurface(edges[railEdge(j, rb)].bezier!, edges[railEdge(j, ra)].bezier!, false);
                const f = faces.length;
                faces.push({ loops: [loop], surface });
                const b0 = vertices[vertex(j, rb)], b1 = vertices[vertex(j + 1, rb)], a1 = vertices[vertex(j + 1, ra)], a0 = vertices[vertex(j, ra)];
                fallback.push({ outer: [b0, b1, a1], shellFace: f }, { outer: [b0, a1, a0], shellFace: f });
            }
        });
    });
    if (closed) {
        // The start faces back along the directrix (its loops turned), the end forward.
        const last = stations - 1;
        const start = shape.map((n, k) => Array.from({ length: n }, (_, i) => back(sectionEdge(0, k, n - 1 - i))));
        const end = shape.map((n, k) => Array.from({ length: n }, (_, i) => sectionEdge(last, k, i)));
        const pts = (j: number, k: number) => Array.from({ length: shape[k] }, (_, i) => vertices[vertex(j, railOf(k, i))]);
        faces.push({ loops: start });
        fallback.push({ outer: pts(0, 0).reverse(), ...(shape.length > 1 ? { holes: shape.slice(1).map((_, k) => pts(0, k + 1).reverse()) } : {}), shellFace: faces.length - 1 });
        faces.push({ loops: end });
        fallback.push({ outer: pts(last, 0), ...(shape.length > 1 ? { holes: shape.slice(1).map((_, k) => pts(last, k + 1)) } : {}), shellFace: faces.length - 1 });
    }
    return { vertices, edges, faces, fallback };
}
