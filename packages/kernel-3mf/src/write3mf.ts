/**
 * Kernel bodies written as a 3MF file (the 3MF Consortium's 3D
 * Manufacturing Format, core specification 1.3): each model a mesh object
 * of its own over the kernel's print tessellation, its corners shared, in
 * the unit the file states, with face colors as base materials.
 */
import { cssColorToSRGB } from '@commonplace-technologies/kernel/step-support';
import { halfEdgeToMeshGL, type MeshGLGridReport } from '@commonplace-technologies/kernel/step-support';
import { OWN_SIZE_DEVIATION } from '@commonplace-technologies/kernel/step-support';
import { METERS_PER_UNIT } from '@commonplace-technologies/kernel/step-support';
import type { LengthUnit } from '@commonplace-technologies/kernel/step-support';
import type { PlacedModel } from '@commonplace-technologies/kernel/step-support';
import { placedMesh } from '@commonplace-technologies/kernel/step-support';
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import { threeMfWriteLedger } from '@commonplace-technologies/kernel/step-support';
import { storedZip } from './zip';

/** @internal */
export interface ThreeMfWriteOptions {
    /** The unit the file states and its numbers are in. Millimeters when left out. */
    readonly units?: LengthUnit;
    /** How far a triangle may lie from a curved face, in `units`. By default each face's own size sets it, as the kernel draws it. */
    readonly maxDeviation?: number;
    /** The file's title (its `Title` metadata). */
    readonly name?: string;
    /** Each model's part name, in the order the models come; `body1`, `body2`, … for a model given none. */
    readonly names?: readonly string[];
}

/** @internal */
export interface ThreeMfWriteResult {
    /** The file was written. A 3MF write always is. */
    readonly ok: true;
    /** The 3MF file: a ZIP archive. */
    readonly bytes: Uint8Array;
    /** What went into the file, what changed on the way out, and what 3MF could not hold. */
    readonly ledger: readonly LedgerEntry[];
}

/** The 3MF core namespace. */
const CORE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';

/** The package's content types (Open Packaging Conventions): its relationships, and the 3D model part. */
const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>\n';

/** The package's one relationship: its start part is the 3D model. */
const RELATIONSHIPS = '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>\n';

/** The name the 3MF core specification gives each unit (`ST_Unit`). */
const UNIT_NAME: Readonly<Record<LengthUnit, string>> = { mm: 'millimeter', cm: 'centimeter', m: 'meter', in: 'inch', ft: 'foot' };

/** The gray a face with no color of its own takes, in a part where some face has one. */
const NO_COLOR = '#CCCCCC';

/** A number as the file writes it: the shortest text that reads back as the same double, and never `-0`. */
const num = (x: number): string => (Object.is(x, -0) ? '0' : String(x));

