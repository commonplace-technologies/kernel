/**
 * Pipe networks read from LandXML: each structure (a manhole or inlet) and
 * each pipe as a solid, in meters about its own center. A round structure
 * is a cylinder from its sump to its rim; a round pipe is a cylinder from
 * its invert at one structure's center to its invert at the other's, its
 * bore's bottom on the invert. Each is as wide as its outside: the stated
 * diameter (or width) and twice the stated wall thickness.
 * @internal
 */
import { offset } from '@commonplace-technologies/kernel';
import { cuboid, drawEllipse, drawPolyline, HalfEdgeMesh, hypot2, hypot3, meshVerbContext, modelOf, type Model, type Vec3 } from '@commonplace-technologies/kernel/step-support';

/** A whole turn, for a sector base that is a disc. */
const FULL_TURN_DEGREES = 360;
import { decimalToNumber, parseDecimal } from './landXmlDecimal';
import { LANDXML_LINEAR_UNITS, readPoint, type LandXmlFrame } from './landXmlFrame';
import type { XmlElement } from './landXmlParse';

/**
 * Why one pipe or structure was not built: a shape it cannot build
 * exactly, or a number or reference it lacks.
 * @internal
 */
export type PipeProblem =
    | { readonly why: 'shape'; readonly shape: string }
    | { readonly why: 'curved' }
    | { readonly why: 'missing'; readonly what: string }
    | { readonly why: 'unit'; readonly unit: string }
    /** Its section, in the unit the file states for it, is larger than the pipe is long: the unit is likely wrong. */
    | { readonly why: 'oversize'; readonly size: string; readonly unit: string; readonly length: number };

/**
 * One structure or pipe read: a cylinder or box in the file frame, or why not.
 * @internal
 */
export interface PipePartRead {
    readonly name: string;
    /** For a pipe: the structures it runs from and to. */
    readonly from?: string;
    readonly to?: string;
    readonly solid?: PipeSolid;
    readonly problem?: PipeProblem;
    /** A structure that is only where pipes join (a Connection): it has no body to build. */
    readonly connection?: true;
    /** A pipe that is an open channel: built as its section, the room the water has, without walls. */
    readonly channel?: true;
}

/** The shapes a Pipe states, as LandXML names them. */
const PIPE_SHAPES = ['CircPipe', 'EggPipe', 'ElliPipe', 'RectPipe', 'Channel'];

/**
 * A solid to build: a round one (a cylinder from `base` along `axis`), or a
 * square one (a box on the rectangle `corners`, raised `height` along its normal).
 * @internal
 */
export type PipeSolid =
    | { readonly kind: 'round'; readonly base: Vec3; readonly axis: Vec3; readonly radius: number; readonly length: number }
    | { readonly kind: 'square'; readonly corners: readonly [Vec3, Vec3, Vec3, Vec3]; readonly height: number }
    /** A flat section (a polygon, or an ellipse about `center` with semi-axes `across` and `up`) swept straight along `axis`. */
    | { readonly kind: 'polygon'; readonly corners: readonly Vec3[]; readonly axis: Vec3; readonly length: number }
    | { readonly kind: 'oval'; readonly center: Vec3; readonly across: Vec3; readonly up: number; readonly axis: Vec3; readonly length: number };

/**
 * One PipeNetwork read.
 * @internal
 */
export interface PipeNetworkRead {
    readonly name: string;
    readonly kind: string;
    readonly structures: readonly PipePartRead[];
    readonly pipes: readonly PipePartRead[];
}

const num = (s: string | undefined): number | undefined => {
    const d = s === undefined ? undefined : parseDecimal(s);
    return d === undefined ? undefined : decimalToNumber(d);
};

/** Meters in one of a collection's diameter and width units: its own Units element's, else the file's, else its linear unit. */
function sizeMeters(collection: XmlElement, fileUnits: XmlElement | undefined, linearMeters: number): { diameter: number; width: number; height: number; names: Readonly<Record<string, string>> } | PipeProblem {
    const systemOf = (u: XmlElement | undefined) => u?.children.find((c) => c.name === 'Metric' || c.name === 'Imperial');
    const own = systemOf(collection.children.find((c) => c.name === 'Units')), file = systemOf(fileUnits);
    const names: Record<string, string> = {};
    const unit = (attr: string): number | PipeProblem => {
        // Unstated, a size is in the linear unit: the collection's own, else the file's.
        const name = own?.attrs[attr] ?? file?.attrs[attr] ?? own?.attrs.linearUnit;
        if (name === undefined) {
            names[attr] = file?.attrs.linearUnit ?? '';
            return linearMeters;
        }
        names[attr] = name;
        const m = LANDXML_LINEAR_UNITS[name];
        return m === undefined ? { why: 'unit', unit: name } : m;
    };
    const diameter = unit('diameterUnit'), width = unit('widthUnit'), height = unit('heightUnit');
    if (typeof diameter !== 'number') return diameter;
    if (typeof width !== 'number') return width;
    if (typeof height !== 'number') return height;
    return { diameter, width, height, names };
}

