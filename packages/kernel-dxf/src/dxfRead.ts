/**
 * A DXF file read as a flat drawing (any version from R12 on, ASCII):
 * the unit (`$INSUNITS`), the layers (name, color, line type, line weight, whether it plots) and the
 * entities of model space: LINE, CIRCLE, ARC, ELLIPSE, SPLINE, LWPOLYLINE
 * and 2D POLYLINE (with bulges), TEXT and MTEXT, and INSERT, its block's
 * entities placed (moved, scaled, turned and mirrored, nested, in rows and
 * columns). An entity in an object coordinate system facing down (`210`
 * … `230` = 0, 0, −1, as mirrored CAD drawings write arcs) is mirrored
 * into place. A circle or arc scaled unevenly by an INSERT becomes an
 * ellipse. What is not read (3D entities, hatches, dimensions, images,
 * paper space) is counted by type.
 * @internal
 */
import { toDegrees } from '@commonplace-technologies/kernel/step-support';
import { pageArc, pageEllipse, type PageCurve } from '@commonplace-technologies/kernel/step-support';
import { curveEntities } from './paperDxf';
import { RESOLUTION_REL } from '@commonplace-technologies/kernel/step-support';
import type { DxfDrawing, DxfEntity, DxfLayer, DxfPoint, DxfUnits } from './dxfTypes';
import { say, sentences } from '@commonplace-technologies/kernel/step-support';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/** A group: its code and its value as written. */
interface Group { code: number; value: string }

/**
 * What `readDxfText` read, or why it could not.
 * @internal
 */
export type DxfReadOutcome =
    | { ok: true; drawing: DxfDrawing; version: string; skipped: Record<string, number> }
    | { ok: false; message: string };

