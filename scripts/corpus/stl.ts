/**
 * The `thingi10k` suite's checks (test-models/corpus/README.md): meshes
 * read with `kernel-stl`, fitted (the default), and the fit held against
 * the same file read as it states (`fit: false`).
 */
import { computeMassProperties, type HalfEdgeMesh } from '@commonplace-technologies/kernel';
import { readStl, type StlReadResult } from '@commonplace-technologies/kernel-stl';
import type { StepOutcome } from './measure';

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
    if (!read.ok) return { status: 'read-failed', detail: `${read.code}: ${read.message}` };
    return { bytes, read };
}

const volume = (meshes: readonly HalfEdgeMesh[]) => meshes.reduce((v, m) => v + (computeMassProperties(m).volume ?? 0), 0);

/**
 * The fit: `ok` when every piece of the mesh was fitted and the closed
 * pieces hold the triangles' volume to {@link STL_FIT_VOLUME_REL};
 * `refused` when some piece came in as its triangles (the first reason
 * given) or only one of the two reads closes anything; `wrong` when
 * the volumes disagree by more (a closed piece that came in open fitted
 * misses its whole volume). The detail counts the faces by surface.
 */
export async function stlFitStep(c: StlCase): Promise<StepOutcome> {
    const { report } = c.read;
    const f = report.faces;
    const faces = `${f.plane} planes, ${f.cylinder} cylinders, ${f.cone} cones, ${f.sphere} spheres, ${f.torus} tori, ${f.facet} facets`;
    const plain = await readStl(c.bytes, { fit: false });
    if (!plain.ok) return { status: 'threw', detail: `fit: false refused what the fit read: ${plain.message}` };
    const closed = (r: Read) => r.bodies.filter((b) => !b.open).map((b) => b.mesh);
    const fittedClosed = closed(c.read), plainClosed = closed(plain);
    // The as-file read is one body for all its pieces, the fitted read one a piece: the totals are held together.
    if (!fittedClosed.length && plainClosed.length) return { status: 'refused', detail: `what the file closes came in open fitted; ${faces}` };
    if (fittedClosed.length && !plainClosed.length) return { status: 'refused', detail: `fit: false closed nothing, so there is no volume to hold the fit against; ${faces}` };
    const fitted = volume(fittedClosed), triangles = volume(plainClosed);
    const miss = triangles !== 0 ? Math.abs(fitted / triangles - 1) : 0;
    const of = `volume ${miss.toExponential(1)} off the triangles'`;
    if (miss > STL_FIT_VOLUME_REL) return { status: 'wrong', detail: `${faces}; ${of}` };
    if (report.unfitted.length) return { status: 'refused', detail: `${report.unfitted.length} of ${report.components} pieces as triangles (${report.unfitted[0].reason}); ${faces}` };
    return { status: 'ok', detail: `${faces}; ${of}` };
}
