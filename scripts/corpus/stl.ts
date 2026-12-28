/**
 * The `thingi10k` suite's checks (test-models/corpus/README.md): meshes
 * read with `kernel-stl`, fitted (the default), and the fit held against
 * the same file read as it states (`fit: false`).
 */
import { readStl, writeStl, type StlReadResult } from '@commonplace-technologies/kernel-stl';
import type { StepOutcome } from './measure';
import { computeMassProperties } from '../../packages/kernel/src/core/kernelApi';
import { computeSignedVolume } from '../../packages/kernel/src/core/half-edge/MeshValidator';
import { meshOf } from '../../packages/kernel/src/core/half-edge/ModelTable';
import { modelOf } from '../../packages/kernel/src/core/Model';
import { type HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

type Read = Extract<StlReadResult, { ok: true }>;

/** What a case keeps of its file: the bytes and the fitted read. */
export interface StlCase {
    bytes: Uint8Array;
    read: Read;
}

/**
 * How far the fitted solids' volume may miss the triangles' own and still
 * pass. A curved face's facets cut inside or bulge outside the surface
 * fitted to them by the chord's sag: a hole in 16 facets holds 2.6% less
 * than its cylinder, and a print mesh is often coarser. A wrong fit (a
 * plane through a curved wall, a face turned the wrong way) misses by far
 * more.
 */
export const STL_FIT_VOLUME_REL = 0.05;

/** The file read fitted, or why it was not. */
export async function readStlCase(bytes: Uint8Array): Promise<StlCase | StepOutcome> {
    const read = await readStl(bytes);
    if (!read.ok) return { status: 'read-failed', detail: `${read.error.code}: ${read.error.message}` };
    return { bytes, read };
}

const volume = (meshes: readonly HalfEdgeMesh[]) => meshes.reduce((v, m) => v + (computeMassProperties(m).volume ?? 0), 0);

/**
 * The fit: `ok` when every piece of the mesh was fitted and the closed
 * pieces hold the triangles' volume to {@link STL_FIT_VOLUME_REL};
 * `refused` when some piece came in as its triangles (the first reason
 * given), only one of the two reads closes anything, or the pieces hold
 * the triangles' volume only with those the read says are open; `wrong`
 * when the volumes disagree by more (a closed piece that came in open
 * fitted misses its whole volume). The detail counts the faces by surface.
 */
export async function stlFitStep(c: StlCase): Promise<StepOutcome> {
    const { report } = c.read;
    const f = report.faces;
    const faces = `${f.plane} planes, ${f.cylinder} cylinders, ${f.cone} cones, ${f.sphere} spheres, ${f.torus} tori, ${f.facet} facets`;
    const plain = await readStl(c.bytes, { fit: false });
    if (!plain.ok) return { status: 'threw', detail: `fit: false refused what the fit read: ${plain.error.message}` };
    const closed = (r: Read) => r.bodies.filter((b) => !b.open).map((b) => meshOf(b.model));
    const fittedClosed = closed(c.read), plainClosed = closed(plain);
    // The as-file read is one body for all its pieces, the fitted read one a piece: the totals are held together.
    if (!fittedClosed.length && plainClosed.length) return { status: 'refused', detail: `what the file closes came in open fitted; ${faces}` };
    if (fittedClosed.length && !plainClosed.length) return { status: 'refused', detail: `fit: false closed nothing, so there is no volume to hold the fit against; ${faces}` };
    const fitted = volume(fittedClosed), triangles = volume(plainClosed);
    const miss = triangles !== 0 ? Math.abs(fitted / triangles - 1) : 0;
    const of = `volume ${miss.toExponential(1)} off the triangles'`;
    if (miss > STL_FIT_VOLUME_REL) {
        // A piece that touches another along an edge is cut there and said to be open: its faces are all there, so what they hold still counts.
        const open = c.read.bodies.filter((b) => b.open).map((b) => meshOf(b.model));
        const all = fitted + open.reduce((v, m) => v + computeSignedVolume(m), 0);
        if (report.closedComponentCount < report.componentCount && Math.abs(all / triangles - 1) <= STL_FIT_VOLUME_REL) {
            return { status: 'refused', detail: `${open.length} of ${report.componentCount} pieces open; ${faces}` };
        }
        return { status: 'wrong', detail: `${faces}; ${of}` };
    }
    if (report.unfitted.length) return { status: 'refused', detail: `${report.unfitted.length} of ${report.componentCount} pieces as triangles (${report.unfitted[0].reason}); ${faces}` };
    return { status: 'ok', detail: `${faces}; ${of}` };
}

/** How far apart a print mesh's points stand from the part's curved faces in `stl-roundtrip`, in millimeters. */
export const STL_ROUNDTRIP_DEVIATION_MM = 0.01;

/**
 * A part written as an STL file (`writeStl`, curved faces to
 * {@link STL_ROUNDTRIP_DEVIATION_MM}) and read back fitted: `ok` when the
 * file closes, every piece is fitted and the solid holds the part's volume
 * to {@link STL_FIT_VOLUME_REL}; `refused` when the file does not close (a
 * writer's crack) or a piece came back as triangles; `wrong` when the
 * volumes disagree by more.
 */
export async function stlRoundTripStep(solids: readonly HalfEdgeMesh[]): Promise<StepOutcome> {
    if (!solids.length) return { status: 'unchecked', detail: 'no solid to write' };
    const file = writeStl(solids.map((mesh) => ({ model: modelOf(mesh) })), { units: 'mm', maxDeviation: STL_ROUNDTRIP_DEVIATION_MM });
    const read = await readStl(file.bytes, { units: 'mm' });
    if (!read.ok) return { status: 'threw', detail: `${read.error.code}: ${read.error.message}` };
    const { report } = read;
    const f = report.faces;
    const triangles = new DataView(file.bytes.buffer, file.bytes.byteOffset).getUint32(80, true);
    const faces = `${triangles} triangles: ${f.plane} planes, ${f.cylinder} cylinders, ${f.cone} cones, ${f.sphere} spheres, ${f.torus} tori, ${f.facet} facets`;
    if (report.closedComponentCount < report.componentCount) return { status: 'refused', detail: `the file closes ${report.closedComponentCount} of its ${report.componentCount} pieces; ${faces}` };
    const miss = Math.abs(volume(read.bodies.map((b) => meshOf(b.model))) / volume(solids) - 1);
    const of = `volume ${miss.toExponential(1)} off the part's`;
    if (miss > STL_FIT_VOLUME_REL) return { status: 'wrong', detail: `${faces}; ${of}` };
    if (report.unfitted.length) return { status: 'refused', detail: `${report.unfitted.length} of ${report.componentCount} pieces as triangles (${report.unfitted[0].reason}); ${faces}` };
    return { status: 'ok', detail: `${faces}; ${of}` };
}