/**
 * Every PipeNetwork under the file's PipeNetworks, read in `frame`.
 * @internal
 */
export function readPipeNetworks(networks: readonly XmlElement[], frame: LandXmlFrame, fileUnits: XmlElement | undefined): PipeNetworkRead[] {
    return networks.map((net) => {
        const structs = net.children.find((c) => c.name === 'Structs');
        const pipesEl = net.children.find((c) => c.name === 'Pipes');
        const structEls = structs?.children.filter((c) => c.name === 'Struct') ?? [];
        const pipeEls = pipesEl?.children.filter((c) => c.name === 'Pipe') ?? [];
        const structSizes = structs ? sizeMeters(structs, fileUnits, frame.units.meters) : undefined;
        const pipeSizes = pipesEl ? sizeMeters(pipesEl, fileUnits, frame.units.meters) : undefined;
        // Each structure's center in the frame (meters), and its inverts by pipe (meters above the origin).
        const centers = new Map<string, Vec3>();
        const inverts = new Map<string, number>();
        for (const s of structEls) {
            const c = s.children.find((x) => x.name === 'Center');
            const t = c && readPoint(c.text);
            if (t) centers.set(s.attrs.name ?? '', frame.point(t));
            for (const inv of s.children.filter((x) => x.name === 'Invert')) {
                const z = inv.attrs.elev !== undefined ? parseDecimal(inv.attrs.elev) : undefined;
                if (z && inv.attrs.refPipe !== undefined) inverts.set(`${s.attrs.name ?? ''}|${inv.attrs.refPipe}`, frame.height(z));
            }
        }
        const structures = structEls.map((s): PipePartRead => {
            const name = s.attrs.name ?? '';
            const shape = s.children.find((x) => ['CircStruct', 'RectStruct', 'InletStruct', 'OutletStruct', 'Connection'].includes(x.name));
            if (shape?.name === 'Connection') return { name, connection: true };
            if (shape?.name !== 'CircStruct') return { name, problem: { why: 'shape', shape: shape?.name ?? 'Struct' } };
            if (!structSizes || 'why' in structSizes) return { name, problem: structSizes ?? { why: 'missing', what: 'Structs' } };
            const center = centers.get(name);
            if (!center) return { name, problem: { why: 'missing', what: 'Center' } };
            const rimD = s.attrs.elevRim !== undefined ? parseDecimal(s.attrs.elevRim) : undefined;
            const sumpD = s.attrs.elevSump !== undefined ? parseDecimal(s.attrs.elevSump) : undefined;
            if (!rimD || !sumpD) return { name, problem: { why: 'missing', what: 'elevRim, elevSump' } };
            const rim = frame.height(rimD), sump = frame.height(sumpD);
            if (!(rim > sump)) return { name, problem: { why: 'missing', what: 'elevRim, elevSump' } };
            const d = num(shape.attrs.diameter);
            if (d === undefined || !(d > 0)) return { name, problem: { why: 'missing', what: 'diameter' } };
            const wall = (num(shape.attrs.thickness) ?? 0) * structSizes.diameter;
            return { name, solid: { kind: 'round', base: [center[0], center[1], sump], axis: [0, 0, 1], radius: (d * structSizes.diameter) / 2 + wall, length: rim - sump } };
        });
        const pipes = pipeEls.map((p): PipePartRead => {
            const name = p.attrs.name ?? '', from = p.attrs.refStart ?? '', to = p.attrs.refEnd ?? '';
            const ends = { from, to };
            if (!pipeSizes || 'why' in pipeSizes) return { name, ...ends, problem: pipeSizes ?? { why: 'missing', what: 'Pipes' } };
            const shape = p.children.find((x) => PIPE_SHAPES.includes(x.name));
            if (!shape || shape.name === 'EggPipe') return { name, ...ends, problem: { why: 'shape', shape: shape?.name ?? 'Pipe' } };
            if (p.children.some((x) => x.name === 'Center')) return { name, ...ends, problem: { why: 'curved' } };
            const a = centers.get(from), b = centers.get(to);
            const za = inverts.get(`${from}|${name}`), zb = inverts.get(`${to}|${name}`);
            if (!a || !b) return { name, ...ends, problem: { why: 'missing', what: 'refStart, refEnd' } };
            if (za === undefined || zb === undefined) return { name, ...ends, problem: { why: 'missing', what: 'Invert' } };
            // The bottom of the bore runs from invert to invert, center to center.
            const bottom: Vec3 = [a[0], a[1], za];
            const v: Vec3 = [b[0] - a[0], b[1] - a[1], zb - za];
            const length = hypot3(v[0], v[1], v[2]);
            const axis: Vec3 = [v[0] / length, v[1] / length, v[2] / length];
            // Across the pipe, level and to its right; and up, square to the axis and to across (across × axis).
            const level = hypot2(axis[0], axis[1]);
            if (!(length > 0) || !(level > 0)) return { name, ...ends, problem: { why: 'missing', what: 'refStart, refEnd' } };
            const across: Vec3 = [axis[1] / level, -axis[0] / level, 0];
            const up: Vec3 = [across[1] * axis[2] - across[2] * axis[1], across[2] * axis[0] - across[0] * axis[2], across[0] * axis[1] - across[1] * axis[0]];
            const at = (side: number, rise: number): Vec3 => [bottom[0] + across[0] * side + up[0] * rise, bottom[1] + across[1] * side + up[1] * rise, bottom[2] + across[2] * side + up[2] * rise];
            const size = (attr: string, unit: number): number | undefined => {
                const n = num(shape.attrs[attr]);
                return n === undefined || !(n >= 0) ? undefined : n * unit;
            };
            const wall = size('thickness', pipeSizes.diameter) ?? 0;
            const missing = (what: string): PipePartRead => ({ name, ...ends, problem: { why: 'missing', what } });
            // A section larger than the pipe is long is written in some other unit than the one stated.
            const oversize = (sizes: readonly (readonly [string, number, string])[]): PipePartRead | undefined => {
                const big = sizes.find(([, meters]) => meters > length);
                if (!big) return undefined;
                const [attr, , unitAttr] = big;
                return { name, ...ends, problem: { why: 'oversize', size: `${attr}="${shape.attrs[attr]}"`, unit: pipeSizes.names[unitAttr] ?? '', length } };
            };
            switch (shape.name) {
                case 'CircPipe': {
                    const d = size('diameter', pipeSizes.diameter);
                    if (!d) return missing('diameter');
                    const big = oversize([['diameter', d, 'diameterUnit']]);
                    if (big) return big;
                    return { name, ...ends, solid: { kind: 'round', base: at(0, d / 2), axis, radius: d / 2 + wall, length } };
                }
                case 'ElliPipe': {
                    const h = size('height', pipeSizes.height), w = size('span', pipeSizes.width);
                    if (!h || !w) return missing('height, span');
                    const big = oversize([['height', h, 'heightUnit'], ['span', w, 'widthUnit']]);
                    if (big) return big;
                    const half = w / 2 + wall;
                    return { name, ...ends, solid: { kind: 'oval', center: at(0, h / 2), across: [across[0] * half, across[1] * half, across[2] * half], up: h / 2 + wall, axis, length } };
                }
                case 'RectPipe': {
                    const h = size('height', pipeSizes.height), w = size('width', pipeSizes.width);
                    if (!h || !w) return missing('height, width');
                    const big = oversize([['height', h, 'heightUnit'], ['width', w, 'widthUnit']]);
                    if (big) return big;
                    const half = w / 2 + wall;
                    return { name, ...ends, solid: { kind: 'square', corners: [at(half, -wall), at(-half, -wall), at(-half, h + wall), at(half, h + wall)], height: length } };
                }
                default: {
                    // A Channel: open at the top, its section from the bottom width at the invert to the top width a height above.
                    const h = size('height', pipeSizes.height), top = size('widthTop', pipeSizes.width), floor = size('widthBottom', pipeSizes.width);
                    if (!h || !top || floor === undefined) return missing('height, widthTop, widthBottom');
                    const big = oversize([['height', h, 'heightUnit'], ['widthTop', top, 'widthUnit'], ['widthBottom', floor, 'widthUnit']]);
                    if (big) return big;
                    const corners = floor > 0 ? [at(-floor / 2, 0), at(floor / 2, 0), at(top / 2, h), at(-top / 2, h)] : [at(0, 0), at(top / 2, h), at(-top / 2, h)];
                    return { name, ...ends, channel: true, solid: { kind: 'polygon', corners, axis, length } };
                }
            }
        });
        return { name: net.attrs.name ?? '', kind: net.attrs.pipeNetType ?? '', structures, pipes };
    });
}