const UNITS: Record<number, DxfUnits> = { 0: 'unitless', 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' };
const TURN = 2 * Math.PI;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** The file's groups, or a message saying why there are none. */
function groupsOf(source: string): Group[] | string {
    if (source.startsWith('AutoCAD Binary DXF')) return 'a binary DXF file given as text: pass its bytes';
    const lines = source.split(/\r\n|\r|\n/);
    const out: Group[] = [];
    for (let i = 0; i + 1 < lines.length; i += 2) {
        const code = Number(lines[i].trim());
        if (!Number.isInteger(code)) return `line ${i + 1} should be a group code, not "${lines[i].slice(0, 40)}"`;
        out.push({ code, value: lines[i + 1] });
        // The file ends at `EOF`; what a program left after it is not read.
        if (code === 0 && lines[i + 1].trim() === 'EOF') break;
    }
    return out;
}

/** One entity's groups (its type, then every group to the next `0`). */
interface RawEntity { type: string; groups: Group[] }

const first = (e: RawEntity, code: number): string | undefined => e.groups.find((g) => g.code === code)?.value;
const numOf = (e: RawEntity, code: number, fallback = 0): number => {
    const v = first(e, code);
    const n = v === undefined ? fallback : Number(v.trim());
    return Number.isFinite(n) ? n : fallback;
};
const all = (e: RawEntity, code: number): number[] => e.groups.filter((g) => g.code === code).map((g) => Number(g.value.trim()));

/** An MTEXT code that takes a value up to `;`: font, height, color, alignment, tracking, width, paragraph… */
const MTEXT_VALUE_CODES = new Set('ACcFfHQTWpa'.split(''));

/** AutoCAD's control codes, `%%` and a letter, as the symbols they stand for. */
const CONTROL_SYMBOLS: Record<string, string> = { d: '°', p: '±', c: 'Ø', '%': '%' };

/**
 * A string from the file as plain text, read left to right in one pass:
 * `\U+XXXX` the character, AutoCAD's control codes (`%%d`, `%%p`, `%%c`,
 * `%%%`) the symbols they stand for, and in MTEXT (`mtext`) `\P` and `\N`
 * (paragraph, column) a new line, `\~` a space, a stacked fraction
 * `\Sa^b;` as `a/b`, `\\`, `\{` and `\}` the character, and the
 * formatting codes and grouping braces left out. One pass, so what one
 * escape gives is never read as the start of another: `%%%d` is a percent
 * sign and a d, and in MTEXT `\\U+0041` a backslash and `U+0041`.
 */
function readString(t: string, mtext = false): string {
    let out = '';
    for (let i = 0; i < t.length; i++) {
        const ch = t[i];
        const unicode = ch === '\\' ? /^U\+([0-9A-Fa-f]{4})/.exec(t.slice(i + 1, i + 7)) : null;
        if (unicode) { out += String.fromCharCode(parseInt(unicode[1], 16)); i += 6; continue; }
        if (ch === '%' && t[i + 1] === '%' && (t[i + 2] ?? '').toLowerCase() in CONTROL_SYMBOLS) { out += CONTROL_SYMBOLS[t[i + 2].toLowerCase()]; i += 2; continue; }
        if (!mtext) { out += ch; continue; }
        if (ch === '{' || ch === '}') continue;
        if (ch !== '\\' || i + 1 >= t.length) { out += ch; continue; }
        const code = t[++i];
        if (code === 'P' || code === 'N') out += '\n';
        else if (code === '~') out += ' ';
        else if (code === '\\' || code === '{' || code === '}') out += code;
        else if (code === 'S' || MTEXT_VALUE_CODES.has(code)) {
            const end = t.indexOf(';', i + 1);
            const value = t.slice(i + 1, end < 0 ? t.length : end);
            if (code === 'S') out += value.replace(/[\^#]/, '/');
            i = end < 0 ? t.length : end;
        } else if (!'LlOoKkX'.includes(code)) out += `\\${code}`;
    }
    return out;
}

/**
 * A 2D affine map, `p ↦ A p + t`, and whether it is a similarity (keeps
 * circles circles).
 */
interface Placement { a: number; b: number; c: number; d: number; tx: number; ty: number; similar: boolean }
const IDENTITY: Placement = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0, similar: true };
const apply = (m: Placement, p: DxfPoint): DxfPoint => [m.a * p[0] + m.b * p[1] + m.tx, m.c * p[0] + m.d * p[1] + m.ty];
const applyVector = (m: Placement, v: DxfPoint): DxfPoint => [m.a * v[0] + m.b * v[1], m.c * v[0] + m.d * v[1]];
const compose = (outer: Placement, inner: Placement): Placement => ({
    a: outer.a * inner.a + outer.b * inner.c, b: outer.a * inner.b + outer.b * inner.d,
    c: outer.c * inner.a + outer.d * inner.c, d: outer.c * inner.b + outer.d * inner.d,
    tx: outer.a * inner.tx + outer.b * inner.ty + outer.tx, ty: outer.c * inner.tx + outer.d * inner.ty + outer.ty,
    similar: outer.similar && inner.similar,
});
/** The object coordinate system of an extrusion `(0, 0, ±1)`: the identity, or the mirror `x ↦ −x`; null for any other. */
function ocsOf(e: RawEntity): Placement | null {
    const nx = numOf(e, 210), ny = numOf(e, 220), nz = numOf(e, 230, 1);
    if (nx !== 0 || ny !== 0 || Math.abs(nz) !== 1) return null;
    return nz > 0 ? IDENTITY : { ...IDENTITY, a: -1 };
}
const det = (m: Placement) => m.a * m.d - m.b * m.c;

/** A circular arc (or whole circle) placed by `m`, as the entities it is. */
function placedArc(m: Placement, layer: string, center: DxfPoint, r: number, start: number, sweep: number): DxfEntity[] {
    if (m.similar) {
        // A similarity: still a circle, of radius r·s; a mirror turns it the other way.
        const s = Math.sqrt(Math.abs(det(m)));
        const turn = libm.atan2(m.c, m.a);
        const mirror = det(m) < 0;
        const c = apply(m, center);
        if (Math.abs(sweep) >= TURN) return [{ kind: 'circle', layer, center: c, radius: r * s }];
        // A point at angle θ goes to angle turn ± θ.
        const at = (th: number) => (mirror ? turn - th : turn + th);
        const a0 = mirror ? at(start + sweep) : at(start);
        return curveEntities(pageArc(c, r * s, a0, sweep), layer) ?? [];
    }
    const curve: PageCurve = pageEllipse(apply(m, center), applyVector(m, [r, 0]), applyVector(m, [0, r]), start, sweep);
    return curveEntities(curve, layer) ?? [];
}

/** A polyline's points and bulges placed by `m`: kept as one polyline under a similarity, else broken into lines and elliptic arcs. */
function placedPolyline(m: Placement, layer: string, points: DxfPoint[], bulges: number[], closed: boolean): DxfEntity[] {
    if (points.length === 0) return [];
    const flip = det(m) < 0;
    if (m.similar || bulges.every((b) => b === 0)) {
        const anyBulge = bulges.some((b) => b !== 0);
        return [{
            kind: 'polyline', layer, points: points.map((p) => apply(m, p)), closed,
            ...(anyBulge ? { bulges: bulges.map((b) => (flip ? -b : b)) } : {}),
        }];
    }
    const out: DxfEntity[] = [];
    const n = closed ? points.length : points.length - 1;
    for (let i = 0; i < n; i++) {
        const p = points[i], q = points[(i + 1) % points.length], b = bulges[i] ?? 0;
        if (b === 0) { out.push({ kind: 'line', layer, from: apply(m, p), to: apply(m, q) }); continue; }
        const arc = bulgeArc(p, q, b);
        pushAll(out, placedArc(m, layer, arc.center, arc.radius, arc.start, arc.sweep));
    }
    return out;
}

/**
 * The arc a bulge draws from `p` to `q`: its turn is `4 · atan(bulge)`,
 * counterclockwise when positive.
 * @internal
 */
export function bulgeArc(p: DxfPoint, q: DxfPoint, bulge: number): { center: DxfPoint; radius: number; start: number; sweep: number } {
    const sweep = 4 * libm.atan(bulge);
    const dx = q[0] - p[0], dy = q[1] - p[1];
    const chord = Math.sqrt(dx * dx + dy * dy);
    const radius = chord / (2 * Math.abs(libm.sin(sweep / 2)));
    // The center is off the chord's midpoint, to the left for a counterclockwise arc of less than a half turn.
    const h = (chord / 2) / libm.tan(sweep / 2);
    const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
    const center: DxfPoint = [mx - (dy / chord) * h, my + (dx / chord) * h];
    return { center, radius, start: libm.atan2(p[1] - center[1], p[0] - center[0]), sweep };
}

interface Context {
    blocks: Map<string, { base: DxfPoint; entities: RawEntity[] }>;
    skipped: Record<string, number>;
    depth: number;
    /** What blocks have placed so far in this read: each copy of a block, and each entity read inside one. */
    placed: number;
}
/**
 * The most that blocks may place in one read, copies and the entities in
 * them together: a guard against a file of a few hundred bytes whose
 * repeated or nested blocks would place billions.
 */
const MAX_BLOCK_PLACED = 2_000_000;
/** Thrown inside the read when blocks place more than {@link MAX_BLOCK_PLACED}; the read refuses. */
class TooManyPlaced extends Error {}
const place = (ctx: Context): void => { if (++ctx.placed > MAX_BLOCK_PLACED) throw new TooManyPlaced(); };
/** `items` added to the end of `out` one by one: spread into `push`, a long list overflows the call stack. */
const append = <T>(out: T[], items: readonly T[]): void => { for (const item of items) out.push(item); };
const skip = (ctx: Context, what: string) => { ctx.skipped[what] = (ctx.skipped[what] ?? 0) + 1; };

/** The longest chain of nested INSERTs followed: deeper is taken for a block that inserts itself. */
const MAX_BLOCK_DEPTH = 64;

/**
 * Whether group `code` holds a real number: coordinates (10–39), distances,
 * scales and angles (40–59), more reals (110–149), the extrusion
 * (210–239), and extended data reals (1010–1059).
 */
const isRealCode = (code: number): boolean =>
    (code >= 10 && code <= 59) || (code >= 110 && code <= 149) || (code >= 210 && code <= 239) || (code >= 1010 && code <= 1059);

/**
 * Whether a real-number group of `e` (or of a VERTEX after it) is not a
 * finite number: an infinity, a NaN, or text that is not a number. Such an
 * entity is left out and counted, never read with the bad value replaced.
 */
const holdsBadNumber = (e: RawEntity, vertices: readonly RawEntity[] = []): boolean =>
    [e, ...vertices].some((r) => r.groups.some((g) => isRealCode(g.code) && !(g.value.trim() !== '' && Number.isFinite(Number(g.value.trim())))));

/**
 * The most a DXF real may be, as a saved model's coordinates: a far
 * georeferenced point in millimeters with room to spare. Past it, drawing
 * an entity takes without end.
 */
const MAX_REAL = 1e12;
/** Whether the entity (or its vertices) holds a real past {@link MAX_REAL}. */
const holdsFarNumber = (e: RawEntity, vertices: readonly RawEntity[] = []): boolean =>
    [e, ...vertices].some((r) => r.groups.some((g) => isRealCode(g.code) && Math.abs(Number(g.value.trim())) > MAX_REAL));

/** One raw entity (with the VERTEX entities after a POLYLINE) placed by `m`, as drawing entities. */
function readEntity(e: RawEntity, vertices: RawEntity[], m: Placement, parentLayer: string, ctx: Context): DxfEntity[] {
    if (numOf(e, 67) === 1) { skip(ctx, /* internal */ 'paper space'); return []; }
    if (holdsBadNumber(e, vertices)) { skip(ctx, /* internal */ `${e.type} (a number that is not finite)`); return []; }
    if (holdsFarNumber(e, vertices)) { skip(ctx, /* internal */ `${e.type} (a number past 1e12)`); return []; }
    const own = readString(first(e, 8) ?? '0');
    // An entity on layer 0 inside a block takes the layer of the INSERT that places it.
    const layer = own === '0' && ctx.depth > 0 ? parentLayer : own;
    const p = (cx: number): DxfPoint => [numOf(e, cx), numOf(e, cx + 10)];
    const ocsPlaced = () => { const o = ocsOf(e); return o ? compose(m, o) : null; };
    switch (e.type) {
        case 'LINE': {
            const from = p(10), to = p(11);
            // No length: its ends apart by no more than the rounding of their coordinates.
            const size = Math.max(1, Math.abs(from[0]), Math.abs(from[1]), Math.abs(to[0]), Math.abs(to[1]));
            if (Math.abs(from[0] - to[0]) <= RESOLUTION_REL * size && Math.abs(from[1] - to[1]) <= RESOLUTION_REL * size) { skip(ctx, /* internal */ 'LINE (no length)'); return []; }
            return [{ kind: 'line', layer, from: apply(m, from), to: apply(m, to) }];
        }
        case 'CIRCLE': case 'ARC': {
            const mo = ocsPlaced();
            if (!mo) { skip(ctx, /* internal */ `${e.type} (not in the drawing's plane)`); return []; }
            const r = numOf(e, 40);
            if (!(r > 0)) { skip(ctx, /* internal */ `${e.type} (no radius)`); return []; }
            if (e.type === 'CIRCLE') return placedArc(mo, layer, p(10), r, 0, TURN);
            const s = rad(numOf(e, 50)), t = rad(numOf(e, 51));
            let sweep = ((t - s) % TURN + TURN) % TURN;
            if (sweep === 0) sweep = TURN;
            return placedArc(mo, layer, p(10), r, s, sweep);
        }
        case 'ELLIPSE': {
            const nz = numOf(e, 230, 1);
            if (numOf(e, 210) !== 0 || numOf(e, 220) !== 0 || Math.abs(nz) !== 1) { skip(ctx, /* internal */ 'ELLIPSE (not in the drawing\'s plane)'); return []; }
            const center = p(10), major = p(11), ratio = numOf(e, 40, 1);
            let s = numOf(e, 41, 0), t = numOf(e, 42, TURN);
            const minor: DxfPoint = [-major[1] * ratio, major[0] * ratio];
            // Facing down, the parameter runs clockwise: the same points are θ = −t in the upward frame.
            if (nz < 0) [s, t] = [-t, -s];
            if (m.similar) {
                // Still an ellipse of the same shape: its major axis moved, its parameter reversed by a mirror.
                if (det(m) < 0) [s, t] = [-t, -s];
                return [{ kind: 'ellipse', layer, center: apply(m, center), majorAxis: applyVector(m, major), ratio, startParam: s, endParam: t }];
            }
            let sweep = ((t - s) % TURN + TURN) % TURN;
            if (sweep === 0) sweep = TURN;
            const curve: PageCurve = pageEllipse(apply(m, center), applyVector(m, major), applyVector(m, minor), s, sweep);
            return curveEntities(curve, layer) ?? [];
        }
        case 'SPLINE': {
            const degree = numOf(e, 71, 3);
            const knots = all(e, 40);
            const xs = all(e, 10), ys = all(e, 20);
            const weights = all(e, 41);
            if (xs.length === 0) {
                // A spline given by fit points alone: its interpolation is the reader's choice; not read.
                skip(ctx, /* internal */ 'SPLINE (fit points only)');
                return [];
            }
            if (xs.length !== ys.length || knots.length !== xs.length + degree + 1) { skip(ctx, 'SPLINE (malformed)'); return []; }
            const controls = xs.map((x, i) => apply(m, [x, ys[i]]));
            return [{ kind: 'spline', layer, degree, knots, controls, ...(weights.length === controls.length && weights.some((w) => w !== 1) ? { weights } : {}) }];
        }
        case 'LWPOLYLINE': {
            const mo = ocsPlaced();
            if (!mo) { skip(ctx, /* internal */ 'LWPOLYLINE (not in the drawing\'s plane)'); return []; }
            // Each vertex starts at a 10; a 42 after it is its bulge.
            const points: DxfPoint[] = [], bulges: number[] = [];
            for (const g of e.groups) {
                if (g.code === 10) { points.push([Number(g.value), 0]); bulges.push(0); }
                else if (g.code === 20 && points.length) points[points.length - 1] = [points[points.length - 1][0], Number(g.value)];
                else if (g.code === 42 && points.length) bulges[bulges.length - 1] = Number(g.value);
            }
            return placedPolyline(mo, layer, points, bulges, (numOf(e, 70) & 1) === 1);
        }
        case 'POLYLINE': {
            const flags = numOf(e, 70);
            // 8 a 3D polyline, 16 a polygon mesh, 64 a polyface mesh.
            if (flags & (8 | 16 | 64)) { skip(ctx, /* internal */ 'POLYLINE (3D or mesh)'); return []; }
            const mo = ocsPlaced();
            if (!mo) { skip(ctx, /* internal */ 'POLYLINE (not in the drawing\'s plane)'); return []; }
            const pts = vertices.filter((v) => (numOf(v, 70) & 16) === 0);
            return placedPolyline(mo, layer, pts.map((v) => [numOf(v, 10), numOf(v, 20)]), pts.map((v) => numOf(v, 42)), (flags & 1) === 1);
        }
        case 'TEXT': case 'MTEXT': {
            const mo = e.type === 'TEXT' ? ocsPlaced() : m;
            if (!mo) { skip(ctx, /* internal */ 'TEXT (not in the drawing\'s plane)'); return []; }
            let body: string;
            let angle: number;
            let at: DxfPoint;
            if (e.type === 'TEXT') {
                body = readString(first(e, 1) ?? '');
                angle = rad(numOf(e, 50));
                // Aligned text is placed by its second point.
                at = numOf(e, 72) !== 0 || numOf(e, 73) !== 0 ? p(11) : p(10);
            } else {
                body = readString(e.groups.filter((g) => g.code === 3 || g.code === 1).map((g) => g.value).join(''), true);
                angle = first(e, 50) !== undefined ? rad(numOf(e, 50)) : libm.atan2(numOf(e, 21), numOf(e, 11, 1));
                at = p(10);
            }
            const dir = applyVector(mo, [libm.cos(angle), libm.sin(angle)]);
            const turn = libm.atan2(dir[1], dir[0]);
            // Unturned and unmirrored, the file's own degrees, as written.
            const [ux, uy] = applyVector(mo, [1, 0]), [vx, vy] = applyVector(mo, [0, 1]);
            const asWritten = ux === 1 && uy === 0 && vx === 0 && vy === 1 && first(e, 50) !== undefined;
            const degrees = asWritten ? numOf(e, 50) : toDegrees(turn);
            return [{ kind: 'text' as const, layer, at: apply(mo, at), height: numOf(e, 40) * Math.sqrt(Math.abs(det(mo))), degrees, text: body }];
        }
        case 'INSERT': {
            const name = first(e, 2) ?? '';
            const block = ctx.blocks.get(name);
            if (!block) { skip(ctx, /* internal */ 'INSERT (no such block)'); return []; }
            if (ctx.depth >= MAX_BLOCK_DEPTH) { skip(ctx, /* internal */ 'INSERT (nested too deep)'); return []; }
            const mo = ocsPlaced();
            if (!mo) { skip(ctx, /* internal */ 'INSERT (not in the drawing\'s plane)'); return []; }
            const sx = numOf(e, 41, 1), sy = numOf(e, 42, 1), rot = rad(numOf(e, 50));
            const cols = Math.max(1, numOf(e, 70, 1)), rows = Math.max(1, numOf(e, 71, 1));
            if (cols * rows > MAX_BLOCK_PLACED) throw new TooManyPlaced();
            const dc = numOf(e, 44), dr = numOf(e, 45);
            const cs = libm.cos(rot), sn = libm.sin(rot);
            const out: DxfEntity[] = [];
            for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
                // Rows and columns step along the insert's own turned axes.
                const ox = c * dc, oy = r * dr;
                const at: DxfPoint = [numOf(e, 10) + cs * ox - sn * oy, numOf(e, 20) + sn * ox + cs * oy];
                const local: Placement = {
                    a: cs * sx, b: -sn * sy, c: sn * sx, d: cs * sy,
                    tx: at[0] - (cs * sx * block.base[0] - sn * sy * block.base[1]),
                    ty: at[1] - (sn * sx * block.base[0] + cs * sy * block.base[1]),
                    similar: Math.abs(sx) === Math.abs(sy),
                };
                const placed = compose(mo, local);
                place(ctx);
                ctx.depth++;
                append(out, readEntities(block.entities, placed, layer, ctx));
                ctx.depth--;
            }
            return out;
        }
        default:
            skip(ctx, e.type);
            return [];
    }
}

/** Raw entities read in order, a POLYLINE with the VERTEX entities after it. */
function readEntities(raw: readonly RawEntity[], m: Placement, parentLayer: string, ctx: Context): DxfEntity[] {
    const out: DxfEntity[] = [];
    for (let i = 0; i < raw.length; i++) {
        const e = raw[i];
        if (e.type === 'VERTEX' || e.type === 'SEQEND' || e.type === 'ATTRIB') continue;
        const vertices: RawEntity[] = [];
        if (e.type === 'POLYLINE') for (let j = i + 1; j < raw.length && raw[j].type === 'VERTEX'; j++) vertices.push(raw[j]);
        if (ctx.depth > 0) place(ctx);
        append(out, readEntity(e, vertices, m, parentLayer, ctx));
    }
    return out;
}

/** Groups split at each `0` into entities. */
function split(groups: readonly Group[]): RawEntity[] {
    const out: RawEntity[] = [];
    for (const g of groups) {
        if (g.code === 0) out.push({ type: g.value.trim(), groups: [] });
        else out[out.length - 1]?.groups.push(g);
    }
    return out;
}

/**
 * Read a DXF file's text as a flat drawing of its model space.
 * @internal
 */
export function readDxfText(source: string): DxfReadOutcome {
    const groups = groupsOf(source);
    if (typeof groups === 'string') return { ok: false, message: groups };
    // Sections by name.
    const sections = new Map<string, Group[]>();
    for (let i = 0; i < groups.length; i++) {
        if (groups[i].code === 0 && groups[i].value.trim() === 'SECTION' && groups[i + 1]?.code === 2) {
            const name = groups[i + 1].value.trim();
            let j = i + 2;
            while (j < groups.length && !(groups[j].code === 0 && groups[j].value.trim() === 'ENDSEC')) j++;
            // A file can hold a section more than once (a program that wrote each entity in a section of its own): one after the other.
            sections.set(name, [...(sections.get(name) ?? []), ...groups.slice(i + 2, j)]);
            i = j;
        }
    }
    if (!sections.has('ENTITIES')) return { ok: false, message: sentences(say('unreadable#no-entities')) };

    const header = sections.get('HEADER') ?? [];
    let version = 'unknown', units: DxfUnits = 'unitless';
    for (let i = 0; i < header.length; i++) {
        if (header[i].code !== 9) continue;
        const name = header[i].value.trim(), value = header[i + 1]?.value.trim();
        if (name === '$ACADVER' && value) version = value;
        if (name === '$INSUNITS' && value) units = UNITS[Number(value)] ?? 'unitless';
    }

    const layers: DxfLayer[] = [];
    let inLayers = false;
    for (const t of split(sections.get('TABLES') ?? [])) {
        if (t.type === 'TABLE') inLayers = first(t, 2)?.trim() === 'LAYER';
        else if (t.type === 'ENDTAB') inLayers = false;
        else if (inLayers && t.type === 'LAYER') {
            const lineType = first(t, 6)?.trim();
            const known = (['Continuous', 'DASHED', 'DASHDOT', 'DOT'] as const).find((n) => n.toUpperCase() === lineType?.toUpperCase());
            const weight = numOf(t, 370, -3), plot = first(t, 290)?.trim();
            layers.push({
                name: readString(first(t, 2) ?? ''), color: Math.abs(numOf(t, 62, 7)), ...(known ? { lineType: known } : {}),
                ...(weight >= 0 ? { lineWeight: weight / 100 } : {}), ...(plot === '0' ? { plot: false as const } : {}),
            });
        }
    }

    const ctx: Context = { blocks: new Map(), skipped: {}, depth: 0, placed: 0 };
    let current: { name: string; base: DxfPoint; entities: RawEntity[] } | null = null;
    for (const e of split(sections.get('BLOCKS') ?? [])) {
        // A block whose base is not a finite point is not kept: an INSERT of it reads as one of no such block.
        if (e.type === 'BLOCK') current = holdsBadNumber(e) || holdsFarNumber(e) ? null : { name: first(e, 2) ?? '', base: [numOf(e, 10), numOf(e, 20)], entities: [] };
        else if (e.type === 'ENDBLK') { if (current) ctx.blocks.set(current.name, current); current = null; }
        else current?.entities.push(e);
    }

    let entities: DxfEntity[];
    try {
        entities = readEntities(split(sections.get('ENTITIES')!), IDENTITY, '0', ctx);
    } catch (e) {
        if (!(e instanceof TooManyPlaced)) throw e;
        return { ok: false, message: sentences(say('unreadable#too-many-placed', { count: MAX_BLOCK_PLACED })) };
    }
    return { ok: true, drawing: { units, layers, entities }, version, skipped: ctx.skipped };
}
