/**
 * Kernel bodies written as STL: every face's triangles, curved faces
 * within a chord tolerance of their surfaces, in the unit asked for.
 */
import { halfEdgeToMeshGL, type MeshGLGridReport } from '@commonplace-technologies/kernel/step-support';
import { OWN_SIZE_DEVIATION } from '@commonplace-technologies/kernel/step-support';
import { METERS_PER_UNIT } from '@commonplace-technologies/kernel/step-support';
import type { LengthUnit } from '@commonplace-technologies/kernel/step-support';
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import type { Body, PlacedModel } from '@commonplace-technologies/kernel/step-support';
import { placedMesh } from '@commonplace-technologies/kernel/step-support';
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import { stlWriteLedger } from '@commonplace-technologies/kernel/step-support';

/** @internal */
export interface StlWriteOptions {
    /** The unit the file's numbers are in; STL states none. Millimeters when left out. */
    readonly units?: LengthUnit;
    /**
     * The old name of `units`.
     * @deprecated Use `units`; this name goes in 0.2.0.
     */
    readonly unit?: LengthUnit;
    /** ASCII STL in place of binary. */
    readonly ascii?: boolean;
    /** How far a triangle may lie from a curved face, in `units`. By default each face's own size sets it, as the kernel draws it. */
    readonly maxDeviation?: number;
    /** The name in the file's header (ASCII: after `solid`). */
    readonly name?: string;
}

/**
 * A body to write: the kernel's {@link Body}.
 * @internal
 */
export type StlWriteBody = PlacedModel | Body;

/** @internal */
export interface StlWriteResult {
    /** The file was written. An STL write always is. */
    readonly ok: true;
    /** The STL file, binary. */
    readonly bytes: Uint8Array;
    /** What went into the file, what changed on the way out, and what STL could not hold. */
    readonly ledger: readonly LedgerEntry[];
    /**
     * Triangles written.
     * @deprecated Read `ledger`; this field goes in 0.3.0.
     */
    readonly triangles: number;
    /**
     * Faces that gave no triangles (a face that does not tessellate).
     * @deprecated Read `ledger`; this field goes in 0.3.0.
     */
    readonly skippedFaces: number;
}

/** @internal */
export function writeStlBodies(bodies: readonly StlWriteBody[], options: StlWriteOptions = {}): StlWriteResult {
    const unit = options.units ?? options.unit ?? 'mm';
    const toFile = 1 / METERS_PER_UNIT[unit];
    const deviation = options.maxDeviation !== undefined ? options.maxDeviation / toFile : undefined;
    const corners: number[] = [];
    let skippedFaces = 0;
    for (const b of bodies) {
        // The kernel's print tessellation: every face over one shared sampling of the edges, so two faces meet
        // on the same points and the file closes where the body does (a face drawn on its own leaves cracks).
        const mesh = placedMesh(b);
        const ids = new Map<string, number>();
        let n = 1;
        for (const id of mesh.faces.keys()) ids.set(id, n++);
        const report = { gridFaceIds: new Set<string>() } as MeshGLGridReport;
        const soup = halfEdgeToMeshGL(mesh, 0, undefined, ids, report, deviation ?? OWN_SIZE_DEVIATION);
        const pos = report.positions ?? Array.from(soup.vertProperties);
        const drawn = new Set(soup.faceID ?? []);
        for (const k of ids.values()) if (!drawn.has(k)) skippedFaces++;
        const m = b.matrix;
        // A placement that mirrors turns each triangle inside out: its corners are written the other way round, so
        // the file's triangles still run counterclockwise seen from outside.
        const mirrors = m !== undefined && m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]) < 0;
        const tri = soup.triVerts;
        for (let i = 0; i < tri.length; i++) {
            const v = mirrors && i % 3 !== 0 ? tri[i % 3 === 1 ? i + 1 : i - 1] : tri[i];
            const x = pos[3 * v], y = pos[3 * v + 1], z = pos[3 * v + 2];
            if (m) corners.push((m[0] * x + m[4] * y + m[8] * z + m[12]) * toFile, (m[1] * x + m[5] * y + m[9] * z + m[13]) * toFile, (m[2] * x + m[6] * y + m[10] * z + m[14]) * toFile);
            else corners.push(x * toFile, y * toFile, z * toFile);
        }
    }
    const count = corners.length / 9;
    const normal = (t: number): [number, number, number] => {
        const o = 9 * t;
        const ux = corners[o + 3] - corners[o], uy = corners[o + 4] - corners[o + 1], uz = corners[o + 5] - corners[o + 2];
        const vx = corners[o + 6] - corners[o], vy = corners[o + 7] - corners[o + 1], vz = corners[o + 8] - corners[o + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const l = hypot3(nx, ny, nz) || 1;
        return [nx / l, ny / l, nz / l];
    };
    const name = (options.name ?? 'Commonplace kernel').replace(/[\r\n]/g, ' ');
    if (options.ascii) {
        const lines = [`solid ${name}`];
        for (let t = 0; t < count; t++) {
            lines.push(`  facet normal ${normal(t).join(' ')}`, '    outer loop');
            for (let k = 0; k < 3; k++) lines.push(`      vertex ${corners[9 * t + 3 * k]} ${corners[9 * t + 3 * k + 1]} ${corners[9 * t + 3 * k + 2]}`);
            lines.push('    endloop', '  endfacet');
        }
        lines.push(`endsolid ${name}`, '');
        return { ok: true, bytes: new TextEncoder().encode(lines.join('\n')), ledger: stlWriteLedger(count, skippedFaces, unit), triangles: count, skippedFaces };
    }
    const bytes = new Uint8Array(84 + 50 * count);
    const view = new DataView(bytes.buffer);
    // A binary header must not begin with `solid`, or a reader may take the file for ASCII.
    const header = new TextEncoder().encode((/^\s*solid/i.test(name) ? `STL ${name}` : name)).slice(0, 80);
    bytes.set(header, 0);
    view.setUint32(80, count, true);
    for (let t = 0; t < count; t++) {
        const base = 84 + 50 * t;
        const n = normal(t);
        for (let k = 0; k < 3; k++) view.setFloat32(base + 4 * k, n[k], true);
        for (let k = 0; k < 9; k++) view.setFloat32(base + 12 + 4 * k, corners[9 * t + k], true);
    }
    return { ok: true, bytes, ledger: stlWriteLedger(count, skippedFaces, unit), triangles: count, skippedFaces };
}