/**
 * Where a solid is built about: the middle of its axis (for a box, of its base raised half its height).
 * @internal
 */
export function solidCenter(s: PipeSolid): Vec3 {
    const along = (p: Vec3, axis: Vec3, length: number): Vec3 => [p[0] + (axis[0] * length) / 2, p[1] + (axis[1] * length) / 2, p[2] + (axis[2] * length) / 2];
    if (s.kind === 'round') return along(s.base, s.axis, s.length);
    if (s.kind === 'oval') return along(s.center, s.axis, s.length);
    const c = s.corners, n = c.length;
    const mid: Vec3 = [c.reduce((t, p) => t + p[0], 0) / n, c.reduce((t, p) => t + p[1], 0) / n, c.reduce((t, p) => t + p[2], 0) / n];
    if (s.kind === 'polygon') return along(mid, s.axis, s.length);
    // A square base's normal, (c1 − c0) × (c3 − c0), unit.
    const e1 = [c[1][0] - c[0][0], c[1][1] - c[0][1], c[1][2] - c[0][2]], e3 = [c[3][0] - c[0][0], c[3][1] - c[0][1], c[3][2] - c[0][2]];
    const nn: Vec3 = [e1[1] * e3[2] - e1[2] * e3[1], e1[2] * e3[0] - e1[0] * e3[2], e1[0] * e3[1] - e1[1] * e3[0]];
    const l = hypot3(nn[0], nn[1], nn[2]);
    return along(mid, [nn[0] / l, nn[1] / l, nn[2] / l], s.height);
}