/** Text made safe for an XML attribute or element, line breaks kept out. */
const xml = (s: string): string =>
    s.replace(/[\r\n]+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The color's 8-bit sRGB as `#RRGGBB`: the base material's display color and its name, so faces of one color share one. */
function hexOf(color: string): string {
    const c = cssColorToSRGB(color);
    return `#${[c.r, c.g, c.b].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

/** One model's mesh as the file holds it. */
interface Part {
    readonly name: string;
    readonly vertices: readonly number[];
    /** Three corner numbers per triangle. */
    readonly triangles: readonly number[];
    /** Each triangle's color, `#RRGGBB`, or undefined for none. */
    readonly colors: readonly (string | undefined)[];
    readonly closed: boolean;
}

/**
 * Whether every edge of the triangles is used exactly twice, once each
 * way round: the "manifold edges" and "consistent orientation" the core
 * specification asks of a `model` object. Outward orientation is the
 * kernel's own.
 */
function closedAndOriented(triangles: readonly number[]): boolean {
    if (triangles.length === 0) return false;
    const uses = new Map<string, number>();
    for (let t = 0; t < triangles.length; t += 3) {
        for (let j = 0; j < 3; j++) {
            const key = `${triangles[t + j]},${triangles[t + ((j + 1) % 3)]}`;
            uses.set(key, (uses.get(key) ?? 0) + 1);
        }
    }
    for (const [key, n] of uses) {
        if (n !== 1) return false;
        const [a, b] = key.split(',');
        if (uses.get(`${b},${a}`) !== 1) return false;
    }
    return true;
}

/** @internal */
export function write3mfBodies(bodies: readonly PlacedModel[], options: ThreeMfWriteOptions = {}): ThreeMfWriteResult {
    const unit = options.units ?? 'mm';
    const toFile = 1 / METERS_PER_UNIT[unit];
    const deviation = options.maxDeviation !== undefined ? options.maxDeviation / toFile : undefined;
    const parts: Part[] = [];
    let skippedFaces = 0;
    let triangleCount = 0;
    bodies.forEach((b, bodyIndex) => {
        // The kernel's print tessellation: every face over one shared sampling of the edges, so two faces meet
        // on the same corners and the part closes where the body does.
        const mesh = placedMesh(b);
        const ids = new Map<string, number>();
        const faceOf: string[] = [''];
        for (const id of mesh.faces.keys()) {
            ids.set(id, faceOf.length);
            faceOf.push(id);
        }
        const report = { gridFaceIds: new Set<string>() } as MeshGLGridReport;
        const soup = halfEdgeToMeshGL(mesh, 0, undefined, ids, report, deviation ?? OWN_SIZE_DEVIATION);
        const pos = report.positions ?? Array.from(soup.vertProperties);
        const triFace = soup.faceID ?? new Uint32Array(soup.triVerts.length / 3);
        const m = b.matrix;
        // A placement that mirrors turns each triangle inside out: its corners are written the other way round, so
        // the file's triangles still face out.
        const mirrors = m !== undefined && m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]) < 0;
        // Each corner once: tessellation vertices at the same placed point (a seam's two sides) are one vertex, as
        // the specification asks of a producer, so the part's edges are shared by their vertex numbers.
        const vertices: number[] = [];
        const byPoint = new Map<string, number>();
        const byVertex = new Map<number, number>();
        const corner = (v: number): number => {
            let n = byVertex.get(v);
            if (n !== undefined) return n;
            const x = pos[3 * v], y = pos[3 * v + 1], z = pos[3 * v + 2];
            const p = m
                ? [(m[0] * x + m[4] * y + m[8] * z + m[12]) * toFile, (m[1] * x + m[5] * y + m[9] * z + m[13]) * toFile, (m[2] * x + m[6] * y + m[10] * z + m[14]) * toFile]
                : [x * toFile, y * toFile, z * toFile];
            const key = `${num(p[0])} ${num(p[1])} ${num(p[2])}`;
            n = byPoint.get(key);
            if (n === undefined) {
                n = vertices.length / 3;
                vertices.push(p[0], p[1], p[2]);
                byPoint.set(key, n);
            }
            byVertex.set(v, n);
            return n;
        };
        const triangles: number[] = [];
        const colors: (string | undefined)[] = [];
        const facesWritten = new Set<number>();
        const tri = soup.triVerts;
        for (let t = 0; 3 * t < tri.length; t++) {
            const a = corner(tri[3 * t]), b1 = corner(tri[3 * t + 1]), c = corner(tri[3 * t + 2]);
            // A triangle whose corners became one point has no area: the specification asks for three distinct vertices.
            if (a === b1 || b1 === c || c === a) continue;
            triangles.push(a, ...(mirrors ? [c, b1] : [b1, c]));
            const color = mesh.faces.get(faceOf[triFace[t]] ?? '')?.color;
            colors.push(color === undefined ? undefined : hexOf(color));
            facesWritten.add(triFace[t]);
        }
        for (const k of ids.values()) if (!facesWritten.has(k)) skippedFaces++;
        if (triangles.length === 0) return;
        triangleCount += triangles.length / 3;
        parts.push({ name: options.names?.[bodyIndex] ?? `body${bodyIndex + 1}`, vertices, triangles, colors, closed: closedAndOriented(triangles) });
    });

    // One base material per color, shared by every part; a part with any color names the gray as its own default.
    const palette = new Map<string, number>();
    for (const p of parts) for (const c of p.colors) if (c !== undefined && !palette.has(c)) palette.set(c, palette.size);
    const colorsWritten = palette.size;
    const anyColor = colorsWritten > 0;
    if (anyColor && !palette.has(NO_COLOR)) palette.set(NO_COLOR, palette.size);
    const MATERIALS_ID = 1;
    const lines: string[] = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        `<model unit="${UNIT_NAME[unit]}" xml:lang="en-US" xmlns="${CORE}">`,
        ` <metadata name="Title">${xml(options.name ?? 'Commonplace kernel')}</metadata>`,
        ' <metadata name="Application">Commonplace kernel</metadata>',
        ' <resources>',
    ];
    if (anyColor) {
        lines.push(`  <basematerials id="${MATERIALS_ID}">`);
        for (const c of palette.keys()) lines.push(`   <base name="${c}" displaycolor="${c}"/>`);
        lines.push('  </basematerials>');
    }
    const objectIds: number[] = [];
    let openModels = 0;
    parts.forEach((p, i) => {
        const id = MATERIALS_ID + 1 + i;
        objectIds.push(id);
        if (!p.closed) openModels++;
        const colored = p.colors.some((c) => c !== undefined);
        // The part's default material is its most common color, so its triangles name a material only where they differ.
        let base: string | undefined;
        if (colored) {
            const counts = new Map<string, number>();
            for (const c of p.colors) counts.set(c ?? NO_COLOR, (counts.get(c ?? NO_COLOR) ?? 0) + 1);
            base = [...counts].sort((x, y) => y[1] - x[1])[0][0];
        }
        const material = base !== undefined ? ` pid="${MATERIALS_ID}" pindex="${palette.get(base)}"` : '';
        lines.push(`  <object id="${id}" type="${p.closed ? 'model' : 'surface'}" name="${xml(p.name)}"${material}>`, '   <mesh>', '    <vertices>');
        for (let v = 0; v < p.vertices.length; v += 3) lines.push(`     <vertex x="${num(p.vertices[v])}" y="${num(p.vertices[v + 1])}" z="${num(p.vertices[v + 2])}"/>`);
        lines.push('    </vertices>', '    <triangles>');
        for (let t = 0; t < p.triangles.length; t += 3) {
            const c = p.colors[t / 3] ?? NO_COLOR;
            // The group named again beside the index: the specification lets `p1` stand alone, but lib3mf reads a
            // triangle's own material only when the triangle names its group too.
            const own = base !== undefined && c !== base ? ` pid="${MATERIALS_ID}" p1="${palette.get(c)}"` : '';
            lines.push(`     <triangle v1="${p.triangles[t]}" v2="${p.triangles[t + 1]}" v3="${p.triangles[t + 2]}"${own}/>`);
        }
        lines.push('    </triangles>', '   </mesh>', '  </object>');
    });
    lines.push(' </resources>', ' <build>');
    for (const id of objectIds) lines.push(`  <item objectid="${id}"/>`);
    lines.push(' </build>', '</model>', '');

    const encoder = new TextEncoder();
    const bytes = storedZip([
        {
            path: '[Content_Types].xml',
            bytes: encoder.encode(CONTENT_TYPES),
        },
        {
            path: '_rels/.rels',
            bytes: encoder.encode(RELATIONSHIPS),
        },
        { path: '3D/3dmodel.model', bytes: encoder.encode(lines.join('\n')) },
    ]);
    return { ok: true, bytes, ledger: threeMfWriteLedger(triangleCount, skippedFaces, openModels, colorsWritten, unit) };
}