/**
 * A solid built about `at`, or the kernel's refusal code.
 * @internal
 */
export async function buildSolid(s: PipeSolid, at: Vec3): Promise<{ model: Model } | { refused: string }> {
    const local = (p: Vec3): Vec3 => [p[0] - at[0], p[1] - at[1], p[2] - at[2]];
    if (s.kind === 'round' || s.kind === 'square') {
        let base;
        if (s.kind === 'round') {
            const n = s.axis;
            // A direction square to the axis, for the rim point.
            const helper: Vec3 = Math.abs(n[2]) < Math.SQRT1_2 ? [0, 0, 1] : [1, 0, 0];
            const u: Vec3 = [helper[1] * n[2] - helper[2] * n[1], helper[2] * n[0] - helper[0] * n[2], helper[0] * n[1] - helper[1] * n[0]];
            const ul = hypot3(u[0], u[1], u[2]);
            const c = local(s.base);
            base = { kind: 'sector' as const, center: c, rim: [c[0] + (s.radius * u[0]) / ul, c[1] + (s.radius * u[1]) / ul, c[2] + (s.radius * u[2]) / ul] as Vec3, normal: n, sweepDegrees: FULL_TURN_DEGREES };
        } else {
            base = { kind: 'rectangle' as const, corners: s.corners.map(local) as [Vec3, Vec3, Vec3, Vec3] };
        }
        const mesh = new HalfEdgeMesh();
        const made = await cuboid(meshVerbContext(mesh), { base, height: s.kind === 'round' ? s.length : s.height });
        return made.ok ? { model: modelOf(mesh) } : { refused: made.error?.code ?? 'refused' };
    }
    // A section drawn as a face, then pushed along the axis. A lone face's normal is the kernel's to choose:
    // pushed one way, and drawn again and pushed the other way if the solid went behind the section.
    const o = local(s.kind === 'polygon' ? s.corners[0] : s.center);
    const sweep = async (distance: number): Promise<{ mesh: HalfEdgeMesh; ahead: number } | { refused: string }> => {
        const m = new HalfEdgeMesh(), c = meshVerbContext(m);
        const drawn = s.kind === 'polygon'
            ? await drawPolyline(c, { points: s.corners.map(local), closed: true })
            : await drawEllipse(c, { center: local(s.center), axis: [...s.across], secondRadius: s.up, normal: [...s.axis] });
        if (!drawn.ok) return { refused: drawn.error?.code ?? 'refused' };
        const [face] = [...m.faces.keys()];
        if (face === undefined || m.faces.size !== 1) return { refused: 'no-face' };
        const pushed = await offset(c, { mode: 'push', faceIds: [face], distance });
        if (!pushed.ok) return { refused: pushed.error?.code ?? 'refused' };
        let ahead = 0;
        for (const v of m.vertices.values()) ahead = Math.max(ahead, (v.position.x - o[0]) * s.axis[0] + (v.position.y - o[1]) * s.axis[1] + (v.position.z - o[2]) * s.axis[2]);
        return { mesh: m, ahead };
    };
    let made = await sweep(s.length);
    if ('mesh' in made && made.ahead < s.length / 2) made = await sweep(-s.length);
    return 'mesh' in made ? { model: modelOf(made.mesh) } : made;
}
